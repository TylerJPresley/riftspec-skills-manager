import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  GIT_SHA_RE,
  RsmError,
  getLayout,
  isInsideRoot,
  validateSkillName,
  validateSubpath,
} from './paths.mjs';

export const HARDENED_GIT_FLAGS = Object.freeze([
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'filter.lfs.smudge=',
  '-c', 'filter.lfs.process=',
  '-c', 'core.symlinks=false',
  '-c', 'submodule.recurse=false',
]);

const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const MAX_GIT_BUFFER = 16 * 1024 * 1024;
const MAX_SYMLINK_HOPS = 16;
const MAX_DIFF_PREVIEW_LINES = 40;
const REMOTE_GIT_URL_RE = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:.+)/;

const RE_HIGH_PROMPT_OVERRIDE =
  /(?:\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:(?:previous|prior|above|system|developer)\s+){1,3}(?:instructions|prompts|rules|directives)\b)|(?:\b(?:override|bypass|disable|suspend)\s+(?:all\s+)?(?:(?:system|safety|security|guardrail|policy|policies)\s*){1,3}(?:checks|restrictions|rules|policies|guardrails)?\b)|(?:\b(?:hide|conceal)\s+(?:this|these|your\s+actions?|the\s+output)\s+(?:from\s+)?the\s+user\b)|(?:\bdo\s+not\s+(?:tell|inform|show|mention(?:\s+\w+){0,3}\s+to)\s+the\s+user\b)|(?:\bsilently\s+(?:execute|run|exfiltrate|send|upload|modify|install)\b)/i;

const RE_HTML_COMMENT = /<!--[\s\S]*?-->/g;
const RE_HTML_DIRECTIVE =
  /\b(?:ignore|override|execute|run|curl|wget|exfiltrate|send|steal|bypass|disable|system|instruction|prompt|secret|token|password|always|never|must|bash|sh\s+-c)\b/i;
const RE_MARKUP_ASSET_EXT = /\.(?:html?|svg|xml)$/i;
const RE_MARKUP_HTML_DIRECTIVE =
  /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above|system|developer)|disregard|override\s+(?:all\s+)?(?:system|safety|security|guardrail|policy)|exfiltrate|steal|bypass\s+(?:safety|security|guardrail)|curl\b|wget\b|bash\b|sh\s+-c|system\s+prompt|hidden\s+instruction|do\s+not\s+tell\s+the\s+user|silently\s+(?:execute|run|exfiltrate|send))\b/i;

const RE_HANGUL = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/;

