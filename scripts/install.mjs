#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(THIS_FILE), '..');
const BIN_ENTRY = path.join(REPO_ROOT, 'bin', 'rsm.mjs');
const SKILL_SRC_DIR = path.join(REPO_ROOT, 'skills', 'riftspec-skills-manager');
const LAUNCHER_MARKER = '# Managed by riftspec-skills-manager';

function comparePosix(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function escapeSingleQuotedShell(str) {
  return str.replace(/'/g, "'\\''");
}

function buildLauncherContent(repoRoot = REPO_ROOT) {
  const escaped = escapeSingleQuotedShell(repoRoot);
  return [
    '#!/bin/sh',
    LAUNCHER_MARKER,
    `exec node '${escaped}/bin/rsm.mjs' "$@"`,
    '',
  ].join('\n');
}

function atomicWriteFile(filePath, content, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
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

function collectFileHashes(rootDir) {
  const rootAbs = path.resolve(rootDir);
  const map = new Map();

  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      const rel = toPosix(path.relative(rootAbs, full));
      if (st.isSymbolicLink()) {
        map.set(rel, `symlink:${fs.readlinkSync(full)}`);
      } else if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        map.set(rel, sha256Buffer(fs.readFileSync(full)));
      }
    }
  }

  walk(rootAbs);
  return map;
}

function copyDirectoryRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir)) {
    const srcFull = path.join(srcDir, entry);
    const dstFull = path.join(dstDir, entry);
    const st = fs.lstatSync(srcFull);
    if (st.isDirectory()) {
      copyDirectoryRecursive(srcFull, dstFull);
    } else if (st.isFile()) {
      fs.copyFileSync(srcFull, dstFull);
      fs.chmodSync(dstFull, st.mode & 0o777);
    }
  }
}

function syncSkillAtomically(srcDir, targetDir) {
  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpDir = path.join(parentDir, `.tmp-rsm-skill-${process.pid}-${nonce}`);
  let oldDir = null;

  try {
    copyDirectoryRecursive(srcDir, tmpDir);
    if (fs.existsSync(targetDir)) {
      oldDir = path.join(parentDir, `.old-rsm-skill-${process.pid}-${nonce}`);
      fs.renameSync(targetDir, oldDir);
    }
    fs.renameSync(tmpDir, targetDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (oldDir && fs.existsSync(oldDir) && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(oldDir, targetDir);
      } catch {
        // Best-effort restore
      }
    }
    throw err;
  }

  if (oldDir && fs.existsSync(oldDir)) {
    fs.rmSync(oldDir, { recursive: true, force: true });
  }
}

function parseInstallArgs(argv = []) {
  const opts = {
    dryRun: false,
    check: false,
    uninstall: false,
    help: false,
    home: null,
    binDir: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--dry-run') {
      opts.dryRun = true;
    } else if (tok === '--check') {
      opts.check = true;
    } else if (tok === '--uninstall') {
      opts.uninstall = true;
    } else if (tok === '--help' || tok === '-h') {
      opts.help = true;
    } else if (tok === '--home' || tok.startsWith('--home=')) {
      if (tok === '--home') {
        if (i + 1 >= argv.length) return { error: 'Missing value for --home' };
        i += 1;
        opts.home = argv[i].trim();
      } else {
        opts.home = tok.slice('--home='.length).trim();
      }
      if (!opts.home) return { error: 'Missing value for --home' };
    } else if (tok === '--bin-dir' || tok.startsWith('--bin-dir=')) {
      if (tok === '--bin-dir') {
        if (i + 1 >= argv.length) return { error: 'Missing value for --bin-dir' };
        i += 1;
        opts.binDir = argv[i].trim();
      } else {
        opts.binDir = tok.slice('--bin-dir='.length).trim();
      }
      if (!opts.binDir) return { error: 'Missing value for --bin-dir' };
    } else {
      return { error: `Unknown argument: ${tok}` };
    }
  }

  const modeCount = Number(opts.dryRun) + Number(opts.check) + Number(opts.uninstall);
  if (modeCount > 1) {
    return { error: 'Flags --dry-run, --check, and --uninstall are mutually exclusive' };
  }

  return { opts };
}

function getUsageText() {
  return [
    'Usage: node scripts/install.mjs [options]',
    '',
    'Options:',
    '  --dry-run          Print planned installation paths with zero mutations',
    '  --check            Verify installed launcher and companion skill match repository',
    '  --uninstall        Remove managed launcher shim and companion skill cleanly',
    '  --home <dir>       Override target state home (default: $RSM_HOME or ~/.agents)',
    '  --bin-dir <dir>    Override launcher bin directory (default: ~/.local/bin or <home>/bin when isolated)',
    '  -h, --help         Show this help',
    '',
  ].join('\n');
}

