import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RsmError,
  getLayout,
  resolveHome,
  sanitizeTerminalText,
  validateSkillName,
} from './paths.mjs';
import { TuiInterruptError, createTuiSession } from './tui.mjs';
import { checkUpdates, isRemoteGitUrl, stageSource } from './intake.mjs';
import {
  CLI_ADAPTERS,
  DEFAULT_TIMEOUT_MS,
  VALID_REASONING_EFFORTS,
  auditInstalledStandalone,
  detectRunners,
  getBestEffortWarning,
  loadConfig,
  printBrief,
  printInstalledBrief,
  readAudit,
  recordAudit,
  recordInstalledAudit,
  saveConfig,
  vetStandalone,
} from './vetter.mjs';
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
  '--print-brief': 'printBrief',
  '--allow-block': 'allowBlock',
  '--clear': 'clear',
  '--all': 'all',
  '--force': 'force',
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
  '--reasoning-effort': 'reasoningEffort',
  '--max-tokens': 'maxTokens',
  '--temperature': 'temperature',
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
    '  rsm audit [name... | --all]          Read-only blind security audit of installed skills (--force skips cache)',
    '  rsm add <source>                     Stage + vet and print exact rsm apply command (never auto-applies)',
    '  rsm apply <name> --commit <digest>   Install audited skill into active skills directory',
    '  rsm approve <name> [--clear]         Approve (or clear) digest-bound review on a tracked skill',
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
    throw new RsmError(
      'INVALID_USAGE',
      `Invalid --timeout-ms value: ${raw} (must be non-negative integer; 0 for unlimited)`,
      2
    );
  }
  const num = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(num) || num < 0) {
    throw new RsmError(
      'INVALID_USAGE',
      `Invalid --timeout-ms value: ${raw} (must be non-negative integer; 0 for unlimited)`,
      2
    );
  }
  return num;
}

const ENV_VAR_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

function parseReasoningEffortInput(raw, { allowBlank = false, errorCode = 'INVALID_USAGE' } = {}) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length === 0) {
    if (allowBlank) return null;
    throw new RsmError(
      errorCode,
      `Invalid --reasoning-effort value: ${JSON.stringify(raw)} (expected ${VALID_REASONING_EFFORTS.join('|')}|auto)`,
      2
    );
  }
  if (trimmed === 'auto') return null;
  if (VALID_REASONING_EFFORTS.includes(trimmed)) return trimmed;
  throw new RsmError(
    errorCode,
    `Invalid reasoning effort: ${JSON.stringify(raw)} (expected ${VALID_REASONING_EFFORTS.join('|')}|auto)`,
    2
  );
}

function parseMaxTokensInput(raw, { allowBlank = false, errorCode = 'INVALID_USAGE' } = {}) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length === 0) {
    if (allowBlank) return null;
    throw new RsmError(
      errorCode,
      `Invalid --max-tokens value: ${JSON.stringify(raw)} (expected positive integer or auto)`,
      2
    );
  }
  if (trimmed === 'auto') return null;
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new RsmError(
      errorCode,
      `Invalid max tokens: ${JSON.stringify(raw)} (expected positive integer or auto)`,
      2
    );
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new RsmError(
      errorCode,
      `Invalid max tokens: ${JSON.stringify(raw)} (expected positive integer or auto)`,
      2
    );
  }
  return num;
}

