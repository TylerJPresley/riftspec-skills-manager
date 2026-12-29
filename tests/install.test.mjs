import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { parseSkillFrontmatter } from '../src/intake.mjs';
import { runInstall } from '../scripts/install.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install.mjs');
const BUNDLED_SKILL_MD = path.join(REPO_ROOT, 'skills', 'riftspec-skills-manager', 'SKILL.md');

function makeTempDir(prefix = 'rsm-install-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function invokeInstall(argv, env = {}) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (c) => {
    out += c.toString('utf8');
  });
  stderr.on('data', (c) => {
    err += c.toString('utf8');
  });
  const code = runInstall(argv, {
    stdout,
    stderr,
    env: { ...process.env, ...env },
  });
  return { code, stdout: out, stderr: err };
}

test('distribution: bundled companion SKILL.md has valid frontmatter and mandatory agent guardrails', () => {
  assert.equal(fs.existsSync(BUNDLED_SKILL_MD), true);
  const raw = fs.readFileSync(BUNDLED_SKILL_MD, 'utf8');
  const fm = parseSkillFrontmatter(raw);
  assert.ok(fm);
  assert.equal(fm.name, 'riftspec-skills-manager');
  assert.ok(fm.description.length > 20);

  // Explicit prohibitions
  assert.match(raw, /npx skills add/i);
  assert.match(raw, /curl\s*.*\|\s*sh/i);
  assert.match(raw, /wget\s*.*\|\s*sh/i);
  assert.match(raw, /~\/\.agents\/skills\//);

  // Mandatory workflow steps
  assert.match(raw, /rsm stage/);
  assert.match(raw, /--print-brief/);
  assert.match(raw, /--record/);
  assert.match(raw, /rsm vet/);
  assert.match(raw, /rsm apply\s+<name>\s+--commit\s+<digest>/);
  assert.match(raw, /STOP/i);
});

test('distribution: install.mjs validates flags, supports --dry-run, independent --home/--bin-dir, --check drift, PATH hint, and --uninstall', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'isolated-home');
    const customBin = path.join(base, 'custom-bin');

    // Unknown / missing / conflicting flags exit 2
    assert.equal(invokeInstall(['--bogus'], { RSM_HOME: home }).code, 2);
    assert.equal(invokeInstall(['--home'], { RSM_HOME: home }).code, 2);
    assert.equal(invokeInstall(['--dry-run', '--check'], { RSM_HOME: home }).code, 2);
    assert.equal(invokeInstall(['--check', '--uninstall'], { RSM_HOME: home }).code, 2);
    assert.equal(invokeInstall(['--dry-run', '--uninstall'], { RSM_HOME: home }).code, 2);

    // --help exits 0
    const help = invokeInstall(['--help'], { RSM_HOME: home });
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--dry-run/);

    // --dry-run mutates zero files
    const dry = invokeInstall(['--dry-run', '--home', home, '--bin-dir', customBin]);
    assert.equal(dry.code, 0);
    assert.equal(fs.existsSync(home), false);
    assert.equal(fs.existsSync(customBin), false);
    assert.match(dry.stdout, /rsm/);

    // --check before install exits 1 and mutates zero files
    const preCheck = invokeInstall(['--check', '--home', home, '--bin-dir', customBin]);
    assert.equal(preCheck.code, 1);
    assert.equal(fs.existsSync(home), false);

    // Live install with customBin NOT on PATH prints single-line PATH hint
    const inst = invokeInstall(['--home', home, '--bin-dir', customBin], { PATH: '/usr/bin:/bin' });
    assert.equal(inst.code, 0);
    assert.match(inst.stdout, /PATH/);

    const shimPath = path.join(customBin, 'rsm');
    const skillDir = path.join(home, 'skills', 'riftspec-skills-manager');
    assert.equal(fs.existsSync(shimPath), true);
    assert.equal(fs.existsSync(path.join(skillDir, 'SKILL.md')), true);
    assert.ok((fs.statSync(shimPath).mode & 0o111) !== 0);
    const shimText = fs.readFileSync(shimPath, 'utf8');
    assert.match(shimText, /# Managed by riftspec-skills-manager/);
    assert.match(shimText, /exec node '.*\/bin\/rsm\.mjs' "\$@"/);

    // --check passes cleanly
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 0);

    // --check detects missing executable bit
    fs.chmodSync(shimPath, 0o644);
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 1);
    fs.chmodSync(shimPath, 0o755);

    // --check detects modified companion skill file
    fs.appendFileSync(path.join(skillDir, 'SKILL.md'), '\ntampered\n');
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 1);
    // Re-install restores cleanly
    assert.equal(invokeInstall(['--home', home, '--bin-dir', customBin]).code, 0);
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 0);

    // --check detects unexpected extra file in companion skill directory
    const extraFile = path.join(skillDir, 'unexpected.txt');
    fs.writeFileSync(extraFile, 'stray\n');
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 1);
    fs.rmSync(extraFile);
    assert.equal(invokeInstall(['--check', '--home', home, '--bin-dir', customBin]).code, 0);

    // Seed unrelated state that --uninstall MUST preserve
    const otherSkillDir = path.join(home, 'skills', 'other-skill');
    fs.mkdirSync(otherSkillDir, { recursive: true });
    fs.writeFileSync(path.join(otherSkillDir, 'SKILL.md'), '---\nname: other-skill\n---\n');
    fs.writeFileSync(path.join(home, 'skills-lock.json'), '{"schemaVersion":1,"skills":{}}\n');
    fs.writeFileSync(path.join(home, 'rsm-config.json'), '{"schemaVersion":1}\n');
    fs.mkdirSync(path.join(home, '.audits'), { recursive: true });
    fs.mkdirSync(path.join(home, '.backups'), { recursive: true });

    // --uninstall removes marked shim + companion skill and preserves unrelated state
    const uninst = invokeInstall(['--uninstall', '--home', home, '--bin-dir', customBin]);
    assert.equal(uninst.code, 0);
    assert.equal(fs.existsSync(shimPath), false);
    assert.equal(fs.existsSync(skillDir), false);
    assert.equal(fs.existsSync(path.join(otherSkillDir, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(home, 'skills-lock.json')), true);
    assert.equal(fs.existsSync(path.join(home, 'rsm-config.json')), true);
    assert.equal(fs.existsSync(path.join(home, '.audits')), true);
    assert.equal(fs.existsSync(path.join(home, '.backups')), true);

    // --uninstall is idempotent when already absent
    assert.equal(invokeInstall(['--uninstall', '--home', home, '--bin-dir', customBin]).code, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('distribution: unmarked <binDir>/rsm is refused on BOTH install and --uninstall', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const binDir = path.join(home, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const foreignBinary = path.join(binDir, 'rsm');
    fs.writeFileSync(foreignBinary, '#!/bin/sh\necho "foreign tool"\n', 'utf8');
    fs.chmodSync(foreignBinary, 0o755);

    // Refuse overwrite on install
    const rInst = invokeInstall([], { RSM_HOME: home });
    assert.equal(rInst.code, 1);
    assert.equal(fs.readFileSync(foreignBinary, 'utf8'), '#!/bin/sh\necho "foreign tool"\n');
    assert.equal(fs.existsSync(path.join(home, 'skills', 'riftspec-skills-manager')), false);

    // Refuse deletion on --uninstall
    const rUninst = invokeInstall(['--uninstall'], { RSM_HOME: home });
    assert.equal(rUninst.code, 1);
    assert.equal(fs.existsSync(foreignBinary), true);

    // P2-1: Dangling (broken) symlink at <binDir>/rsm is ALSO refused on install, check, and uninstall
    fs.rmSync(foreignBinary);
    fs.symlinkSync(path.join(base, 'nonexistent-target'), foreignBinary);
    assert.equal(invokeInstall([], { RSM_HOME: home }).code, 1);
    assert.equal(fs.lstatSync(foreignBinary).isSymbolicLink(), true);
    assert.equal(invokeInstall(['--check'], { RSM_HOME: home }).code, 1);
    assert.equal(invokeInstall(['--uninstall'], { RSM_HOME: home }).code, 1);
    assert.equal(fs.lstatSync(foreignBinary).isSymbolicLink(), true);

    // P2-2: Whitespace-only --home rejected with exit 2
    assert.equal(invokeInstall(['--home', '   ']).code, 2);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('distribution: E2E smoke test invokes installed <binDir>/rsm shim (incl. args with spaces) across full lifecycle', () => {
  const base = makeTempDir();
  try {
    const home = path.join(base, 'home');
    const env = { ...process.env, RSM_HOME: home, CI: '1' };

    // Install into isolated RSM_HOME via subprocess
    const rInst = spawnSync(process.execPath, [INSTALL_SCRIPT], { env, encoding: 'utf8' });
    assert.equal(rInst.status, 0, rInst.stderr);
    const rCheck = spawnSync(process.execPath, [INSTALL_SCRIPT, '--check'], { env, encoding: 'utf8' });
    assert.equal(rCheck.status, 0, rCheck.stderr);

    const shim = path.join(home, 'bin', 'rsm');
    const runShim = (args) => {
      const r = spawnSync(shim, args, { env, encoding: 'utf8' });
      return r;
    };

    // Create a skill source inside a directory path containing spaces to verify "$@" quoting in shim
    const spacedPkg = path.join(base, 'my spaced skill dir');
    fs.mkdirSync(spacedPkg, { recursive: true });
    fs.writeFileSync(
      path.join(spacedPkg, 'SKILL.md'),
      '---\nname: smoke-skill\ndescription: Smoke test skill\n---\nClean smoke test body.\n'
    );

    // 1. stage
    const rStage = runShim(['stage', spacedPkg, '--json']);
    assert.equal(rStage.status, 0, rStage.stderr);
    const staged = JSON.parse(rStage.stdout).data;
    assert.equal(staged.name, 'smoke-skill');

    // 2. vet --print-brief
    const rBrief = runShim(['vet', 'smoke-skill', '--print-brief', '--json']);
    assert.equal(rBrief.status, 0, rBrief.stderr);
    assert.match(JSON.parse(rBrief.stdout).brief, /UNTRUSTED_SKILL_FILE_/);

    // 3. vet --record
    const auditFile = path.join(base, 'audit report with spaces.md');
    fs.writeFileSync(auditFile, 'VERDICT: PASS\n- Clean\n');
    const rRec = runShim(['vet', 'smoke-skill', '--record', auditFile, '--json']);
    assert.equal(rRec.status, 0, rRec.stderr);
    assert.equal(JSON.parse(rRec.stdout).data.verdict, 'PASS');

    // 4. apply --commit
    const rApply = runShim(['apply', 'smoke-skill', '--commit', staged.digest, '--json']);
    assert.equal(rApply.status, 0, rApply.stderr);
    assert.equal(JSON.parse(rApply.stdout).data.commit, staged.digest);

    // 5. verify & list
    const rVerify = runShim(['verify', '--json']);
    assert.equal(rVerify.status, 0, rVerify.stderr);
    assert.equal(JSON.parse(rVerify.stdout).data.ok, true);

    const rList = runShim(['list', '--json']);
    assert.equal(rList.status, 0, rList.stderr);
    assert.ok(JSON.parse(rList.stdout).data.tracked.some((s) => s.name === 'smoke-skill'));

    // 6. remove & rollback
    const rRemove = runShim(['remove', 'smoke-skill', '--json']);
    assert.equal(rRemove.status, 0, rRemove.stderr);
    assert.equal(fs.existsSync(path.join(home, 'skills', 'smoke-skill')), false);

    const rRollback = runShim(['rollback', 'smoke-skill', '--json']);
    assert.equal(rRollback.status, 0, rRollback.stderr);
    assert.equal(fs.existsSync(path.join(home, 'skills', 'smoke-skill', 'SKILL.md')), true);

    // 7. uninstall cleanly
    const rUninst = spawnSync(process.execPath, [INSTALL_SCRIPT, '--uninstall'], { env, encoding: 'utf8' });
    assert.equal(rUninst.status, 0, rUninst.stderr);
    assert.equal(fs.existsSync(shim), false);
    assert.equal(fs.existsSync(path.join(home, 'skills', 'riftspec-skills-manager')), false);
    // Installed user skill remains untouched
    assert.equal(fs.existsSync(path.join(home, 'skills', 'smoke-skill', 'SKILL.md')), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('distribution: bundled companion SKILL.md documents read-only installed-skill auditing (rsm audit)', () => {
  const raw = fs.readFileSync(BUNDLED_SKILL_MD, 'utf8');
  assert.match(raw, /rsm audit --all/);
  assert.match(raw, /rsm audit <name>/);
  assert.match(raw, /rsm audit <name> --print-brief/);
  assert.match(raw, /rsm audit <name> --record/);
  assert.match(raw, /auto-adopt/i);
  assert.equal(raw.includes('--static-only'), false, 'companion SKILL.md must not document removed --static-only flag');
});

test('distribution: bundled companion SKILL.md documents strictly owner-directed rsm approve and prohibits agent auto-approval', () => {
  const raw = fs.readFileSync(BUNDLED_SKILL_MD, 'utf8');
  assert.match(raw, /rsm approve <name> \[--reason "<note>"\] \[--clear\]/);
  assert.match(raw, /NEVER run `rsm approve`[\s\S]*explicit Owner/i);
});
