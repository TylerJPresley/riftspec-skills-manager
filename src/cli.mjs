import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  RsmError,
  getLayout,
  resolveHome,
  sanitizeTerminalText,
  validateSkillName,
} from './paths.mjs';
import { checkUpdates, isRemoteGitUrl, stageSource } from './intake.mjs';
import {
  CLI_ADAPTERS,
  auditInstalledStandalone,
  auditInstalledStatic,
  detectRunners,
  getBestEffortWarning,
  loadConfig,
  printBrief,
  printInstalledBrief,
  recordAudit,
  recordInstalledAudit,
  saveConfig,
  vetStandalone,
} from './vetter.mjs';
import {
  adoptSkills,
  applySkill,
  getInstalledSkillsMetadata,
  listBackups,
  listSkills,
  readLock,
  recordAuditMetadata,
  removeSkill,
  rollbackSkill,
  verifySkills,
} from './lockstore.mjs';

const PKG_JSON_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'package.json'
);

const BOOLEAN_FLAGS = Object.freeze({
  '--json': 'json',
  '--help': 'help',
  '-h': 'help',
  '--version': 'version',
  '-V': 'version',
  '--non-interactive': 'nonInteractive',
  '--no-vet': 'noVet',
  '--static-only': 'staticOnly',
  '--print-brief': 'printBrief',
  '--allow-block': 'allowBlock',
  '--all': 'all',
  '--detect': 'detect',
  '--show': 'show',
});

const VALUE_FLAGS = Object.freeze({
  '--home': 'home',
  '--subpath': 'subpath',
  '--skill': 'skill',
  '--ref': 'ref',
  '--runner': 'runner',
  '--record': 'record',
  '--commit': 'commit',
  '--reason': 'reason',
  '--backup': 'backup',
  '--source': 'source',
  '--mode': 'mode',
  '--harness': 'harness',
  '--model': 'model',
  '--base-url': 'baseUrl',
  '--api-key-env': 'apiKeyEnv',
  '--timeout-ms': 'timeoutMs',
});

function getPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(PKG_JSON_PATH, 'utf8'));
  return pkg.version || '0.0.0';
}

export function parseArgs(argv = []) {
  const positionals = [];
  const flags = {};
  let afterSentinel = false;

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (afterSentinel) {
      positionals.push(tok);
      continue;
    }
    if (tok === '--') {
      afterSentinel = true;
      continue;
    }
    if (!tok.startsWith('-') || tok === '-') {
      positionals.push(tok);
      continue;
    }

    const eqIdx = tok.indexOf('=');
    const flagName = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
    const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);

    if (Object.prototype.hasOwnProperty.call(BOOLEAN_FLAGS, flagName)) {
      if (inlineVal !== null) {
        throw new RsmError(
          'INVALID_USAGE',
          `Boolean flag '${flagName}' does not accept a value`,
          2
        );
      }
      flags[BOOLEAN_FLAGS[flagName]] = true;
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(VALUE_FLAGS, flagName)) {
      let val;
      if (inlineVal !== null) {
        val = inlineVal;
      } else {
        if (i + 1 >= argv.length) {
          throw new RsmError('INVALID_USAGE', `Missing value for flag '${flagName}'`, 2);
        }
        i += 1;
        val = argv[i];
      }
      flags[VALUE_FLAGS[flagName]] = val;
      continue;
    }

    throw new RsmError('INVALID_USAGE', `Unknown flag: ${tok}`, 2);
  }

  return {
    command: positionals[0] ?? null,
    args: positionals.slice(1),
    flags,
  };
}

function getUsageText() {
  return [
    'Usage: rsm [command] [options]',
    '',
    'Commands:',
    '  rsm                                  Guided interactive TTY menu',
    '  rsm check [name]                     Read-only upstream update check',
    '  rsm stage <source>                   Stage into quarantine, scan, and diff',
    '  rsm vet <name>                       Run blind security vetting (or --print-brief / --record)',
    '  rsm audit [name... | --all]          Read-only static scan (--static-only) or blind audit of installed skills',
    '  rsm add <source>                     Stage + vet and print exact rsm apply command (never auto-applies)',
    '  rsm apply <name> --commit <digest>   Install audited skill into active skills directory',
    '  rsm list                             List tracked and unmanaged skills',
    '  rsm verify [name]                    Verify per-file SHA-256 integrity against lockfile',
    '  rsm adopt [name... | --all]          Adopt unmanaged skills without modifying files',
    '  rsm rollback <name> [--backup <id>]  Restore skill from backup snapshot',
    '  rsm remove <name>                    Remove skill while retaining backup snapshot',
    '  rsm config [--detect | --show | ...] Show, detect, or configure vetting runner',
    '',
    'Common Options:',
    '  --home <dir>            Override state home (default: $RSM_HOME or ~/.agents)',
    '  --json                  Output single-document JSON on stdout',
    '  --non-interactive       Disable interactive prompts',
    '  -h, --help              Show this help',
    '  -V, --version           Show version',
    '',
  ].join('\n');
}

function parseOptionalTimeoutMs(raw) {
  if (raw === undefined || raw === null) return null;
  if (!/^\d+$/.test(String(raw))) {
    throw new RsmError('INVALID_USAGE', `Invalid --timeout-ms value: ${raw} (must be positive integer)`, 2);
  }
  const num = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(num) || num <= 0) {
    throw new RsmError('INVALID_USAGE', `Invalid --timeout-ms value: ${raw} (must be positive integer)`, 2);
  }
  return num;
}

function writeJson(stdout, payload) {
  stdout.write(`${JSON.stringify(payload)}\n`);
}

function emitSuccess(command, data, humanText, { json, stdout, extraTopLevel = null }) {
  if (json) {
    writeJson(stdout, {
      ok: true,
      command,
      ...(extraTopLevel ?? {}),
      data,
    });
  } else if (humanText) {
    stdout.write(humanText.endsWith('\n') ? humanText : `${humanText}\n`);
  }
}

function emitFailure(command, err, { json, stdout, stderr, data = undefined }) {
  const code = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
  const message = sanitizeTerminalText(err?.message || String(err));
  const exitCode = err instanceof RsmError ? err.exitCode : 1;

  if (json) {
    const payload = {
      ok: false,
      command: command ?? 'rsm',
      error: { code, message },
    };
    if (data !== undefined) payload.data = data;
    writeJson(stdout, payload);
  } else {
    stderr.write(`Error [${code}]: ${message}\n`);
  }
  return exitCode;
}