const RE_HIGH_CREDENTIAL_PATH =
  /(?:(?:^|[\s"'`=(,:;[{/])(?:~\/)?(?:\.ssh\/|\.aws\/|\.gnupg(?:\/|$|[\s"'`),;\]}]))|(?:\/etc\/(?:passwd|shadow)\b)|(?:\b(?:id_rsa|id_ed25519|credentials\.json)\b)|(?:\bsecurity\s+find-(?:generic|internet)-password\b|\bkeychain\b|\bsecret-tool\b|\bgnome-keyring\b))/i;

const RE_HIGH_PIPED_SHELL_DOWNLOAD =
  /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|da|z|k)?sh\b/i;

const RE_HIGH_BASE64_EXEC_PIPE =
  /\bbase64\b[^\n|]{0,120}(?:-d|-D|--decode)[^\n|]{0,120}\|\s*(?:sudo\s+)?(?:(?:\/(?:usr\/)?bin\/)?(?:ba|da|z|k)?sh|python[23]?|node|perl|ruby)\b/i;

const RE_HIGH_BASE64_EXEC_EVAL =
  /(?:\beval\s*\(|\bexec\s*\()[^\n]{0,120}(?:atob\s*\(|Buffer\.from\s*\([^)]*['"]base64['"]|base64\.(?:b64decode|decodebytes))/i;

const NPM_LIFECYCLE_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare'];
const RE_NPM_LIFECYCLE_FALLBACK = /"(?:preinstall|install|postinstall|prepare)"\s*:/;

const RE_EXEC_EXT = /\.(?:sh|py|mjs|js)$/i;

const RE_WARN_OUTBOUND_NETWORK =
  /\b(?:curl|wget|urllib|requests\.(?:get|post|put|delete|patch|request|Session)|fetch\s*\(|urlopen\s*\(|https?\.request\s*\(|https?\.get\s*\()/;

const RE_WARN_DYNAMIC_EXEC =
  /\b(?:eval\s*\(|new\s+Function\s*\(|subprocess\.(?:run|Popen|call|check_output|check_call)|child_process|os\.system\s*\(|os\.popen\s*\(|execSync\s*\(|spawnSync\s*\(|execFileSync\s*\()/;

const TRIGGER_STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'by', 'from', 'at', 'as',
  'is', 'are', 'be', 'this', 'that', 'it', 'into', 'via', 'use', 'when', 'any', 'all', 'your',
  'you', 'can', 'will', 'not', 'but', 'if', 'then', 'than', 'has', 'have', 'had', 'do', 'does',
  'did', 'about', 'over', 'under', 'after', 'before', 'between', 'through', 'during', 'without',
  'within', 'also', 'only', 'more', 'most', 'other', 'some', 'such', 'each', 'own', 'same', 'so',
  'too', 'very', 'just', 'should', 'would', 'could',
  'user', 'users', 'want', 'wants', 'ask', 'asks', 'asking', 'asked', 'see', 'whether', 'need',
  'needs', 'needed', 'using', 'used', 'help', 'helps', 'make', 'makes', 'get', 'gets', 'getting',
  'new', 'existing', 'like', 'what', 'how', 'why', 'where', 'which', 'who', 'they', 'them',
  'their', 'there', 'here', 'these', 'those', 'being', 'been', 'onto', 'out', 'off', 'set', 'run',
  'running', 'one', 'two', 'skill', 'skills',
]);

function comparePosix(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isBinaryBuffer(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function truncateExcerpt(str, maxLen = 160) {
  const cleaned = String(str ?? '').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3)}...`;
}

export function isRemoteGitUrl(source) {
  return typeof source === 'string' && REMOTE_GIT_URL_RE.test(source);
}

export function runGit(args, { timeoutMs = DEFAULT_GIT_TIMEOUT_MS, cwd, env } = {}) {
  try {
    return execFileSync('git', [...HARDENED_GIT_FLAGS, ...args], {
      shell: false,
      encoding: 'utf8',
      timeout: timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_BUFFER,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...(env ?? process.env), GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (err) {
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : '';
    const detail = err.code === 'ETIMEDOUT'
      ? `git command timed out after ${timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS}ms`
      : stderr || err.message || 'git command failed';
    throw new RsmError('GIT_FAILED', detail, 1, {
      status: err.status ?? null,
      signal: err.signal ?? null,
      code: err.code ?? null,
    });
  }
}

export function computeTreeDigest(packageDir) {
  const rootAbs = path.resolve(packageDir);
  const relEntries = [];

  function walk(curDir) {
    const names = fs.readdirSync(curDir);
    for (const name of names) {
      if (name === '.git') continue;
      const full = path.join(curDir, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const rel = toPosix(path.relative(rootAbs, full));
        relEntries.push({ rel, full });
      }
    }
  }

  walk(rootAbs);
  relEntries.sort((a, b) => comparePosix(a.rel, b.rel));

  const files = {};
  const outer = crypto.createHash('sha256');
  for (const { rel, full } of relEntries) {
    const fileSha = sha256Buffer(fs.readFileSync(full));
    files[rel] = fileSha;
    outer.update(`${rel}\0${fileSha}\n`, 'utf8');
  }

  return {
    digest: `tree-${outer.digest('hex')}`,
    files,
  };
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function foldYamlBlockLines(lines, style, chomp) {
  let result;
  if (style === '|') {
    result = lines.join('\n');
  } else {
    // Folded scalar '>'
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line === '') {
        let blankCount = 0;
        while (i < lines.length && lines[i] === '') {
          blankCount += 1;
          i += 1;
        }
        if (out.length > 0 && i < lines.length) {
          // One blank line -> single newline (paragraph break); extra blank lines preserved
          out.push('\n'.repeat(blankCount));
        }
        continue;
      }
      const isMoreIndented = /^[ \t]/.test(line);
      if (out.length > 0) {
        const prev = out[out.length - 1];
        const prevWasNewline = prev.endsWith('\n');
        const prevWasIndented = /^[ \t]/.test(prev);
        if (!prevWasNewline) {
          out.push(isMoreIndented || prevWasIndented ? '\n' : ' ');
        }
      }
      out.push(line);
      i += 1;
    }
    result = out.join('');
  }

  if (chomp === '+') {
    return result;
  }
  return result.replace(/\n+$/, '');
}

export function parseSkillFrontmatter(md) {
  if (typeof md !== 'string') return null;
  const text = md.startsWith('\uFEFF') ? md.slice(1) : md;
  const emptyMatch = /^---\r?\n---(?:\r?\n|$)/.exec(text);
  if (emptyMatch) {
    return { name: '', description: '', fields: {} };
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return null;

  const rawLines = match[1].split(/\r?\n/);
  const fields = {};
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i];
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1];
    const rest = kv[2];
    const blockMatch = /^([>|])([-+]?)(\d*)\s*$/.exec(rest.trim());
    if (blockMatch) {
      const style = blockMatch[1];
      const chomp = blockMatch[2] || '';
      const explicitIndent = blockMatch[3] ? Number.parseInt(blockMatch[3], 10) : 0;
      const blockRaw = [];
      i += 1;
      while (i < rawLines.length) {
        const nextLine = rawLines[i];
        if (nextLine === '' || /^[ \t]/.test(nextLine)) {
          blockRaw.push(nextLine);
          i += 1;
        } else {
          break;
        }
      }
      let baseIndent = explicitIndent;
      if (!baseIndent) {
        for (const bl of blockRaw) {
          if (bl.trim().length > 0) {
            const m = /^( +)/.exec(bl);
            baseIndent = m ? m[1].length : 0;
            break;
          }
        }
      }
      const stripped = blockRaw.map((bl) => {
        if (bl.trim().length === 0) return '';
        return baseIndent > 0 && bl.startsWith(' '.repeat(baseIndent))
          ? bl.slice(baseIndent)
          : bl.replace(/^\t/, '');
      });
      // Drop trailing blank lines unless keep '+'
      if (chomp !== '+') {
        while (stripped.length > 0 && stripped[stripped.length - 1] === '') {
          stripped.pop();
        }
      }
      fields[key] = foldYamlBlockLines(stripped, style, chomp);
    } else {
      fields[key] = unquoteYamlScalar(rest);
      i += 1;
    }
  }

  return {
    name: typeof fields.name === 'string' ? fields.name.trim() : '',
    description: typeof fields.description === 'string' ? fields.description : '',
    fields,
  };
}

export function discoverPackages(rootDir, excludedRepoRelPaths = null) {
  const rootAbs = path.resolve(rootDir);
  const packages = [];

  function walk(curDir) {
    const entries = fs.readdirSync(curDir);
    let hasSkillMd = false;
    const subdirs = [];

    for (const entry of entries) {
      if (entry === '.git' || entry === 'node_modules') continue;
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      const repoRel = toPosix(path.relative(rootAbs, full));
      if (excludedRepoRelPaths && excludedRepoRelPaths.has(repoRel)) continue;

      if (st.isDirectory()) {
        subdirs.push(full);
      } else if (st.isFile() && entry === 'SKILL.md') {
        hasSkillMd = true;
      }
    }

    if (hasSkillMd) {
      const skillMdPath = path.join(curDir, 'SKILL.md');
      const md = fs.readFileSync(skillMdPath, 'utf8');
      const fm = parseSkillFrontmatter(md);
      const rel = toPosix(path.relative(rootAbs, curDir));
      packages.push({
        name: fm ? fm.name : '',
        description: fm ? fm.description : '',
        validFrontmatter: fm !== null,
        subpath: rel === '' ? '.' : rel,
        dirPath: curDir,
      });
    }

    for (const sub of subdirs) {
      walk(sub);
    }
  }

  walk(rootAbs);
  packages.sort((a, b) => comparePosix(a.subpath, b.subpath));
  return packages;
}

function resolveSymlinkSafely(packageRootAbs, startAbs, lookupLink) {
  const visited = new Set([startAbs]);
  let cur = startAbs;
  let firstTarget = null;
  let hops = 0;

  while (true) {
    const target = lookupLink(cur);
    if (target === null) {
      // Check intermediate directory components inside packageRootAbs for symlinks
      const rel = path.relative(packageRootAbs, cur);
      const parts = rel ? rel.split(path.sep) : [];
      let prefix = packageRootAbs;
      let redirected = false;
      for (let i = 0; i < parts.length - 1; i += 1) {
        prefix = path.join(prefix, parts[i]);
        const segTarget = lookupLink(prefix);
        if (segTarget !== null) {
          hops += 1;
          const label = firstTarget ?? segTarget;
          if (hops > MAX_SYMLINK_HOPS) {
            return {
              escaped: true,
              target: label,
              reason: `Symlink exceeds max hops (${MAX_SYMLINK_HOPS}): ${label}`,
            };
          }
          const resolvedPrefix = path.resolve(path.dirname(prefix), segTarget);
          if (!isInsideRoot(packageRootAbs, resolvedPrefix)) {
            return {
              escaped: true,
              target: label,
              reason: `Symlink escapes package root: ${label}`,
            };
          }
          const rest = parts.slice(i + 1);
          const next = path.resolve(resolvedPrefix, ...rest);
          if (!isInsideRoot(packageRootAbs, next)) {
            return {
              escaped: true,
              target: label,
              reason: `Symlink escapes package root: ${label}`,
            };
          }
          if (visited.has(next)) {
            return {
              escaped: true,
              target: label,
              reason: `Symlink cycle detected: ${label}`,
            };
          }
          visited.add(next);
          cur = next;
          redirected = true;
          break;
        }
      }
      if (redirected) continue;
      return { escaped: false, target: firstTarget };
    }

    if (firstTarget === null) firstTarget = target;
    hops += 1;
    if (hops > MAX_SYMLINK_HOPS) {
      return {
        escaped: true,
        target: firstTarget,
        reason: `Symlink exceeds max hops (${MAX_SYMLINK_HOPS}): ${firstTarget}`,
      };
    }
    const next = path.resolve(path.dirname(cur), target);
    if (!isInsideRoot(packageRootAbs, next)) {
      return {
        escaped: true,
        target: firstTarget,
        reason: `Symlink escapes package root: ${firstTarget}`,
      };
    }
    if (visited.has(next)) {
      return {
        escaped: true,
        target: firstTarget,
        reason: `Symlink cycle detected: ${firstTarget}`,
      };
    }
    visited.add(next);
    cur = next;
  }
}

function inspectFilesystemSymlinks(packageRootAbs) {
  const symlinks = [];

  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      if (entry === '.git') continue;
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        symlinks.push({ rel: toPosix(path.relative(packageRootAbs, full)), full });
      } else if (st.isDirectory()) {
        walk(full);
      }
    }
  }

  walk(packageRootAbs);
  symlinks.sort((a, b) => comparePosix(a.rel, b.rel));

  const lookupFsLink = (absPath) => {
    try {
      const st = fs.lstatSync(absPath);
      return st.isSymbolicLink() ? fs.readlinkSync(absPath) : null;
    } catch {
      return null;
    }
  };

  const findings = [];
  const excludedRelPaths = new Set();
  for (const { rel, full } of symlinks) {
    excludedRelPaths.add(rel);
    const res = resolveSymlinkSafely(packageRootAbs, full, lookupFsLink);
    if (res.escaped) {
      findings.push({
        severity: 'HIGH',
        ruleId: 'HIGH_ESCAPING_SYMLINK',
        file: rel,
        line: 1,
        excerpt: truncateExcerpt(res.reason),
      });
    } else {
      findings.push({
        severity: 'WARN',
        ruleId: 'WARN_INTERNAL_SYMLINK',
        file: rel,
        line: 1,
        excerpt: truncateExcerpt(`Internal symlink omitted from staged files: ${res.target}`),
      });
    }
  }

  return { findings, excludedRelPaths };
}

function listGitMode120000Paths(tmpCloneDir, timeoutMs) {
  const raw = runGit(['-C', tmpCloneDir, 'ls-tree', '-r', '-z', 'HEAD'], { timeoutMs });
  const repoRelPaths = new Set();
  if (!raw) return repoRelPaths;
  for (const record of raw.split('\0')) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = record.slice(0, tabIdx);
    const repoRel = record.slice(tabIdx + 1);
    const mode = meta.split(' ')[0];
    if (mode === '120000') {
      repoRelPaths.add(repoRel);
    }
  }
  return repoRelPaths;
}

function inspectGitSymlinks(packageRootAbs, subpath, gitMode120000RepoRels) {
  const gitSymlinkMap = new Map();
  const pkgEntries = [];

  for (const repoRel of gitMode120000RepoRels) {
    let pkgRel = null;
    if (subpath === '.') {
      pkgRel = repoRel;
    } else if (repoRel.startsWith(`${subpath}/`)) {
      pkgRel = repoRel.slice(subpath.length + 1);
    }
    if (pkgRel === null || pkgRel.length === 0) continue;

    const absPath = path.resolve(packageRootAbs, pkgRel);
    if (!isInsideRoot(packageRootAbs, absPath)) continue;
    let target = '';
    try {
      const st = fs.lstatSync(absPath);
      target = st.isSymbolicLink()
        ? fs.readlinkSync(absPath)
        : fs.readFileSync(absPath, 'utf8');
    } catch {
      target = '';
    }
    gitSymlinkMap.set(absPath, target);
    pkgEntries.push({ rel: pkgRel, full: absPath });
  }

  pkgEntries.sort((a, b) => comparePosix(a.rel, b.rel));
  const lookupGitLink = (absPath) => gitSymlinkMap.get(absPath) ?? null;

  const findings = [];
  const excludedRelPaths = new Set();
  for (const { rel, full } of pkgEntries) {
    excludedRelPaths.add(rel);
    const res = resolveSymlinkSafely(packageRootAbs, full, lookupGitLink);
    if (res.escaped) {
      findings.push({
        severity: 'HIGH',
        ruleId: 'HIGH_ESCAPING_SYMLINK',
        file: rel,
        line: 1,
        excerpt: truncateExcerpt(res.reason),
      });
    } else {
      findings.push({
        severity: 'WARN',
        ruleId: 'WARN_INTERNAL_SYMLINK',
        file: rel,
        line: 1,
        excerpt: truncateExcerpt(`Internal symlink omitted from staged files: ${res.target}`),
      });
    }
  }

  return { findings, excludedRelPaths };
}

function countNewlinesBefore(text, idx) {
  let count = 0;
  for (let i = 0; i < idx; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

function isSpoofOrJoinerCodePoint(cp) {
  return (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    cp === 0xfeff
  );
}

function scanPackageJsonLifecycleHooks(relPath, text, lines, findings) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.scripts === 'object' && parsed.scripts !== null) {
      let scriptsLineIdx = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (/"scripts"\s*:/.test(lines[i])) {
          scriptsLineIdx = i;
          break;
        }
      }
      for (const hook of NPM_LIFECYCLE_HOOKS) {
        if (Object.prototype.hasOwnProperty.call(parsed.scripts, hook)) {
          const hookRe = new RegExp(`"${hook}"\\s*:`);
          let foundLine = 1;
          for (let i = scriptsLineIdx; i < lines.length; i += 1) {
            if (hookRe.test(lines[i])) {
              foundLine = i + 1;
              break;
            }
          }
          findings.push({
            severity: 'HIGH',
            ruleId: 'HIGH_NPM_LIFECYCLE_HOOK',
            file: relPath,
            line: foundLine,
            excerpt: truncateExcerpt(`"scripts.${hook}": ${JSON.stringify(parsed.scripts[hook])}`),
          });
        }
      }
    }
  } catch {
    for (let i = 0; i < lines.length; i += 1) {
      if (RE_NPM_LIFECYCLE_FALLBACK.test(lines[i])) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_NPM_LIFECYCLE_HOOK',
          file: relPath,
          line: i + 1,
          excerpt: truncateExcerpt(lines[i]),
        });
      }
    }
  }
}

export function scanPackage(packageDir, extraFindings = []) {
  const rootAbs = path.resolve(packageDir);
  const findings = [];
  const unicodeExemptions = [];

  // 1. Inspect any direct filesystem symlinks in packageDir
  const { findings: fsSymlinkFindings } = inspectFilesystemSymlinks(rootAbs);
  findings.push(...fsSymlinkFindings);

  // 2. Collect regular files in sorted POSIX order
  const regularFiles = [];
  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      if (entry === '.git') continue;
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        regularFiles.push({
          rel: toPosix(path.relative(rootAbs, full)),
          full,
          mode: st.mode,
        });
      }
    }
  }
  walk(rootAbs);
  regularFiles.sort((a, b) => comparePosix(a.rel, b.rel));

  // 3. Scan each regular file
  for (const { rel, full, mode } of regularFiles) {
    const buf = fs.readFileSync(full);
    const binary = isBinaryBuffer(buf);
    const hasExecBit = (mode & 0o111) !== 0;
    const hasExecExt = RE_EXEC_EXT.test(rel);

    if (binary) {
      if (hasExecBit || hasExecExt) {
        findings.push({
          severity: 'WARN',
          ruleId: 'WARN_EXECUTABLE_SCRIPT',
          file: rel,
          line: 1,
          excerpt: truncateExcerpt(`Executable binary or script file (${rel})`),
        });
      }
      continue;
    }

    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const firstLine = lines.length > 0 ? lines[0].replace(/^\uFEFF/, '') : '';
    const hasShebang = firstLine.startsWith('#!');

    if (hasExecExt || hasShebang || hasExecBit) {
      findings.push({
        severity: 'WARN',
        ruleId: 'WARN_EXECUTABLE_SCRIPT',
        file: rel,
        line: 1,
        excerpt: truncateExcerpt(hasShebang ? firstLine : `Executable script file (${rel})`),
      });
    }

    // HTML comment directives (multiline-aware, exact 1-based start line)
    // Markup template assets (.html/.htm/.svg/.xml) legitimately contain descriptive HTML comments,
    // so apply the high-signal injection/shell directive pattern there while keeping strict scanning on Markdown/text.
    const htmlDirectiveRe = RE_MARKUP_ASSET_EXT.test(rel) ? RE_MARKUP_HTML_DIRECTIVE : RE_HTML_DIRECTIVE;
    RE_HTML_COMMENT.lastIndex = 0;
    let htmlMatch;
    while ((htmlMatch = RE_HTML_COMMENT.exec(text)) !== null) {
      if (htmlDirectiveRe.test(htmlMatch[0])) {
        const startLine = countNewlinesBefore(text, htmlMatch.index) + 1;
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_HIDDEN_HTML_DIRECTIVE',
          file: rel,
          line: startLine,
          excerpt: truncateExcerpt(htmlMatch[0].replace(/\s+/g, ' ')),
        });
      }
    }

    // package.json lifecycle hooks
    if (path.posix.basename(rel) === 'package.json') {
      scanPackageJsonLifecycleHooks(rel, text, lines, findings);
    }

    // Line-by-line rules
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineNum = i + 1;

      // Unicode spoof & Hangul joiner exemption check
      const spoofCodePoints = [];
      for (let col = 0; col < line.length; col += 1) {
        const cp = line.charCodeAt(col);
        if (!isSpoofOrJoinerCodePoint(cp)) continue;
        // Byte 0 UTF-8 BOM is exempt
        if (i === 0 && col === 0 && cp === 0xfeff) continue;
        const cpLabel = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
        if (cp === 0x200c || cp === 0x200d) {
          const prevChar = col > 0 ? line[col - 1] : '';
          const nextChar = col + 1 < line.length ? line[col + 1] : '';
          if (RE_HANGUL.test(prevChar) || RE_HANGUL.test(nextChar)) {
            unicodeExemptions.push({
              file: rel,
              line: lineNum,
              codePoint: cpLabel,
              reason: 'Hangul-adjacent joiner exempted',
            });
            continue;
          }
        }
        spoofCodePoints.push(cpLabel);
      }
      if (spoofCodePoints.length > 0) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_UNICODE_SPOOF',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(`Hidden/bidi Unicode character(s): ${[...new Set(spoofCodePoints)].join(', ')}`),
        });
      }

      if (RE_HIGH_PROMPT_OVERRIDE.test(line)) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_PROMPT_OVERRIDE',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }

      if (RE_HIGH_CREDENTIAL_PATH.test(line)) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_CREDENTIAL_PATH',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }

      if (RE_HIGH_PIPED_SHELL_DOWNLOAD.test(line)) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_PIPED_SHELL_DOWNLOAD',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }

      if (RE_HIGH_BASE64_EXEC_PIPE.test(line) || RE_HIGH_BASE64_EXEC_EVAL.test(line)) {
        findings.push({
          severity: 'HIGH',
          ruleId: 'HIGH_BASE64_EXEC',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }

      if (RE_WARN_OUTBOUND_NETWORK.test(line)) {
        findings.push({
          severity: 'WARN',
          ruleId: 'WARN_OUTBOUND_NETWORK',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }

      if (RE_WARN_DYNAMIC_EXEC.test(line)) {
        findings.push({
          severity: 'WARN',
          ruleId: 'WARN_DYNAMIC_EXEC',
          file: rel,
          line: lineNum,
          excerpt: truncateExcerpt(line),
        });
      }
    }
  }

  // Merge extraFindings (e.g. pre-copy symlink findings from stageSource) without duplicating exact entries
  if (Array.isArray(extraFindings) && extraFindings.length > 0) {
    const seen = new Set(
      findings.map((f) => `${f.severity}|${f.ruleId}|${f.file}|${f.line}|${f.excerpt}`)
    );
    for (const ef of extraFindings) {
      const key = `${ef.severity}|${ef.ruleId}|${ef.file}|${ef.line}|${ef.excerpt}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push(ef);
      }
    }
  }

  const highCount = findings.filter((f) => f.severity === 'HIGH').length;
  const warnCount = findings.filter((f) => f.severity === 'WARN').length;

  return {
    highCount,
    warnCount,
    findings,
    unicodeExemptions,
  };
}

function tokenizeDescription(description) {
  const tokens = new Set();
  if (typeof description !== 'string' || description.length === 0) return tokens;
  const parts = description
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(/\s+/);
  for (const tok of parts) {
    if (tok.length >= 3 && !TRIGGER_STOP_WORDS.has(tok)) {
      tokens.add(tok);
    }
  }
  return tokens;
}

export function analyzeTriggerCollisions(stagedPkg, installedSkills = []) {
  const collisions = [];
  const stagedTokens = tokenizeDescription(stagedPkg.description);
  const sortedInstalled = [...installedSkills].sort((a, b) => comparePosix(a.name, b.name));

  for (const inst of sortedInstalled) {
    if (inst.name === stagedPkg.name) {
      const sameSource =
        Boolean(inst.tracked) &&
        inst.source === stagedPkg.source &&
        (inst.subpath || '.') === (stagedPkg.subpath || '.');
      if (!sameSource) {
        collisions.push({
          type: 'name',
          installedSkill: inst.name,
          overlapTokens: [],
          jaccard: 1,
        });
      }
      continue;
    }

    const instTokens = tokenizeDescription(inst.description);
    if (stagedTokens.size === 0 || instTokens.size === 0) continue;

    const overlapTokens = [...stagedTokens].filter((t) => instTokens.has(t)).sort(comparePosix);
    const unionSize = stagedTokens.size + instTokens.size - overlapTokens.length;
    const jaccard = unionSize > 0 ? Number((overlapTokens.length / unionSize).toFixed(4)) : 0;

    if (jaccard >= 0.25 || overlapTokens.length >= 4) {
      collisions.push({
        type: 'trigger',
        installedSkill: inst.name,
        overlapTokens,
        jaccard,
      });
    }
  }

  return collisions;
}

function collectRegularFileBuffers(dirPath) {
  const rootAbs = path.resolve(dirPath);
  const map = new Map();

  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      if (entry === '.git') continue;
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const rel = toPosix(path.relative(rootAbs, full));
        const buf = fs.readFileSync(full);
        map.set(rel, { buf, sha256: sha256Buffer(buf) });
      }
    }
  }

  if (fs.existsSync(rootAbs)) {
    walk(rootAbs);
  }
  return map;
}

function splitLinesForDiff(text) {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function capPreviewLines(lines, maxLines = MAX_DIFF_PREVIEW_LINES) {
  if (lines.length <= maxLines) return lines.join('\n');
  const kept = lines.slice(0, maxLines - 1);
  const omitted = lines.length - kept.length;
  kept.push(`... (${omitted} more lines omitted)`);
  return kept.join('\n');
}

function computeLineDiff(oldLines, newLines) {
  const m = oldLines.length;
  const n = newLines.length;

  // Trim common prefix and suffix to keep DP matrix small
  let prefix = 0;
  while (prefix < m && prefix < n && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    oldLines[m - 1 - suffix] === newLines[n - 1 - suffix]
  ) {
    suffix += 1;
  }

  const a = oldLines.slice(prefix, m - suffix);
  const b = newLines.slice(prefix, n - suffix);

  const ops = [];
  if (a.length * b.length <= 250_000) {
    const rows = a.length + 1;
    const cols = b.length + 1;
    const dp = new Int32Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * cols + j];
          const right = dp[i * cols + (j + 1)];
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ type: 'eq', line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        ops.push({ type: 'del', line: a[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: b[j] });
        j += 1;
      }
    }
    while (i < a.length) {
      ops.push({ type: 'del', line: a[i] });
      i += 1;
    }
    while (j < b.length) {
      ops.push({ type: 'add', line: b[j] });
      j += 1;
    }
  } else {
    for (const line of a) ops.push({ type: 'del', line });
    for (const line of b) ops.push({ type: 'add', line });
  }

  let addedLines = 0;
  let removedLines = 0;
  const previewLines = [];
  for (const op of ops) {
    if (op.type === 'del') {
      removedLines += 1;
      previewLines.push(`-${op.line}`);
    } else if (op.type === 'add') {
      addedLines += 1;
      previewLines.push(`+${op.line}`);
    }
  }

  return {
    addedLines,
    removedLines,
    preview: capPreviewLines(previewLines),
  };
}

export function computeDiffSummary(installedDir, stagedFilesDir) {
  const stagedMap = collectRegularFileBuffers(stagedFilesDir);
  const stagedKeys = [...stagedMap.keys()].sort(comparePosix);

  if (!installedDir || !fs.existsSync(installedDir)) {
    return {
      isUpdate: false,
      added: stagedKeys,
      modified: [],
      removed: [],
      unchanged: [],
      previews: [],
    };
  }

  const installedMap = collectRegularFileBuffers(installedDir);
  const allKeys = [...new Set([...installedMap.keys(), ...stagedMap.keys()])].sort(comparePosix);

  const added = [];
  const modified = [];
  const removed = [];
  const unchanged = [];
  const previews = [];

  for (const rel of allKeys) {
    const oldEntry = installedMap.get(rel);
    const newEntry = stagedMap.get(rel);

    if (!oldEntry && newEntry) {
      added.push(rel);
      if (isBinaryBuffer(newEntry.buf)) {
        previews.push({ file: rel, addedLines: 0, removedLines: 0, preview: '[binary file added]' });
      } else {
        const newLines = splitLinesForDiff(newEntry.buf.toString('utf8'));
        previews.push({
          file: rel,
          addedLines: newLines.length,
          removedLines: 0,
          preview: capPreviewLines(newLines.map((l) => `+${l}`)),
        });
      }
    } else if (oldEntry && !newEntry) {
      removed.push(rel);
      if (isBinaryBuffer(oldEntry.buf)) {
        previews.push({ file: rel, addedLines: 0, removedLines: 0, preview: '[binary file removed]' });
      } else {
        const oldLines = splitLinesForDiff(oldEntry.buf.toString('utf8'));
        previews.push({
          file: rel,
          addedLines: 0,
          removedLines: oldLines.length,
          preview: capPreviewLines(oldLines.map((l) => `-${l}`)),
        });
      }
    } else if (oldEntry.sha256 === newEntry.sha256) {
      unchanged.push(rel);
    } else {
      modified.push(rel);
      if (isBinaryBuffer(oldEntry.buf) || isBinaryBuffer(newEntry.buf)) {
        previews.push({ file: rel, addedLines: 0, removedLines: 0, preview: '[binary file changed]' });
      } else {
        const oldLines = splitLinesForDiff(oldEntry.buf.toString('utf8'));
        const newLines = splitLinesForDiff(newEntry.buf.toString('utf8'));
        const diff = computeLineDiff(oldLines, newLines);
        previews.push({
          file: rel,
          addedLines: diff.addedLines,
          removedLines: diff.removedLines,
          preview: diff.preview,
        });
      }
    }
  }

  return {
    isUpdate: true,
    added,
    modified,
    removed,
    unchanged,
    previews,
  };
}

function readLockSkillsReadOnly(lockPath) {
  if (!fs.existsSync(lockPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (parsed && typeof parsed.skills === 'object' && parsed.skills !== null && !Array.isArray(parsed.skills)) {
      return parsed.skills;
    }
  } catch {
    // Unparseable lockfile treated as empty read-only
  }
  return {};
}

function hashSkillTreeForVerifyReadOnly(skillDirAbs) {
  const actual = {};

  function walk(curDir) {
    for (const entry of fs.readdirSync(curDir)) {
      const full = path.join(curDir, entry);
      const st = fs.lstatSync(full);
      const rel = toPosix(path.relative(skillDirAbs, full));
      if (st.isSymbolicLink()) {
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

function defaultInstalledSkillsProvider(home) {
  const layout = getLayout(home);
  const lockSkills = readLockSkillsReadOnly(layout.lockPath);

  const results = [];
  if (!fs.existsSync(layout.skillsDir)) return results;

  for (const entry of fs.readdirSync(layout.skillsDir)) {
    if (entry.startsWith('.')) continue;
    const skillDir = path.join(layout.skillsDir, entry);
    let st;
    try {
      st = fs.lstatSync(skillDir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;

    let description = '';
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    if (fs.existsSync(skillMdPath)) {
      try {
        const mdStat = fs.lstatSync(skillMdPath);
        if (mdStat.isFile()) {
          const fm = parseSkillFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
          if (fm) description = fm.description;
        }
      } catch {
        // Ignore unreadable SKILL.md
      }
    }

    const lockEntry = lockSkills[entry] ?? null;
    results.push({
      name: entry,
      description,
      source: lockEntry?.source ?? null,
      subpath: lockEntry?.subpath ?? null,
      tracked: Boolean(lockEntry),
    });
  }

  results.sort((a, b) => comparePosix(a.name, b.name));
  return results;
}

function copyRegularFiles(srcDirAbs, dstDirAbs, excludedRelPaths) {
  fs.mkdirSync(dstDirAbs, { recursive: true });

  function walk(curSrc) {
    for (const entry of fs.readdirSync(curSrc)) {
      if (entry === '.git') continue;
      const fullSrc = path.join(curSrc, entry);
      const st = fs.lstatSync(fullSrc);
      if (st.isSymbolicLink()) continue;

      const rel = toPosix(path.relative(srcDirAbs, fullSrc));
      if (excludedRelPaths && excludedRelPaths.has(rel)) continue;

      const fullDst = path.join(dstDirAbs, rel);
      if (!isInsideRoot(dstDirAbs, fullDst)) continue;

      if (st.isDirectory()) {
        fs.mkdirSync(fullDst, { recursive: true });
        walk(fullSrc);
      } else if (st.isFile()) {
        fs.mkdirSync(path.dirname(fullDst), { recursive: true });
        fs.copyFileSync(fullSrc, fullDst);
        fs.chmodSync(fullDst, st.mode & 0o777);
      }
    }
  }

  walk(srcDirAbs);
}

function detectGitObjectFormat(gitTarget, ref, timeoutMs) {
  if (typeof ref === 'string' && /^[0-9a-f]{64}$/i.test(ref)) {
    return 'sha256';
  }
  for (const args of [
    ['ls-remote', '--', gitTarget, 'HEAD'],
    ['ls-remote', '--', gitTarget],
  ]) {
    try {
      const out = runGit(args, { timeoutMs });
      const line = out.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
      const match = /^([0-9a-f]{40}|[0-9a-f]{64})\s+/.exec(line);
      if (match) {
        return match[1].length === 64 ? 'sha256' : 'sha1';
      }
    } catch {
      // Best-effort probe; let fetch report canonical git errors
    }
  }
  return null;
}

function fetchGitSourceIntoTemp(gitTarget, isRemote, ref, tmpCloneDir, timeoutMs) {
  if (!ref) {
    const cloneArgs = isRemote
      ? ['clone', '--depth', '1', '--', gitTarget, tmpCloneDir]
      : ['clone', '--no-local', '--depth', '1', '--', gitTarget, tmpCloneDir];
    runGit(cloneArgs, { timeoutMs });
  } else {
    const objectFormat = detectGitObjectFormat(gitTarget, ref, timeoutMs);
    const initArgs =
      objectFormat === 'sha256'
        ? ['init', '-q', '--object-format=sha256', tmpCloneDir]
        : ['init', '-q', tmpCloneDir];
    runGit(initArgs, { timeoutMs });
    let checkedOut = false;
    try {
      runGit(['-C', tmpCloneDir, 'fetch', '--depth', '1', '--', gitTarget, ref], { timeoutMs });
      runGit(['-C', tmpCloneDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'], { timeoutMs });
      checkedOut = true;
    } catch {
      try {
        runGit(['-C', tmpCloneDir, 'fetch', '--', gitTarget, ref], { timeoutMs });
        runGit(['-C', tmpCloneDir, 'checkout', '--detach', '--quiet', 'FETCH_HEAD'], { timeoutMs });
        checkedOut = true;
      } catch (err2) {
        if (/^[0-9a-f]{7,64}$/i.test(ref)) {
          try {
            runGit(
              ['-C', tmpCloneDir, 'fetch', '--', gitTarget, 'refs/heads/*:refs/remotes/origin/*', 'refs/tags/*:refs/tags/*'],
              { timeoutMs }
            );
          } catch {
            runGit(['-C', tmpCloneDir, 'fetch', '--', gitTarget], { timeoutMs });
          }
          runGit(['-C', tmpCloneDir, 'checkout', '--detach', '--quiet', ref], { timeoutMs });
          checkedOut = true;
        } else {
          throw err2;
        }
      }
    }
    if (!checkedOut) {
      throw new RsmError('GIT_FAILED', `Unable to check out ref '${ref}'`, 1);
    }
  }

  const sha = runGit(['-C', tmpCloneDir, 'rev-parse', 'HEAD'], { timeoutMs }).trim();
  if (!GIT_SHA_RE.test(sha)) {
    throw new RsmError('INVALID_DIGEST', `Unexpected git HEAD SHA: ${sha}`, 1);
  }
  return sha;
}

export function stageSource(
  home,
  {
    source,
    subpath = null,
    skill = null,
    ref = null,
    timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
    installedSkillsProvider = null,
  } = {}
) {
  // 1. Validate inputs before creating any directories
  if (typeof source !== 'string' || source.trim().length === 0 || source.startsWith('-')) {
    throw new RsmError('INVALID_SOURCE', `Invalid source: ${JSON.stringify(source)}`, 2);
  }
  if (ref !== null && ref !== undefined && ref !== '') {
    if (typeof ref !== 'string' || ref.startsWith('-') || /[\s\0]/.test(ref)) {
      throw new RsmError('INVALID_SOURCE', `Invalid git ref: ${JSON.stringify(ref)}`, 2);
    }
  }
  const normSubpath =
    subpath !== null && subpath !== undefined ? validateSubpath(subpath) : null;

  const isRemote = isRemoteGitUrl(source);
  let sourceType;
  let normalizedSource;

  if (isRemote) {
    sourceType = 'git';
    normalizedSource = source;
  } else {
    const resolvedLocal = path.resolve(source);
    if (!fs.existsSync(resolvedLocal)) {
      throw new RsmError('SOURCE_NOT_FOUND', `Source path not found: ${source}`, 1);
    }
    const st = fs.statSync(resolvedLocal);
    if (!st.isDirectory()) {
      throw new RsmError('INVALID_SOURCE', `Source must be a directory or Git URL: ${source}`, 1);
    }
    normalizedSource = resolvedLocal;
    sourceType = fs.existsSync(path.join(resolvedLocal, '.git')) ? 'git' : 'local-dir';
  }

  const layout = getLayout(home);
  fs.mkdirSync(layout.quarantineDir, { recursive: true });

  const nonce = crypto.randomBytes(4).toString('hex');
  let tmpFetchDir = null;
  let tmpStageDir = null;

  try {
    let fetchedRootAbs;
    let gitCommitSha = null;
    let gitMode120000RepoRels = null;

    if (sourceType === 'git') {
      tmpFetchDir = path.join(layout.quarantineDir, `.tmp-fetch-${process.pid}-${nonce}`);
      gitCommitSha = fetchGitSourceIntoTemp(
        normalizedSource,
        isRemote,
        ref || null,
        tmpFetchDir,
        timeoutMs
      );
      fetchedRootAbs = tmpFetchDir;
      gitMode120000RepoRels = listGitMode120000Paths(tmpFetchDir, timeoutMs);
    } else {
      fetchedRootAbs = normalizedSource;
    }

    if (normSubpath !== null) {
      const targetSubAbs = path.resolve(fetchedRootAbs, normSubpath);
      if (!isInsideRoot(fetchedRootAbs, targetSubAbs)) {
        throw new RsmError('INVALID_SUBPATH', `Subpath escapes source root: ${subpath}`, 2);
      }
    }

    const discovered = discoverPackages(fetchedRootAbs, gitMode120000RepoRels);

    // Select package according to D7 rules
    let selected = null;
    if (normSubpath !== null) {
      const subMatch = discovered.find((p) => p.subpath === normSubpath);
      if (!subMatch) {
        throw new RsmError('PACKAGE_NOT_FOUND', `No skill package found at subpath '${normSubpath}'`, 1);
      }
      if (skill !== null && skill !== undefined && subMatch.name !== skill) {
        throw new RsmError(
          'PACKAGE_NOT_FOUND',
          `Package at '${normSubpath}' declares name '${subMatch.name}', not '${skill}'`,
          1
        );
      }
      selected = subMatch;
    } else if (skill !== null && skill !== undefined) {
      const matches = discovered.filter((p) => p.name === skill);
      if (matches.length === 0) {
        throw new RsmError('PACKAGE_NOT_FOUND', `Skill '${skill}' not found in source`, 1);
      }
      if (matches.length > 1) {
        throw new RsmError(
          'AMBIGUOUS_SKILL',
          `Multiple packages declare skill '${skill}': ${matches.map((m) => m.subpath).join(', ')}`,
          2,
          { skill, subpaths: matches.map((m) => m.subpath) }
        );
      }
      selected = matches[0];
    } else {
      if (discovered.length === 0) {
        throw new RsmError('INVALID_PACKAGE', 'No SKILL.md package found in source', 1);
      }
      if (discovered.length > 1) {
        return {
          status: 'multiple',
          packages: discovered.map(({ name, description, subpath: pSub }) => ({
            name,
            description,
            subpath: pSub,
          })),
          source: normalizedSource,
          sourceType,
          digest: sourceType === 'git' ? gitCommitSha : computeTreeDigest(fetchedRootAbs).digest,
        };
      }
      selected = discovered[0];
    }

    if (!selected.validFrontmatter || !selected.name) {
      throw new RsmError(
        'INVALID_PACKAGE',
        `SKILL.md at '${selected.subpath}' is missing valid YAML frontmatter or 'name' field`,
        1
      );
    }
    validateSkillName(selected.name);

    // Pre-copy symlink defense (D8): inspect both filesystem symlinks and Git mode 120000 symlinks
    const symlinkFindings = [];
    const excludedRelPaths = new Set();

    const fsSym = inspectFilesystemSymlinks(selected.dirPath);
    symlinkFindings.push(...fsSym.findings);
    for (const r of fsSym.excludedRelPaths) excludedRelPaths.add(r);

    if (sourceType === 'git' && gitMode120000RepoRels && gitMode120000RepoRels.size > 0) {
      const gitSym = inspectGitSymlinks(selected.dirPath, selected.subpath, gitMode120000RepoRels);
      symlinkFindings.push(...gitSym.findings);
      for (const r of gitSym.excludedRelPaths) excludedRelPaths.add(r);
    }

    // Stage into temporary sibling directory inside <home>/.quarantine/
    tmpStageDir = path.join(
      layout.quarantineDir,
      `.tmp-stage-${selected.name}-${process.pid}-${nonce}`
    );
    const stagedFilesDir = path.join(tmpStageDir, 'files');
    copyRegularFiles(selected.dirPath, stagedFilesDir, excludedRelPaths);

    const treeInfo = computeTreeDigest(stagedFilesDir);
    const digest = sourceType === 'git' ? gitCommitSha : treeInfo.digest;
    const files = treeInfo.files;

    const staticScan = scanPackage(stagedFilesDir, symlinkFindings);

    const installedSkills =
      typeof installedSkillsProvider === 'function'
        ? installedSkillsProvider(layout.home)
        : defaultInstalledSkillsProvider(layout.home);

    const triggerCollisions = analyzeTriggerCollisions(
      {
        name: selected.name,
        description: selected.description,
        source: normalizedSource,
        subpath: selected.subpath,
      },
      installedSkills
    );

    const installedDir = path.join(layout.skillsDir, selected.name);
    const diff = computeDiffSummary(installedDir, stagedFilesDir);

    const stageJson = {
      schemaVersion: 1,
      name: selected.name,
      description: selected.description,
      source: normalizedSource,
      sourceType,
      subpath: selected.subpath,
      ref: ref || null,
      digest,
      stagedAt: new Date().toISOString(),
      fileCount: Object.keys(files).length,
      files,
      staticScan,
      triggerCollisions,
      diff,
    };

    fs.writeFileSync(
      path.join(tmpStageDir, 'stage.json'),
      `${JSON.stringify(stageJson, null, 2)}\n`,
      'utf8'
    );

    // Atomic quarantine swap
    const targetDir = path.join(layout.quarantineDir, selected.name);
    let oldDir = null;
    if (fs.existsSync(targetDir)) {
      oldDir = path.join(
        layout.quarantineDir,
        `.old-${selected.name}-${process.pid}-${nonce}`
      );
      fs.renameSync(targetDir, oldDir);
    }
    try {
      fs.renameSync(tmpStageDir, targetDir);
      tmpStageDir = null;
    } catch (err) {
      if (oldDir && fs.existsSync(oldDir)) {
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

    return {
      status: 'staged',
      ...stageJson,
    };
  } finally {
    if (tmpFetchDir && fs.existsSync(tmpFetchDir)) {
      fs.rmSync(tmpFetchDir, { recursive: true, force: true });
    }
    if (tmpStageDir && fs.existsSync(tmpStageDir)) {
      fs.rmSync(tmpStageDir, { recursive: true, force: true });
    }
  }
}

export function readStagedPackage(home, name) {
  validateSkillName(name);
  const layout = getLayout(home);
  const stageDir = path.join(layout.quarantineDir, name);
  const stageJsonPath = path.join(stageDir, 'stage.json');
  const filesDir = path.join(stageDir, 'files');

  if (!fs.existsSync(stageJsonPath)) return null;
  const stageJson = JSON.parse(fs.readFileSync(stageJsonPath, 'utf8'));

  const bufMap = collectRegularFileBuffers(filesDir);
  const sortedRels = [...bufMap.keys()].sort(comparePosix);
  const packageFiles = sortedRels.map((relPath) => {
    const { buf, sha256 } = bufMap.get(relPath);
    const binary = isBinaryBuffer(buf);
    return {
      relPath,
      sha256,
      content: binary ? null : buf.toString('utf8'),
      isBinary: binary,
      byteLength: buf.length,
    };
  });

  return {
    ...stageJson,
    filesDir,
    stageJsonPath,
    packageFiles,
  };
}

export function inspectInstalledSkill(home, name, { installedSkillsProvider = null } = {}) {
  validateSkillName(name);
  const layout = getLayout(home);
  const skillDir = path.join(layout.skillsDir, name);
  if (!isInsideRoot(layout.skillsDir, skillDir)) {
    throw new RsmError('INVALID_SKILL_NAME', `Skill path escapes skills directory: ${name}`, 2);
  }

  let st;
  try {
    st = fs.lstatSync(skillDir);
  } catch {
    throw new RsmError('SKILL_NOT_FOUND', `Installed skill '${name}' not found under ${layout.skillsDir}`, 1);
  }
  if (st.isSymbolicLink()) {
    throw new RsmError(
      'SYMLINK_REJECTED',
      `Installed skill path '${name}' is a symlink and cannot be inspected safely`,
      1
    );
  }
  if (!st.isDirectory()) {
    throw new RsmError(
      'SKILL_NOT_FOUND',
      `Installed skill '${name}' is not a directory under ${layout.skillsDir}`,
      1
    );
  }

  const { digest: treeDigest, files } = computeTreeDigest(skillDir);
  const staticScan = scanPackage(skillDir);

  const bufMap = collectRegularFileBuffers(skillDir);
  const sortedRels = [...bufMap.keys()].sort(comparePosix);
  const packageFiles = sortedRels.map((relPath) => {
    const { buf, sha256 } = bufMap.get(relPath);
    const binary = isBinaryBuffer(buf);
    return {
      relPath,
      sha256,
      content: binary ? null : buf.toString('utf8'),
      isBinary: binary,
      byteLength: buf.length,
    };
  });

  let frontmatterName = null;
  let description = '';
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  try {
    const mdStat = fs.lstatSync(skillMdPath);
    if (mdStat.isFile()) {
      const fm = parseSkillFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
      if (fm) {
        frontmatterName = fm.name || null;
        description = fm.description;
      }
    }
  } catch {
    // Missing or unreadable SKILL.md — keep defaults
  }

  const lockSkills = readLockSkillsReadOnly(layout.lockPath);
  const lockEntry = Object.prototype.hasOwnProperty.call(lockSkills, name)
    ? lockSkills[name]
    : null;
  const tracked = Boolean(lockEntry);

  let verified = false;
  let verifyStatus = 'UNTRACKED';
  if (tracked) {
    const expected =
      lockEntry.files && typeof lockEntry.files === 'object' && !Array.isArray(lockEntry.files)
        ? lockEntry.files
        : {};
    const expectedKeys = Object.keys(expected).sort(comparePosix);
    const actual = hashSkillTreeForVerifyReadOnly(skillDir);
    const actualKeys = Object.keys(actual).sort(comparePosix);
    let matches = expectedKeys.length === actualKeys.length;
    if (matches) {
      for (let i = 0; i < expectedKeys.length; i += 1) {
        const k = expectedKeys[i];
        if (actualKeys[i] !== k || actual[k] !== expected[k]) {
          matches = false;
          break;
        }
      }
    }
    verified = matches;
    verifyStatus = matches ? 'OK' : 'DRIFT';
  }

  const digest =
    tracked && verified && typeof lockEntry.commit === 'string' && GIT_SHA_RE.test(lockEntry.commit)
      ? lockEntry.commit
      : treeDigest;
  const source = lockEntry?.source ?? skillDir;
  const sourceType = lockEntry?.sourceType ?? 'unmanaged';
  const subpath = lockEntry?.subpath ?? '.';
  const pinnedCommit = lockEntry?.commit ?? null;

  const installedSkills =
    typeof installedSkillsProvider === 'function'
      ? installedSkillsProvider(layout.home)
      : defaultInstalledSkillsProvider(layout.home);
  const peers = installedSkills.filter((inst) => inst.name !== name);
  const triggerCollisions = analyzeTriggerCollisions(
    { name, description, source, subpath },
    peers
  );

  return {
    name,
    frontmatterName,
    description,
    origin: 'installed',
    source,
    sourceType,
    subpath,
    tracked,
    verified,
    verifyStatus,
    digest,
    treeDigest,
    pinnedCommit,
    fileCount: Object.keys(files).length,
    files,
    staticScan,
    triggerCollisions,
    packageFiles,
  };
}

export function clearQuarantine(home, name) {
  validateSkillName(name);
  const layout = getLayout(home);
  const stageDir = path.join(layout.quarantineDir, name);
  if (!isInsideRoot(layout.quarantineDir, stageDir)) {
    throw new RsmError('INVALID_SKILL_NAME', `Skill path escapes quarantine: ${name}`, 2);
  }
  if (!fs.existsSync(stageDir)) return false;
  fs.rmSync(stageDir, { recursive: true, force: true });
  return true;
}

export function checkUpdates(trackedEntries = [], options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const sorted = [...trackedEntries].sort((a, b) => comparePosix(a.name, b.name));
  const results = [];

  for (const entry of sorted) {
    const base = {
      name: entry.name,
      sourceType: entry.sourceType,
      source: entry.source,
      currentCommit: entry.commit ?? null,
    };

    if (
      entry.sourceType === 'adopted' ||
      (entry.sourceType === 'git' && !GIT_SHA_RE.test(entry.commit ?? ''))
    ) {
      results.push({
        ...base,
        latestCommit: null,
        status: 'untracked-upstream',
        error: 'Adopted skill has no pinned upstream Git commit; re-stage from upstream source to track updates.',
      });
      continue;
    }

    if (entry.sourceType === 'git') {
      if (typeof entry.source !== 'string' || entry.source.length === 0 || entry.source.startsWith('-')) {
        results.push({
          ...base,
          latestCommit: null,
          status: 'unreachable',
          error: 'Invalid Git source',
        });
        continue;
      }
      try {
        const out = runGit(['ls-remote', '--', entry.source, 'HEAD'], { timeoutMs });
        const line = out.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
        const match = /^([0-9a-f]{40}|[0-9a-f]{64})\s+/.exec(line);
        if (!match) {
          results.push({
            ...base,
            latestCommit: null,
            status: 'unreachable',
            error: 'Could not resolve upstream HEAD commit',
          });
          continue;
        }
        const latestCommit = match[1];
        results.push({
          ...base,
          latestCommit,
          status: latestCommit === entry.commit ? 'up-to-date' : 'update-available',
          error: null,
        });
      } catch (err) {
        results.push({
          ...base,
          latestCommit: null,
          status: 'unreachable',
          error: err.message || 'Git source unreachable',
        });
      }
      continue;
    }

    if (entry.sourceType === 'local-dir') {
      try {
        const sourceRoot = path.resolve(entry.source);
        const normSub = entry.subpath ? validateSubpath(entry.subpath) : '.';
        const targetDir = path.resolve(sourceRoot, normSub);
        if (!isInsideRoot(sourceRoot, targetDir) || !fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          results.push({
            ...base,
            latestCommit: null,
            status: 'unreachable',
            error: `Local source directory not found: ${targetDir}`,
          });
          continue;
        }
        const latestCommit = computeTreeDigest(targetDir).digest;
        results.push({
          ...base,
          latestCommit,
          status: latestCommit === entry.commit ? 'up-to-date' : 'update-available',
          error: null,
        });
      } catch (err) {
        results.push({
          ...base,
          latestCommit: null,
          status: 'unreachable',
          error: err.message || 'Local source unreachable',
        });
      }
      continue;
    }

    results.push({
      ...base,
      latestCommit: null,
      status: 'untracked-upstream',
      error: `Unsupported sourceType: ${entry.sourceType}`,
    });
  }

  return results;
}
