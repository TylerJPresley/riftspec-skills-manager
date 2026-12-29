import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  RsmError,
  atomicWriteFile,
  auditRelPath,
  getLayout,
  isInsideRoot,
  validateBackupId,
  validateDigest,
  validateSkillName,
  validateSubpath,
} from './paths.mjs';
import {
  clearQuarantine,
  computeTreeDigest,
  isRemoteGitUrl,
  parseSkillFrontmatter,
  readStagedPackage,
} from './intake.mjs';
import { appendOverrideReason, readAudit } from './vetter.mjs';

const GIT_SHA_RE = /^[0-9a-f]{40}$/;
const AUDIT_FILE_REL_RE = /^\.audits\/[^\s/\\\0]+\.md$/;
const VALID_AUDIT_VERDICTS = new Set(['PASS', 'WARN', 'BLOCK']);

function comparePosix(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function formatCompactUtcTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

function sortFileMap(files) {
  const sorted = {};
  for (const key of Object.keys(files ?? {}).sort(comparePosix)) {
    sorted[key] = files[key];
  }
  return sorted;
}

function canonicalizeLockEntry(entry) {
  return {
    name: entry.name,
    sourceType: entry.sourceType,
    source: entry.source,
    subpath: entry.subpath ?? '.',
    commit: entry.commit,
    installedAt: entry.installedAt,
    auditFile: entry.auditFile ?? null,
    auditVerdict: entry.auditVerdict,
    overrideReason: entry.overrideReason ?? null,
    approvedDigest: entry.approvedDigest ?? null,
    approvedAt: entry.approvedAt ?? null,
    approvedReason: entry.approvedReason ?? null,
    files: sortFileMap(entry.files),
  };
}

export function isSkillApprovedForDigest(entry, currentDigest) {
  return Boolean(entry?.approvedDigest && currentDigest && entry.approvedDigest === currentDigest);
}

export function readLock(home) {
  const layout = getLayout(home);
  if (!fs.existsSync(layout.lockPath)) {
    return { schemaVersion: 1, skills: {} };
  }
  const parsed = JSON.parse(fs.readFileSync(layout.lockPath, 'utf8'));
  const skills = parsed && typeof parsed.skills === 'object' && parsed.skills !== null
    ? parsed.skills
    : {};
  return {
    schemaVersion: 1,
    skills,
  };
}

export function writeLock(home, lock) {
  const layout = getLayout(home);
  const sortedSkills = {};
  const names = Object.keys(lock?.skills ?? {}).sort(comparePosix);
  for (const name of names) {
    sortedSkills[name] = canonicalizeLockEntry(lock.skills[name]);
  }
  const canonical = {
    schemaVersion: 1,
    skills: sortedSkills,
  };
  atomicWriteFile(layout.lockPath, `${JSON.stringify(canonical, null, 2)}\n`, 0o644);
  return canonical;
}

function listInstalledSkillDirNames(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  const names = [];
  for (const entry of fs.readdirSync(skillsDir)) {
    if (entry.startsWith('.')) continue;
    const full = path.join(skillsDir, entry);
    try {
      const st = fs.lstatSync(full);
      if (st.isDirectory()) names.push(entry);
    } catch {
      // Skip unreadable entry
    }
  }
  names.sort(comparePosix);
  return names;
}

function parseBackupSortKey(name, backupId) {
  const re = new RegExp(`^${name}-(\\d{8}T\\d{6}Z)(?:-(\\d+))?$`);
  const m = re.exec(backupId);
  if (!m) return null;
  return {
    ts: m[1],
    seq: m[2] ? Number.parseInt(m[2], 10) : 1,
  };
}

export function listBackups(home, name) {
  validateSkillName(name);
  const layout = getLayout(home);
  if (!fs.existsSync(layout.backupsDir)) return [];

  const matched = [];
  for (const entry of fs.readdirSync(layout.backupsDir)) {
    const key = parseBackupSortKey(name, entry);
    if (!key) continue;
    const full = path.join(layout.backupsDir, entry);
    try {
      if (fs.lstatSync(full).isDirectory()) {
        matched.push({ id: entry, ...key });
      }
    } catch {
      // Ignore vanished entries
    }
  }

  matched.sort((a, b) => {
    const tsCmp = comparePosix(a.ts, b.ts);
    if (tsCmp !== 0) return tsCmp;
    return a.seq - b.seq;
  });

  return matched.map((m) => m.id);
}

function createBackupSnapshot(layout, name, activeDir, reason, previousLockEntry) {
  fs.mkdirSync(layout.backupsDir, { recursive: true });
  const ts = formatCompactUtcTimestamp(new Date());
  let suffix = 1;
  let backupId;
  let backupDir;

  while (true) {
    backupId = suffix === 1 ? `${name}-${ts}` : `${name}-${ts}-${suffix}`;
    backupDir = path.join(layout.backupsDir, backupId);
    if (!fs.existsSync(backupDir)) break;
    suffix += 1;
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const backupFilesDir = path.join(backupDir, 'files');
  fs.renameSync(activeDir, backupFilesDir);

  const meta = {
    schemaVersion: 1,
    name,
    backedUpAt: new Date().toISOString(),
    reason,
    previousLockEntry: previousLockEntry ? canonicalizeLockEntry(previousLockEntry) : null,
  };
  atomicWriteFile(
    path.join(backupDir, 'backup-meta.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    0o644
  );

  return { backupId, backupDir, backupFilesDir };
}

function copyTreeToTempComputingHashes(srcDirAbs, dstDirAbs, { forbidStageJson = false } = {}) {
  fs.mkdirSync(dstDirAbs, { recursive: true });
  const files = {};

  function walk(curSrc) {
    const entries = fs.readdirSync(curSrc).sort(comparePosix);
    for (const entry of entries) {
      if (entry === '.git') continue;
      const fullSrc = path.join(curSrc, entry);
      const st = fs.lstatSync(fullSrc);
      if (st.isSymbolicLink()) {
        throw new RsmError(
          'SYMLINK_REJECTED',
          `Refusing to install symlink from staged files: ${toPosix(path.relative(srcDirAbs, fullSrc))}`,
          1
        );
      }

      const rel = toPosix(path.relative(srcDirAbs, fullSrc));
      if (forbidStageJson && rel === 'stage.json') continue;

      const fullDst = path.join(dstDirAbs, rel);
      if (!isInsideRoot(dstDirAbs, fullDst)) {
        throw new RsmError('INVALID_PACKAGE', `Path escapes target skill directory: ${rel}`, 1);
      }

      if (st.isDirectory()) {
        fs.mkdirSync(fullDst, { recursive: true });
        walk(fullSrc);
      } else if (st.isFile()) {
        fs.mkdirSync(path.dirname(fullDst), { recursive: true });
        const buf = fs.readFileSync(fullSrc);
        fs.writeFileSync(fullDst, buf);
        fs.chmodSync(fullDst, st.mode & 0o777);
        files[rel] = sha256Buffer(buf);
      }
    }
  }

  walk(srcDirAbs);
  return sortFileMap(files);
}

function hashSkillTreeForVerify(skillDirAbs) {
  const actual = {};

  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      const rel = toPosix(path.relative(skillDirAbs, full));
      if (st.isSymbolicLink()) {
        // Flag unexpected symlinks as drift without following them
        actual[rel] = `symlink:${fs.readlinkSync(full)}`;
      } else if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        actual[rel] = sha256Buffer(fs.readFileSync(full));
      }
    }
  }

  walk(skillDirAbs);
  return actual;
}