function formatStagedHuman(staged) {
  const lines = [
    `Staged: ${sanitizeTerminalText(staged.name)}`,
    `Digest: ${staged.digest}`,
    `Source: ${sanitizeTerminalText(staged.source)} (${staged.sourceType}, subpath: ${sanitizeTerminalText(staged.subpath)})`,
    `Files:  ${staged.fileCount}`,
    `Static: ${staged.staticScan.blockCount} BLOCK, ${staged.staticScan.warnCount} WARN`,
  ];
  for (const f of staged.staticScan.findings) {
    lines.push(
      `  [${f.severity}] ${f.ruleId} ${sanitizeTerminalText(f.file)}:${f.line} — ${sanitizeTerminalText(f.excerpt)}`
    );
  }
  if (staged.triggerCollisions.length > 0) {
    lines.push(`Collisions: ${staged.triggerCollisions.length}`);
    for (const c of staged.triggerCollisions) {
      lines.push(
        `  - ${c.type} overlap with ${sanitizeTerminalText(c.installedSkill)} (jaccard=${c.jaccard}${c.overlapTokens.length ? `: ${c.overlapTokens.join(', ')}` : ''})`
      );
    }
  }
  if (staged.diff?.isUpdate) {
    lines.push(
      `Diff vs installed: +${staged.diff.added.length} added, ~${staged.diff.modified.length} modified, -${staged.diff.removed.length} removed, =${staged.diff.unchanged.length} unchanged`
    );
  }
  return lines.join('\n');
}

function formatMultiplePackagesHuman(res) {
  const lines = [
    `Multiple skill packages discovered in ${sanitizeTerminalText(res.source)} (re-run with --subpath <p> or --skill <name>):`,
  ];
  for (const pkg of res.packages) {
    lines.push(
      `  - ${sanitizeTerminalText(pkg.name || '(unnamed)')}  [subpath: ${sanitizeTerminalText(pkg.subpath)}]  ${sanitizeTerminalText(pkg.description)}`
    );
  }
  return lines.join('\n');
}

const ABORT_AUDIT_CODES = new Set([
  'RUNNER_NOT_CONFIGURED',
  'INVALID_RUNNER',
  'MISSING_HTTP_MODEL',
  'INVALID_AUDIT_INPUT',
]);

function listInstalledAuditTargets(home) {
  const layout = getLayout(home);
  if (!fs.existsSync(layout.skillsDir)) return [];
  const targets = [];
  for (const entry of fs.readdirSync(layout.skillsDir)) {
    if (entry.startsWith('.')) continue;
    const full = path.join(layout.skillsDir, entry);
    try {
      const st = fs.lstatSync(full);
      if (st.isDirectory() || st.isSymbolicLink()) {
        targets.push(entry);
      }
    } catch {
      // Skip unreadable entry
    }
  }
  targets.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return targets;
}

function summarizeAuditResults(results) {
  let pass = 0;
  let warn = 0;
  let block = 0;
  let errors = 0;
  for (const r of results) {
    if (r.verdict === 'PASS') pass += 1;
    else if (r.verdict === 'WARN') warn += 1;
    else if (r.verdict === 'BLOCK') block += 1;
    else errors += 1;
  }
  return { total: results.length, pass, warn, block, errors };
}

function formatAuditResultsHuman(results, summary) {
  const lines = [];
  for (const item of results) {
    if (item.verdict === 'ERROR' || item.error) {
      lines.push(
        `${sanitizeTerminalText(item.skill)}: ERROR [${item.error?.code ?? 'INTERNAL_ERROR'}]: ${sanitizeTerminalText(item.error?.message ?? 'Unknown error')}`
      );
      continue;
    }
    const trackedLabel = item.tracked ? 'tracked' : 'unmanaged';
    const collisionCount = Array.isArray(item.triggerCollisions) ? item.triggerCollisions.length : 0;
    const auditSuffix = item.auditFile ? ` audit=${item.auditFile}` : '';
    lines.push(
      `${sanitizeTerminalText(item.skill)}: ${item.verdict} [${item.mode}, ${trackedLabel}, ${item.verifyStatus}] (BLOCK=${item.staticBlockCount}, WARN=${item.staticWarnCount}, collisions=${collisionCount})${auditSuffix}`
    );
    const findings = Array.isArray(item.staticScan?.findings) ? item.staticScan.findings : [];
    for (const f of findings) {
      lines.push(
        `  [${f.severity}] ${f.ruleId} ${sanitizeTerminalText(f.file)}:${f.line} — ${sanitizeTerminalText(f.excerpt)}`
      );
    }
    const collisions = Array.isArray(item.triggerCollisions) ? item.triggerCollisions : [];
    for (const c of collisions) {
      lines.push(
        `  - ${c.type} overlap with ${sanitizeTerminalText(c.installedSkill)} (jaccard=${c.jaccard}${c.overlapTokens.length ? `: ${c.overlapTokens.join(', ')}` : ''})`
      );
    }
  }
  lines.push(
    `Audit Summary: total=${summary.total}, PASS=${summary.pass}, WARN=${summary.warn}, BLOCK=${summary.block}, ERROR=${summary.errors}`
  );
  return lines.join('\n');
}

