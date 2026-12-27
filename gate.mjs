#!/usr/bin/env node
// gate.mjs: Riftspec Skills Manager quality gate.
// Exits 0 only when syntax checks, dependency/hygiene checks, and all unit tests pass with zero leaked temp files.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIMEOUT_MS = 120_000;

function collectMjs(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '.git' || entry.name === '_internal' || entry.name === 'node_modules') continue;
      collectMjs(full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      acc.push(full);
    }
  }
  return acc;
}

function fail(msg) {
  console.error(`gate: FAIL — ${msg}`);
  process.exit(1);
}

// 1. Verify zero external runtime dependencies in package.json
console.log('gate: package.json zero-dependency check');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
  if (pkg[field] && Object.keys(pkg[field]).length > 0) {
    fail(`package.json declares ${field}: zero external npm dependencies allowed`);
  }
}

// 2. Syntax check all .mjs files under bin/, src/, scripts/, tests/, and gate.mjs
console.log('gate: syntax check (.mjs)');
const mjsFiles = [
  join(root, 'gate.mjs'),
  ...collectMjs(join(root, 'bin')),
  ...collectMjs(join(root, 'src')),
  ...collectMjs(join(root, 'scripts')),
  ...collectMjs(join(root, 'tests')),
];
for (const file of mjsFiles) {
  const r = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'pipe', timeout: 30_000 });
  if (r.error || r.status !== 0) {
    const errText = (r.stderr || '').toString().trim() || r.error?.message || `exit ${r.status}`;
    fail(`syntax error in ${relative(root, file)}: ${errText}`);
  }
}
console.log(`gate: syntax ok (${mjsFiles.length} file(s))`);

// 3. Personal-path scan across tracked source/doc files
console.log('gate: personal-path hygiene check');
const personalPathPattern = /(?:\/home\/[a-zA-Z0-9._-]+\/|\/Users\/[a-zA-Z0-9._-]+\/|file:\/\/\/)/;
function collectTextFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['.git', '_internal', 'node_modules'].includes(entry.name)) continue;
      collectTextFiles(full, acc);
    } else if (entry.isFile() && /\.(mjs|js|json|md)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}
for (const file of collectTextFiles(root)) {
  if (relative(root, file) === 'gate.mjs') continue;
  const content = readFileSync(file, 'utf8');
  if (personalPathPattern.test(content)) {
    fail(`personal path or file:/// URI found in ${relative(root, file)}`);
  }
}

// 4. Unit tests inside an isolated TMPDIR with leak check
const testFiles = collectMjs(join(root, 'tests')).filter((f) => f.endsWith('.test.mjs')).sort();
if (testFiles.length === 0) {
  fail('no test files found under tests/*.test.mjs');
}
console.log(`gate: unit tests (${testFiles.length} file(s))`);
const isolatedTmp = mkdtempSync(join(tmpdir(), 'rsm-gate-tmp-'));
try {
  const before = new Set(readdirSync(isolatedTmp));
  const r = spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: root,
    stdio: 'inherit',
    timeout: DEFAULT_TIMEOUT_MS,
    env: { ...process.env, TMPDIR: isolatedTmp, TMP: isolatedTmp, TEMP: isolatedTmp },
  });
  if (r.error) {
    fail(`tests failed to execute: ${r.error.message}`);
  }
  if (r.status !== 0) {
    fail(`tests failed (exit ${r.status ?? r.signal})`);
  }
  const after = readdirSync(isolatedTmp).filter((entry) => !before.has(entry));
  if (after.length > 0) {
    fail(`tests leaked ${after.length} temporary entry(ies) in TMPDIR: ${after.join(', ')}`);
  }
} finally {
  if (existsSync(isolatedTmp) && statSync(isolatedTmp).isDirectory()) {
    rmSync(isolatedTmp, { recursive: true, force: true });
  }
}

console.log('gate: all checks passed');