export function listSkills(home) {
  const layout = getLayout(home);
  const lock = readLock(home);
  const installedDirs = listInstalledSkillDirNames(layout.skillsDir);
  const installedSet = new Set(installedDirs);

  const tracked = Object.keys(lock.skills)
    .sort(comparePosix)
    .map((name) => {
      const entry = canonicalizeLockEntry(lock.skills[name]);
      const present = installedSet.has(name);
      let approved = false;
      if (present && isSkillApprovedForDigest(entry, entry.commit)) {
        try {
          approved = verifySkills(home, name).ok;
        } catch {
          approved = false;
        }
      }
      return {
        ...entry,
        approved,
        present,
      };
    });

  const untracked = installedDirs.filter(
    (dirName) => !Object.prototype.hasOwnProperty.call(lock.skills, dirName)
  );

  return {
    tracked,
    untracked,
    skills: lock.skills,
  };
}

export function getInstalledSkillsMetadata(home) {
  const layout = getLayout(home);
  const lock = readLock(home);
  const installedDirs = listInstalledSkillDirNames(layout.skillsDir);
  const results = [];

  for (const name of installedDirs) {
    const skillDir = path.join(layout.skillsDir, name);
    let description = '';
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    if (fs.existsSync(skillMdPath)) {
      try {
        if (fs.lstatSync(skillMdPath).isFile()) {
          const fm = parseSkillFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
          if (fm) description = fm.description;
        }
      } catch {
        // Ignore unreadable SKILL.md
      }
    }
    const lockEntry = lock.skills[name] ?? null;
    results.push({
      name,
      description,
      source: lockEntry?.source ?? null,
      subpath: lockEntry?.subpath ?? null,
      tracked: Boolean(lockEntry),
    });
  }

  return results;
}