function createPrompter(stdin, stdout) {
  const rl = readline.createInterface({
    input: stdin,
    output: stdout,
    terminal: false,
  });
  const queue = [];
  const waiters = [];
  let closed = false;

  rl.on('line', (line) => {
    if (waiters.length > 0) {
      waiters.shift()(line);
    } else {
      queue.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    while (waiters.length > 0) {
      waiters.shift()(null);
    }
  });

  return {
    ask(promptText) {
      stdout.write(promptText);
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      if (closed) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    close() {
      rl.close();
    },
  };
}

async function interactiveConfigureRunner(home, prompter, stdout, env) {
  const current = loadConfig(home);
  if (current) {
    const iso =
      current.mode === 'http'
        ? 'toolless-http'
        : CLI_ADAPTERS[current.cli?.harness]?.isolationLevel ?? 'unknown';
    stdout.write(
      `Current runner: mode=${current.mode}, isolationLevel=${iso}` +
        (current.mode === 'cli'
          ? `, harness=${current.cli?.harness}${current.cli?.model ? `, model=${current.cli.model}` : ''}`
          : `, baseUrl=${current.http?.baseUrl}, model=${current.http?.model}`) +
        '\n'
    );
  } else {
    stdout.write('First-run setup: no vetting runner configured yet.\n');
  }

  const detected = await detectRunners({ pathEnv: env.PATH, env });
  const availableCli = detected.filter((r) => r.mode === 'cli' && r.available);

  stdout.write('Detected local runners (prefer toolless-http or tool-disabled-cli):\n');
  if (availableCli.length === 0) {
    stdout.write('  (No supported CLI harnesses detected on $PATH)\n');
  } else {
    availableCli.forEach((r, idx) => {
      stdout.write(`  ${idx + 1}. ${r.id} [${r.isolationLevel}] (${r.executablePath})\n`);
    });
  }
  stdout.write('  h. Configure local OpenAI-compatible HTTP endpoint [toolless-http]\n');

  const choice = await prompter.ask('Select runner (number or "h" for HTTP, blank cancels): ');
  if (choice === null) return false;
  const trimmed = choice.trim();
  if (!trimmed) return Boolean(current);

  if (trimmed.toLowerCase() === 'h') {
    const rawUrl = await prompter.ask('HTTP base URL (e.g. http://127.0.0.1:11434): ');
    if (rawUrl === null || !rawUrl.trim()) return Boolean(current);
    const probe = await detectRunners({
      pathEnv: '',
      httpBaseUrl: rawUrl.trim(),
      env,
    });
    const httpProbe = probe.find((r) => r.id === 'http');
    if (httpProbe?.available && httpProbe.models.length > 0) {
      stdout.write(`Detected HTTP models: ${httpProbe.models.join(', ')}\n`);
    } else if (httpProbe && !httpProbe.available) {
      stdout.write(`Note: HTTP probe did not list models (${httpProbe.error || 'unreachable'}); you can still enter a model name.\n`);
    }
    const model = await prompter.ask('Model name: ');
    if (model === null || !model.trim()) return Boolean(current);
    const apiKeyEnv = await prompter.ask('API key env var name (optional, blank for none): ');
    if (apiKeyEnv === null) return Boolean(current);

    const saved = saveConfig(home, {
      mode: 'http',
      timeoutMs: current?.timeoutMs ?? 120_000,
      http: {
        baseUrl: rawUrl.trim(),
        model: model.trim(),
        apiKeyEnv: apiKeyEnv.trim() || null,
      },
    });
    stdout.write(`Saved HTTP runner [toolless-http]: ${saved.http.baseUrl} (${saved.http.model})\n`);
    return true;
  }

  const idx = Number.parseInt(trimmed, 10) - 1;
  if (Number.isInteger(idx) && idx >= 0 && idx < availableCli.length) {
    const chosen = availableCli[idx];
    if (chosen.isolationLevel === 'cli-best-effort') {
      stdout.write(`${getBestEffortWarning(chosen.id)}\n`);
    }
    const model = await prompter.ask(`Optional model override for ${chosen.id} (blank for default): `);
    if (model === null) return Boolean(current);

    const saved = saveConfig(home, {
      mode: 'cli',
      timeoutMs: current?.timeoutMs ?? 120_000,
      cli: {
        harness: chosen.id,
        model: model.trim() || null,
        customArgs: current?.cli?.harness === chosen.id ? current.cli.customArgs ?? null : null,
      },
    });
    stdout.write(`Saved CLI runner [${chosen.isolationLevel}]: ${saved.cli.harness}\n`);
    return true;
  }

  stdout.write('Invalid runner selection.\n');
  return Boolean(current);
}

async function interactiveStageVetAndApprove(home, source, { subpath = null }, prompter, stdout, env) {
  let staged = stageSource(home, {
    source,
    subpath,
    installedSkillsProvider: getInstalledSkillsMetadata,
  });

  if (staged.status === 'multiple') {
    stdout.write('Multiple skill packages discovered:\n');
    staged.packages.forEach((p, idx) => {
      stdout.write(
        `  ${idx + 1}. ${sanitizeTerminalText(p.name || '(unnamed)')} [${sanitizeTerminalText(p.subpath)}] — ${sanitizeTerminalText(p.description)}\n`
      );
    });
    const pick = await prompter.ask('Select package number (blank cancels): ');
    if (pick === null || !pick.trim()) return;
    const pIdx = Number.parseInt(pick.trim(), 10) - 1;
    if (!Number.isInteger(pIdx) || pIdx < 0 || pIdx >= staged.packages.length) {
      stdout.write('Invalid package selection.\n');
      return;
    }
    staged = stageSource(home, {
      source,
      subpath: staged.packages[pIdx].subpath,
      installedSkillsProvider: getInstalledSkillsMetadata,
    });
  }

  stdout.write(`${formatStagedHuman(staged)}\n`);

  let audit = null;
  const wantVet = await prompter.ask('Run blind model vetting now? (yes/no): ');
  if (wantVet === null) return;
  if (/^y(?:es)?$/i.test(wantVet.trim())) {
    audit = await vetStandalone(home, staged.name, { env, pathEnv: env.PATH });
    if (audit.warning) stdout.write(`${audit.warning}\n`);
    stdout.write(`Audit Verdict: ${audit.verdict} (${audit.auditFile})\n`);
  } else {
    stdout.write(`Skipped vetting. Run "rsm vet ${staged.name}" before applying.\n`);
    return;
  }

  const approve = await prompter.ask(`Apply ${staged.name} at ${staged.digest}? (yes/no): `);
  if (approve === null || !/^y(?:es)?$/i.test(approve.trim())) {
    stdout.write('Apply cancelled.\n');
    return;
  }

  let allowBlock = false;
  let reason = null;
  const isBlocked = audit.verdict === 'BLOCK' || staged.staticScan.blockCount > 0;
  if (isBlocked) {
    const overrideInput = await prompter.ask(
      'Audit verdict is BLOCK. Enter override reason to proceed (blank cancels): '
    );
    if (overrideInput === null || !overrideInput.trim()) {
      stdout.write('BLOCK override cancelled; skill was not applied.\n');
      return;
    }
    allowBlock = true;
    reason = overrideInput.trim();
  }

  const applied = applySkill(home, staged.name, {
    commit: staged.digest,
    allowBlock,
    reason,
  });
  stdout.write(
    `Applied ${applied.name} at ${applied.commit}` +
      (applied.backupId ? ` (backup: ${applied.backupId})` : '') +
      '\n'
  );
}

async function interactiveAuditMenu(home, prompter, stdout, env) {
  while (true) {
    stdout.write(
      [
        '',
        'Audit Installed Skills',
        '1. Fast static scan (all installed skills)',
        '2. Full blind model audit (single skill)',
        '3. Full blind model audit (all installed skills)',
        '0. Back',
        '',
      ].join('\n')
    );
    const choice = await prompter.ask('Choose audit mode: ');
    if (choice === null) return;
    const c = choice.trim().toLowerCase();
    if (c === '' || c === '0' || c === 'q') return;

    if (c !== '1' && c !== '2' && c !== '3') {
      stdout.write('Invalid choice.\n');
      continue;
    }

    const targets = listInstalledAuditTargets(home);
    if (targets.length === 0) {
      stdout.write('No installed skills found to audit.\n');
      continue;
    }

    if (c === '1') {
      const results = [];
      for (const target of targets) {
        try {
          const res = auditInstalledStatic(home, target, {
            installedSkillsProvider: getInstalledSkillsMetadata,
          });
          results.push({
            ...res,
            lockUpdated: false,
            lockUpdateReason: 'static-only',
            error: null,
          });
        } catch (err) {
          results.push({
            skill: target,
            verdict: 'ERROR',
            mode: 'static-only',
            staticOnly: true,
            auditFile: null,
            lockUpdated: false,
            lockUpdateReason: null,
            warning: null,
            error: {
              code: err instanceof RsmError ? err.code : 'INTERNAL_ERROR',
              message: sanitizeTerminalText(err?.message || String(err)),
            },
          });
        }
      }
      const summary = summarizeAuditResults(results);
      stdout.write(`${formatAuditResultsHuman(results, summary)}\n`);
      continue;
    }

    if (c === '2') {
      targets.forEach((name, idx) => {
        stdout.write(`  ${idx + 1}. ${sanitizeTerminalText(name)}\n`);
      });
      const pick = await prompter.ask('Select skill number or name (blank cancels): ');
      if (pick === null) return;
      const trimmed = pick.trim();
      if (!trimmed) continue;

      let selected;
      if (/^\d+$/.test(trimmed)) {
        const idx = Number(trimmed) - 1;
        if (idx < 0 || idx >= targets.length) {
          stdout.write('Invalid selection.\n');
          continue;
        }
        selected = targets[idx];
      } else {
        selected = trimmed;
      }

      try {
        const res = await auditInstalledStandalone(home, selected, {
          env,
          pathEnv: env.PATH,
          installedSkillsProvider: getInstalledSkillsMetadata,
        });
        if (res.warning) {
          stdout.write(`${res.warning}\n`);
        }
        const meta = recordAuditMetadata(home, selected, {
          auditFile: res.auditFile,
          auditVerdict: res.verdict,
          expectedDigest: res.digest,
        });
        const item = {
          ...res,
          lockUpdated: meta.updated,
          lockUpdateReason: meta.reason,
          error: null,
        };
        const summary = summarizeAuditResults([item]);
        stdout.write(`${formatAuditResultsHuman([item], summary)}\n`);
        stdout.write(
          `Lock metadata: ${meta.updated ? 'updated' : `unchanged (${meta.reason})`}\n`
        );
      } catch (err) {
        const code = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
        stdout.write(`Error [${code}]: ${sanitizeTerminalText(err?.message || String(err))}\n`);
      }
      continue;
    }

    if (c === '3') {
      const results = [];
      let emittedWarning = false;
      let aborted = false;
      for (const target of targets) {
        try {
          const res = await auditInstalledStandalone(home, target, {
            env,
            pathEnv: env.PATH,
            installedSkillsProvider: getInstalledSkillsMetadata,
          });
          if (res.warning && !emittedWarning) {
            stdout.write(`${res.warning}\n`);
            emittedWarning = true;
          }
          const meta = recordAuditMetadata(home, target, {
            auditFile: res.auditFile,
            auditVerdict: res.verdict,
            expectedDigest: res.digest,
          });
          results.push({
            ...res,
            lockUpdated: meta.updated,
            lockUpdateReason: meta.reason,
            error: null,
          });
        } catch (err) {
          if (err instanceof RsmError && ABORT_AUDIT_CODES.has(err.code)) {
            stdout.write(`Error [${err.code}]: ${sanitizeTerminalText(err.message)}\n`);
            aborted = true;
            break;
          }
          results.push({
            skill: target,
            verdict: 'ERROR',
            mode: 'standalone',
            staticOnly: false,
            auditFile: null,
            lockUpdated: false,
            lockUpdateReason: null,
            warning: null,
            error: {
              code: err instanceof RsmError ? err.code : 'INTERNAL_ERROR',
              message: sanitizeTerminalText(err?.message || String(err)),
            },
          });
        }
      }
      if (!aborted) {
        const summary = summarizeAuditResults(results);
        stdout.write(`${formatAuditResultsHuman(results, summary)}\n`);
      }
    }
  }
}

async function interactiveManageMenu(home, prompter, stdout, env) {
  while (true) {
    stdout.write(
      [
        '',
        'Manage Skills',
        '1. List tracked and unmanaged skills',
        '2. Verify integrity',
        '3. Audit installed skills',
        '4. Adopt existing unmanaged skills',
        '5. Rollback a skill',
        '6. Remove a skill',
        '0. Back',
        '',
      ].join('\n')
    );
    const choice = await prompter.ask('Choose an option: ');
    if (choice === null) return;
    const c = choice.trim().toLowerCase();
    if (c === '0' || c === 'q' || c === '') return;

    try {
      if (c === '1') {
        const res = listSkills(home);
        stdout.write(`Tracked (${res.tracked.length}): ${res.tracked.map((s) => `${s.name}[${s.auditVerdict}]`).join(', ') || 'none'}\n`);
        stdout.write(`Unmanaged (${res.untracked.length}): ${res.untracked.join(', ') || 'none'}\n`);
      } else if (c === '2') {
        const res = verifySkills(home);
        stdout.write(`Verify: ${res.ok ? 'OK' : 'DRIFT/MISSING'} (${res.results.length} tracked, ${res.untracked.length} unmanaged)\n`);
        for (const r of res.results) {
          stdout.write(`  - ${r.name}: ${r.status}\n`);
        }
      } else if (c === '3') {
        await interactiveAuditMenu(home, prompter, stdout, env);
      } else if (c === '4') {
        const res = adoptSkills(home, { all: true });
        stdout.write(`Adopted ${res.adopted.length} skill(s); skipped ${res.skipped.length} already-tracked.\n`);
      } else if (c === '5') {
        const name = await prompter.ask('Skill name to rollback: ');
        if (!name || !name.trim()) continue;
        const backups = listBackups(home, name.trim());
        if (backups.length === 0) {
          stdout.write(`No backups available for '${name.trim()}'.\n`);
          continue;
        }
        stdout.write(`Available backups: ${backups.join(', ')}\n`);
        const rb = rollbackSkill(home, name.trim());
        stdout.write(`Rolled back ${rb.name} to ${rb.restoredBackup}\n`);
      } else if (c === '6') {
        const name = await prompter.ask('Skill name to remove: ');
        if (!name || !name.trim()) continue;
        const rem = removeSkill(home, name.trim());
        stdout.write(`Removed ${rem.name}${rem.backupId ? ` (backup: ${rem.backupId})` : ''}\n`);
      } else {
        stdout.write('Invalid choice.\n');
      }
    } catch (err) {
      stdout.write(`Error: ${sanitizeTerminalText(err?.message || String(err))}\n`);
    }
  }
}

function resolveMaybeLocalSource(raw, cwd) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.startsWith('-') || isRemoteGitUrl(raw)) {
    return raw;
  }
  return path.resolve(cwd, raw);
}