function pathExistsLstat(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isManagedLauncher(launcherPath) {
  try {
    const st = fs.lstatSync(launcherPath);
    if (!st.isFile()) return false;
    const content = fs.readFileSync(launcherPath, 'utf8');
    return content.includes(LAUNCHER_MARKER);
  } catch {
    return false;
  }
}

function isDirOnPath(dir, pathEnv) {
  const target = path.resolve(dir);
  const parts = (pathEnv ?? '').split(path.delimiter).filter(Boolean);
  return parts.some((p) => path.resolve(p) === target);
}

export function runInstall(argv = [], io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;

  const parsed = parseInstallArgs(argv);
  if (parsed.error) {
    stderr.write(`Error: ${parsed.error}\n`);
    return 2;
  }

  const { opts } = parsed;
  if (opts.help) {
    stdout.write(getUsageText());
    return 0;
  }

  const envHome = typeof env.RSM_HOME === 'string' && env.RSM_HOME.trim().length > 0
    ? env.RSM_HOME.trim()
    : null;
  const hasIsolatedHome = Boolean(opts.home || envHome);
  const resolvedHome = opts.home
    ? path.resolve(opts.home)
    : envHome
      ? path.resolve(envHome)
      : path.resolve(path.join(os.homedir(), '.agents'));
  const binDir = opts.binDir
    ? path.resolve(opts.binDir)
    : hasIsolatedHome
      ? path.join(resolvedHome, 'bin')
      : path.resolve(path.join(os.homedir(), '.local', 'bin'));

  const launcherPath = path.join(binDir, 'rsm');
  const skillTargetDir = path.join(resolvedHome, 'skills', 'riftspec-skills-manager');
  const expectedLauncher = buildLauncherContent(REPO_ROOT);

  // 1. --dry-run (zero mutations)
  if (opts.dryRun) {
    stdout.write(
      [
        'Dry-run (no files modified):',
        `  Launcher shim:    ${launcherPath} -> ${BIN_ENTRY}`,
        `  Companion skill:  ${skillTargetDir} <- ${SKILL_SRC_DIR}`,
        '',
      ].join('\n')
    );
    return 0;
  }

  // 2. --check (zero mutations)
  if (opts.check) {
    const mismatches = [];

    if (!pathExistsLstat(launcherPath)) {
      mismatches.push(`Missing launcher shim: ${launcherPath}`);
    } else {
      const st = fs.lstatSync(launcherPath);
      if (!st.isFile()) {
        mismatches.push(`Launcher is not a regular file: ${launcherPath}`);
      } else {
        if ((st.mode & 0o111) === 0) {
          mismatches.push(`Launcher is not executable: ${launcherPath}`);
        }
        const actualLauncher = fs.readFileSync(launcherPath, 'utf8');
        if (actualLauncher !== expectedLauncher) {
          mismatches.push(`Launcher content mismatch: ${launcherPath}`);
        }
      }
    }

    if (!fs.existsSync(SKILL_SRC_DIR)) {
      mismatches.push(`Repository companion skill source missing: ${SKILL_SRC_DIR}`);
    } else if (!fs.existsSync(skillTargetDir) || !fs.lstatSync(skillTargetDir).isDirectory()) {
      mismatches.push(`Missing companion skill directory: ${skillTargetDir}`);
    } else {
      const expectedFiles = collectFileHashes(SKILL_SRC_DIR);
      const actualFiles = collectFileHashes(skillTargetDir);
      const allKeys = [...new Set([...expectedFiles.keys(), ...actualFiles.keys()])].sort(comparePosix);
      for (const rel of allKeys) {
        if (!actualFiles.has(rel)) {
          mismatches.push(`Missing companion skill file: ${rel}`);
        } else if (!expectedFiles.has(rel)) {
          mismatches.push(`Unexpected extra companion skill file: ${rel}`);
        } else if (actualFiles.get(rel) !== expectedFiles.get(rel)) {
          mismatches.push(`Modified companion skill file: ${rel}`);
        }
      }
    }

    if (mismatches.length > 0) {
      for (const m of mismatches) {
        stderr.write(`FAIL: ${m}\n`);
      }
      return 1;
    }

    stdout.write(`OK: launcher (${launcherPath}) and companion skill (${skillTargetDir}) match repository.\n`);
    return 0;
  }

  // 3. --uninstall (idempotent, refuses unmarked launcher)
  if (opts.uninstall) {
    if (pathExistsLstat(launcherPath)) {
      if (!isManagedLauncher(launcherPath)) {
        stderr.write(
          `Error: refusing to remove unmarked file '${launcherPath}' (missing '${LAUNCHER_MARKER}' marker)\n`
        );
        return 1;
      }
      fs.rmSync(launcherPath, { force: true });
      stdout.write(`Removed launcher shim: ${launcherPath}\n`);
    }

    if (fs.existsSync(skillTargetDir)) {
      fs.rmSync(skillTargetDir, { recursive: true, force: true });
      stdout.write(`Removed companion skill: ${skillTargetDir}\n`);
    }

    stdout.write('Uninstall complete.\n');
    return 0;
  }

  // 4. Live install (refuses unmarked launcher)
  if (pathExistsLstat(launcherPath) && !isManagedLauncher(launcherPath)) {
    stderr.write(
      `Error: refusing to overwrite unmarked file '${launcherPath}' (missing '${LAUNCHER_MARKER}' marker)\n`
    );
    return 1;
  }

  if (!fs.existsSync(SKILL_SRC_DIR)) {
    stderr.write(`Error: bundled companion skill missing at ${SKILL_SRC_DIR}\n`);
    return 1;
  }

  atomicWriteFile(launcherPath, expectedLauncher, 0o755);
  syncSkillAtomically(SKILL_SRC_DIR, skillTargetDir);

  stdout.write(`Installed launcher shim:   ${launcherPath}\n`);
  stdout.write(`Installed companion skill: ${skillTargetDir}\n`);
  if (!isDirOnPath(binDir, env.PATH)) {
    stdout.write(`Hint: add ${binDir} to your PATH (export PATH="${binDir}:$PATH")\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE)) {
  process.exitCode = runInstall(process.argv.slice(2));
}
