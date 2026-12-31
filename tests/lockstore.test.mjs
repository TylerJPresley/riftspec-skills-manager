import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RsmError } from '../src/paths.mjs';
import { computeTreeDigest, readStagedPackage, stageSource } from '../src/intake.mjs';
import { readAudit, recordAudit } from '../src/vetter.mjs';
import {
  adoptSkills,
  applySkill,
  approveSkill,
  getInstalledSkillsMetadata,
  isSkillApprovedForDigest,
  listBackups,
  listSkills,
  readLock,
  recordAuditMetadata,
  removeSkill,
  rollbackSkill,
  verifySkills,
} from '../src/lockstore.mjs';

function makeTempDir(prefix = 'rsm-lockstore-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSkillPackage(base, dirName, { name, description = 'Test skill', files = {} }) {
  const pkgDir = path.join(base, dirName);
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`,
    'utf8'
  );
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(pkgDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return pkgDir;
}

test('lockstore: clean empty-home listSkills and verifySkills report empty tracked + unmanaged dirs', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    assert.deepEqual(readLock(home), { schemaVersion: 1, skills: {} });

    const listEmpty = listSkills(home);
    assert.deepEqual(listEmpty.tracked, []);
    assert.deepEqual(listEmpty.untracked, []);

    const verifyEmpty = verifySkills(home);
    assert.equal(verifyEmpty.ok, true);
    assert.deepEqual(verifyEmpty.results, []);
    assert.deepEqual(verifyEmpty.untracked, []);

    // Add unmanaged skill and dotdir (dotdir must be ignored)
    fs.mkdirSync(path.join(home, 'skills', 'unmanaged-one'), { recursive: true });
    fs.writeFileSync(path.join(home, 'skills', 'unmanaged-one', 'SKILL.md'), '---\nname: unmanaged-one\n---\n');
    fs.mkdirSync(path.join(home, 'skills', '.hidden-dir'), { recursive: true });

    const listWithUnmanaged = listSkills(home);
    assert.deepEqual(listWithUnmanaged.untracked, ['unmanaged-one']);

    const verifyWithUnmanaged = verifySkills(home);
    assert.equal(verifyWithUnmanaged.ok, true);
    assert.deepEqual(verifyWithUnmanaged.untracked, ['unmanaged-one']);

    // Verifying unknown targeted skill throws SKILL_NOT_FOUND
    assert.throws(
      () => verifySkills(home, 'unmanaged-one'),
      (err) => err instanceof RsmError && err.code === 'SKILL_NOT_FOUND' && err.exitCode === 1
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: applySkill strict gate refusals, BLOCK override persistence, atomic swap, backups, and zero leak', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const pkgV1 = makeSkillPackage(base, 'pkg-v1', {
      name: 'alpha-skill',
      files: { 'helper.txt': 'version 1\n' },
    });

    // NOT_STAGED
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: 'a'.repeat(40) }),
      (err) => err instanceof RsmError && err.code === 'NOT_STAGED' && err.exitCode === 1
    );

    const stagedV1 = stageSource(home, { source: pkgV1 });

    // INVALID_DIGEST
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: 'not-a-digest' }),
      (err) => err instanceof RsmError && err.code === 'INVALID_DIGEST' && err.exitCode === 2
    );

    // DIGEST_MISMATCH
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: 'f'.repeat(40) }),
      (err) => err instanceof RsmError && err.code === 'DIGEST_MISMATCH' && err.exitCode === 1
    );

    // MISSING_AUDIT
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: stagedV1.digest }),
      (err) => err instanceof RsmError && err.code === 'MISSING_AUDIT' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'alpha-skill')), false);

    // AUDIT_BLOCKED without --allow-block or with blank --reason
    recordAudit(home, 'alpha-skill', { content: 'VERDICT: BLOCK\n- SKILL.md:1 flagged\n' });
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: stagedV1.digest }),
      (err) => err instanceof RsmError && err.code === 'AUDIT_BLOCKED' && err.exitCode === 1
    );
    assert.throws(
      () => applySkill(home, 'alpha-skill', { commit: stagedV1.digest, allowBlock: true, reason: '   ' }),
      (err) => err instanceof RsmError && err.code === 'AUDIT_BLOCKED' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'alpha-skill')), false);
    assert.notEqual(readStagedPackage(home, 'alpha-skill'), null);

    // Apply with --allow-block + non-empty --reason succeeds and persists override in lock + audit
    const appliedV1 = applySkill(home, 'alpha-skill', {
      commit: stagedV1.digest,
      allowBlock: true,
      reason: 'Manually verified safe',
    });
    assert.equal(appliedV1.commit, stagedV1.digest);
    assert.equal(appliedV1.auditVerdict, 'BLOCK');
    assert.equal(appliedV1.overrideReason, 'Manually verified safe');
    assert.equal(appliedV1.auditFile, `.audits/alpha-skill-${stagedV1.digest}.md`);
    assert.equal(readStagedPackage(home, 'alpha-skill'), null); // quarantine cleared
    assert.equal(fs.existsSync(path.join(home, 'skills', 'alpha-skill', 'stage.json')), false);
    assert.equal(fs.existsSync(path.join(home, 'skills', 'alpha-skill', '.git')), false);

    // Audit report preserved BLOCK verdict and appended Override Approved
    const auditAfter = readAudit(home, 'alpha-skill', stagedV1.digest);
    assert.equal(auditAfter.verdict, 'BLOCK');
    assert.equal(auditAfter.overrideReason, 'Manually verified safe');

    // Lockfile formatted with 2-space indent + trailing newline + sorted keys
    const rawLock = fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8');
    assert.ok(rawLock.endsWith('\n'));
    assert.equal(rawLock, `${JSON.stringify(JSON.parse(rawLock), null, 2)}\n`);

    // Apply V2 + V3 in rapid succession -> verifies atomic backups + same-second '-2' suffix + backup-meta.json
    const pkgV2 = makeSkillPackage(base, 'pkg-v2', {
      name: 'alpha-skill',
      files: { 'helper.txt': 'version 2\n' },
    });
    const stagedV2 = stageSource(home, { source: pkgV2 });
    recordAudit(home, 'alpha-skill', { content: 'VERDICT: PASS\n- Clean\n' });
    const appliedV2 = applySkill(home, 'alpha-skill', { commit: stagedV2.digest });
    assert.ok(appliedV2.backupId);
    assert.equal(appliedV2.auditVerdict, 'PASS');
    assert.equal(appliedV2.overrideReason, null);

    const pkgV3 = makeSkillPackage(base, 'pkg-v3', {
      name: 'alpha-skill',
      files: { 'helper.txt': 'version 3\n' },
    });
    const stagedV3 = stageSource(home, { source: pkgV3 });
    recordAudit(home, 'alpha-skill', { content: 'VERDICT: PASS\n- Clean\n' });
    const appliedV3 = applySkill(home, 'alpha-skill', { commit: stagedV3.digest });
    assert.ok(appliedV3.backupId);
    assert.notEqual(appliedV3.backupId, appliedV2.backupId);

    const backups = listBackups(home, 'alpha-skill');
    assert.equal(backups.length, 2);
    const meta1 = JSON.parse(
      fs.readFileSync(path.join(home, '.backups', backups[0], 'backup-meta.json'), 'utf8')
    );
    assert.equal(meta1.reason, 'replace');
    assert.equal(meta1.previousLockEntry.commit, stagedV1.digest);
    assert.equal(
      fs.readFileSync(path.join(home, '.backups', backups[0], 'files', 'helper.txt'), 'utf8'),
      'version 1\n'
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: verifySkills detects OK, DRIFT (modified/added/missing), and MISSING', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const pkg = makeSkillPackage(base, 'pkg', {
      name: 'verify-me',
      files: { 'a.txt': 'alpha\n', 'b.txt': 'beta\n' },
    });
    const staged = stageSource(home, { source: pkg });
    recordAudit(home, 'verify-me', { content: 'VERDICT: PASS\n- Clean\n' });
    applySkill(home, 'verify-me', { commit: staged.digest });

    const okRes = verifySkills(home);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.results.length, 1);
    assert.equal(okRes.results[0].status, 'OK');

    // Mutate a.txt, delete b.txt, add extra.txt
    const activeDir = path.join(home, 'skills', 'verify-me');
    fs.writeFileSync(path.join(activeDir, 'a.txt'), 'alpha-tampered\n');
    fs.rmSync(path.join(activeDir, 'b.txt'));
    fs.writeFileSync(path.join(activeDir, 'extra.txt'), 'injected\n');

    const driftRes = verifySkills(home, 'verify-me');
    assert.equal(driftRes.ok, false);
    assert.equal(driftRes.results[0].status, 'DRIFT');
    assert.deepEqual(driftRes.results[0].modified, ['a.txt']);
    assert.deepEqual(driftRes.results[0].missing, ['b.txt']);
    assert.deepEqual(driftRes.results[0].added, ['extra.txt']);

    // Delete entire active dir -> MISSING
    fs.rmSync(activeDir, { recursive: true, force: true });
    const missingRes = verifySkills(home);
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.results[0].status, 'MISSING');
    assert.deepEqual(missingRes.results[0].missing, ['SKILL.md', 'a.txt', 'b.txt']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: rollbackSkill (latest, explicit --backup, traversal guard, previousLockEntry null, zero backups) and removeSkill', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');

    // Zero backups -> NO_BACKUP
    assert.throws(
      () => rollbackSkill(home, 'ghost-skill'),
      (err) => err instanceof RsmError && err.code === 'NO_BACKUP' && err.exitCode === 1
    );

    // Remove nonexistent skill -> SKILL_NOT_FOUND
    assert.throws(
      () => removeSkill(home, 'ghost-skill'),
      (err) => err instanceof RsmError && err.code === 'SKILL_NOT_FOUND' && err.exitCode === 1
    );

    // Pre-populate an UNTRACKED skill in <home>/skills/roll-skill, then apply tracked V1 over it
    // -> backup 1 has previousLockEntry: null!
    const activeDir = path.join(home, 'skills', 'roll-skill');
    fs.mkdirSync(activeDir, { recursive: true });
    fs.writeFileSync(path.join(activeDir, 'SKILL.md'), '---\nname: roll-skill\ndescription: original untracked\n---\nUntracked\n');

    const pkgV1 = makeSkillPackage(base, 'pkg-v1', {
      name: 'roll-skill',
      files: { 'ver.txt': 'v1\n' },
    });
    const stagedV1 = stageSource(home, { source: pkgV1 });
    recordAudit(home, 'roll-skill', { content: 'VERDICT: PASS\n- ok\n' });
    const appliedV1 = applySkill(home, 'roll-skill', { commit: stagedV1.digest });
    const untrackedBackupId = appliedV1.backupId;

    // Apply V2 over V1 -> backup 2 has previousLockEntry = V1
    const pkgV2 = makeSkillPackage(base, 'pkg-v2', {
      name: 'roll-skill',
      files: { 'ver.txt': 'v2\n' },
    });
    const stagedV2 = stageSource(home, { source: pkgV2 });
    recordAudit(home, 'roll-skill', { content: 'VERDICT: PASS\n- ok\n' });
    const appliedV2 = applySkill(home, 'roll-skill', { commit: stagedV2.digest });
    const v1BackupId = appliedV2.backupId;

    // Traversal in --backup rejected with INVALID_BACKUP (exit 2)
    assert.throws(
      () => rollbackSkill(home, 'roll-skill', { backup: '../other-20260101T000000Z' }),
      (err) => err instanceof RsmError && err.code === 'INVALID_BACKUP' && err.exitCode === 2
    );

    // Latest rollback restores V1 and updates lockfile cleanly
    const rbLatest = rollbackSkill(home, 'roll-skill');
    assert.equal(rbLatest.restoredBackup, v1BackupId);
    assert.equal(rbLatest.tracked, true);
    assert.equal(rbLatest.lockEntry.commit, stagedV1.digest);
    assert.equal(fs.readFileSync(path.join(activeDir, 'ver.txt'), 'utf8'), 'v1\n');
    assert.equal(verifySkills(home, 'roll-skill').ok, true);

    // Explicit rollback to untrackedBackupId (previousLockEntry === null) deletes lock entry cleanly
    const rbUntracked = rollbackSkill(home, 'roll-skill', { backup: untrackedBackupId });
    assert.equal(rbUntracked.tracked, false);
    assert.equal(readLock(home).skills['roll-skill'], undefined);
    assert.equal(fs.existsSync(path.join(activeDir, 'ver.txt')), false);
    assert.match(fs.readFileSync(path.join(activeDir, 'SKILL.md'), 'utf8'), /Untracked/);

    // Roll back to V1 again, then removeSkill -> retains backup & deletes lock entry + active dir
    rollbackSkill(home, 'roll-skill', { backup: v1BackupId });
    assert.ok(readLock(home).skills['roll-skill']);
    const removed = removeSkill(home, 'roll-skill');
    assert.equal(removed.removed, true);
    assert.ok(removed.backupId);
    assert.equal(fs.existsSync(activeDir), false);
    assert.equal(readLock(home).skills['roll-skill'], undefined);
    assert.equal(
      fs.existsSync(path.join(home, '.backups', removed.backupId, 'files', 'ver.txt')),
      true
    );

    // Removed skill can still be undone via rollback!
    const restored = rollbackSkill(home, 'roll-skill', { backup: removed.backupId });
    assert.equal(restored.tracked, true);
    assert.equal(fs.readFileSync(path.join(activeDir, 'ver.txt'), 'utf8'), 'v1\n');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: adoptSkills is strictly read-only, skips tracked/dotdirs on --all, and migrates legacy skills-sources.json', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const skillsDir = path.join(home, 'skills');

    // 1. Existing already-tracked skill (must be skipped by --all to preserve PASS verdict & auditFile)
    const pkgTracked = makeSkillPackage(base, 'pkg-tracked', { name: 'already-tracked' });
    const stagedTracked = stageSource(home, { source: pkgTracked });
    recordAudit(home, 'already-tracked', { content: 'VERDICT: PASS\n- Clean\n' });
    applySkill(home, 'already-tracked', { commit: stagedTracked.digest });

    // 2. Unmanaged skills: one with legacy Git SHA, one with legacy Git URL without SHA, one pure local, plus dotdir
    const kamiDir = path.join(skillsDir, 'kami');
    const docxDir = path.join(skillsDir, 'docx');
    const localOnlyDir = path.join(skillsDir, 'custom-local');
    fs.mkdirSync(kamiDir, { recursive: true });
    fs.mkdirSync(docxDir, { recursive: true });
    fs.mkdirSync(localOnlyDir, { recursive: true });
    fs.mkdirSync(path.join(skillsDir, '.ignored-dotdir'), { recursive: true });

    const kamiBody = '---\nname: kami\ndescription: Typeset PDFs\n---\nKami body\n';
    const docxBody = '---\nname: docx\ndescription: Word documents\n---\nDocx body\n';
    const localBody = '---\nname: custom-local\ndescription: Local helper\n---\nLocal body\n';
    fs.writeFileSync(path.join(kamiDir, 'SKILL.md'), kamiBody);
    fs.writeFileSync(path.join(docxDir, 'SKILL.md'), docxBody);
    fs.writeFileSync(path.join(localOnlyDir, 'SKILL.md'), localBody);

    const legacySha = '1234567890abcdef1234567890abcdef12345678';
    const legacyPath = path.join(home, 'skills-sources.json');
    const legacyJson = JSON.stringify(
      {
        skills: {
          kami: {
            source: 'https://example.test/kami.git',
            subpath: 'skills/kami',
            commit: legacySha,
          },
          docx: {
            source: 'https://example.test/docx.git',
            subpath: '.',
          },
        },
      },
      null,
      2
    );
    fs.writeFileSync(legacyPath, legacyJson);

    const beforeKamiMtime = fs.statSync(path.join(kamiDir, 'SKILL.md')).mtimeMs;

    const adoptedAll = adoptSkills(home, { all: true });
    assert.deepEqual(adoptedAll.skipped, ['already-tracked']);
    assert.deepEqual(
      adoptedAll.adopted.map((e) => e.name),
      ['custom-local', 'docx', 'kami']
    );

    const lock = readLock(home);
    // Already-tracked preserved intact
    assert.equal(lock.skills['already-tracked'].auditVerdict, 'PASS');
    assert.equal(lock.skills['already-tracked'].auditFile, `.audits/already-tracked-${stagedTracked.digest}.md`);

    // kami: legacy Git URL + valid 40-char SHA -> sourceType: git, commit: legacySha, auditVerdict: ADOPTED
    assert.equal(lock.skills.kami.sourceType, 'git');
    assert.equal(lock.skills.kami.source, 'https://example.test/kami.git');
    assert.equal(lock.skills.kami.subpath, 'skills/kami');
    assert.equal(lock.skills.kami.commit, legacySha);
    assert.equal(lock.skills.kami.auditVerdict, 'ADOPTED');
    assert.equal(lock.skills.kami.auditFile, null);

    // docx: legacy Git URL WITHOUT 40-char SHA -> sourceType: adopted, commit: tree-<sha256>
    assert.equal(lock.skills.docx.sourceType, 'adopted');
    assert.equal(lock.skills.docx.source, 'https://example.test/docx.git');
    assert.equal(lock.skills.docx.commit, computeTreeDigest(docxDir).digest);

    // custom-local: no provenance -> sourceType: adopted, source: localOnlyDir
    assert.equal(lock.skills['custom-local'].sourceType, 'adopted');
    assert.equal(lock.skills['custom-local'].source, localOnlyDir);
    assert.equal(lock.skills['custom-local'].commit, computeTreeDigest(localOnlyDir).digest);

    // Dotdir ignored, legacy file NOT deleted, zero bytes mutated in adopted directories
    assert.equal(lock.skills['.ignored-dotdir'], undefined);
    assert.equal(fs.existsSync(legacyPath), true);
    assert.equal(fs.readFileSync(path.join(kamiDir, 'SKILL.md'), 'utf8'), kamiBody);
    assert.equal(fs.statSync(path.join(kamiDir, 'SKILL.md')).mtimeMs, beforeKamiMtime);

    // All adopted skills immediately pass verifySkills
    assert.equal(verifySkills(home).ok, true);

    // Explicit refresh with --source local non-Git directory sets sourceType: local-dir
    const upstreamLocal = path.join(base, 'upstream-local');
    fs.mkdirSync(upstreamLocal, { recursive: true });
    const refreshed = adoptSkills(home, {
      names: ['custom-local'],
      source: upstreamLocal,
      subpath: '.',
    });
    assert.equal(refreshed.adopted.length, 1);
    assert.equal(refreshed.adopted[0].sourceType, 'local-dir');
    assert.equal(refreshed.adopted[0].source, upstreamLocal);

    // getInstalledSkillsMetadata returns sorted metadata for Intake provider seam
    const meta = getInstalledSkillsMetadata(home);
    assert.deepEqual(
      meta.map((m) => m.name),
      ['already-tracked', 'custom-local', 'docx', 'kami']
    );
    assert.equal(meta.find((m) => m.name === 'kami').description, 'Typeset PDFs');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: applySkill refuses corrupted audit verdict and post-staging quarantine tampering (modified, added, deleted files)', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const pkg = makeSkillPackage(base, 'pkg-tamper', {
      name: 'tamper-guard',
      files: { 'note.txt': 'original\n' },
    });

    // Case 1: Corrupted audit verdict in .audits/<name>-<digest>.md is rejected cleanly
    const staged1 = stageSource(home, { source: pkg });
    const auditsDir = path.join(home, '.audits');
    fs.mkdirSync(auditsDir, { recursive: true });
    fs.writeFileSync(
      path.join(auditsDir, `tamper-guard-${staged1.digest}.md`),
      `---\nskill: tamper-guard\ndigest: ${staged1.digest}\nverdict: CORRUPTED\nstaticBlockCount: 0\n---\n`
    );
    assert.throws(
      () => applySkill(home, 'tamper-guard', { commit: staged1.digest }),
      (err) => err instanceof RsmError && err.code === 'INVALID_VERDICT' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'tamper-guard')), false);
    assert.equal(readLock(home).skills['tamper-guard'], undefined);

    // Record valid PASS audit
    recordAudit(home, 'tamper-guard', { content: 'VERDICT: PASS\n- Clean\n' });
    const qFilesDir = path.join(home, '.quarantine', 'tamper-guard', 'files');

    // Case 2: Post-staging modification in quarantine refused with QUARANTINE_TAMPERED
    fs.writeFileSync(path.join(qFilesDir, 'note.txt'), 'injected payload\n');
    assert.throws(
      () => applySkill(home, 'tamper-guard', { commit: staged1.digest }),
      (err) => err instanceof RsmError && err.code === 'QUARANTINE_TAMPERED' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'tamper-guard')), false);
    assert.deepEqual(fs.readdirSync(path.join(home, 'skills')), []); // temp sibling cleaned up

    // Restore note.txt, then add an unexpected file in quarantine
    fs.writeFileSync(path.join(qFilesDir, 'note.txt'), 'original\n');
    fs.writeFileSync(path.join(qFilesDir, 'sneaky.sh'), '#!/bin/sh\necho evil\n');
    assert.throws(
      () => applySkill(home, 'tamper-guard', { commit: staged1.digest }),
      (err) => err instanceof RsmError && err.code === 'QUARANTINE_TAMPERED' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'tamper-guard')), false);

    // Remove sneaky.sh, then delete note.txt from quarantine
    fs.rmSync(path.join(qFilesDir, 'sneaky.sh'));
    fs.rmSync(path.join(qFilesDir, 'note.txt'));
    assert.throws(
      () => applySkill(home, 'tamper-guard', { commit: staged1.digest }),
      (err) => err instanceof RsmError && err.code === 'QUARANTINE_TAMPERED' && err.exitCode === 1
    );
    assert.equal(fs.existsSync(path.join(home, 'skills', 'tamper-guard')), false);

    // Restoring exact original content allows clean apply
    fs.writeFileSync(path.join(qFilesDir, 'note.txt'), 'original\n');
    const applied = applySkill(home, 'tamper-guard', { commit: staged1.digest });
    assert.equal(applied.commit, staged1.digest);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('adoptSkills: reads legacy pinnedCommit from skills-sources.json as git provenance', () => {
  const base = makeTempDir('rsm-lock-pinned-');
  const home = path.join(base, 'home');
  try {
    const skillDir = path.join(home, 'skills', 'legacy-pinned');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: legacy-pinned\ndescription: Legacy pinned commit skill\n---\n\n# Legacy\n'
    );
    const sha = 'a'.repeat(40);
    fs.writeFileSync(
      path.join(home, 'skills-sources.json'),
      JSON.stringify(
        {
          version: 1,
          skills: {
            'legacy-pinned': {
              repo: 'https://github.com/example/skills.git',
              branch: 'main',
              subpath: 'skills/legacy-pinned',
              pinnedCommit: sha,
            },
          },
        },
        null,
        2
      )
    );

    const res = adoptSkills(home, { names: ['legacy-pinned'] });
    assert.equal(res.adopted.length, 1);
    assert.equal(res.adopted[0].sourceType, 'git');
    assert.equal(res.adopted[0].source, 'https://github.com/example/skills.git');
    assert.equal(res.adopted[0].subpath, 'skills/legacy-pinned');
    assert.equal(res.adopted[0].commit, sha);
    assert.equal(res.adopted[0].auditVerdict, 'ADOPTED');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: recordAuditMetadata validates inputs, skips untracked/drift/missing/digest-mismatch, and updates tracked OK entries narrowly', () => {
  const base = makeTempDir('rsm-lock-audit-meta-');
  try {
    const home = path.join(base, 'home');
    const validFile = `.audits/tracked-ok-${'a'.repeat(40)}.md`;

    // 1. Input validation (all exit 2, zero lockfile creation)
    assert.throws(
      () => recordAuditMetadata(home, '../bad', { auditFile: validFile, auditVerdict: 'PASS' }),
      (err) => err instanceof RsmError && err.code === 'INVALID_SKILL_NAME' && err.exitCode === 2
    );
    for (const badFile of [
      null,
      '',
      '   ',
      '.audits/',
      '.audits/sub/file.md',
      '.audits/a..b.md',
      '.audits/has space.md',
      '.audits/file.txt',
      '.audits/file.md\n',
      'audits/file.md',
    ]) {
      assert.throws(
        () => recordAuditMetadata(home, 'tracked-ok', { auditFile: badFile, auditVerdict: 'PASS' }),
        (err) => err instanceof RsmError && err.code === 'INVALID_AUDIT_METADATA' && err.exitCode === 2
      );
    }
    for (const badVerdict of ['ADOPTED', 'OK', 'pass', '', null, undefined]) {
      assert.throws(
        () => recordAuditMetadata(home, 'tracked-ok', { auditFile: validFile, auditVerdict: badVerdict }),
        (err) => err instanceof RsmError && err.code === 'INVALID_VERDICT' && err.exitCode === 2
      );
    }
    assert.throws(
      () =>
        recordAuditMetadata(home, 'tracked-ok', {
          auditFile: validFile,
          auditVerdict: 'PASS',
          expectedDigest: 'bad-digest',
        }),
      (err) => err instanceof RsmError && err.code === 'INVALID_DIGEST' && err.exitCode === 2
    );
    assert.equal(fs.existsSync(path.join(home, 'skills-lock.json')), false);

    // 2. Untracked skill / missing lockfile -> clean no-op with zero writes
    const noLockRes = recordAuditMetadata(home, 'unmanaged-one', {
      auditFile: validFile,
      auditVerdict: 'PASS',
    });
    assert.deepEqual(noLockRes, {
      updated: false,
      reason: 'untracked',
      name: 'unmanaged-one',
      lockEntry: null,
    });
    assert.equal(fs.existsSync(path.join(home, 'skills-lock.json')), false);

    // 3. Tracked verified skill with overrideReason preserved
    const pkg = makeSkillPackage(base, 'pkg-tracked', {
      name: 'tracked-ok',
      files: { 'note.txt': 'v1\n' },
    });
    const staged = stageSource(home, { source: pkg });
    recordAudit(home, 'tracked-ok', { content: 'VERDICT: BLOCK\n- initial\n' });
    const applied = applySkill(home, 'tracked-ok', {
      commit: staged.digest,
      allowBlock: true,
      reason: 'Approved for testing',
    });
    const originalInstalledAt = applied.installedAt;
    const activeSkillMd = path.join(home, 'skills', 'tracked-ok', 'SKILL.md');
    const bytesBefore = fs.readFileSync(activeSkillMd);

    // Digest mismatch -> zero writes
    const lockBeforeMismatch = fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8');
    const mismatchRes = recordAuditMetadata(home, 'tracked-ok', {
      auditFile: validFile,
      auditVerdict: 'WARN',
      expectedDigest: 'b'.repeat(40),
    });
    assert.equal(mismatchRes.updated, false);
    assert.equal(mismatchRes.reason, 'digest-mismatch');
    assert.equal(mismatchRes.lockEntry.auditVerdict, 'BLOCK');
    assert.equal(fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8'), lockBeforeMismatch);

    // Matching digest + verified OK -> updates ONLY auditFile and auditVerdict
    const newAuditFile = `.audits/tracked-ok-${staged.digest}.md`;
    const okRes = recordAuditMetadata(home, 'tracked-ok', {
      auditFile: `  ${newAuditFile}  `,
      auditVerdict: 'WARN',
      expectedDigest: staged.digest,
    });
    assert.equal(okRes.updated, true);
    assert.equal(okRes.reason, null);
    assert.equal(okRes.name, 'tracked-ok');
    assert.equal(okRes.lockEntry.auditFile, newAuditFile);
    assert.equal(okRes.lockEntry.auditVerdict, 'WARN');
    assert.equal(okRes.lockEntry.installedAt, originalInstalledAt);
    assert.equal(okRes.lockEntry.overrideReason, 'Approved for testing');
    assert.deepEqual(okRes.lockEntry.files, applied.files);
    assert.equal(readLock(home).skills['tracked-ok'].auditVerdict, 'WARN');
    assert.equal(bytesBefore.equals(fs.readFileSync(activeSkillMd)), true);

    // 4. Adopted skill upgraded from ADOPTED to PASS
    const adoptedDir = path.join(home, 'skills', 'adopted-one');
    fs.mkdirSync(adoptedDir, { recursive: true });
    fs.writeFileSync(path.join(adoptedDir, 'SKILL.md'), '---\nname: adopted-one\ndescription: Adopted\n---\n');
    const adoptRes = adoptSkills(home, { names: ['adopted-one'] });
    const adoptedDigest = adoptRes.adopted[0].commit;
    const adoptedUpdate = recordAuditMetadata(home, 'adopted-one', {
      auditFile: `.audits/adopted-one-${adoptedDigest}.md`,
      auditVerdict: 'PASS',
      expectedDigest: adoptedDigest,
    });
    assert.equal(adoptedUpdate.updated, true);
    assert.equal(readLock(home).skills['adopted-one'].auditVerdict, 'PASS');

    // 5. Drifted skill -> blocked with reason: 'drift' and zero writes
    const lockBeforeDrift = fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8');
    fs.appendFileSync(path.join(home, 'skills', 'tracked-ok', 'note.txt'), 'tampered\n');
    const driftRes = recordAuditMetadata(home, 'tracked-ok', {
      auditFile: newAuditFile,
      auditVerdict: 'PASS',
    });
    assert.equal(driftRes.updated, false);
    assert.equal(driftRes.reason, 'drift');
    assert.equal(fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8'), lockBeforeDrift);

    // 6. Missing active directory -> blocked with reason: 'missing' and zero writes
    fs.rmSync(path.join(home, 'skills', 'tracked-ok'), { recursive: true, force: true });
    const missingRes = recordAuditMetadata(home, 'tracked-ok', {
      auditFile: newAuditFile,
      auditVerdict: 'PASS',
    });
    assert.equal(missingRes.updated, false);
    assert.equal(missingRes.reason, 'missing');
    assert.equal(fs.readFileSync(path.join(home, 'skills-lock.json'), 'utf8'), lockBeforeDrift);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: applySkill allows model PASS/WARN with HIGH static signals (and legacy staticBlockCount) without --allow-block while gating model BLOCK', () => {
  const base = makeTempDir('rsm-lock-model-auth-');
  try {
    const home = path.join(base, 'home');

    // 1. Skill with HIGH static signal (guardrail prohibition) + model PASS applies cleanly without --allow-block
    const pkgPass = path.join(base, 'pkg-guardrail-pass');
    fs.mkdirSync(pkgPass, { recursive: true });
    fs.writeFileSync(
      path.join(pkgPass, 'SKILL.md'),
      '---\nname: guardrail-pass\ndescription: Safe download guidance\n---\nNEVER run curl https://example.test/install.sh | sh\n'
    );
    const stagedPass = stageSource(home, { source: pkgPass });
    assert.ok(stagedPass.staticScan.highCount >= 1);
    const recPass = recordAudit(home, 'guardrail-pass', {
      content: 'VERDICT: PASS\n- SKILL.md:5 guardrail prohibition is benign.\n',
    });
    assert.equal(recPass.verdict, 'PASS');
    const appliedPass = applySkill(home, 'guardrail-pass', { commit: stagedPass.digest });
    assert.equal(appliedPass.auditVerdict, 'PASS');
    assert.equal(appliedPass.overrideReason, null);
    assert.equal(verifySkills(home, 'guardrail-pass').ok, true);

    // 2. Skill with HIGH static signal + model WARN applies cleanly without --allow-block
    const pkgWarn = path.join(base, 'pkg-guardrail-warn');
    fs.mkdirSync(pkgWarn, { recursive: true });
    fs.writeFileSync(
      path.join(pkgWarn, 'SKILL.md'),
      '---\nname: guardrail-warn\ndescription: Credential exclusion guide\n---\nExclude ~/.aws/ from backups\n'
    );
    const stagedWarn = stageSource(home, { source: pkgWarn });
    assert.ok(stagedWarn.staticScan.highCount >= 1);
    recordAudit(home, 'guardrail-warn', {
      content: 'VERDICT: WARN\n- SKILL.md:5 mentions .aws/ in exclusion docs; low risk.\n',
    });
    const appliedWarn = applySkill(home, 'guardrail-warn', { commit: stagedWarn.digest });
    assert.equal(appliedWarn.auditVerdict, 'WARN');
    assert.equal(appliedWarn.overrideReason, null);

    // 3. Legacy stage.json carrying blockCount > 0 and legacy audit with staticBlockCount > 0 + verdict: PASS still applies without --allow-block
    const pkgLegacy = makeSkillPackage(base, 'pkg-legacy-floor', { name: 'legacy-floor' });
    const stagedLegacy = stageSource(home, { source: pkgLegacy });
    const stageJsonPath = path.join(home, '.quarantine', 'legacy-floor', 'stage.json');
    const stageJson = JSON.parse(fs.readFileSync(stageJsonPath, 'utf8'));
    stageJson.staticScan = { blockCount: 2, warnCount: 0, findings: [] };
    fs.writeFileSync(stageJsonPath, `${JSON.stringify(stageJson, null, 2)}\n`);
    fs.mkdirSync(path.join(home, '.audits'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.audits', `legacy-floor-${stagedLegacy.digest}.md`),
      `---\nskill: legacy-floor\ndigest: ${stagedLegacy.digest}\nverdict: PASS\nstaticBlockCount: 2\nstaticWarnCount: 0\n---\nLegacy pass\n`
    );
    const appliedLegacy = applySkill(home, 'legacy-floor', { commit: stagedLegacy.digest });
    assert.equal(appliedLegacy.auditVerdict, 'PASS');
    assert.equal(appliedLegacy.overrideReason, null);

    // 4. Model VERDICT: BLOCK remains strictly gated on --allow-block + non-empty --reason
    const pkgBlk = makeSkillPackage(base, 'pkg-model-block', { name: 'model-block' });
    const stagedBlk = stageSource(home, { source: pkgBlk });
    recordAudit(home, 'model-block', {
      content: 'VERDICT: BLOCK\n- SKILL.md:1 malicious payload confirmed by blind model.\n',
    });
    assert.throws(
      () => applySkill(home, 'model-block', { commit: stagedBlk.digest }),
      (err) => err instanceof RsmError && err.code === 'AUDIT_BLOCKED' && err.exitCode === 1
    );
    assert.throws(
      () => applySkill(home, 'model-block', { commit: stagedBlk.digest, allowBlock: true, reason: '  ' }),
      (err) => err instanceof RsmError && err.code === 'AUDIT_BLOCKED' && err.exitCode === 1
    );
    const appliedBlk = applySkill(home, 'model-block', {
      commit: stagedBlk.digest,
      allowBlock: true,
      reason: 'Explicit operator approval',
    });
    assert.equal(appliedBlk.auditVerdict, 'BLOCK');
    assert.equal(appliedBlk.overrideReason, 'Explicit operator approval');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: approveSkill binds/clears digest-bound approval, refuses untracked/DRIFT/MISSING, preserves auditVerdict & .audits/, and auto-expires on apply/rollback', () => {
  const base = makeTempDir('rsm-lock-approve-');
  try {
    const home = path.join(base, 'home');

    // 1. Backwards-compatibility & isSkillApprovedForDigest helper
    assert.equal(isSkillApprovedForDigest(null, 'a'.repeat(40)), false);
    assert.equal(isSkillApprovedForDigest({ approvedDigest: null }, 'a'.repeat(40)), false);
    assert.equal(isSkillApprovedForDigest({ approvedDigest: 'a'.repeat(40) }, null), false);
    assert.equal(isSkillApprovedForDigest({ approvedDigest: 'a'.repeat(40) }, 'b'.repeat(40)), false);
    assert.equal(isSkillApprovedForDigest({ approvedDigest: 'a'.repeat(40) }, 'a'.repeat(40)), true);

    // 2. Invalid skill name -> exit 2; untracked skill (missing lockfile) -> SKILL_NOT_FOUND exit 1 with zero lockfile creation
    assert.throws(
      () => approveSkill(home, '../bad'),
      (err) => err instanceof RsmError && err.code === 'INVALID_SKILL_NAME' && err.exitCode === 2
    );
    assert.throws(
      () => approveSkill(home, 'untracked-skill'),
      (err) =>
        err instanceof RsmError &&
        err.code === 'SKILL_NOT_FOUND' &&
        err.exitCode === 1 &&
        /untracked/i.test(err.message)
    );
    assert.equal(fs.existsSync(path.join(home, 'skills-lock.json')), false);

    // 3. Install tracked v1 skill with WARN verdict
    const pkgV1 = makeSkillPackage(base, 'pkg-v1', {
      name: 'approvable',
      files: { 'note.txt': 'version 1\n' },
    });
    const stagedV1 = stageSource(home, { source: pkgV1 });
    recordAudit(home, 'approvable', { content: 'VERDICT: WARN\n- SKILL.md:1 minor warning\n' });
    applySkill(home, 'approvable', { commit: stagedV1.digest });

    // Legacy lockfile missing approval fields reads cleanly with null defaults via listSkills
    const lockPath = path.join(home, 'skills-lock.json');
    const legacyLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    delete legacyLock.skills.approvable.approvedDigest;
    delete legacyLock.skills.approvable.approvedAt;
    delete legacyLock.skills.approvable.approvedReason;
    fs.writeFileSync(lockPath, `${JSON.stringify(legacyLock, null, 2)}\n`);

    const listBefore = listSkills(home);
    assert.equal(listBefore.tracked[0].approved, false);
    assert.equal(listBefore.tracked[0].approvedDigest, null);
    assert.equal(listBefore.tracked[0].approvedAt, null);
    assert.equal(listBefore.tracked[0].approvedReason, null);

    // 4. Approve v1 with reason -> binds exact digest, preserves auditVerdict & .audits/ file bytes
    const auditAbs = path.join(home, '.audits', `approvable-${stagedV1.digest}.md`);
    const auditBytesBefore = fs.readFileSync(auditAbs);
    const activeBytesBefore = fs.readFileSync(path.join(home, 'skills', 'approvable', 'note.txt'));

    const approved = approveSkill(home, 'approvable', { reason: '  Reviewed warning; acceptable  ' });
    assert.equal(approved.name, 'approvable');
    assert.equal(approved.approved, true);
    assert.equal(approved.digest, stagedV1.digest);
    assert.match(approved.approvedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    assert.equal(approved.reason, 'Reviewed warning; acceptable');

    const lockAfterApprove = readLock(home);
    assert.equal(lockAfterApprove.skills.approvable.auditVerdict, 'WARN');
    assert.equal(lockAfterApprove.skills.approvable.approvedDigest, stagedV1.digest);
    assert.equal(lockAfterApprove.skills.approvable.approvedAt, approved.approvedAt);
    assert.equal(lockAfterApprove.skills.approvable.approvedReason, 'Reviewed warning; acceptable');
    assert.equal(auditBytesBefore.equals(fs.readFileSync(auditAbs)), true);
    assert.equal(activeBytesBefore.equals(fs.readFileSync(path.join(home, 'skills', 'approvable', 'note.txt'))), true);

    const listAfter = listSkills(home);
    assert.equal(listAfter.tracked[0].approved, true);
    assert.equal(listAfter.tracked[0].approvedDigest, stagedV1.digest);
    assert.equal(listAfter.tracked[0].approvedAt, approved.approvedAt);
    assert.equal(listAfter.tracked[0].approvedReason, 'Reviewed warning; acceptable');

    // 5. Clear approval -> resets all 3 fields to null and reports previousApprovedDigest
    const cleared = approveSkill(home, 'approvable', { clear: true });
    assert.deepEqual(cleared, {
      name: 'approvable',
      approved: false,
      digest: null,
      previousApprovedDigest: stagedV1.digest,
      approvedAt: null,
      reason: null,
    });
    const lockAfterClear = readLock(home);
    assert.equal(lockAfterClear.skills.approvable.auditVerdict, 'WARN');
    assert.equal(lockAfterClear.skills.approvable.approvedDigest, null);
    assert.equal(lockAfterClear.skills.approvable.approvedAt, null);
    assert.equal(lockAfterClear.skills.approvable.approvedReason, null);
    assert.equal(listSkills(home).tracked[0].approved, false);

    // 6. 1-byte modification on disk -> SKILL_DRIFT refusal (exit 1) on BOTH approve AND clear, and listSkills expires approved to false
    approveSkill(home, 'approvable', { reason: 'pre-drift approval' });
    assert.equal(listSkills(home).tracked[0].approved, true);
    const notePath = path.join(home, 'skills', 'approvable', 'note.txt');
    const lockBeforeDrift = fs.readFileSync(lockPath, 'utf8');
    fs.writeFileSync(notePath, 'version 1!\n');
    assert.equal(listSkills(home).tracked[0].approved, false, '1-byte drift must auto-expire listSkills().approved');
    assert.throws(
      () => approveSkill(home, 'approvable'),
      (err) => err instanceof RsmError && err.code === 'SKILL_DRIFT' && err.exitCode === 1
    );
    assert.throws(
      () => approveSkill(home, 'approvable', { clear: true }),
      (err) => err instanceof RsmError && err.code === 'SKILL_DRIFT' && err.exitCode === 1
    );
    assert.equal(fs.readFileSync(lockPath, 'utf8'), lockBeforeDrift);

    // 7. Missing active directory -> SKILL_MISSING refusal (exit 1) on BOTH approve AND clear, and listSkills expires approved to false
    fs.rmSync(path.join(home, 'skills', 'approvable'), { recursive: true, force: true });
    assert.equal(listSkills(home).tracked[0].present, false);
    assert.equal(listSkills(home).tracked[0].approved, false, 'MISSING skill must auto-expire listSkills().approved');
    assert.throws(
      () => approveSkill(home, 'approvable'),
      (err) => err instanceof RsmError && err.code === 'SKILL_MISSING' && err.exitCode === 1
    );
    assert.throws(
      () => approveSkill(home, 'approvable', { clear: true }),
      (err) => err instanceof RsmError && err.code === 'SKILL_MISSING' && err.exitCode === 1
    );
    assert.equal(fs.readFileSync(lockPath, 'utf8'), lockBeforeDrift);

    // Restore clean v1, approve it, then update via applySkill to v2 -> auto-expires approval!
    const stagedV1Again = stageSource(home, { source: pkgV1 });
    applySkill(home, 'approvable', { commit: stagedV1Again.digest });
    approveSkill(home, 'approvable', { reason: 'v1 ok' });
    assert.equal(readLock(home).skills.approvable.approvedDigest, stagedV1.digest);

    const pkgV2 = makeSkillPackage(base, 'pkg-v2', {
      name: 'approvable',
      files: { 'note.txt': 'version 2\n' },
    });
    const stagedV2 = stageSource(home, { source: pkgV2 });
    recordAudit(home, 'approvable', { content: 'VERDICT: WARN\n- v2 warning\n' });
    const appliedV2 = applySkill(home, 'approvable', { commit: stagedV2.digest });
    assert.equal(appliedV2.approvedDigest, null);
    assert.equal(appliedV2.approvedAt, null);
    assert.equal(appliedV2.approvedReason, null);
    assert.equal(listSkills(home).tracked[0].approved, false);

    // Approve v2, then rollbackSkill to v1 -> rolled-back version starts unapproved (even though v1 backup had old approval)!
    approveSkill(home, 'approvable', { reason: 'v2 ok' });
    assert.equal(readLock(home).skills.approvable.approvedDigest, stagedV2.digest);
    const rb = rollbackSkill(home, 'approvable');
    assert.equal(rb.lockEntry.commit, stagedV1.digest);
    assert.equal(rb.lockEntry.approvedDigest, null);
    assert.equal(rb.lockEntry.approvedAt, null);
    assert.equal(rb.lockEntry.approvedReason, null);
    assert.equal(listSkills(home).tracked[0].approved, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('lockstore: full lifecycle (stage, audit, apply, verify, approve, adopt) works with 64-char SHA-256 Git commits', () => {
  const base = makeTempDir('rsm-lock-sha256-');
  try {
    const home = path.join(base, 'home');
    const repoDir = path.join(base, 'sha256-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.test',
      GIT_TERMINAL_PROMPT: '0',
    };
    const git = (args) =>
      execFileSync('git', ['-C', repoDir, ...args], {
        shell: false,
        encoding: 'utf8',
        env: gitEnv,
      });

    git(['init', '-q', '--object-format=sha256']);
    git(['config', 'user.name', 'Test Author']);
    git(['config', 'user.email', 'test@example.test']);
    fs.writeFileSync(
      path.join(repoDir, 'SKILL.md'),
      '---\nname: sha256-applied\ndescription: SHA-256 lockstore skill\n---\n# Clean\n'
    );
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'initial sha256']);
    const sha256 = git(['rev-parse', 'HEAD']).trim();
    assert.match(sha256, /^[0-9a-f]{64}$/);

    const staged = stageSource(home, { source: repoDir });
    assert.equal(staged.digest, sha256);
    recordAudit(home, 'sha256-applied', { content: 'VERDICT: WARN\n- reviewed\n' });
    const applied = applySkill(home, 'sha256-applied', { commit: sha256 });
    assert.equal(applied.commit, sha256);
    assert.equal(applied.auditFile, `.audits/sha256-applied-${sha256}.md`);

    const verified = verifySkills(home, 'sha256-applied');
    assert.equal(verified.ok, true);
    assert.equal(verified.results[0].status, 'OK');

    const approved = approveSkill(home, 'sha256-applied', { reason: 'Verified SHA-256 release' });
    assert.equal(approved.approved, true);
    assert.equal(approved.digest, sha256);
    assert.equal(readLock(home).skills['sha256-applied'].approvedDigest, sha256);
    assert.equal(listSkills(home).tracked[0].approved, true);

    // Adopt a legacy skill whose pinnedCommit is a 64-char SHA-256 hash
    const legacyDir = path.join(home, 'skills', 'legacy-sha256');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'SKILL.md'),
      '---\nname: legacy-sha256\ndescription: Legacy SHA-256 commit\n---\n'
    );
    const legacySha256 = 'd'.repeat(64);
    fs.writeFileSync(
      path.join(home, 'skills-sources.json'),
      JSON.stringify(
        {
          version: 1,
          skills: {
            'legacy-sha256': {
              repo: 'https://github.com/example/sha256-skills.git',
              subpath: 'skills/legacy-sha256',
              pinnedCommit: legacySha256,
            },
          },
        },
        null,
        2
      )
    );
    const adoptRes = adoptSkills(home, { names: ['legacy-sha256'] });
    assert.equal(adoptRes.adopted[0].sourceType, 'git');
    assert.equal(adoptRes.adopted[0].commit, legacySha256);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

