import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class RsmError extends Error {
  constructor(code, message, exitCode = 1, details = null) {
    super(message);
    this.name = 'RsmError';
    this.code = code;
    this.exitCode = exitCode === 2 ? 2 : 1;
    this.details = details;
  }
}

export function resolveHome(explicitHome, env = process.env) {
  if (typeof explicitHome === 'string' && explicitHome.trim().length > 0) {
    return path.resolve(explicitHome);
  }
  if (env && typeof env.RSM_HOME === 'string' && env.RSM_HOME.trim().length > 0) {
    return path.resolve(env.RSM_HOME);
  }
  return path.resolve(path.join(os.homedir(), '.agents'));
}

export function getLayout(home) {
  const resolved = resolveHome(home);
  return {
    home: resolved,
    skillsDir: path.join(resolved, 'skills'),
    quarantineDir: path.join(resolved, '.quarantine'),
    auditsDir: path.join(resolved, '.audits'),
    backupsDir: path.join(resolved, '.backups'),
    lockPath: path.join(resolved, 'skills-lock.json'),
    configPath: path.join(resolved, 'rsm-config.json'),
    legacySourcesPath: path.join(resolved, 'skills-sources.json'),
  };
}

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const GIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|tree-[0-9a-f]{64})$/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;
const BARE_BACKUP_TS_RE = /^\d{8}T\d{6}Z(?:-\d+)?$/;

export function validateSkillName(name) {
  if (typeof name !== 'string' || !SKILL_NAME_RE.test(name)) {
    throw new RsmError(
      'INVALID_SKILL_NAME',
      `Invalid skill name: ${JSON.stringify(name)} (must match ${SKILL_NAME_RE.source})`,
      2
    );
  }
  return name;
}

export function validateDigest(digest) {
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
    throw new RsmError(
      'INVALID_DIGEST',
      `Invalid digest: ${JSON.stringify(digest)} (expected 40-char SHA-1 or 64-char SHA-256 git SHA, or tree-<64-hex>)`,
      2
    );
  }
  return digest;
}

export function isInsideRoot(rootAbs, candidateAbs) {
  const resolvedRoot = path.resolve(rootAbs);
  const resolvedCandidate = path.resolve(candidateAbs);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith(`..${path.sep}`) &&
      !rel.startsWith('../') &&
      !path.isAbsolute(rel))
  );
}

export function validateSubpath(subpath) {
  if (typeof subpath !== 'string' || subpath.length === 0 || subpath.includes('\0')) {
    throw new RsmError('INVALID_SUBPATH', `Invalid subpath: ${JSON.stringify(subpath)}`, 2);
  }
  const normalized = subpath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || WINDOWS_DRIVE_RE.test(normalized)) {
    throw new RsmError('INVALID_SUBPATH', `Subpath must be relative: ${JSON.stringify(subpath)}`, 2);
  }
  const trimmed = normalized === '.' ? '.' : normalized.replace(/\/+$/, '');
  if (trimmed.length === 0) {
    throw new RsmError('INVALID_SUBPATH', `Invalid subpath: ${JSON.stringify(subpath)}`, 2);
  }
  const rawSegments = trimmed.split('/');
  const cleanSegments = [];
  for (const seg of rawSegments) {
    if (seg === '..') {
      throw new RsmError(
        'INVALID_SUBPATH',
        `Subpath must not contain '..': ${JSON.stringify(subpath)}`,
        2
      );
    }
    if (seg === '' || seg === '.') continue;
    cleanSegments.push(seg);
  }
  return cleanSegments.length === 0 ? '.' : cleanSegments.join('/');
}

export function validateBackupId(name, backupId) {
  validateSkillName(name);
  if (
    typeof backupId !== 'string' ||
    backupId.length === 0 ||
    backupId.includes('/') ||
    backupId.includes('\\') ||
    backupId.includes('..') ||
    backupId.includes('\0')
  ) {
    throw new RsmError('INVALID_BACKUP', `Invalid backup identifier: ${JSON.stringify(backupId)}`, 2);
  }
  const fullRe = new RegExp(`^${name}-\\d{8}T\\d{6}Z(?:-\\d+)?$`);
  if (fullRe.test(backupId)) {
    return backupId;
  }
  if (BARE_BACKUP_TS_RE.test(backupId)) {
    return `${name}-${backupId}`;
  }
  throw new RsmError(
    'INVALID_BACKUP',
    `Backup identifier '${backupId}' does not match '${name}-YYYYMMDDTHHMMSSZ'`,
    2
  );
}

export function auditFilename(name, digest) {
  validateSkillName(name);
  validateDigest(digest);
  return `${name}-${digest}.md`;
}

export function auditRelPath(name, digest) {
  return `.audits/${auditFilename(name, digest)}`;
}

export function atomicWriteFile(filePath, content, mode) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content);
    if (mode !== undefined && mode !== null) {
      fs.chmodSync(tmpPath, mode);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export function sanitizeTerminalText(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '');
}