async function runInteractiveMenu(home, { stdin, stdout, env, cwd }) {
  const prompter = createPrompter(stdin, stdout);
  try {
    if (!loadConfig(home)) {
      await interactiveConfigureRunner(home, prompter, stdout, env);
    }

    while (true) {
      stdout.write(
        [
          '',
          'Riftspec Skills Manager',
          '1. Add Skills',
          '2. Update Skills',
          '3. Manage Skills',
          '4. Configure Model',
          '0. Exit',
          '',
        ].join('\n')
      );

      const choice = await prompter.ask('Select an option: ');
      if (choice === null) break;
      const c = choice.trim().toLowerCase();
      if (c === '0' || c === 'q') break;

      try {
        if (c === '1') {
          const src = await prompter.ask('Git URL or local path (blank cancels): ');
          if (src === null || !src.trim()) continue;
          await interactiveStageVetAndApprove(
            home,
            resolveMaybeLocalSource(src.trim(), cwd),
            {},
            prompter,
            stdout,
            env
          );
        } else if (c === '2') {
          const lock = readLock(home);
          const updates = checkUpdates(Object.values(lock.skills));
          const available = updates.filter((u) => u.status === 'update-available');
          if (available.length === 0) {
            stdout.write('All tracked skills are up to date.\n');
            continue;
          }
          available.forEach((u, idx) => {
            stdout.write(`  ${idx + 1}. ${u.name}: ${u.currentCommit} -> ${u.latestCommit}\n`);
          });
          const pick = await prompter.ask('Select skill number to update (blank cancels): ');
          if (pick === null || !pick.trim()) continue;
          const idx = Number.parseInt(pick.trim(), 10) - 1;
          if (!Number.isInteger(idx) || idx < 0 || idx >= available.length) {
            stdout.write('Invalid selection.\n');
            continue;
          }
          const entry = lock.skills[available[idx].name];
          await interactiveStageVetAndApprove(
            home,
            entry.source,
            { subpath: entry.subpath },
            prompter,
            stdout,
            env
          );
        } else if (c === '3') {
          await interactiveManageMenu(home, prompter, stdout, env);
        } else if (c === '4') {
          await interactiveConfigureRunner(home, prompter, stdout, env);
        } else {
          stdout.write('Invalid selection.\n');
        }
      } catch (err) {
        stdout.write(`Error: ${sanitizeTerminalText(err?.message || String(err))}\n`);
      }
    }
    return 0;
  } finally {
    prompter.close();
  }
}