export function applySkill(home, name, { commit, allowBlock = false, reason = null } = {}) {
  // 1. Validate all preconditions BEFORE touching <home>/skills/ or <home>/.backups/
  validateSkillName(name);
  validateDigest(commit);

  const staged = readStagedPackage(home, name);
  if (!staged) {
    throw new RsmError('NOT_STAGED', `Skill '${name}' is not staged in quarantine`, 1);
  }

  if (commit !== staged.digest) {
    throw new RsmError(
      'DIGEST_MISMATCH',
      `Commit digest mismatch for '${name}': requested '${commit}', staged '${staged.digest}'`,
      1
    );
  }

  const audit = readAudit(home, name, staged.digest);
  if (!audit) {
    throw new RsmError(
      'MISSING_AUDIT',
      `Audit report missing for '${name}' at '${staged.digest}'. Run "rsm vet ${name}" first.`,
      1
    );
  }
  if (audit.verdict !== 'PASS' && audit.verdict !== 'WARN' && audit.verdict !== 'BLOCK') {
    throw new RsmError(
      'INVALID_VERDICT',
      `Audit verdict for '${name}' is invalid: ${JSON.stringify(audit.verdict)}`,
      1
    );
  }

  const isBlocked = audit.verdict === 'BLOCK';
  const trimmedReason = typeof reason === 'string' ? reason.trim().replace(/\r?\n/g, ' ') : '';
  if (isBlocked && (!allowBlock || trimmedReason.length === 0)) {
    throw new RsmError(
      'AUDIT_BLOCKED',
      `Audit verdict for '${name}' is BLOCK. Re-run with --allow-block and a non-empty --reason to override.`,
      1
    );
  }

  // 2. Stage copy into temporary sibling inside <home>/skills/ and verify 100% file-hash match against stage.json
  const layout = getLayout(home);
  fs.mkdirSync(layout.skillsDir, { recursive: true });
  const tmpDir = path.join(
    layout.skillsDir,
    `.tmp-${name}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );

  let copiedFiles;
  try {
    copiedFiles = copyTreeToTempComputingHashes(staged.filesDir, tmpDir, {
      forbidStageJson: true,
    });

    const expectedFiles = staged.files;
    if (!expectedFiles || typeof expectedFiles !== 'object' || Array.isArray(expectedFiles)) {
      throw new RsmError(
        'QUARANTINE_TAMPERED',
        `Staged metadata for '${name}' is missing valid file hash manifest`,
        1
      );
    }
    const expectedKeys = Object.keys(expectedFiles).sort(comparePosix);
    const copiedKeys = Object.keys(copiedFiles).sort(comparePosix);
    let matches = expectedKeys.length === copiedKeys.length;
    if (matches) {
      for (let i = 0; i < expectedKeys.length; i += 1) {
        const k = expectedKeys[i];
        if (copiedKeys[i] !== k || copiedFiles[k] !== expectedFiles[k]) {
          matches = false;
          break;
        }
      }
    }
    if (matches && staged.sourceType === 'local-dir') {
      const outer = crypto.createHash('sha256');
      for (const rel of copiedKeys) {
        outer.update(`${rel}\0${copiedFiles[rel]}\n`, 'utf8');
      }
      if (`tree-${outer.digest('hex')}` !== staged.digest) {
        matches = false;
      }
    }
    if (!matches) {
      throw new RsmError(
        'QUARANTINE_TAMPERED',
        `Quarantine files for '${name}' do not match staged file hashes; re-stage and re-vet before applying`,
        1
      );
    }
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  // 3. Back up any existing active skill copy and swap atomically
  const lock = readLock(home);
  const previousLockEntry = lock.skills[name] ?? null;
  const activeDir = path.join(layout.skillsDir, name);
  let backup = null;

  try {
    if (fs.existsSync(activeDir)) {
      backup = createBackupSnapshot(layout, name, activeDir, 'replace', previousLockEntry);
    }
    fs.renameSync(tmpDir, activeDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (backup && fs.existsSync(backup.backupFilesDir) && !fs.existsSync(activeDir)) {
      try {
        fs.renameSync(backup.backupFilesDir, activeDir);
      } catch {
        // Best-effort restore
      }
    }
    throw err;
  }

  // 4. Write canonical lockfile entry atomically (clear stale approval whenever commit changes)
  const keepApproval = Boolean(
    previousLockEntry && isSkillApprovedForDigest(previousLockEntry, staged.digest)
  );
  const lockEntry = canonicalizeLockEntry({
    name,
    sourceType: staged.sourceType,
    source: staged.source,
    subpath: staged.subpath ?? '.',
    commit: staged.digest,
    installedAt: new Date().toISOString(),
    auditFile: auditRelPath(name, staged.digest),
    auditVerdict: isBlocked ? 'BLOCK' : audit.verdict,
    overrideReason: isBlocked ? trimmedReason : null,
    approvedDigest: keepApproval ? previousLockEntry.approvedDigest : null,
    approvedAt: keepApproval ? previousLockEntry.approvedAt : null,
    approvedReason: keepApproval ? previousLockEntry.approvedReason : null,
    files: copiedFiles,
  });

  lock.skills[name] = lockEntry;
  writeLock(home, lock);

  // 5. Persist override note in audit report if BLOCK override was used
  if (isBlocked) {
    appendOverrideReason(home, name, staged.digest, trimmedReason);
  }

  // 6. Clear quarantine after successful activation
  clearQuarantine(home, name);

  return {
    ...lockEntry,
    backupId: backup ? backup.backupId : null,
  };
}

export function verifySkills(home, targetName = null) {
  const layout = getLayout(home);
  const lock = readLock(home);

  if (targetName !== null && targetName !== undefined) {
    validateSkillName(targetName);
    if (!Object.prototype.hasOwnProperty.call(lock.skills, targetName)) {
      throw new RsmError(
        'SKILL_NOT_FOUND',
        `Skill '${targetName}' is not tracked in skills-lock.json`,
        1
      );
    }
  }

  const targetNames = targetName
    ? [targetName]
    : Object.keys(lock.skills).sort(comparePosix);

  const results = [];
  for (const name of targetNames) {
    const entry = lock.skills[name];
    const expected = entry.files ?? {};
    const expectedKeys = Object.keys(expected).sort(comparePosix);
    const skillDir = path.join(layout.skillsDir, name);

    if (!fs.existsSync(skillDir) || !fs.lstatSync(skillDir).isDirectory()) {
      results.push({
        name,
        status: 'MISSING',
        modified: [],
        added: [],
        missing: expectedKeys,
      });
      continue;
    }

    const actual = hashSkillTreeForVerify(skillDir);
    const actualKeys = Object.keys(actual).sort(comparePosix);

    const modified = [];
    const added = [];
    const missing = [];

    for (const rel of expectedKeys) {
      if (!Object.prototype.hasOwnProperty.call(actual, rel)) {
        missing.push(rel);
      } else if (actual[rel] !== expected[rel]) {
        modified.push(rel);
      }
    }
    for (const rel of actualKeys) {
      if (!Object.prototype.hasOwnProperty.call(expected, rel)) {
        added.push(rel);
      }
    }

    const status =
      modified.length === 0 && added.length === 0 && missing.length === 0
        ? 'OK'
        : 'DRIFT';

    results.push({
      name,
      status,
      modified,
      added,
      missing,
    });
  }

  const installedDirs = listInstalledSkillDirNames(layout.skillsDir);
  const untracked = installedDirs.filter(
    (dirName) => !Object.prototype.hasOwnProperty.call(lock.skills, dirName)
  );

  return {
    ok: results.every((r) => r.status === 'OK'),
    results,
    untracked,
  };
}

export function rollbackSkill(home, name, { backup = null } = {}) {
  validateSkillName(name);
  const layout = getLayout(home);

  let selectedBackupId;
  if (backup !== null && backup !== undefined) {
    selectedBackupId = validateBackupId(name, backup);
    const candidateDir = path.join(layout.backupsDir, selectedBackupId);
    if (!isInsideRoot(layout.backupsDir, candidateDir)) {
      throw new RsmError('INVALID_BACKUP', `Backup path escapes backups directory: ${backup}`, 2);
    }
    if (!fs.existsSync(candidateDir) || !fs.lstatSync(candidateDir).isDirectory()) {
      throw new RsmError('NO_BACKUP', `Backup snapshot '${selectedBackupId}' not found`, 1);
    }
  } else {
    const available = listBackups(home, name);
    if (available.length === 0) {
      throw new RsmError(
        'NO_BACKUP',
        `No backup snapshots found for skill '${name}' under ${layout.backupsDir}`,
        1
      );
    }
    selectedBackupId = available[available.length - 1];
  }

  const backupDir = path.join(layout.backupsDir, selectedBackupId);
  const backupFilesDir = path.join(backupDir, 'files');
  if (!fs.existsSync(backupFilesDir) || !fs.lstatSync(backupFilesDir).isDirectory()) {
    throw new RsmError(
      'NO_BACKUP',
      `Backup snapshot '${selectedBackupId}' is missing its files directory`,
      1
    );
  }

  let meta = { previousLockEntry: null };
  const metaPath = path.join(backupDir, 'backup-meta.json');
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch {
      meta = { previousLockEntry: null };
    }
  }

  fs.mkdirSync(layout.skillsDir, { recursive: true });
  const tmpDir = path.join(
    layout.skillsDir,
    `.tmp-rb-${name}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );

  let restoredFiles;
  try {
    restoredFiles = copyTreeToTempComputingHashes(backupFilesDir, tmpDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  const lock = readLock(home);
  const activeDir = path.join(layout.skillsDir, name);
  let preRollbackBackup = null;

  try {
    if (fs.existsSync(activeDir)) {
      preRollbackBackup = createBackupSnapshot(
        layout,
        name,
        activeDir,
        'pre-rollback',
        lock.skills[name] ?? null
      );
    }
    fs.renameSync(tmpDir, activeDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (preRollbackBackup && fs.existsSync(preRollbackBackup.backupFilesDir) && !fs.existsSync(activeDir)) {
      try {
        fs.renameSync(preRollbackBackup.backupFilesDir, activeDir);
      } catch {
        // Best-effort restore
      }
    }
    throw err;
  }

  let tracked;
  let lockEntry = null;
  if (meta && meta.previousLockEntry !== null && meta.previousLockEntry !== undefined) {
    const currentLockEntry = lock.skills[name] ?? null;
    const restoredCommit = meta.previousLockEntry.commit;
    const keepApproval = Boolean(
      currentLockEntry && isSkillApprovedForDigest(currentLockEntry, restoredCommit)
    );
    lockEntry = canonicalizeLockEntry({
      ...meta.previousLockEntry,
      name,
      installedAt: new Date().toISOString(),
      approvedDigest: keepApproval ? currentLockEntry.approvedDigest : null,
      approvedAt: keepApproval ? currentLockEntry.approvedAt : null,
      approvedReason: keepApproval ? currentLockEntry.approvedReason : null,
      files: restoredFiles,
    });
    lock.skills[name] = lockEntry;
    writeLock(home, lock);
    tracked = true;
  } else {
    delete lock.skills[name];
    writeLock(home, lock);
    tracked = false;
  }

  return {
    name,
    restoredBackup: selectedBackupId,
    preRollbackBackup: preRollbackBackup ? preRollbackBackup.backupId : null,
    tracked,
    lockEntry,
  };
}

export function removeSkill(home, name) {
  validateSkillName(name);
  const layout = getLayout(home);
  const lock = readLock(home);

  const activeDir = path.join(layout.skillsDir, name);
  const hadActiveFiles = fs.existsSync(activeDir);
  const wasTracked = Object.prototype.hasOwnProperty.call(lock.skills, name);

  if (!hadActiveFiles && !wasTracked) {
    throw new RsmError('SKILL_NOT_FOUND', `Skill '${name}' is neither installed nor tracked`, 1);
  }

  let backup = null;
  if (hadActiveFiles) {
    backup = createBackupSnapshot(
      layout,
      name,
      activeDir,
      'remove',
      lock.skills[name] ?? null
    );
  }

  if (wasTracked) {
    delete lock.skills[name];
    writeLock(home, lock);
  }

  return {
    name,
    removed: true,
    backupId: backup ? backup.backupId : null,
    wasTracked,
    hadActiveFiles,
  };
}

function readLegacySourcesMap(legacySourcesPath) {
  if (!fs.existsSync(legacySourcesPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(legacySourcesPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    if (parsed.skills && typeof parsed.skills === 'object' && !Array.isArray(parsed.skills)) {
      return parsed.skills;
    }
    return parsed;
  } catch {
    return {};
  }
}

export function adoptSkills(home, { names = [], all = false, source = null, subpath = null } = {}) {
  const layout = getLayout(home);
  const normExplicitSubpath =
    subpath !== null && subpath !== undefined ? validateSubpath(subpath) : null;

  if (!all && (!Array.isArray(names) || names.length === 0)) {
    throw new RsmError('INVALID_USAGE', 'Specify one or more skill names or pass --all', 2);
  }

  const lock = readLock(home);
  const skipped = [];
  let targetNames;

  if (all) {
    const installedDirs = listInstalledSkillDirNames(layout.skillsDir);
    targetNames = [];
    for (const dirName of installedDirs) {
      if (Object.prototype.hasOwnProperty.call(lock.skills, dirName)) {
        skipped.push(dirName);
        continue;
      }
      validateSkillName(dirName);
      targetNames.push(dirName);
    }
  } else {
    targetNames = [];
    for (const rawName of names) {
      validateSkillName(rawName);
      const skillDir = path.join(layout.skillsDir, rawName);
      if (!fs.existsSync(skillDir) || !fs.lstatSync(skillDir).isDirectory()) {
        throw new RsmError('SKILL_NOT_FOUND', `Skill directory not found: ${rawName}`, 1);
      }
      targetNames.push(rawName);
    }
  }

  const legacyMap = readLegacySourcesMap(layout.legacySourcesPath);
  const adopted = [];

  for (const name of targetNames) {
    const skillDir = path.join(layout.skillsDir, name);
    // Strictly read-only inspection of live skill files
    const tree = computeTreeDigest(skillDir);
    const legacy = legacyMap[name] && typeof legacyMap[name] === 'object' ? legacyMap[name] : null;

    const hasExplicitSource = typeof source === 'string' && source.trim().length > 0;
    const legacySource = legacy ? legacy.source || legacy.repo || legacy.url || null : null;
    const provSource = hasExplicitSource ? source.trim() : legacySource;
    const provSubpath = normExplicitSubpath !== null
      ? normExplicitSubpath
      : legacy?.subpath
        ? validateSubpath(legacy.subpath)
        : '.';
    const provCommit = !hasExplicitSource && legacy
      ? legacy.commit || legacy.pinnedCommit || legacy.sha || null
      : null;

    let sourceType;
    let resolvedSource;
    let resolvedSubpath = provSubpath;
    let resolvedCommit;

    if (provSource) {
      const remoteGit = isRemoteGitUrl(provSource);
      const localResolved = !remoteGit ? path.resolve(provSource) : null;
      const localExistsDir =
        Boolean(localResolved) &&
        fs.existsSync(localResolved) &&
        fs.statSync(localResolved).isDirectory();
      const localIsGit = localExistsDir && fs.existsSync(path.join(localResolved, '.git'));
      const isGitProvenance = remoteGit || localIsGit || legacy?.sourceType === 'git';

      if (isGitProvenance && typeof provCommit === 'string' && GIT_SHA_RE.test(provCommit)) {
        sourceType = 'git';
        resolvedSource = remoteGit ? provSource : localResolved ?? provSource;
        resolvedCommit = provCommit;
      } else if (remoteGit || localIsGit) {
        sourceType = 'adopted';
        resolvedSource = remoteGit ? provSource : localResolved;
        resolvedCommit = tree.digest;
      } else if (localExistsDir) {
        sourceType = 'local-dir';
        resolvedSource = localResolved;
        resolvedCommit = tree.digest;
      } else {
        sourceType = 'adopted';
        resolvedSource = provSource;
        resolvedCommit = tree.digest;
      }
    } else {
      sourceType = 'adopted';
      resolvedSource = skillDir;
      resolvedSubpath = '.';
      resolvedCommit = tree.digest;
    }

    const entry = canonicalizeLockEntry({
      name,
      sourceType,
      source: resolvedSource,
      subpath: resolvedSubpath,
      commit: resolvedCommit,
      installedAt: new Date().toISOString(),
      auditFile: null,
      auditVerdict: 'ADOPTED',
      overrideReason: null,
      files: tree.files,
    });

    lock.skills[name] = entry;
    adopted.push(entry);
  }

  if (adopted.length > 0) {
    writeLock(home, lock);
  }

  return {
    adopted,
    skipped,
  };
}

export function recordAuditMetadata(
  home,
  name,
  { auditFile, auditVerdict, expectedDigest = null } = {}
) {
  validateSkillName(name);

  if (typeof auditFile !== 'string' || /[\r\n\0]/.test(auditFile)) {
    throw new RsmError(
      'INVALID_AUDIT_METADATA',
      `Invalid auditFile path: ${JSON.stringify(auditFile)}`,
      2
    );
  }
  const trimmedAuditFile = auditFile.trim();
  if (!AUDIT_FILE_REL_RE.test(trimmedAuditFile) || trimmedAuditFile.includes('..')) {
    throw new RsmError(
      'INVALID_AUDIT_METADATA',
      `Invalid auditFile path: ${JSON.stringify(auditFile)} (expected .audits/<filename>.md)`,
      2
    );
  }

  if (typeof auditVerdict !== 'string' || !VALID_AUDIT_VERDICTS.has(auditVerdict)) {
    throw new RsmError(
      'INVALID_VERDICT',
      `Invalid auditVerdict: ${JSON.stringify(auditVerdict)} (expected PASS, WARN, or BLOCK)`,
      2
    );
  }

  if (expectedDigest !== null && expectedDigest !== undefined) {
    validateDigest(expectedDigest);
  }

  const lock = readLock(home);
  if (!Object.prototype.hasOwnProperty.call(lock.skills, name)) {
    return {
      updated: false,
      reason: 'untracked',
      name,
      lockEntry: null,
    };
  }

  const v = verifySkills(home, name).results[0];
  if (v.status === 'MISSING') {
    return {
      updated: false,
      reason: 'missing',
      name,
      lockEntry: canonicalizeLockEntry(lock.skills[name]),
    };
  }
  if (v.status !== 'OK') {
    return {
      updated: false,
      reason: 'drift',
      name,
      lockEntry: canonicalizeLockEntry(lock.skills[name]),
    };
  }

  if (
    expectedDigest !== null &&
    expectedDigest !== undefined &&
    expectedDigest !== lock.skills[name].commit
  ) {
    return {
      updated: false,
      reason: 'digest-mismatch',
      name,
      lockEntry: canonicalizeLockEntry(lock.skills[name]),
    };
  }

  lock.skills[name].auditFile = trimmedAuditFile;
  lock.skills[name].auditVerdict = auditVerdict;
  writeLock(home, lock);

  return {
    updated: true,
    reason: null,
    name,
    lockEntry: canonicalizeLockEntry(lock.skills[name]),
  };
}

export function approveSkill(home, name, { reason = null, clear = false } = {}) {
  validateSkillName(name);

  const lock = readLock(home);
  if (!Object.prototype.hasOwnProperty.call(lock.skills, name)) {
    throw new RsmError(
      'SKILL_NOT_FOUND',
      `Skill '${name}' is untracked (not found in skills-lock.json)`,
      1
    );
  }

  const v = verifySkills(home, name).results[0];
  if (v.status === 'MISSING') {
    throw new RsmError(
      'SKILL_MISSING',
      `Skill '${name}' is MISSING on disk and cannot be approved`,
      1
    );
  }
  if (v.status !== 'OK') {
    throw new RsmError(
      'SKILL_DRIFT',
      `Skill '${name}' has DRIFT on disk and cannot be approved`,
      1
    );
  }

  const entry = canonicalizeLockEntry(lock.skills[name]);
  const previousApprovedDigest = entry.approvedDigest ?? null;

  if (clear === true) {
    lock.skills[name] = canonicalizeLockEntry({
      ...entry,
      approvedDigest: null,
      approvedAt: null,
      approvedReason: null,
    });
    writeLock(home, lock);
    return {
      name,
      approved: false,
      digest: null,
      previousApprovedDigest,
      approvedAt: null,
      reason: null,
    };
  }

  const approvedAt = new Date().toISOString();
  const normalizedReason =
    typeof reason === 'string' && reason.trim().length > 0
      ? reason.trim().replace(/\r?\n/g, ' ')
      : null;

  lock.skills[name] = canonicalizeLockEntry({
    ...entry,
    approvedDigest: entry.commit,
    approvedAt,
    approvedReason: normalizedReason,
  });
  writeLock(home, lock);

  return {
    name,
    approved: true,
    digest: entry.commit,
    approvedAt,
    reason: normalizedReason,
  };
}