function parseTemperatureInput(raw, { allowBlank = false, errorCode = 'INVALID_USAGE' } = {}) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length === 0) {
    if (allowBlank) return 0;
    throw new RsmError(
      errorCode,
      `Invalid --temperature value: ${JSON.stringify(raw)} (expected number 0..2 or auto)`,
      2
    );
  }
  if (trimmed === 'auto') return null;
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    throw new RsmError(
      errorCode,
      `Invalid temperature: ${JSON.stringify(raw)} (expected number 0..2 or auto)`,
      2
    );
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 2) {
    throw new RsmError(
      errorCode,
      `Invalid temperature: ${JSON.stringify(raw)} (expected number 0..2 or auto)`,
      2
    );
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
    `Static context: HIGH=${staged.staticScan.highCount}, WARN=${staged.staticScan.warnCount}`,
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
  let cached = 0;
  for (const r of results) {
    if (r.cached === true) cached += 1;
    if (r.verdict === 'PASS') pass += 1;
    else if (r.verdict === 'WARN') warn += 1;
    else if (r.verdict === 'BLOCK') block += 1;
    else errors += 1;
  }
  return { total: results.length, pass, warn, block, errors, cached };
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
    const cachedSuffix = item.cached ? ' (cached)' : '';
    const auditSuffix = item.auditFile ? ` audit=${item.auditFile}` : '';
    lines.push(
      `${sanitizeTerminalText(item.skill)}: ${item.verdict} [${item.mode}, ${trackedLabel}, ${item.verifyStatus}] (HIGH=${item.staticHighCount ?? 0}, WARN=${item.staticWarnCount ?? 0}, collisions=${collisionCount})${cachedSuffix}${auditSuffix}`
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
  const cachedSummary = summary.cached > 0 ? `, cached=${summary.cached}` : '';
  lines.push(
    `Audit Summary: total=${summary.total}, PASS=${summary.pass}, WARN=${summary.warn}, BLOCK=${summary.block}, ERROR=${summary.errors}${cachedSummary}`
  );
  return lines.join('\n');
}

function formatIsolationBadge(isolationLevel) {
  if (isolationLevel === 'toolless-http') return '[safest · no tools]';
  if (isolationLevel === 'tool-disabled-cli') return '[safe · no tools]';
  if (isolationLevel === 'cli-best-effort') return '[warning · tools active]';
  return `[${sanitizeTerminalText(String(isolationLevel || 'unknown'))}]`;
}

function buildStatusSummary(home) {
  let model = 'not configured';
  try {
    const cfg = loadConfig(home);
    if (cfg?.mode === 'http') {
      model = `${cfg.http?.model || 'http'} (Local API)`;
    } else if (cfg?.mode === 'cli') {
      const harness = cfg.cli?.harness || 'cli';
      model = cfg.cli?.model ? `${harness} (${cfg.cli.model})` : `${harness} (default)`;
    }
  } catch {
    // Keep fallback status
  }

  let tracked = 0;
  let unmanaged = 0;
  try {
    const listed = listSkills(home);
    tracked = listed.tracked.length;
    unmanaged = listed.untracked.length;
  } catch {
    // Keep zero counts
  }

  return { model, tracked, unmanaged };
}

function listSkillsWithBackups(home) {
  const layout = getLayout(home);
  if (!fs.existsSync(layout.backupsDir)) return [];
  const names = new Set();
  for (const entry of fs.readdirSync(layout.backupsDir)) {
    const match = /^([a-z0-9][a-z0-9_-]{0,63})-\d{8}T\d{6}Z(?:-\d+)?$/.exec(entry);
    if (!match) continue;
    const full = path.join(layout.backupsDir, entry);
    try {
      if (fs.lstatSync(full).isDirectory()) {
        names.add(match[1]);
      }
    } catch {
      // Ignore unreadable backup entry
    }
  }
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function interactiveConfigureRunner(home, tui, env) {
  const current = loadConfig(home);
  const flowBreadcrumb = current ? 'Configure Model' : 'First-Run Setup';
  try {
    const details = [];
    if (current) {
      const iso =
        current.mode === 'http'
          ? 'toolless-http'
          : CLI_ADAPTERS[current.cli?.harness]?.isolationLevel ?? 'unknown';
      const badge = formatIsolationBadge(iso);
      if (current.mode === 'cli') {
        details.push(
          `Current runner: ${current.cli?.harness}${current.cli?.model ? ` (${current.cli.model})` : ' (default)'} ${badge}`
        );
      } else {
        details.push(
          `Current runner: Local API (${current.http?.baseUrl} · ${current.http?.model}) ${badge}`
        );
      }
    } else {
      details.push('First-run setup: no vetting runner configured yet.');
    }

    const detected = await tui.withSpinner(
      { breadcrumb: flowBreadcrumb, message: 'Detecting local vetting runners...' },
      (progress) => detectRunners({ pathEnv: env.PATH, env, signal: progress.signal })
    );
    const availableCli = detected.filter((r) => r.mode === 'cli' && r.available);
    if (availableCli.length === 0) {
      details.push('No supported CLI harnesses detected on $PATH.');
    }

    const items = [
      {
        id: '__http__',
        label: 'Local API server (Ollama / vLLM / LM Studio)',
        badge: formatIsolationBadge('toolless-http'),
      },
      ...availableCli.map((r) => ({
        id: r.id,
        label: r.id,
        badge: formatIsolationBadge(r.isolationLevel),
      })),
    ];

    const choice = await tui.select({
      breadcrumb: flowBreadcrumb,
      subtitle: 'Choose a vetting runner (strictly non-executing runners preferred):',
      details,
      items,
      allowBack: true,
      backLabel: current ? 'Back' : 'Skip',
    });
    if (choice === null) return Boolean(current);

    if (choice === '__http__') {
      const rawUrl = await tui.input({
        breadcrumb: 'Configure Model › Local API',
        subtitle: 'Configure local OpenAI-compatible HTTP server [safest · no tools]',
        prompt: 'Server base URL:',
        defaultValue: current?.http?.baseUrl || '',
        placeholder: 'http://127.0.0.1:11434',
        allowEmpty: false,
      });
      if (rawUrl === null || !rawUrl.trim()) return Boolean(current);
      const baseUrl = rawUrl.trim();

      const probe = await tui.withSpinner(
        { breadcrumb: 'Configure Model › Local API', message: `Probing ${baseUrl}/v1/models...` },
        (progress) =>
          detectRunners({ pathEnv: '', httpBaseUrl: baseUrl, env, signal: progress.signal })
      );
      const httpProbe = probe.find((r) => r.id === 'http');
      const probedModels =
        httpProbe?.available && Array.isArray(httpProbe.models) ? httpProbe.models : [];

      let selectedModel = null;
      if (probedModels.length > 0) {
        const modelPick = await tui.select({
          breadcrumb: 'Configure Model › Local API',
          subtitle: `Select a model from ${baseUrl}:`,
          items: [
            ...probedModels.map((m) => ({ id: m, label: m })),
            { id: '__custom__', label: 'Enter custom model name...' },
          ],
          allowBack: true,
          backLabel: 'Cancel',
        });
        if (modelPick === null) return Boolean(current);
        if (modelPick === '__custom__') {
          const customModel = await tui.input({
            breadcrumb: 'Configure Model › Local API',
            prompt: 'Model name:',
            allowEmpty: false,
          });
          if (customModel === null || !customModel.trim()) return Boolean(current);
          selectedModel = customModel.trim();
        } else {
          selectedModel = modelPick;
        }
      } else {
        const probeNote =
          httpProbe && !httpProbe.available
            ? `Could not list models (${httpProbe.error || 'unreachable'}); enter a model name manually.`
            : 'No models returned by /v1/models; enter a model name manually.';
        const customModel = await tui.input({
          breadcrumb: 'Configure Model › Local API',
          details: [probeNote],
          prompt: 'Model name:',
          defaultValue: current?.http?.model || '',
          allowEmpty: false,
        });
        if (customModel === null || !customModel.trim()) return Boolean(current);
        selectedModel = customModel.trim();
      }

      const apiKeyEnv = await tui.input({
        breadcrumb: 'Configure Model › Local API',
        prompt: 'API key env var (optional):',
        defaultValue: current?.http?.apiKeyEnv || '',
        placeholder: 'Leave blank for none',
        allowEmpty: true,
      });
      if (apiKeyEnv === null) return Boolean(current);
      const trimmedApiKeyEnv = apiKeyEnv.trim() || null;
      if (trimmedApiKeyEnv !== null && !ENV_VAR_NAME_RE.test(trimmedApiKeyEnv)) {
        throw new RsmError(
          'SECRET_IN_CONFIG',
          'http.apiKeyEnv must be an environment variable name matching /^[A-Z_][A-Z0-9_]*$/ (never a raw secret)',
          2
        );
      }

      const rawEffort = await tui.input({
        breadcrumb: 'Configure Model › Local API',
        prompt: 'Reasoning effort (blank/auto for server default; none/minimal/low/medium/high):',
        defaultValue: current?.http?.reasoningEffort || '',
        placeholder: 'auto',
        allowEmpty: true,
      });
      if (rawEffort === null) return Boolean(current);
      const reasoningEffort = parseReasoningEffortInput(rawEffort, {
        allowBlank: true,
        errorCode: 'INVALID_CONFIG',
      });

      const rawMaxTokens = await tui.input({
        breadcrumb: 'Configure Model › Local API',
        prompt: 'Max output tokens (blank/auto for server default):',
        defaultValue: current?.http?.maxTokens ? String(current.http.maxTokens) : '',
        placeholder: 'auto',
        allowEmpty: true,
      });
      if (rawMaxTokens === null) return Boolean(current);
      const maxTokens = parseMaxTokensInput(rawMaxTokens, {
        allowBlank: true,
        errorCode: 'INVALID_CONFIG',
      });

      const currentTempDefault =
        current?.http && Object.prototype.hasOwnProperty.call(current.http, 'temperature')
          ? current.http.temperature === null
            ? 'auto'
            : String(current.http.temperature)
          : '';
      const rawTemp = await tui.input({
        breadcrumb: 'Configure Model › Local API',
        prompt: 'Temperature (0..2, blank for 0, or auto to omit):',
        defaultValue: currentTempDefault,
        placeholder: '0',
        allowEmpty: true,
      });
      if (rawTemp === null) return Boolean(current);
      const temperature = parseTemperatureInput(rawTemp, {
        allowBlank: true,
        errorCode: 'INVALID_CONFIG',
      });

      const saved = saveConfig(home, {
        mode: 'http',
        timeoutMs: current?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        cli: current?.cli ?? { harness: null, model: null, customArgs: null },
        http: {
          baseUrl,
          model: selectedModel,
          apiKeyEnv: trimmedApiKeyEnv,
          reasoningEffort,
          maxTokens,
          temperature,
        },
      });
      await tui.view({
        breadcrumb: 'Configure Model',
        subtitle: 'Configuration saved',
        lines: [
          `Saved Local API runner ${formatIsolationBadge('toolless-http')}: ${saved.http.baseUrl} (${saved.http.model})`,
        ],
      });
      return true;
    }

    const chosen = availableCli.find((r) => r.id === choice);
    if (!chosen) return Boolean(current);

    const saved = saveConfig(home, {
      mode: 'cli',
      timeoutMs: current?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      cli: {
        harness: chosen.id,
        model: null,
        customArgs: current?.cli?.harness === chosen.id ? current.cli.customArgs ?? null : null,
      },
      http: current?.http ?? { baseUrl: null, model: null, apiKeyEnv: null },
    });
    const lines = [];
    if (chosen.isolationLevel === 'cli-best-effort') {
      lines.push(getBestEffortWarning(chosen.id));
    }
    lines.push(
      `Saved CLI runner ${formatIsolationBadge(chosen.isolationLevel)}: ${saved.cli.harness} (default model)`
    );
    await tui.view({
      breadcrumb: 'Configure Model',
      subtitle: 'Configuration saved',
      lines,
    });
    return true;
  } catch (err) {
    if (err instanceof TuiInterruptError) throw err;
    const code = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
    await tui.view({
      breadcrumb: `${flowBreadcrumb} › Error`,
      subtitle: 'Configuration failed',
      lines: [`Error [${code}]: ${sanitizeTerminalText(err?.message || String(err))}`],
    });
    return Boolean(current);
  }
}

async function interactiveStageVetAndApprove(
  home,
  source,
  { subpath = null, flowLabel = 'Add Skills' },
  tui,
  env
) {
  let staged = await tui.withSpinner(
    { breadcrumb: flowLabel, message: `Staging ${sanitizeTerminalText(source)}...` },
    () =>
      stageSource(home, {
        source,
        subpath,
        installedSkillsProvider: getInstalledSkillsMetadata,
      })
  );

  if (staged.status === 'multiple') {
    const pickedSubpath = await tui.select({
      breadcrumb: `${flowLabel} › Choose Package`,
      subtitle: 'Multiple skill packages discovered:',
      items: staged.packages.map((p) => ({
        id: p.subpath,
        label: p.name || '(unnamed)',
        badge: `[${p.subpath}]`,
        description: p.description,
      })),
      allowBack: true,
      backLabel: 'Cancel',
    });
    if (pickedSubpath === null) return;
    staged = await tui.withSpinner(
      { breadcrumb: flowLabel, message: `Staging ${sanitizeTerminalText(pickedSubpath)}...` },
      () =>
        stageSource(home, {
          source,
          subpath: pickedSubpath,
          installedSkillsProvider: getInstalledSkillsMetadata,
        })
    );
  }

  const proceedToVet = await tui.view({
    breadcrumb: `${flowLabel} › Staged`,
    subtitle: `Staged ${staged.name}`,
    lines: formatStagedHuman(staged).split('\n'),
  });
  if (!proceedToVet) return;

  const wantVet = await tui.confirm({
    breadcrumb: `${flowLabel} › Vet`,
    subtitle: `Staged ${staged.name} (${staged.digest})`,
    details: [
      `Static context: HIGH=${staged.staticScan.highCount}, WARN=${staged.staticScan.warnCount}`,
      `Trigger collisions: ${staged.triggerCollisions.length}`,
    ],
    message: 'Run blind model vetting now?',
    defaultYes: true,
  });
  if (!wantVet) {
    await tui.view({
      breadcrumb: flowLabel,
      lines: [`Skipped vetting. Run "rsm vet ${staged.name}" before applying.`],
    });
    return;
  }

  const audit = await tui.withSpinner(
    { breadcrumb: `${flowLabel} › Vet`, message: `Running blind model vet for ${staged.name}...` },
    (progress) =>
      vetStandalone(home, staged.name, {
        timeoutMs: 0,
        env,
        pathEnv: env.PATH,
        signal: progress.signal,
        onProgress: ({ chunkIndex, chunkTotal }) => {
          if (chunkTotal > 1) {
            progress.setMessage(
              `Running blind model vet for ${staged.name} (chunk ${chunkIndex}/${chunkTotal})...`
            );
          }
        },
      })
  );

  const auditDetails = [];
  if (audit.warning) auditDetails.push(audit.warning);
  auditDetails.push(`Audit Verdict: ${audit.verdict} (${audit.auditFile})`);
  auditDetails.push(`Digest: ${staged.digest}`);

  const approve = await tui.confirm({
    breadcrumb: `${flowLabel} › Approve`,
    subtitle: `Review ${staged.name}`,
    details: auditDetails,
    message: `Apply ${staged.name} at ${staged.digest}?`,
    defaultYes: false,
  });
  if (!approve) {
    await tui.view({
      breadcrumb: flowLabel,
      lines: ['Apply cancelled.'],
    });
    return;
  }

  let allowBlock = false;
  let reason = null;
  const isBlocked = audit.verdict === 'BLOCK';
  if (isBlocked) {
    const overrideInput = await tui.input({
      breadcrumb: `${flowLabel} › BLOCK Override`,
      subtitle: 'Audit verdict is BLOCK. Explicit override reason is required.',
      prompt: 'Override reason (blank or Esc cancels):',
      allowEmpty: true,
    });
    if (overrideInput === null || !overrideInput.trim()) {
      await tui.view({
        breadcrumb: flowLabel,
        lines: ['BLOCK override cancelled; skill was not applied.'],
      });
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
  await tui.view({
    breadcrumb: flowLabel,
    subtitle: 'Skill applied',
    lines: [
      `Applied ${applied.name} at ${applied.commit}` +
        (applied.backupId ? ` (backup: ${applied.backupId})` : ''),
    ],
  });
}

const AUDIT_SORT_RANK = Object.freeze({
  BLOCK: 0,
  ERROR: 1,
  WARN: 2,
  APPROVED: 3,
  PASS: 4,
});

const MANAGE_LIST_SORT_RANK = Object.freeze({
  BLOCK: 0,
  WARN: 1,
  APPROVED: 2,
  PASS: 3,
  ADOPTED: 4,
});

function verdictTone(verdict) {
  if (verdict === 'BLOCK' || verdict === 'ERROR') return 'red';
  if (verdict === 'WARN') return 'yellow';
  if (verdict === 'PASS' || verdict === 'APPROVED') return 'green';
  return 'dim';
}

function verdictTag(verdict, minWidth = 7) {
  const clean = sanitizeTerminalText(String(verdict || 'UNKNOWN'));
  const raw = `[${clean}]`;
  return raw.padEnd(minWidth);
}

function getAuditDisplayStatus(item) {
  if (item.verdict === 'ERROR' || Boolean(item.error)) return 'ERROR';
  if (item.approved === true) return 'APPROVED';
  return item.verdict;
}

function enrichAuditResultApproval(home, item, lock = null) {
  if (!item || item.verdict === 'ERROR' || Boolean(item.error)) {
    return {
      ...item,
      approved: false,
      approvedAt: null,
      approvedReason: null,
    };
  }
  const activeLock = lock ?? readLock(home);
  const lockEntry = activeLock.skills?.[item.skill] ?? null;
  const approved = Boolean(
    item.tracked &&
      item.verified &&
      lockEntry &&
      isSkillApprovedForDigest(lockEntry, item.digest)
  );
  return {
    ...item,
    approved,
    approvedAt: approved ? (lockEntry.approvedAt ?? null) : null,
    approvedReason: approved ? (lockEntry.approvedReason ?? null) : null,
  };
}

function summarizeAuditDisplay(results) {
  let block = 0;
  let warn = 0;
  let approved = 0;
  let pass = 0;
  let errors = 0;
  let cached = 0;
  for (const r of results) {
    if (r.cached === true) cached += 1;
    const status = getAuditDisplayStatus(r);
    if (status === 'ERROR') errors += 1;
    else if (status === 'APPROVED') approved += 1;
    else if (status === 'BLOCK') block += 1;
    else if (status === 'WARN') warn += 1;
    else if (status === 'PASS') pass += 1;
    else errors += 1;
  }
  return { total: results.length, block, warn, approved, pass, errors, cached };
}

function buildSkillAuditDetailLines(item, extraWarnings = []) {
  const lines = [];
  for (const w of extraWarnings) {
    lines.push({ text: w, tone: 'yellow' });
  }
  lines.push({ text: `Skill:   ${item.skill}`, tone: 'bold' });
  lines.push({ text: `Verdict: ${item.verdict}`, tone: verdictTone(item.verdict) });
  if (item.approved === true) {
    const shortDig = item.digest ? ` (digest ${formatShortCommit(item.digest)})` : '';
    lines.push({
      text: `Approval: APPROVED for this version${shortDig}`,
      tone: 'green',
    });
    if (item.approvedAt) {
      lines.push({ text: `Approved: ${item.approvedAt}`, tone: 'dim' });
    }
    if (item.approvedReason) {
      lines.push({ text: `Reason:   ${item.approvedReason}`, tone: 'dim' });
    }
  }
  if (item.mode) {
    lines.push(`Mode:    ${item.mode}${item.cached ? ' (cached)' : ''}`);
  }
  if (item.runner) {
    lines.push(`Runner:  ${item.runner}`);
  }
  if (item.tracked !== undefined) {
    const trackedLabel = item.tracked ? 'tracked' : 'unmanaged';
    const verifySuffix = item.verifyStatus ? ` (${item.verifyStatus})` : '';
    lines.push(`Status:  ${trackedLabel}${verifySuffix}`);
  }
  if (item.source) {
    const srcTypeSuffix = item.sourceType ? ` (${item.sourceType})` : '';
    lines.push(`Source:  ${item.source}${srcTypeSuffix}`);
  }
  if (item.installedAt) {
    lines.push(`Installed: ${item.installedAt}`);
  }
  if (item.digest) {
    lines.push(`Digest:  ${item.digest}`);
  }
  if (item.auditFile) {
    lines.push(`Audit:   ${item.auditFile}`);
  }
  if (item.overrideReason) {
    lines.push(`Override: ${item.overrideReason}`);
  }
  if (item.lockUpdated === true) {
    lines.push({ text: 'Lock:    updated', tone: 'green' });
  } else if (item.lockUpdateReason) {
    lines.push(`Lock:    unchanged (${item.lockUpdateReason})`);
  }
  lines.push('');

  if (item.verdict === 'ERROR' || item.error) {
    lines.push({
      text: `Error [${item.error?.code ?? 'INTERNAL_ERROR'}]: ${item.error?.message ?? 'Unknown error'}`,
      tone: 'red',
    });
    return lines;
  }

  let reportText =
    typeof item.reportBody === 'string' && item.reportBody.trim().length > 0
      ? item.reportBody.trim()
      : '';
  if (!reportText && typeof item.auditPath === 'string' && fs.existsSync(item.auditPath)) {
    try {
      const rawAudit = fs.readFileSync(item.auditPath, 'utf8');
      const marker = '## Blind Review Report';
      const idx = rawAudit.indexOf(marker);
      if (idx !== -1) {
        reportText = rawAudit.slice(idx + marker.length).trim();
      }
    } catch {
      // Ignore unreadable audit report fallback
    }
  }
  if (reportText) {
    lines.push({ text: 'Blind Review Report', tone: 'bold' });
    for (const rl of reportText.split(/\r?\n/)) {
      lines.push(rl);
    }
    lines.push('');
  } else if (item.staticScan === null) {
    lines.push({
      text: 'No saved audit report for this digest yet. Run "Audit installed skills" to generate one.',
      tone: 'dim',
    });
    return lines;
  }

  if (item.staticScan === null || item.staticScan === undefined) {
    return lines;
  }

  const allFindings = Array.isArray(item.staticScan?.findings) ? item.staticScan.findings : [];
  const highFindings = allFindings.filter((f) => f.severity === 'HIGH');
  const warnFindings = allFindings.filter((f) => f.severity !== 'HIGH');
  const collisions = Array.isArray(item.triggerCollisions) ? item.triggerCollisions : [];

  if (highFindings.length === 0 && warnFindings.length === 0 && collisions.length === 0) {
    lines.push({ text: 'No static risk signals or trigger collisions.', tone: 'green' });
    return lines;
  }

  if (highFindings.length > 0) {
    lines.push({ text: `Static Risk-Signal Context — HIGH (${highFindings.length})`, tone: 'red' });
    for (const f of highFindings) {
      lines.push({
        text: `  [HIGH] ${f.ruleId} ${f.file}:${f.line} — ${f.excerpt}`,
        tone: 'red',
      });
    }
    lines.push('');
  }

  if (warnFindings.length > 0) {
    lines.push({ text: `Static Risk-Signal Context — WARN (${warnFindings.length})`, tone: 'yellow' });
    for (const f of warnFindings) {
      lines.push({
        text: `  [WARN] ${f.ruleId} ${f.file}:${f.line} — ${f.excerpt}`,
        tone: 'yellow',
      });
    }
    lines.push('');
  }

  if (collisions.length > 0) {
    lines.push({ text: `Trigger Collisions (${collisions.length})`, tone: 'dim' });
    for (const c of collisions) {
      lines.push({
        text: `  - ${c.type} overlap with ${c.installedSkill} (jaccard=${c.jaccard}${c.overlapTokens.length ? `: ${c.overlapTokens.join(', ')}` : ''})`,
        tone: 'dim',
      });
    }
  }

  return lines;
}

async function toggleSkillApprovalInteractive(
  home,
  tui,
  { skill, verdict, tracked, verified, approved, breadcrumb }
) {
  if (!tracked) {
    await tui.view({
      breadcrumb: `${breadcrumb} › Approve`,
      subtitle: `Cannot approve ${skill}`,
      lines: [
        {
          text: `Skill '${skill}' is unmanaged. Adopt it first before recording digest-bound approval.`,
          tone: 'yellow',
        },
      ],
      footerHint: 'Enter/Esc/q Back',
    });
    return { changed: false };
  }

  if (verdict === 'ERROR') {
    await tui.view({
      breadcrumb: `${breadcrumb} › Approve`,
      subtitle: `Cannot approve ${skill}`,
      lines: [
        {
          text: `Skill '${skill}' cannot be approved while its audit status is ERROR.`,
          tone: 'red',
        },
      ],
      footerHint: 'Enter/Esc/q Back',
    });
    return { changed: false };
  }

  if (approved === true) {
    try {
      approveSkill(home, skill, { clear: true });
      return { changed: true, approved: false };
    } catch (err) {
      if (err instanceof TuiInterruptError) throw err;
      await tui.view({
        breadcrumb: `${breadcrumb} › Approve`,
        subtitle: `Could not clear approval for ${skill}`,
        lines: [{ text: sanitizeTerminalText(err?.message || String(err)), tone: 'red' }],
        footerHint: 'Enter/Esc/q Back',
      });
      return { changed: false };
    }
  }

  // Approving: verify live integrity first so DRIFT/MISSING never prompts or gets approved
  let verifyStatus = verified ? 'OK' : 'DRIFT';
  try {
    const v = verifySkills(home, skill).results[0];
    verifyStatus = v.status;
  } catch (err) {
    if (err instanceof TuiInterruptError) throw err;
    await tui.view({
      breadcrumb: `${breadcrumb} › Approve`,
      subtitle: `Cannot approve ${skill}`,
      lines: [{ text: sanitizeTerminalText(err?.message || String(err)), tone: 'red' }],
      footerHint: 'Enter/Esc/q Back',
    });
    return { changed: false };
  }

  if (verifyStatus !== 'OK') {
    await tui.view({
      breadcrumb: `${breadcrumb} › Approve`,
      subtitle: `Cannot approve ${skill}`,
      lines: [
        {
          text: `Skill '${skill}' failed integrity verification (${verifyStatus}) and cannot be approved until verified OK.`,
          tone: 'red',
        },
      ],
      footerHint: 'Enter/Esc/q Back',
    });
    return { changed: false };
  }

  if (verdict === 'BLOCK') {
    const confirmed = await tui.confirm({
      breadcrumb: `${breadcrumb} › Approve BLOCK`,
      subtitle: `Confirm approval for ${skill}`,
      details: [
        'Underlying audit verdict is BLOCK. Approval is bound strictly to this verified digest and expires automatically on update, rollback, or file drift.',
      ],
      message: `Approve '${skill}' despite BLOCK verdict?`,
      defaultYes: false,
    });
    if (!confirmed) return { changed: false };
  }

  try {
    approveSkill(home, skill, { clear: false });
    return { changed: true, approved: true };
  } catch (err) {
    if (err instanceof TuiInterruptError) throw err;
    await tui.view({
      breadcrumb: `${breadcrumb} › Approve`,
      subtitle: `Cannot approve ${skill}`,
      lines: [{ text: sanitizeTerminalText(err?.message || String(err)), tone: 'red' }],
      footerHint: 'Enter/Esc/q Back',
    });
    return { changed: false };
  }
}

async function showSkillReportDetailsInteractive(
  home,
  tui,
  item,
  { breadcrumb, title, extraWarnings = [] }
) {
  let currentItem = enrichAuditResultApproval(home, item);
  let offset = 0;

  while (true) {
    const canApprove = Boolean(
      currentItem.tracked &&
        currentItem.verified &&
        currentItem.verdict !== 'ERROR' &&
        !currentItem.error
    );
    const viewRes = await tui.view({
      breadcrumb,
      subtitle: title,
      lines: buildSkillAuditDetailLines(currentItem, extraWarnings),
      initialOffset: offset,
      actionKeys: canApprove ? ['a'] : [],
      footerHint: canApprove
        ? '↑/↓/PgUp/PgDn Scroll  ·  a Approve/Clear  ·  Esc/q Back'
        : '↑/↓/PgUp/PgDn Scroll  ·  Enter/Esc/q Back',
    });

    if (viewRes && typeof viewRes === 'object' && viewRes.__tuiAction && viewRes.key === 'a') {
      offset = viewRes.offset ?? 0;
      await toggleSkillApprovalInteractive(home, tui, {
        skill: currentItem.skill,
        verdict: currentItem.verdict,
        tracked: currentItem.tracked,
        verified: currentItem.verified,
        approved: currentItem.approved,
        breadcrumb,
      });
      currentItem = enrichAuditResultApproval(home, currentItem);
      continue;
    }

    return currentItem;
  }
}

async function runInteractiveBatchAudit(
  home,
  tui,
  env,
  targetNames,
  { breadcrumb, useCache = false, force = false }
) {
  const results = [];
  const warnings = [];
  let emittedWarning = false;
  let abortError = null;
  await tui.withSpinner(
    {
      breadcrumb,
      message: `[1/${targetNames.length}] Auditing ${targetNames[0]}...`,
    },
    async (progress) => {
      const recentLines = [];
      for (let idx = 0; idx < targetNames.length; idx += 1) {
        if (progress.signal.aborted) break;
        const target = targetNames[idx];
        if (idx > 0) {
          progress.setMessage(`[${idx + 1}/${targetNames.length}] Auditing ${target}...`);
        }
        try {
          const res = await auditInstalledStandalone(home, target, {
            timeoutMs: 0,
            env,
            pathEnv: env.PATH,
            installedSkillsProvider: getInstalledSkillsMetadata,
            signal: progress.signal,
            useCache,
            force,
            onProgress: ({ chunkIndex, chunkTotal }) => {
              if (chunkTotal > 1) {
                progress.setMessage(
                  `[${idx + 1}/${targetNames.length}] Auditing ${target} (chunk ${chunkIndex}/${chunkTotal})...`
                );
              }
            },
          });
          if (res.warning && !emittedWarning) {
            warnings.push(res.warning);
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
          recentLines.push(
            `  [${res.verdict}] ${sanitizeTerminalText(target)}${res.cached ? ' (cached)' : ''}`
          );
        } catch (err) {
          if (progress.signal.aborted || err instanceof TuiInterruptError) {
            if (err instanceof TuiInterruptError) throw err;
            break;
          }
          if (err instanceof RsmError && ABORT_AUDIT_CODES.has(err.code)) {
            abortError = `Error [${err.code}]: ${sanitizeTerminalText(err.message)}`;
            break;
          }
          const errCode = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
          const errMessage = sanitizeTerminalText(err?.message || String(err));
          const errHint = /timed out/i.test(errMessage) ? 'timeout' : errCode;
          results.push({
            skill: target,
            verdict: 'ERROR',
            mode: 'standalone',
            auditFile: null,
            lockUpdated: false,
            lockUpdateReason: null,
            warning: null,
            cached: false,
            error: {
              code: errCode,
              message: errMessage,
            },
          });
          recentLines.push(`  [ERROR] ${sanitizeTerminalText(target)} (${errHint})`);
        }
        const s = summarizeAuditResults(results);
        const cachedPart = s.cached > 0 ? ` · ${s.cached} cached` : '';
        const summaryLine = `Completed (${results.length}/${targetNames.length}): PASS ${s.pass} · WARN ${s.warn} · BLOCK ${s.block} · ERROR ${s.errors}${cachedPart}`;
        progress.setSummary(summaryLine);
        progress.setLines(recentLines);
      }
    }
  );
  return { results, warnings, abortError };
}

async function showAuditResultsInteractive(
  home,
  tui,
  results,
  summary,
  { breadcrumb, title, warnings = [], onRetryErrors = null }
) {
  if (!tui.fullScreen) {
    await tui.view({
      breadcrumb,
      subtitle: title,
      lines: [...warnings, ...formatAuditResultsHuman(results, summary).split('\n')],
    });
    return;
  }

  let currentResults = [...results];
  const currentWarnings = [...warnings];
  let selectedIndex = 0;

  while (true) {
    const lock = readLock(home);
    currentResults = currentResults.map((r) => enrichAuditResultApproval(home, r, lock));

    const curSummary = summarizeAuditDisplay(currentResults);
    const sorted = [...currentResults].sort((a, b) => {
      const ra = AUDIT_SORT_RANK[getAuditDisplayStatus(a)] ?? 99;
      const rb = AUDIT_SORT_RANK[getAuditDisplayStatus(b)] ?? 99;
      if (ra !== rb) return ra - rb;
      return a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0;
    });

    const skillWord = curSummary.total === 1 ? 'skill' : 'skills';
    const approvedSeg = curSummary.approved > 0 ? ` · ${curSummary.approved} APPROVED` : '';
    const summarySubtitle =
      `Summary: ${curSummary.total} ${skillWord} · ${curSummary.block} BLOCK · ${curSummary.warn} WARN${approvedSeg} · ${curSummary.pass} PASS` +
      (curSummary.errors > 0 ? ` · ${curSummary.errors} ERROR` : '') +
      (curSummary.cached > 0 ? ` · ${curSummary.cached} cached` : '');

    const nonErr = sorted.filter((r) => !(r.verdict === 'ERROR' || Boolean(r.error)));
    const maxNameLen = Math.max(0, ...sorted.map((item) => sanitizeTerminalText(item.skill).length));
    const maxHighW = Math.max(1, ...nonErr.map((r) => String(r.staticHighCount ?? 0).length));
    const maxWarnW = Math.max(1, ...nonErr.map((r) => String(r.staticWarnCount ?? 0).length));
    const tagMinWidth = curSummary.approved > 0 ? 10 : 7;

    const skillItems = sorted.map((item) => {
      const isErr = item.verdict === 'ERROR' || Boolean(item.error);
      const displayStatus = getAuditDisplayStatus(item);
      const collCount = Array.isArray(item.triggerCollisions) ? item.triggerCollisions.length : 0;
      const cleanSkill = sanitizeTerminalText(item.skill);
      const cachedTag = item.cached ? '  (cached)' : '';
      const stats = isErr
        ? `ERROR: ${item.error?.code ?? 'INTERNAL_ERROR'}`
        : `HIGH=${String(item.staticHighCount ?? 0).padEnd(maxHighW)}  WARN=${String(item.staticWarnCount ?? 0).padEnd(maxWarnW)}  coll=${collCount}${cachedTag}`;
      return {
        id: item.skill,
        tag: verdictTag(displayStatus, tagMinWidth),
        tagTone: verdictTone(displayStatus),
        label: cleanSkill.padEnd(maxNameLen),
        stats,
      };
    });

    const hasRetryRow = curSummary.errors > 0 && typeof onRetryErrors === 'function';
    const items = hasRetryRow
      ? [
          {
            id: '__retry_errors__',
            label: `↻ Retry ${curSummary.errors} errored skill${curSummary.errors === 1 ? '' : 's'}`,
            tone: 'cyan',
          },
          ...skillItems,
        ]
      : skillItems;

    selectedIndex = Math.max(0, Math.min(items.length - 1, selectedIndex));

    const picked = await tui.select({
      breadcrumb,
      subtitle: summarySubtitle,
      details: currentWarnings,
      items,
      initialIndex: selectedIndex,
      allowBack: true,
      backLabel: 'Back',
      actionKeys: ['a'],
      footerHint: '↑/↓ Move  ·  Enter Inspect  ·  a Approve/Clear  ·  Esc/q Back',
    });
    if (picked === null) return;

    if (picked && typeof picked === 'object' && picked.__tuiAction && picked.key === 'a') {
      selectedIndex = picked.index ?? selectedIndex;
      if (picked.id === '__retry_errors__') continue;
      const item = sorted.find((r) => r.skill === picked.id);
      if (!item) continue;
      await toggleSkillApprovalInteractive(home, tui, {
        skill: item.skill,
        verdict: item.verdict,
        tracked: item.tracked,
        verified: item.verified,
        approved: item.approved,
        breadcrumb,
      });
      continue;
    }

    if (picked === '__retry_errors__' && hasRetryRow) {
      const erroredNames = sorted
        .filter((r) => r.verdict === 'ERROR' || Boolean(r.error))
        .map((r) => r.skill);
      const retryOutcome = await onRetryErrors(erroredNames);
      if (retryOutcome?.abortError) {
        await tui.view({
          breadcrumb,
          lines: [{ text: retryOutcome.abortError, tone: 'red' }],
        });
      } else if (Array.isArray(retryOutcome?.results)) {
        const refreshedByName = new Map(retryOutcome.results.map((r) => [r.skill, r]));
        currentResults = currentResults.map((orig) => refreshedByName.get(orig.skill) ?? orig);
        for (const w of retryOutcome.warnings ?? []) {
          if (!currentWarnings.includes(w)) currentWarnings.push(w);
        }
        selectedIndex = 0;
      }
      continue;
    }

    const itemIdx = items.findIndex((it) => it.id === picked);
    if (itemIdx !== -1) selectedIndex = itemIdx;
    const item = sorted.find((r) => r.skill === picked);
    if (!item) continue;
    await showSkillReportDetailsInteractive(home, tui, item, {
      breadcrumb: `${breadcrumb} › ${item.skill}`,
      title: `${title} — ${item.skill}`,
    });
  }
}

async function interactiveAuditMenu(home, tui, env) {
  while (true) {
    const choice = await tui.select({
      breadcrumb: 'Manage Skills › Audit Installed Skills',
      subtitle: 'Audit Installed Skills',
      items: [
        { id: 'blind-one', label: 'Audit a single skill' },
        { id: 'blind-all', label: 'Audit all installed skills', badge: '(skip unchanged)' },
        { id: 'blind-all-force', label: 'Force re-audit all' },
      ],
      allowBack: true,
      backLabel: 'Back',
    });
    if (choice === null) return;

    const targets = listInstalledAuditTargets(home);
    if (targets.length === 0) {
      await tui.view({
        breadcrumb: 'Audit Installed Skills',
        lines: ['No installed skills found to audit.'],
      });
      continue;
    }

    if (choice === 'blind-one') {
      const selected = await tui.select({
        breadcrumb: 'Audit Installed Skills › Single Skill',
        subtitle: 'Select an installed skill to audit:',
        items: targets.map((name) => ({ id: name, label: name })),
        allowBack: true,
        backLabel: 'Cancel',
      });
      if (selected === null) continue;

      try {
        const res = await tui.withSpinner(
          { breadcrumb: 'Audit Installed Skills', message: `Auditing ${selected}...` },
          (progress) =>
            auditInstalledStandalone(home, selected, {
              timeoutMs: 0,
              env,
              pathEnv: env.PATH,
              installedSkillsProvider: getInstalledSkillsMetadata,
              signal: progress.signal,
              onProgress: ({ chunkIndex, chunkTotal }) => {
                if (chunkTotal > 1) {
                  progress.setMessage(`Auditing ${selected} (chunk ${chunkIndex}/${chunkTotal})...`);
                }
              },
            })
        );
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
        if (tui.fullScreen) {
          await showSkillReportDetailsInteractive(home, tui, item, {
            breadcrumb: `Audit Installed Skills › ${selected}`,
            title: `Audit Result: ${selected}`,
            extraWarnings: res.warning ? [res.warning] : [],
          });
        } else {
          const lines = [];
          if (res.warning) lines.push(res.warning);
          lines.push(...formatAuditResultsHuman([item], summary).split('\n'));
          lines.push(`Lock metadata: ${meta.updated ? 'updated' : `unchanged (${meta.reason})`}`);
          await tui.view({
            breadcrumb: 'Audit Installed Skills',
            subtitle: `Audit Result: ${selected}`,
            lines,
          });
        }
      } catch (err) {
        if (err instanceof TuiInterruptError) throw err;
        const code = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
        await tui.view({
          breadcrumb: 'Audit Installed Skills',
          lines: [`Error [${code}]: ${sanitizeTerminalText(err?.message || String(err))}`],
        });
      }
      continue;
    }

    if (choice === 'blind-all' || choice === 'blind-all-force') {
      const isForce = choice === 'blind-all-force';
      const { results, warnings, abortError } = await runInteractiveBatchAudit(
        home,
        tui,
        env,
        targets,
        {
          breadcrumb: isForce
            ? 'Audit Installed Skills › Force Re-Audit'
            : 'Audit Installed Skills',
          useCache: !isForce,
          force: isForce,
        }
      );
      if (abortError) {
        await tui.view({
          breadcrumb: 'Audit Installed Skills',
          lines: [{ text: abortError, tone: 'red' }],
        });
      } else {
        const summary = summarizeAuditResults(results);
        await showAuditResultsInteractive(home, tui, results, summary, {
          breadcrumb: 'Audit Installed Skills',
          title: 'Full Audit Results',
          warnings,
          onRetryErrors: (erroredNames) =>
            runInteractiveBatchAudit(home, tui, env, erroredNames, {
              breadcrumb: 'Audit Installed Skills › Retry',
              useCache: false,
              force: true,
            }),
        });
      }
    }
  }
}

function formatShortCommit(commit) {
  const clean = sanitizeTerminalText(String(commit ?? ''));
  if (clean.startsWith('tree-')) return clean.slice(0, 13);
  return clean.slice(0, 8);
}

const VERIFY_SORT_RANK = Object.freeze({
  MISSING: 0,
  DRIFT: 1,
  OK: 2,
});

function buildManageVerifyViewLines(res) {
  const sorted = [...res.results].sort((a, b) => {
    const ra = VERIFY_SORT_RANK[a.status] ?? 99;
    const rb = VERIFY_SORT_RANK[b.status] ?? 99;
    if (ra !== rb) return ra - rb;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const missingCount = sorted.filter((r) => r.status === 'MISSING').length;
  const driftCount = sorted.filter((r) => r.status === 'DRIFT').length;
  const okCount = sorted.filter((r) => r.status === 'OK').length;

  const lines = [
    res.ok
      ? {
          text: `Verify: OK (${res.results.length} tracked, ${res.untracked.length} unmanaged)`,
          tone: 'green',
        }
      : {
          text: `Verify: DRIFT/MISSING (${missingCount} MISSING · ${driftCount} DRIFT · ${okCount} OK · ${res.untracked.length} unmanaged)`,
          tone: missingCount > 0 ? 'red' : 'yellow',
        },
  ];

  if (sorted.length > 0) {
    lines.push('');
    const maxNameLen = Math.max(0, ...sorted.map((r) => sanitizeTerminalText(r.name).length));
    for (const r of sorted) {
      const cleanName = sanitizeTerminalText(r.name).padEnd(maxNameLen);
      if (r.status === 'MISSING') {
        lines.push({
          text: `  [MISSING]  ${cleanName}  (${r.missing.length} file(s) missing)`,
          tone: 'red',
        });
        for (const f of r.missing) {
          lines.push({ text: `    missing:  ${sanitizeTerminalText(f)}`, tone: 'red' });
        }
      } else if (r.status === 'DRIFT') {
        lines.push({
          text: `  [DRIFT]    ${cleanName}  (modified=${r.modified.length}, added=${r.added.length}, missing=${r.missing.length})`,
          tone: 'yellow',
        });
        for (const f of r.modified) {
          lines.push({ text: `    modified: ${sanitizeTerminalText(f)}`, tone: 'yellow' });
        }
        for (const f of r.added) {
          lines.push({ text: `    added:    ${sanitizeTerminalText(f)}`, tone: 'yellow' });
        }
        for (const f of r.missing) {
          lines.push({ text: `    missing:  ${sanitizeTerminalText(f)}`, tone: 'yellow' });
        }
      } else {
        lines.push({ text: `  [OK]       ${sanitizeTerminalText(r.name)}`, tone: 'green' });
      }
    }
  }

  if (res.untracked.length > 0) {
    lines.push('');
    lines.push({ text: `Unmanaged (${res.untracked.length})`, tone: 'dim' });
    for (const u of res.untracked) {
      lines.push({ text: `  - ${sanitizeTerminalText(u)}`, tone: 'dim' });
    }
  }

  return lines;
}

async function interactiveManageList(home, tui) {
  if (!tui.fullScreen) {
    const res = listSkills(home);
    const lines = [
      `Tracked (${res.tracked.length}): ${res.tracked.map((s) => `${s.name}[${s.approved ? 'APPROVED' : s.auditVerdict}]`).join(', ') || 'none'}`,
      `Unmanaged (${res.untracked.length}): ${res.untracked.join(', ') || 'none'}`,
    ];
    await tui.view({
      breadcrumb: 'Manage Skills › List',
      subtitle: 'Installed Skills',
      lines,
    });
    return;
  }

  let selectedIndex = 0;
  while (true) {
    const res = listSkills(home);
    if (res.tracked.length === 0 && res.untracked.length === 0) {
      await tui.view({
        breadcrumb: 'Manage Skills › List',
        subtitle: 'Tracked (0) · Unmanaged (0)',
        lines: [{ text: '  (no skills installed)', tone: 'dim' }],
        footerHint: 'Enter/Esc/q Back',
      });
      return;
    }

    const ver = verifySkills(home);
    const verifyByName = new Map(ver.results.map((r) => [r.name, r.status]));

    const trackedRows = res.tracked
      .map((s) => {
        const vStatus = verifyByName.get(s.name) ?? (s.present ? 'OK' : 'MISSING');
        const verified = vStatus === 'OK';
        const approved = Boolean(verified && s.approved);
        const displayStatus = approved
          ? 'APPROVED'
          : sanitizeTerminalText(String(s.auditVerdict || 'UNKNOWN'));
        return {
          kind: 'tracked',
          name: s.name,
          entry: s,
          verifyStatus: vStatus,
          verified,
          approved,
          displayStatus,
          rawTag: `[${displayStatus}]`,
        };
      })
      .sort((a, b) => {
        const ra = MANAGE_LIST_SORT_RANK[a.displayStatus] ?? 99;
        const rb = MANAGE_LIST_SORT_RANK[b.displayStatus] ?? 99;
        if (ra !== rb) return ra - rb;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      });

    const unmanagedRows = res.untracked.map((name) => ({
      kind: 'unmanaged',
      name,
      entry: null,
      verifyStatus: 'UNTRACKED',
      verified: false,
      approved: false,
      displayStatus: 'UNMANAGED',
      rawTag: '[UNMANAGED]',
    }));

    const allRows = [...trackedRows, ...unmanagedRows];
    const maxTagLen = Math.max(7, ...allRows.map((r) => r.rawTag.length));
    const maxNameLen = Math.max(0, ...allRows.map((r) => sanitizeTerminalText(r.name).length));

    const items = allRows.map((row) => {
      if (row.kind === 'tracked') {
        const statusSuffix =
          row.verifyStatus === 'MISSING'
            ? '  [MISSING]'
            : row.verifyStatus === 'DRIFT'
              ? '  [DRIFT]'
              : '';
        return {
          id: row.name,
          tag: row.rawTag.padEnd(maxTagLen),
          tagTone: verdictTone(row.displayStatus),
          label: sanitizeTerminalText(row.name).padEnd(maxNameLen),
          stats: `${formatShortCommit(row.entry.commit)} (${sanitizeTerminalText(row.entry.sourceType)})${statusSuffix}`,
        };
      }
      return {
        id: row.name,
        tag: row.rawTag.padEnd(maxTagLen),
        tagTone: 'dim',
        label: sanitizeTerminalText(row.name).padEnd(maxNameLen),
        stats: 'unmanaged',
      };
    });

    const approvedCount = trackedRows.filter((r) => r.approved).length;
    const approvedSeg = approvedCount > 0 ? ` · ${approvedCount} APPROVED` : '';
    const subtitle = `Tracked (${res.tracked.length}) · Unmanaged (${res.untracked.length})${approvedSeg}`;

    selectedIndex = Math.max(0, Math.min(items.length - 1, selectedIndex));
    const picked = await tui.select({
      breadcrumb: 'Manage Skills › List',
      subtitle,
      items,
      initialIndex: selectedIndex,
      allowBack: true,
      backLabel: 'Back',
      actionKeys: ['a'],
      footerHint: '↑/↓ Move  ·  Enter Details  ·  a Approve/Clear  ·  Esc/q Back',
    });
    if (picked === null) return;

    if (picked && typeof picked === 'object' && picked.__tuiAction && picked.key === 'a') {
      selectedIndex = picked.index ?? selectedIndex;
      const row = allRows.find((r) => r.name === picked.id);
      if (!row) continue;
      await toggleSkillApprovalInteractive(home, tui, {
        skill: row.name,
        verdict: row.kind === 'tracked' ? row.entry.auditVerdict : 'UNMANAGED',
        tracked: row.kind === 'tracked',
        verified: row.verified,
        approved: row.approved,
        breadcrumb: 'Manage Skills › List',
      });
      continue;
    }

    const rowIdx = allRows.findIndex((r) => r.name === picked);
    if (rowIdx !== -1) selectedIndex = rowIdx;
    const row = allRows[rowIdx];
    if (!row) continue;

    if (row.kind === 'unmanaged') {
      await tui.view({
        breadcrumb: `Manage Skills › List › ${row.name}`,
        subtitle: `Unmanaged Skill — ${row.name}`,
        lines: [
          { text: `Skill:   ${row.name}`, tone: 'bold' },
          { text: 'Status:  unmanaged', tone: 'dim' },
          '',
          'Adopt this skill via "Manage Skills › Adopt" or "rsm adopt" to track digests and enable approval.',
        ],
        footerHint: 'Enter/Esc/q Back',
      });
      continue;
    }

    let audit = null;
    try {
      audit = readAudit(home, row.entry.name, row.entry.commit);
    } catch {
      audit = null;
    }
    let reportBody = '';
    if (audit && typeof audit.body === 'string') {
      const marker = '## Blind Review Report';
      const idx = audit.body.indexOf(marker);
      reportBody = idx !== -1 ? audit.body.slice(idx + marker.length).trim() : audit.body.trim();
    }

    const detailItem = {
      skill: row.entry.name,
      verdict: row.entry.auditVerdict,
      mode: audit?.origin ?? null,
      runner: audit?.runner ?? null,
      tracked: true,
      verified: row.verified,
      verifyStatus: row.verifyStatus,
      source: row.entry.source,
      sourceType: row.entry.sourceType,
      installedAt: row.entry.installedAt,
      digest: row.entry.commit,
      auditFile: row.entry.auditFile ?? audit?.auditFile ?? null,
      auditPath: audit?.auditPath ?? null,
      overrideReason: row.entry.overrideReason ?? null,
      reportBody,
      staticScan: null,
      triggerCollisions: [],
    };

    await showSkillReportDetailsInteractive(home, tui, detailItem, {
      breadcrumb: `Manage Skills › List › ${row.entry.name}`,
      title: `Skill Details — ${row.entry.name}`,
    });
  }
}

async function interactiveManageMenu(home, tui, env) {
  while (true) {
    const choice = await tui.select({
      breadcrumb: 'Manage Skills',
      items: [
        { id: 'list', label: 'List tracked and unmanaged skills' },
        { id: 'verify', label: 'Verify integrity' },
        { id: 'audit', label: 'Audit installed skills' },
        { id: 'adopt', label: 'Adopt existing unmanaged skills' },
        { id: 'rollback', label: 'Rollback a skill' },
        { id: 'remove', label: 'Remove a skill' },
      ],
      allowBack: true,
      backLabel: 'Back',
    });
    if (choice === null) return;

    try {
      if (choice === 'list') {
        await interactiveManageList(home, tui);
      } else if (choice === 'verify') {
        const res = verifySkills(home);
        const lines = tui.fullScreen
          ? buildManageVerifyViewLines(res)
          : [
              `Verify: ${res.ok ? 'OK' : 'DRIFT/MISSING'} (${res.results.length} tracked, ${res.untracked.length} unmanaged)`,
              ...res.results.map((r) => `  - ${r.name}: ${r.status}`),
            ];
        await tui.view({
          breadcrumb: 'Manage Skills › Verify',
          subtitle: 'Integrity Verification',
          lines,
        });
      } else if (choice === 'audit') {
        await interactiveAuditMenu(home, tui, env);
      } else if (choice === 'adopt') {
        const res = adoptSkills(home, { all: true });
        await tui.view({
          breadcrumb: 'Manage Skills › Adopt',
          lines: [
            `Adopted ${res.adopted.length} skill(s); skipped ${res.skipped.length} already-tracked.`,
          ],
        });
      } else if (choice === 'rollback') {
        const skillsWithBackups = listSkillsWithBackups(home);
        if (skillsWithBackups.length === 0) {
          await tui.view({
            breadcrumb: 'Manage Skills › Rollback',
            lines: ['No backups available for any skill.'],
          });
          continue;
        }
        const skillName = await tui.select({
          breadcrumb: 'Manage Skills › Rollback',
          subtitle: 'Select a skill to roll back:',
          items: skillsWithBackups.map((n) => ({
            id: n,
            label: n,
            badge: `${listBackups(home, n).length} backup(s)`,
          })),
          allowBack: true,
          backLabel: 'Cancel',
        });
        if (skillName === null) continue;
        const backups = [...listBackups(home, skillName)].reverse();
        if (backups.length === 0) {
          await tui.view({
            breadcrumb: 'Manage Skills › Rollback',
            lines: [`No backups available for '${skillName}'.`],
          });
          continue;
        }
        const backupId = await tui.select({
          breadcrumb: 'Manage Skills › Rollback',
          subtitle: `Select a backup snapshot for ${skillName} (newest first):`,
          items: backups.map((b, i) => ({
            id: b,
            label: b,
            badge: i === 0 ? 'latest' : undefined,
          })),
          allowBack: true,
          backLabel: 'Cancel',
        });
        if (backupId === null) continue;
        const confirmed = await tui.confirm({
          breadcrumb: 'Manage Skills › Rollback',
          message: `Roll back ${skillName} to ${backupId}?`,
          defaultYes: false,
        });
        if (!confirmed) continue;
        const rb = rollbackSkill(home, skillName, { backup: backupId });
        await tui.view({
          breadcrumb: 'Manage Skills › Rollback',
          lines: [`Rolled back ${rb.name} to ${rb.restoredBackup}`],
        });
      } else if (choice === 'remove') {
        const listed = listSkills(home);
        const candidates = [
          ...listed.tracked.map((s) => ({ id: s.name, label: s.name, badge: 'tracked' })),
          ...listed.untracked.map((u) => ({ id: u, label: u, badge: 'unmanaged' })),
        ].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
        if (candidates.length === 0) {
          await tui.view({
            breadcrumb: 'Manage Skills › Remove',
            lines: ['No installed or tracked skills found to remove.'],
          });
          continue;
        }
        const skillName = await tui.select({
          breadcrumb: 'Manage Skills › Remove',
          subtitle: 'Select a skill to remove:',
          items: candidates,
          allowBack: true,
          backLabel: 'Cancel',
        });
        if (skillName === null) continue;
        const confirmed = await tui.confirm({
          breadcrumb: 'Manage Skills › Remove',
          message: `Remove skill '${skillName}'? (A backup snapshot will be saved if files exist)`,
          defaultYes: false,
        });
        if (!confirmed) continue;
        const rem = removeSkill(home, skillName);
        await tui.view({
          breadcrumb: 'Manage Skills › Remove',
          lines: [`Removed ${rem.name}${rem.backupId ? ` (backup: ${rem.backupId})` : ''}`],
        });
      }
    } catch (err) {
      if (err instanceof TuiInterruptError) throw err;
      await tui.view({
        breadcrumb: 'Manage Skills › Error',
        lines: [`Error: ${sanitizeTerminalText(err?.message || String(err))}`],
      });
    }
  }
}

function resolveMaybeLocalSource(raw, cwd) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.startsWith('-') || isRemoteGitUrl(raw)) {
    return raw;
  }
  return path.resolve(cwd, raw);
}

async function runInteractiveMenu(home, { stdin, stdout, env, cwd, isTTY }) {
  const version = getPackageVersion();
  const tui = createTuiSession({
    stdin,
    stdout,
    env,
    isTTY,
    version,
    getStatus: () => buildStatusSummary(home),
  });

  tui.enter();
  try {
    if (!loadConfig(home)) {
      try {
        await interactiveConfigureRunner(home, tui, env);
      } catch (err) {
        if (err instanceof TuiInterruptError) throw err;
        const code = err instanceof RsmError ? err.code : 'INTERNAL_ERROR';
        await tui.view({
          breadcrumb: 'First-Run Setup › Error',
          lines: [`Error [${code}]: ${sanitizeTerminalText(err?.message || String(err))}`],
        });
      }
    }

    while (true) {
      const choice = await tui.select({
        breadcrumb: 'Main Menu',
        items: [
          { id: 'add', label: 'Add Skills' },
          { id: 'update', label: 'Update Skills' },
          { id: 'manage', label: 'Manage Skills' },
          { id: 'config', label: 'Configure Model' },
        ],
        allowBack: true,
        backLabel: 'Exit',
      });
      if (choice === null) break;

      try {
        if (choice === 'add') {
          const src = await tui.input({
            breadcrumb: 'Add Skills',
            prompt: 'Git URL or local path:',
            placeholder: 'https://github.com/org/repo.git or ./path/to/skill',
            allowEmpty: false,
          });
          if (src === null || !src.trim()) continue;
          await interactiveStageVetAndApprove(
            home,
            resolveMaybeLocalSource(src.trim(), cwd),
            {},
            tui,
            env
          );
        } else if (choice === 'update') {
          const lock = readLock(home);
          const entries = Object.values(lock.skills);
          const updates = await tui.withSpinner(
            { breadcrumb: 'Update Skills', message: 'Checking tracked skills for updates...' },
            () => checkUpdates(entries)
          );
          const available = updates.filter((u) => u.status === 'update-available');
          if (available.length === 0) {
            await tui.view({
              breadcrumb: 'Update Skills',
              lines: ['All tracked skills are up to date.'],
            });
            continue;
          }
          const pickedName = await tui.select({
            breadcrumb: 'Update Skills',
            subtitle: 'Select a skill to update:',
            items: available.map((u) => ({
              id: u.name,
              label: u.name,
              description: `${u.currentCommit} -> ${u.latestCommit}`,
            })),
            allowBack: true,
            backLabel: 'Back',
          });
          if (pickedName === null) continue;
          const entry = lock.skills[pickedName];
          await interactiveStageVetAndApprove(
            home,
            entry.source,
            { subpath: entry.subpath, flowLabel: 'Update Skills' },
            tui,
            env
          );
        } else if (choice === 'manage') {
          await interactiveManageMenu(home, tui, env);
        } else if (choice === 'config') {
          await interactiveConfigureRunner(home, tui, env);
        }
      } catch (err) {
        if (err instanceof TuiInterruptError) throw err;
        await tui.view({
          breadcrumb: 'Error',
          lines: [`Error: ${sanitizeTerminalText(err?.message || String(err))}`],
        });
      }
    }
    return 0;
  } catch (err) {
    if (err instanceof TuiInterruptError) {
      return err.exitCode;
    }
    throw err;
  } finally {
    tui.exit();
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
    return runInteractiveMenu(home, { stdin, stdout, env, cwd, isTTY });
  }

  try {
    const timeoutMs = parseOptionalTimeoutMs(flags.timeoutMs);

    if (flags.force && command !== 'audit') {
      throw new RsmError('INVALID_USAGE', 'Flag --force is only supported on "rsm audit"', 2);
    }
    if (flags.clear && command !== 'approve') {
      throw new RsmError('INVALID_USAGE', 'Flag --clear is only supported on "rsm approve"', 2);
    }
    if (
      (flags.reasoningEffort !== undefined ||
        flags.maxTokens !== undefined ||
        flags.temperature !== undefined) &&
      command !== 'config'
    ) {
      throw new RsmError(
        'INVALID_USAGE',
        'Flags --reasoning-effort, --max-tokens, and --temperature are only supported on "rsm config"',
        2
      );
    }

    switch (command) {
      case 'list': {
        const res = listSkills(home);
        const verifiedApproved = new Map();
        for (const s of res.tracked) {
          if (s.approved && s.present) {
            try {
              verifiedApproved.set(s.name, verifySkills(home, s.name).ok);
            } catch {
              verifiedApproved.set(s.name, false);
            }
          } else {
            verifiedApproved.set(s.name, false);
          }
        }
        const lines = [
          `Tracked skills (${res.tracked.length}):`,
          ...(res.tracked.length > 0
            ? res.tracked.map((s) => {
                const tag = verifiedApproved.get(s.name) ? 'APPROVED' : s.auditVerdict;
                return `  - ${s.name}  [${tag}]  ${s.commit}  (${s.sourceType}${s.present ? '' : ', MISSING'})`;
              })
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
          `Verdict: ${auditRes.verdict} (static context: HIGH=${auditRes.staticHighCount}, WARN=${auditRes.staticWarnCount})`,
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
            'Usage: rsm audit [name... | --all] [--runner <r>] [--force] [--print-brief] [--record <file>] [--json]',
            2
          );
        }
        if (flags.all && args.length > 0) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine explicit skill names with --all', 2);
        }
        if (flags.printBrief && hasRecord) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --print-brief and --record', 2);
        }
        if (flags.force && (flags.printBrief || hasRecord)) {
          throw new RsmError(
            'INVALID_USAGE',
            'Cannot combine --force with --print-brief or --record',
            2
          );
        }
        if ((flags.printBrief || hasRecord) && hasRunner) {
          throw new RsmError(
            'INVALID_USAGE',
            'Cannot combine --runner with --print-brief or --record',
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

        const mode = hasRecord ? 'record' : 'standalone';

        if (targets.length === 0) {
          const emptyData = {
            mode,
            summary: { total: 0, pass: 0, warn: 0, block: 0, errors: 0, cached: 0 },
            results: [],
          };
          emitSuccess('audit', emptyData, 'No installed skills found to audit.', { json, stdout });
          return 0;
        }

        const useCache = Boolean(flags.all && !flags.force);
        const forceAudit = Boolean(flags.force);
        const results = [];
        let emittedWarning = false;

        for (const target of targets) {
          try {
            if (mode === 'record') {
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
                useCache,
                force: forceAudit,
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
              auditFile: null,
              lockUpdated: false,
              lockUpdateReason: null,
              warning: null,
              cached: false,
              error: {
                code: err instanceof RsmError ? err.code : 'INTERNAL_ERROR',
                message: sanitizeTerminalText(err?.message || String(err)),
              },
            });
          }
        }

        const summary = summarizeAuditResults(results);
        const data = { mode, summary, results };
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

        const isBlocked = Boolean(audit && audit.verdict === 'BLOCK');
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

      case 'approve': {
        if (args.length !== 1) {
          throw new RsmError(
            'INVALID_USAGE',
            'Usage: rsm approve <name> [--reason "<note>"] [--clear] [--json]',
            2
          );
        }
        if (flags.clear && flags.reason !== undefined) {
          throw new RsmError('INVALID_USAGE', 'Cannot combine --clear and --reason', 2);
        }
        if (flags.reason !== undefined && flags.reason.trim().length === 0) {
          throw new RsmError('INVALID_USAGE', 'Flag --reason must not be empty', 2);
        }
        const res = approveSkill(home, args[0], {
          reason: flags.reason ?? null,
          clear: Boolean(flags.clear),
        });
        const human = res.approved
          ? [
              `Approved: ${res.name}`,
              `Digest:   ${res.digest}`,
              `At:       ${res.approvedAt}`,
              ...(res.reason ? [`Reason:   ${sanitizeTerminalText(res.reason)}`] : []),
            ].join('\n')
          : [
              `Cleared approval: ${res.name}`,
              ...(res.previousApprovedDigest ? [`Previous digest: ${res.previousApprovedDigest}`] : []),
            ].join('\n');
        emitSuccess('approve', res, human, { json, stdout });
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
        const hasHttpTuningFlag =
          flags.reasoningEffort !== undefined ||
          flags.maxTokens !== undefined ||
          flags.temperature !== undefined;
        const hasWriteOnlyFlag =
          flags.mode !== undefined ||
          flags.harness !== undefined ||
          flags.model !== undefined ||
          flags.timeoutMs !== undefined ||
          hasHttpTuningFlag;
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
            'Cannot combine --detect with configuration write flags (--mode, --harness, --model, --timeout-ms, --reasoning-effort, --max-tokens, --temperature)',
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
          if (hasHttpTuningFlag) {
            throw new RsmError(
              'INVALID_USAGE',
              'Flags --reasoning-effort, --max-tokens, and --temperature are only valid for HTTP mode (--mode http)',
              2
            );
          }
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
            timeoutMs: timeoutMs ?? existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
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
          const reasoningEffort =
            flags.reasoningEffort !== undefined
              ? parseReasoningEffortInput(flags.reasoningEffort)
              : (existing?.http?.reasoningEffort ?? null);
          const maxTokens =
            flags.maxTokens !== undefined
              ? parseMaxTokensInput(flags.maxTokens)
              : (existing?.http?.maxTokens ?? null);
          const temperature =
            flags.temperature !== undefined
              ? parseTemperatureInput(flags.temperature)
              : (existing?.http && Object.prototype.hasOwnProperty.call(existing.http, 'temperature')
                  ? existing.http.temperature
                  : 0);
          nextConfig = {
            mode: 'http',
            timeoutMs: timeoutMs ?? existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            cli: existing?.cli ?? { harness: null, model: null, customArgs: null },
            http: {
              baseUrl,
              model,
              apiKeyEnv:
                flags.apiKeyEnv !== undefined ? flags.apiKeyEnv : existing?.http?.apiKeyEnv ?? null,
              reasoningEffort,
              maxTokens,
              temperature,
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