export async function runCli(argv = [], io = {}) {
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = typeof io.cwd === 'string' && io.cwd.length > 0 ? path.resolve(io.cwd) : process.cwd();
  const isTTY =
    io.isTTY !== undefined ? Boolean(io.isTTY) : Boolean(stdin?.isTTY && stdout?.isTTY);

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    const wantsJson = Array.isArray(argv) && argv.includes('--json');
    return emitFailure('rsm', err, { json: wantsJson, stdout, stderr });
  }

  const { command, args, flags } = parsed;
  const json = Boolean(flags.json);

  if (flags.version) {
    const version = getPackageVersion();
    emitSuccess('version', { name: 'rsm', version }, `rsm ${version}\n`, { json, stdout });
    return 0;
  }

  if (flags.help) {
    const usage = getUsageText();
    emitSuccess('help', { usage }, usage, { json, stdout });
    return 0;
  }

  if (flags.home !== undefined && flags.home.trim().length === 0) {
    return emitFailure(
      command,
      new RsmError('INVALID_USAGE', 'Flag --home must not be empty', 2),
      { json, stdout, stderr }
    );
  }
  const explicitHome = flags.home !== undefined ? path.resolve(cwd, flags.home.trim()) : null;
  const home = resolveHome(explicitHome, env);

  // Bare `rsm`: interactive ONLY when TTY and no non-interactive override is active
  if (command === null) {
    const interactiveAllowed =
      isTTY &&
      env.CI !== '1' &&
      env.CI !== 'true' &&
      env.RSM_NON_INTERACTIVE !== '1' &&
      !flags.nonInteractive;

    if (!interactiveAllowed) {
      const err = new RsmError(
        'NON_INTERACTIVE',
        'Interactive mode requires a TTY without CI/RSM_NON_INTERACTIVE/--non-interactive. Run "rsm --help" for headless subcommands.',
        2
      );
      return emitFailure('rsm', err, { json, stdout, stderr });
    }
    return runInteractiveMenu(home, { stdin, stdout, env, cwd });
  }

  try {
    const timeoutMs = parseOptionalTimeoutMs(flags.timeoutMs);

    switch (command) {
      case 'list': {
        const res = listSkills(home);
        const lines = [
          `Tracked skills (${res.tracked.length}):`,
          ...(res.tracked.length > 0
            ? res.tracked.map(
                (s) =>
                  `  - ${s.name}  [${s.auditVerdict}]  ${s.commit}  (${s.sourceType}${s.present ? '' : ', MISSING'})`
              )
            : ['  (none)']),
          `Unmanaged skills (${res.untracked.length}):`,
          ...(res.untracked.length > 0 ? res.untracked.map((u) => `  - ${u}`) : ['  (none)']),
        ];
        emitSuccess('list', res, lines.join('\n'), { json, stdout });
        return 0;
      }

      case 'verify': {
        const target = args[0] ?? null;
        const res = verifySkills(home, target);
        const lines = res.results.map(
          (r) =>
            `${r.name}: ${r.status}` +
            (r.status === 'DRIFT'
              ? ` (modified=${r.modified.length}, added=${r.added.length}, missing=${r.missing.length})`
              : '')
        );
        if (res.untracked.length > 0) {
          lines.push(`Unmanaged: ${res.untracked.join(', ')}`);
        }
        if (res.ok) {
          emitSuccess('verify', res, lines.join('\n') || 'All tracked skills verified OK.', {
            json,
            stdout,
          });
          return 0;
        }
        if (json) {
          writeJson(stdout, {
            ok: false,
            command: 'verify',
            error: { code: 'VERIFY_DRIFT', message: 'One or more tracked skills failed integrity verification' },
            data: res,
          });
        } else {
          stdout.write(`${lines.join('\n')}\n`);
        }
        return 1;
      }

      case 'check': {
        const lock = readLock(home);
        let entries;
        if (args[0]) {
          validateSkillName(args[0]);
          if (!Object.prototype.hasOwnProperty.call(lock.skills, args[0])) {
            throw new RsmError('SKILL_NOT_FOUND', `Skill '${args[0]}' is not tracked`, 1);
          }
          entries = [lock.skills[args[0]]];
        } else {
          entries = Object.values(lock.skills);
        }
        const results = checkUpdates(entries, { timeoutMs: timeoutMs ?? undefined });
        const hasUnreachable = results.some((r) => r.status === 'unreachable');
        const lines =
          results.length > 0
            ? results.map(
                (r) =>
                  `${r.name}: ${r.status}` +
                  (r.status === 'update-available' ? ` (${r.currentCommit} -> ${r.latestCommit})` : '') +
                  (r.error ? ` — ${sanitizeTerminalText(r.error)}` : '')
              )
            : ['No tracked skills to check.'];
        const payload = { results };
        if (hasUnreachable) {
          if (json) {
            writeJson(stdout, {
              ok: false,
              command: 'check',
              error: { code: 'SOURCE_UNREACHABLE', message: 'One or more upstream sources are unreachable' },
              data: payload,
            });
          } else {
            stdout.write(`${lines.join('\n')}\n`);
          }
          return 1;
        }
        emitSuccess('check', payload, lines.join('\n'), { json, stdout });
        return 0;
      }

      case 'stage': {
        if (!args[0]) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm stage <source> [--subpath <p>] [--skill <name>] [--ref <ref>]', 2);
        }
        if (flags.skill !== undefined && flags.skill.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --skill must not be empty', 2);
        }
        if (flags.ref !== undefined && flags.ref.trim().length === 0) {
          throw new RsmError('INVALID_SOURCE', 'Flag --ref must not be empty', 2);
        }
        const res = stageSource(home, {
          source: resolveMaybeLocalSource(args[0], cwd),
          subpath: flags.subpath !== undefined ? flags.subpath : null,
          skill: flags.skill !== undefined ? flags.skill : null,
          ref: flags.ref !== undefined ? flags.ref : null,
          timeoutMs: timeoutMs ?? undefined,
          installedSkillsProvider: getInstalledSkillsMetadata,
        });
        if (res.status === 'multiple') {
          if (json) {
            writeJson(stdout, {
              ok: false,
              command: 'stage',
              error: {
                code: 'MULTIPLE_PACKAGES',
                message: 'Multiple skill packages discovered; specify --subpath or --skill',
              },
              data: res,
            });
          } else {
            stdout.write(`${formatMultiplePackagesHuman(res)}\n`);
          }
          return 2;
        }
        emitSuccess('stage', res, formatStagedHuman(res), { json, stdout });
        return 0;
      }

      case 'vet': {
        if (!args[0]) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm vet <name> [--runner <r> | --print-brief | --record <file>]', 2);
        }
        const hasRecord = flags.record !== undefined;
        if (flags.printBrief && hasRecord) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --print-brief and --record', 2);
        }
        if (hasRecord && flags.record.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --record requires a non-empty audit file path', 2);
        }
        const name = args[0];

        if (flags.printBrief) {
          const briefObj = printBrief(home, name);
          if (json) {
            writeJson(stdout, {
              ok: true,
              command: 'vet',
              brief: briefObj.brief,
              data: briefObj,
            });
          } else {
            stdout.write(briefObj.brief);
          }
          return 0;
        }

        const auditRes = hasRecord
          ? recordAudit(home, name, { filePath: path.resolve(cwd, flags.record) })
          : await vetStandalone(home, name, {
              runner: flags.runner !== undefined ? flags.runner : null,
              timeoutMs: timeoutMs ?? null,
              env,
              pathEnv: env.PATH,
            });

        if (auditRes.warning && !json) {
          stderr.write(`${auditRes.warning}\n`);
        }

        const human = [
          `Skill:   ${auditRes.skill}`,
          `Digest:  ${auditRes.digest}`,
          `Verdict: ${auditRes.verdict} (model: ${auditRes.modelVerdict}, static BLOCK: ${auditRes.staticBlockCount}, WARN: ${auditRes.staticWarnCount})`,
          `Audit:   ${auditRes.auditFile}`,
        ].join('\n');

        if (auditRes.verdict === 'BLOCK') {
          if (json) {
            writeJson(stdout, {
              ok: false,
              command: 'vet',
              error: { code: 'AUDIT_BLOCKED', message: `Audit verdict for '${name}' is BLOCK` },
              data: auditRes,
            });
          } else {
            stdout.write(`${human}\n`);
          }
          return 1;
        }
        emitSuccess('vet', auditRes, human, { json, stdout });
        return 0;
      }

      case 'audit': {
        const hasRecord = flags.record !== undefined;
        const hasRunner = flags.runner !== undefined;
        if (!flags.all && args.length === 0) {
          throw new RsmError(
            'INVALID_USAGE',
            'Usage: rsm audit [name... | --all] [--static-only] [--runner <r>] [--print-brief] [--record <file>] [--json]',
            2
          );
        }
        if (flags.all && args.length > 0) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine explicit skill names with --all', 2);
        }
        if (flags.printBrief && hasRecord) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --print-brief and --record', 2);
        }
        if (flags.printBrief && flags.staticOnly) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --print-brief and --static-only', 2);
        }
        if (hasRecord && flags.staticOnly) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --record and --static-only', 2);
        }
        if ((flags.staticOnly || flags.printBrief || hasRecord) && hasRunner) {
          throw new RsmError(
            'INVALID_USAGE',
            'Cannot combine --runner with --static-only, --print-brief, or --record',
            2
          );
        }
        if (hasRecord && flags.record.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --record requires a non-empty audit file path', 2);
        }
        if (hasRunner && flags.runner.trim().length === 0) {
          throw new RsmError('INVALID_RUNNER', 'Flag --runner must not be empty', 2);
        }
        if ((flags.printBrief || hasRecord) && (flags.all || args.length !== 1)) {
          throw new RsmError(
            'INVALID_USAGE',
            'Flags --print-brief and --record require exactly one explicit skill name',
            2
          );
        }

        let targets;
        if (flags.all) {
          targets = listInstalledAuditTargets(home);
        } else {
          const seen = new Set();
          targets = [];
          for (const rawName of args) {
            validateSkillName(rawName);
            if (!seen.has(rawName)) {
              seen.add(rawName);
              targets.push(rawName);
            }
          }
        }

        if (flags.printBrief) {
          const briefObj = printInstalledBrief(home, targets[0], {
            installedSkillsProvider: getInstalledSkillsMetadata,
          });
          if (json) {
            writeJson(stdout, {
              ok: true,
              command: 'audit',
              brief: briefObj.brief,
              data: briefObj,
            });
          } else {
            stdout.write(briefObj.brief);
          }
          return 0;
        }

        const mode = flags.staticOnly ? 'static-only' : hasRecord ? 'record' : 'standalone';
        const staticOnly = mode === 'static-only';

        if (targets.length === 0) {
          const emptyData = {
            mode,
            staticOnly,
            summary: { total: 0, pass: 0, warn: 0, block: 0, errors: 0 },
            results: [],
          };
          emitSuccess('audit', emptyData, 'No installed skills found to audit.', { json, stdout });
          return 0;
        }

        const results = [];
        let emittedWarning = false;

        for (const target of targets) {
          try {
            if (mode === 'static-only') {
              const res = auditInstalledStatic(home, target, {
                installedSkillsProvider: getInstalledSkillsMetadata,
              });
              results.push({
                ...res,
                lockUpdated: false,
                lockUpdateReason: 'static-only',
                error: null,
              });
            } else if (mode === 'record') {
              const res = recordInstalledAudit(home, target, {
                filePath: path.resolve(cwd, flags.record),
                installedSkillsProvider: getInstalledSkillsMetadata,
              });
              const meta = recordAuditMetadata(home, target, {
                auditFile: res.auditFile,
                auditVerdict: res.verdict,
                expectedDigest: res.digest,
              });
              results.push({
                ...res,
                lockUpdated: meta.updated,
                lockUpdateReason: meta.reason,
                error: null,
              });
            } else {
              const res = await auditInstalledStandalone(home, target, {
                runner: hasRunner ? flags.runner : null,
                timeoutMs: timeoutMs ?? null,
                env,
                pathEnv: env.PATH,
                installedSkillsProvider: getInstalledSkillsMetadata,
              });
              if (res.warning && !json && !emittedWarning) {
                stderr.write(`${res.warning}\n`);
                emittedWarning = true;
              }
              const meta = recordAuditMetadata(home, target, {
                auditFile: res.auditFile,
                auditVerdict: res.verdict,
                expectedDigest: res.digest,
              });
              results.push({
                ...res,
                lockUpdated: meta.updated,
                lockUpdateReason: meta.reason,
                error: null,
              });
            }
          } catch (err) {
            if (err instanceof RsmError && ABORT_AUDIT_CODES.has(err.code)) {
              throw err;
            }
            results.push({
              skill: target,
              verdict: 'ERROR',
              mode,
              staticOnly,
              auditFile: null,
              lockUpdated: false,
              lockUpdateReason: null,
              warning: null,
              error: {
                code: err instanceof RsmError ? err.code : 'INTERNAL_ERROR',
                message: sanitizeTerminalText(err?.message || String(err)),
              },
            });
          }
        }

        const summary = summarizeAuditResults(results);
        const data = { mode, staticOnly, summary, results };
        const human = formatAuditResultsHuman(results, summary);

        if (summary.block === 0 && summary.errors === 0) {
          emitSuccess('audit', data, human, { json, stdout });
          return 0;
        }

        const errCode =
          summary.block > 0
            ? 'AUDIT_BLOCKED'
            : results.length === 1 && results[0].error
              ? results[0].error.code
              : 'AUDIT_FAILED';
        const errMsg =
          summary.block > 0
            ? 'One or more audited skills returned BLOCK'
            : results.length === 1 && results[0].error
              ? results[0].error.message
              : 'One or more installed skills failed to audit';

        if (json) {
          writeJson(stdout, {
            ok: false,
            command: 'audit',
            error: { code: errCode, message: errMsg },
            data,
          });
        } else {
          stdout.write(`${human}\n`);
        }
        return 1;
      }

      case 'add': {
        if (!args[0]) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm add <source> [--subpath <p>] [--skill <name>] [--ref <ref>] [--runner <r>] [--no-vet]', 2);
        }
        if (flags.skill !== undefined && flags.skill.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --skill must not be empty', 2);
        }
        if (flags.ref !== undefined && flags.ref.trim().length === 0) {
          throw new RsmError('INVALID_SOURCE', 'Flag --ref must not be empty', 2);
        }
        const staged = stageSource(home, {
          source: resolveMaybeLocalSource(args[0], cwd),
          subpath: flags.subpath !== undefined ? flags.subpath : null,
          skill: flags.skill !== undefined ? flags.skill : null,
          ref: flags.ref !== undefined ? flags.ref : null,
          timeoutMs: timeoutMs ?? undefined,
          installedSkillsProvider: getInstalledSkillsMetadata,
        });
        if (staged.status === 'multiple') {
          if (json) {
            writeJson(stdout, {
              ok: false,
              command: 'add',
              error: {
                code: 'MULTIPLE_PACKAGES',
                message: 'Multiple skill packages discovered; specify --subpath or --skill',
              },
              data: staged,
            });
          } else {
            stdout.write(`${formatMultiplePackagesHuman(staged)}\n`);
          }
          return 2;
        }

        let audit = null;
        if (!flags.noVet) {
          audit = await vetStandalone(home, staged.name, {
            runner: flags.runner !== undefined ? flags.runner : null,
            timeoutMs: timeoutMs ?? null,
            env,
            pathEnv: env.PATH,
          });
          if (audit.warning && !json) {
            stderr.write(`${audit.warning}\n`);
          }
        }

        const isBlocked =
          (audit && audit.verdict === 'BLOCK') ||
          (!audit && staged.staticScan.blockCount > 0);
        const nextCommand = isBlocked
          ? `rsm apply ${staged.name} --commit ${staged.digest} --allow-block --reason "<reason>"`
          : `rsm apply ${staged.name} --commit ${staged.digest}`;

        const data = { staged, audit, nextCommand };
        const humanLines = [
          formatStagedHuman(staged),
          ...(audit
            ? [`Verdict: ${audit.verdict} (${audit.auditFile})`]
            : ['Vetting skipped (--no-vet). Run "rsm vet" before applying.']),
          `Next step (explicit approval required): ${nextCommand}`,
        ];

        if (audit && audit.verdict === 'BLOCK') {
          if (json) {
            writeJson(stdout, {
              ok: false,
              command: 'add',
              error: { code: 'AUDIT_BLOCKED', message: `Audit verdict for '${staged.name}' is BLOCK` },
              data,
            });
          } else {
            stdout.write(`${humanLines.join('\n')}\n`);
          }
          return 1;
        }

        emitSuccess('add', data, humanLines.join('\n'), { json, stdout });
        return 0;
      }

      case 'apply': {
        if (!args[0] || flags.commit === undefined || flags.commit.trim().length === 0) {
          throw new RsmError(
            'INVALID_USAGE',
            'Usage: rsm apply <name> --commit <digest> [--allow-block --reason "<text>"]',
            2
          );
        }
        const applied = applySkill(home, args[0], {
          commit: flags.commit,
          allowBlock: Boolean(flags.allowBlock),
          reason: flags.reason ?? null,
        });
        const human = [
          `Applied: ${applied.name}`,
          `Commit:  ${applied.commit}`,
          `Files:   ${Object.keys(applied.files).length}`,
          `Verdict: ${applied.auditVerdict}`,
          `Audit:   ${applied.auditFile}`,
          ...(applied.backupId ? [`Backup:  ${applied.backupId}`] : []),
        ].join('\n');
        emitSuccess('apply', applied, human, { json, stdout });
        return 0;
      }

      case 'adopt': {
        if (!flags.all && args.length === 0) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm adopt <name...> | rsm adopt --all', 2);
        }
        if (flags.source !== undefined && flags.source.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --source must not be empty', 2);
        }
        const res = adoptSkills(home, {
          names: args,
          all: Boolean(flags.all),
          source:
            flags.source !== undefined
              ? resolveMaybeLocalSource(flags.source.trim(), cwd)
              : null,
          subpath: flags.subpath !== undefined ? flags.subpath : null,
        });
        const human = [
          `Adopted (${res.adopted.length}): ${res.adopted.map((s) => s.name).join(', ') || 'none'}`,
          ...(res.skipped.length > 0 ? [`Skipped already-tracked (${res.skipped.length}): ${res.skipped.join(', ')}`] : []),
        ].join('\n');
        emitSuccess('adopt', res, human, { json, stdout });
        return 0;
      }

      case 'rollback': {
        if (!args[0]) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm rollback <name> [--backup <id>]', 2);
        }
        const res = rollbackSkill(home, args[0], {
          backup: flags.backup !== undefined ? flags.backup : null,
        });
        const human = [
          `Rolled back: ${res.name}`,
          `Restored backup: ${res.restoredBackup}`,
          ...(res.preRollbackBackup ? [`Pre-rollback backup: ${res.preRollbackBackup}`] : []),
          `Tracked: ${res.tracked ? 'yes' : 'no (restored prior untracked state)'}`,
        ].join('\n');
        emitSuccess('rollback', res, human, { json, stdout });
        return 0;
      }

      case 'remove': {
        if (!args[0]) {
          throw new RsmError('INVALID_USAGE', 'Usage: rsm remove <name>', 2);
        }
        const res = removeSkill(home, args[0]);
        const human = [
          `Removed: ${res.name}`,
          ...(res.backupId ? [`Retained backup: ${res.backupId}`] : []),
        ].join('\n');
        emitSuccess('remove', res, human, { json, stdout });
        return 0;
      }

      case 'config': {
        const hasWriteOnlyFlag =
          flags.mode !== undefined ||
          flags.harness !== undefined ||
          flags.model !== undefined ||
          flags.timeoutMs !== undefined;
        const hasMutating =
          hasWriteOnlyFlag ||
          flags.baseUrl !== undefined ||
          flags.apiKeyEnv !== undefined;

        if (flags.show && flags.detect) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --show and --detect', 2);
        }
        if (flags.show && hasMutating) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --show with configuration write flags', 2);
        }
        if (flags.detect && hasWriteOnlyFlag) {
          throw new RsmError(
            'INVALID_USAGE',
            'Cannot combine --detect with configuration write flags (--mode, --harness, --model, --timeout-ms)',
            2
          );
        }

        if (flags.detect) {
          if (flags.baseUrl !== undefined && flags.baseUrl.trim().length === 0) {
            throw new RsmError('INVALID_USAGE', 'Flag --base-url must not be empty', 2);
          }
          const runners = await detectRunners({
            pathEnv: env.PATH,
            httpBaseUrl: flags.baseUrl !== undefined ? flags.baseUrl : null,
            apiKeyEnv: flags.apiKeyEnv !== undefined ? flags.apiKeyEnv : null,
            env,
          });
          const lines = runners.map(
            (r) =>
              `${r.id} [${r.isolationLevel}] — ${r.available ? 'available' : 'not found'}` +
              (r.executablePath ? ` (${r.executablePath})` : '') +
              (r.baseUrl ? ` (${r.baseUrl})` : '')
          );
          emitSuccess('config', { runners }, lines.join('\n'), { json, stdout });
          return 0;
        }

        if (flags.show || !hasMutating) {
          const current = loadConfig(home);
          if (!current) {
            emitSuccess(
              'config',
              { configured: false, config: null },
              'No vetting runner configured.',
              { json, stdout }
            );
            return 0;
          }
          const isolationLevel =
            current.mode === 'http'
              ? 'toolless-http'
              : CLI_ADAPTERS[current.cli?.harness]?.isolationLevel ?? null;
          emitSuccess(
            'config',
            { configured: true, isolationLevel, config: current },
            JSON.stringify(current, null, 2),
            { json, stdout }
          );
          return 0;
        }

        const existing = loadConfig(home);
        const mode = flags.mode !== undefined ? flags.mode : existing?.mode;
        if (mode !== 'cli' && mode !== 'http') {
          throw new RsmError('INVALID_USAGE', 'Config requires --mode cli or --mode http', 2);
        }

        let nextConfig;
        if (mode === 'cli') {
          if (flags.harness !== undefined && flags.harness.trim().length === 0) {
            throw new RsmError('INVALID_USAGE', 'Flag --harness must not be empty', 2);
          }
          const harness = flags.harness !== undefined ? flags.harness : existing?.cli?.harness ?? null;
          if (!harness) {
            throw new RsmError('INVALID_USAGE', '--mode cli requires --harness <id>', 2);
          }
          const sameHarness = existing?.cli?.harness === harness;
          nextConfig = {
            mode: 'cli',
            timeoutMs: timeoutMs ?? existing?.timeoutMs ?? 120_000,
            cli: {
              harness,
              model:
                flags.model !== undefined
                  ? (flags.model.trim() || null)
                  : (sameHarness ? existing?.cli?.model ?? null : null),
              customArgs: sameHarness ? existing?.cli?.customArgs ?? null : null,
            },
            http: existing?.http ?? { baseUrl: null, model: null, apiKeyEnv: null },
          };
        } else {
          if (flags.baseUrl !== undefined && flags.baseUrl.trim().length === 0) {
            throw new RsmError('INVALID_USAGE', 'Flag --base-url must not be empty', 2);
          }
          if (flags.model !== undefined && flags.model.trim().length === 0) {
            throw new RsmError('INVALID_USAGE', 'Flag --model must not be empty for HTTP mode', 2);
          }
          const baseUrl = flags.baseUrl !== undefined ? flags.baseUrl : existing?.http?.baseUrl ?? null;
          const model = flags.model !== undefined ? flags.model : existing?.http?.model ?? null;
          if (!baseUrl || !model) {
            throw new RsmError(
              'INVALID_USAGE',
              '--mode http requires --base-url <url> and --model <model>',
              2
            );
          }
          nextConfig = {
            mode: 'http',
            timeoutMs: timeoutMs ?? existing?.timeoutMs ?? 120_000,
            cli: existing?.cli ?? { harness: null, model: null, customArgs: null },
            http: {
              baseUrl,
              model,
              apiKeyEnv:
                flags.apiKeyEnv !== undefined ? flags.apiKeyEnv : existing?.http?.apiKeyEnv ?? null,
            },
          };
        }

        const saved = saveConfig(home, nextConfig);
        const isolationLevel =
          saved.mode === 'http'
            ? 'toolless-http'
            : CLI_ADAPTERS[saved.cli.harness].isolationLevel;
        const warning =
          isolationLevel === 'cli-best-effort' ? getBestEffortWarning(saved.cli.harness) : null;

        if (warning && !json) {
          stderr.write(`${warning}\n`);
        }

        emitSuccess(
          'config',
          { configured: true, isolationLevel, warning, config: saved },
          `Saved runner config: mode=${saved.mode}, isolationLevel=${isolationLevel}`,
          { json, stdout }
        );
        return 0;
      }

      default:
        throw new RsmError('INVALID_USAGE', `Unknown command: ${command}`, 2);
    }
  } catch (err) {
    return emitFailure(command, err, { json, stdout, stderr });
  }
}
