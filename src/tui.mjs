import readline from 'node:readline';

import { sanitizeTerminalText } from './paths.mjs';

export const ANSI = Object.freeze({
  altScreenEnter: '\x1b[?1049h',
  altScreenExit: '\x1b[?1049l',
  cursorHide: '\x1b[?25l',
  cursorShow: '\x1b[?25h',
  clearHome: '\x1b[2J\x1b[H',
});

export class TuiInterruptError extends Error {
  constructor(signal = 'SIGINT', exitCode = signal === 'SIGTERM' ? 143 : 130) {
    super(`Interrupted by ${signal}`);
    this.name = 'TuiInterruptError';
    this.code = 'TUI_INTERRUPTED';
    this.signal = signal;
    this.exitCode = exitCode;
  }
}

export function shouldUseFullScreenTui({ stdin, stdout, env = process.env, isTTY } = {}) {
  const tty = isTTY !== undefined ? Boolean(isTTY) : Boolean(stdin?.isTTY && stdout?.isTTY);
  if (!tty) return false;
  if (typeof stdin?.setRawMode !== 'function') return false;
  if (String(env?.TERM ?? '').toLowerCase() === 'dumb') return false;
  return true;
}

export function colorsEnabled({ env = process.env, isTTY = true } = {}) {
  if (!isTTY) return false;
  if (typeof env?.NO_COLOR === 'string' && env.NO_COLOR.length > 0) return false;
  if (String(env?.TERM ?? '').toLowerCase() === 'dumb') return false;
  return true;
}

export function createPalette(enabled) {
  const on = Boolean(enabled);
  const wrap = (code) => (text) => {
    const s = String(text ?? '');
    return on ? `\x1b[${code}m${s}\x1b[0m` : s;
  };
  return Object.freeze({
    cyan: wrap(36),
    green: wrap(32),
    yellow: wrap(33),
    red: wrap(31),
    dim: wrap(2),
    bold: wrap(1),
    inverse: wrap(7),
  });
}

function parsePositiveInt(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? Math.floor(val) : null;
  }
  if (typeof val === 'string' && /^\s*\d+\s*$/.test(val)) {
    const n = Number.parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

export function getTerminalSize({ stdout, env = process.env } = {}) {
  const rawCols = parsePositiveInt(stdout?.columns) ?? parsePositiveInt(env?.COLUMNS) ?? 80;
  const rawRows = parsePositiveInt(stdout?.rows) ?? parsePositiveInt(env?.LINES) ?? 24;
  return {
    columns: Math.max(20, rawCols),
    rows: Math.max(10, rawRows),
  };
}

const ANSI_TOKEN_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_TOKEN_RE, '');
}

export function visibleLength(str) {
  return [...stripAnsi(str)].length;
}

export function truncateToWidth(str, maxWidth) {
  const text = String(str ?? '');
  const limit = Math.floor(Number(maxWidth));
  if (!Number.isFinite(limit) || limit <= 0) return '';
  if (visibleLength(text) <= limit) return text;
  if (limit === 1) return '…';

  const budget = limit - 1;
  let out = '';
  let visible = 0;
  let activeStyle = false;
  let i = 0;

  while (i < text.length && visible < budget) {
    if (text.charCodeAt(i) === 0x1b) {
      ANSI_TOKEN_RE.lastIndex = i;
      const m = ANSI_TOKEN_RE.exec(text);
      if (m && m.index === i) {
        const seq = m[0];
        out += seq;
        if (seq.startsWith('\x1b[') && seq.endsWith('m')) {
          activeStyle = seq !== '\x1b[0m' && seq !== '\x1b[m';
        }
        i += seq.length;
        continue;
      }
    }
    const cp = text.codePointAt(i);
    out += String.fromCodePoint(cp);
    visible += 1;
    i += cp > 0xffff ? 2 : 1;
  }

  out += '…';
  if (activeStyle) {
    out += '\x1b[0m';
  }
  return out;
}

function splitSanitizedLines(value) {
  if (value === undefined || value === null) return [];
  const arr = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of arr) {
    if (item === undefined || item === null) continue;
    const parts = String(item).split(/\r?\n/);
    for (const part of parts) {
      out.push(sanitizeTerminalText(part));
    }
  }
  return out;
}

function isCtrlC(str, key) {
  return Boolean((key?.ctrl && key?.name === 'c') || str === '\x03');
}

function isEnterKey(str, key) {
  return Boolean(key?.name === 'return' || key?.name === 'enter' || str === '\r' || str === '\n');
}

function styleBadge(badgeText, palette) {
  const clean = sanitizeTerminalText(badgeText);
  if (!clean) return '';
  if (/^\[[^\]]+\]$/.test(clean)) {
    const lower = clean.toLowerCase();
    if (lower.includes('safest') || lower === '[pass]' || lower === '[approved]') return palette.green(clean);
    if (lower.includes('safe')) return palette.cyan(clean);
    if (lower === '[block]' || lower === '[error]') return palette.red(clean);
    if (lower.includes('warn')) return palette.yellow(clean);
  }
  return palette.dim(clean);
}

function applyTone(text, tone, palette) {
  if (!tone || typeof tone !== 'string') return text;
  switch (tone) {
    case 'red':
      return palette.red(text);
    case 'yellow':
      return palette.yellow(text);
    case 'green':
      return palette.green(text);
    case 'cyan':
      return palette.cyan(text);
    case 'dim':
      return palette.dim(text);
    case 'bold':
      return palette.bold(text);
    default:
      return text;
  }
}

export function wrapLineToWidth(text, maxWidth) {
  const raw = String(text ?? '');
  const limit = Number.isFinite(Number(maxWidth)) ? Math.floor(Number(maxWidth)) : 0;
  if (limit <= 0) return [raw];
  const chars = [...raw];
  if (chars.length <= limit) return [raw];

  const prefixMatch = raw.match(/^([ \t]*)(?:(?:[-*•]|\d+\.)[ \t]+)?/);
  const rawPrefixLen = prefixMatch ? [...prefixMatch[0]].length : 0;
  const minContent = Math.min(limit, Math.max(8, Math.floor(limit / 2)));
  const maxIndent = Math.max(0, limit - minContent);
  const hangingIndent = ' '.repeat(Math.min(rawPrefixLen, maxIndent));

  const out = [];
  let pos = 0;
  while (pos < chars.length) {
    const isFirst = out.length === 0;
    const prefix = isFirst ? '' : hangingIndent;
    const avail = Math.max(1, limit - prefix.length);
    if (chars.length - pos <= avail) {
      out.push(prefix + chars.slice(pos).join(''));
      break;
    }

    const end = pos + avail;
    const minBreak = isFirst ? Math.min(rawPrefixLen, end) : pos;
    let breakAt = -1;
    if (/[ \t]/.test(chars[end])) {
      breakAt = end;
    } else {
      for (let i = end - 1; i > minBreak; i -= 1) {
        if (/[ \t]/.test(chars[i])) {
          breakAt = i;
          break;
        }
      }
    }

    if (breakAt > pos) {
      const seg = chars.slice(pos, breakAt).join('').replace(/[ \t]+$/, '');
      out.push(prefix + seg);
      pos = breakAt;
      while (pos < chars.length && /[ \t]/.test(chars[pos])) {
        pos += 1;
      }
    } else {
      out.push(prefix + chars.slice(pos, end).join(''));
      pos = end;
    }
  }
  return out.length > 0 ? out : [''];
}

function normalizeViewEntries(lines) {
  if (lines === undefined || lines === null) return [];
  const arr = Array.isArray(lines) ? lines : [lines];
  const out = [];
  for (const item of arr) {
    if (item === undefined || item === null) continue;
    if (typeof item === 'object' && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, 'text')) {
      const tone = typeof item.tone === 'string' ? item.tone : null;
      for (const part of String(item.text ?? '').split(/\r?\n/)) {
        out.push({ text: sanitizeTerminalText(part), tone });
      }
      continue;
    }
    for (const part of String(item).split(/\r?\n/)) {
      out.push({ text: sanitizeTerminalText(part), tone: null });
    }
  }
  return out;
}

const NON_PRINTABLE_KEY_NAMES = new Set([
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  'delete',
  'tab',
  'escape',
  'return',
  'enter',
  'backspace',
  'clear',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
]);

export function createTuiSession({
  stdin = process.stdin,
  stdout = process.stdout,
  env = process.env,
  isTTY,
  version = '0.0.0',
  getStatus = null,
  signalTarget = process,
} = {}) {
  const effectiveIsTTY =
    isTTY !== undefined ? Boolean(isTTY) : Boolean(stdin?.isTTY && stdout?.isTTY);
  const fullScreen = shouldUseFullScreenTui({ stdin, stdout, env, isTTY });
  const mode = fullScreen ? 'full-screen-tui' : 'line-fallback';
  const colorOn = fullScreen && colorsEnabled({ env, isTTY: effectiveIsTTY });
  const palette = createPalette(colorOn);

  let entered = false;
  let keypressInitialized = false;
  let resizeHandler = null;
  let sigintHandler = null;
  let sigtermHandler = null;
  let currentRender = null;
  let activeKeypressHandler = null;
  let activeEndHandler = null;
  let activeSpinnerTimer = null;
  let activeAbort = null;

  // Lazy line-fallback readline state
  let rl = null;
  const lineQueue = [];
  const lineWaiters = [];
  let lineClosed = false;

  function addPrependSignal(signal, handler) {
    if (!signalTarget) return;
    if (typeof signalTarget.prependListener === 'function') {
      signalTarget.prependListener(signal, handler);
    } else if (typeof signalTarget.on === 'function') {
      signalTarget.on(signal, handler);
    }
  }

  function removeSignal(signal, handler) {
    if (!signalTarget || !handler) return;
    if (typeof signalTarget.removeListener === 'function') {
      signalTarget.removeListener(signal, handler);
    } else if (typeof signalTarget.off === 'function') {
      signalTarget.off(signal, handler);
    }
  }

  function clearSpinnerTimer() {
    if (activeSpinnerTimer !== null) {
      clearInterval(activeSpinnerTimer);
      activeSpinnerTimer = null;
    }
  }

  function detachWidgetListeners() {
    if (activeKeypressHandler) {
      stdin.removeListener('keypress', activeKeypressHandler);
      activeKeypressHandler = null;
    }
    if (activeEndHandler) {
      stdin.removeListener('end', activeEndHandler);
      stdin.removeListener('close', activeEndHandler);
      activeEndHandler = null;
    }
    currentRender = null;
    activeAbort = null;
  }

  function closeReadline(abortError = null) {
    lineClosed = true;
    while (lineWaiters.length > 0) {
      const w = lineWaiters.shift();
      if (abortError) {
        w.reject(abortError);
      } else {
        w.resolve(null);
      }
    }
    if (rl) {
      const prevRl = rl;
      rl = null;
      try {
        prevRl.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  function ensureReadline() {
    if (rl || lineClosed) return;
    rl = readline.createInterface({
      input: stdin,
      terminal: false,
    });
    rl.on('line', (line) => {
      if (lineWaiters.length > 0) {
        lineWaiters.shift().resolve(line);
      } else {
        lineQueue.push(line);
      }
    });
    rl.on('close', () => {
      lineClosed = true;
      while (lineWaiters.length > 0) {
        lineWaiters.shift().resolve(null);
      }
    });
  }

  function readLineFallback(promptText) {
    ensureReadline();
    stdout.write(promptText);
    if (lineQueue.length > 0) {
      return Promise.resolve(lineQueue.shift());
    }
    if (lineClosed) {
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      lineWaiters.push(waiter);
      activeAbort = (err) => {
        const idx = lineWaiters.indexOf(waiter);
        if (idx !== -1) lineWaiters.splice(idx, 1);
        reject(err);
      };
    }).finally(() => {
      activeAbort = null;
    });
  }

  function handleSignal(signal, exitCode) {
    const interruptErr = new TuiInterruptError(signal, exitCode);
    const abort = activeAbort;
    activeAbort = null;
    exit(interruptErr);
    if (abort) {
      abort(interruptErr);
    }
  }

  function ensureKeypressReady() {
    if (!keypressInitialized) {
      readline.emitKeypressEvents(stdin, { escapeCodeTimeout: 50 });
      keypressInitialized = true;
    }
  }

  function enter() {
    if (entered) return;
    entered = true;

    sigintHandler = () => handleSignal('SIGINT', 130);
    sigtermHandler = () => handleSignal('SIGTERM', 143);
    addPrependSignal('SIGINT', sigintHandler);
    addPrependSignal('SIGTERM', sigtermHandler);

    if (fullScreen) {
      ensureKeypressReady();
      try {
        stdin.setRawMode(true);
      } catch {
        // Ignore mock errors
      }
      if (typeof stdin.resume === 'function') {
        stdin.resume();
      }
      stdout.write(ANSI.altScreenEnter + ANSI.cursorHide);

      resizeHandler = () => {
        if (currentRender) {
          currentRender();
        }
      };
      if (typeof stdout.on === 'function') {
        stdout.on('resize', resizeHandler);
      }
    }
  }

  function exit(abortError = null) {
    clearSpinnerTimer();
    detachWidgetListeners();
    closeReadline(abortError);

    if (sigintHandler) {
      removeSignal('SIGINT', sigintHandler);
      sigintHandler = null;
    }
    if (sigtermHandler) {
      removeSignal('SIGTERM', sigtermHandler);
      sigtermHandler = null;
    }
    if (resizeHandler) {
      if (typeof stdout.removeListener === 'function') {
        stdout.removeListener('resize', resizeHandler);
      } else if (typeof stdout.off === 'function') {
        stdout.off('resize', resizeHandler);
      }
      resizeHandler = null;
    }

    if (entered) {
      entered = false;
      if (fullScreen) {
        try {
          stdin.setRawMode(false);
        } catch {
          // Ignore teardown errors
        }
        if (typeof stdin.pause === 'function') {
          try {
            stdin.pause();
          } catch {
            // Ignore pause errors
          }
        }
        stdout.write(ANSI.cursorShow + ANSI.altScreenExit);
      }
    }
  }

  function readStatus() {
    const fallback = { model: 'not configured', tracked: 0, unmanaged: 0 };
    if (typeof getStatus !== 'function') return fallback;
    try {
      const s = getStatus();
      if (!s || typeof s !== 'object') return fallback;
      return {
        model: s.model ? sanitizeTerminalText(String(s.model)) : 'not configured',
        tracked: Number.isFinite(Number(s.tracked)) ? Number(s.tracked) : 0,
        unmanaged: Number.isFinite(Number(s.unmanaged)) ? Number(s.unmanaged) : 0,
      };
    } catch {
      return fallback;
    }
  }

  function buildChrome({
    breadcrumb = '',
    subtitle = '',
    details = [],
    footerHint = '',
    reserveIndicator = false,
  }) {
    const { columns, rows } = getTerminalSize({ stdout, env });
    const maxCols = Math.max(1, columns - 1);
    const maxRows = rows >= 12 ? rows - 1 : rows;
    const rule = palette.dim('─'.repeat(Math.min(maxCols, 76)));
    const cleanVersion = sanitizeTerminalText(String(version));
    const cleanCrumb = sanitizeTerminalText(String(breadcrumb || ''));
    const titleRaw = cleanCrumb
      ? `Riftspec Skills Manager (rsm v${cleanVersion}) › ${cleanCrumb}`
      : `Riftspec Skills Manager (rsm v${cleanVersion})`;
    const titleLine = palette.bold(palette.cyan(titleRaw));

    const status = readStatus();
    const statusLine =
      palette.dim('Model: ') +
      status.model +
      palette.dim('  ·  Tracked: ') +
      String(status.tracked) +
      palette.dim('  ·  Unmanaged: ') +
      String(status.unmanaged);

    const extraHeaderRaw = [];
    if (typeof subtitle === 'string' && subtitle.length > 0) {
      for (const l of splitSanitizedLines(subtitle)) {
        for (const wl of wrapLineToWidth(l, maxCols)) {
          extraHeaderRaw.push(palette.bold(wl));
        }
      }
    }
    for (const l of splitSanitizedLines(details)) {
      for (const wl of wrapLineToWidth(l, maxCols)) {
        extraHeaderRaw.push(wl);
      }
    }

    const baseChromeLines = 5; // title, status, top rule, bottom rule, footer
    const indicatorLines = reserveIndicator ? 1 : 0;
    const minBody = 3;
    const maxExtraHeader = Math.max(0, maxRows - baseChromeLines - indicatorLines - minBody);
    const extraHeader =
      extraHeaderRaw.length <= maxExtraHeader
        ? extraHeaderRaw
        : maxExtraHeader === 0
          ? []
          : [...extraHeaderRaw.slice(0, maxExtraHeader - 1), palette.dim('…')];

    const fixedChromeLines = baseChromeLines + indicatorLines + extraHeader.length;
    const bodyHeight = Math.max(1, maxRows - fixedChromeLines);
    const footerLine = palette.dim(sanitizeTerminalText(footerHint));

    return {
      columns: maxCols,
      rows: maxRows,
      bodyHeight,
      headerLines: [titleLine, statusLine, rule, ...extraHeader],
      bottomRule: rule,
      footerLine,
    };
  }

  function writeFrame({ headerLines, bodyLines, indicatorLine = null, bottomRule, footerLine, columns, rows }) {
    const all = [...headerLines, ...bodyLines];
    if (indicatorLine !== null && indicatorLine !== undefined) {
      all.push(indicatorLine);
    }
    all.push(bottomRule, footerLine);
    const bounded = all.slice(0, rows).map((line) => truncateToWidth(line, columns));
    stdout.write(ANSI.clearHome + bounded.join('\r\n'));
  }

  async function select({
    breadcrumb = '',
    subtitle = '',
    details = [],
    items = [],
    initialIndex = 0,
    allowBack = true,
    backLabel = 'Back',
    footerHint,
    actionKeys = [],
  } = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      return null;
    }

    if (!fullScreen) {
      if (breadcrumb) {
        stdout.write(`\n${sanitizeTerminalText(breadcrumb)}\n`);
      }
      if (typeof subtitle === 'string' && subtitle.length > 0) {
        for (const l of splitSanitizedLines(subtitle)) {
          stdout.write(`${l}\n`);
        }
      }
      for (const l of splitSanitizedLines(details)) {
        stdout.write(`${l}\n`);
      }
      items.forEach((item, idx) => {
        const cleanTag = item.tag ? sanitizeTerminalText(item.tag) : '';
        const cleanLabel = sanitizeTerminalText(item.label);
        const cleanStats = item.stats ? sanitizeTerminalText(item.stats) : '';
        const badge = item.badge ? ` ${sanitizeTerminalText(item.badge)}` : '';
        const desc = item.description ? ` — ${sanitizeTerminalText(item.description)}` : '';
        const dis = item.disabled ? ' (disabled)' : '';
        stdout.write(
          `  ${idx + 1}. ${cleanTag ? `${cleanTag}  ` : ''}${cleanLabel}${cleanStats ? `  ${cleanStats}` : ''}${badge}${desc}${dis}\n`
        );
      });
      if (allowBack) {
        stdout.write(`  0. ${sanitizeTerminalText(backLabel)}\n`);
      }
      while (true) {
        const raw = await readLineFallback('Select an option: ');
        if (raw === null) return null;
        const trimmed = raw.trim();
        if (allowBack && (trimmed === '' || trimmed === '0' || trimmed.toLowerCase() === 'q')) {
          return null;
        }
        if (/^\d+$/.test(trimmed)) {
          const n = Number.parseInt(trimmed, 10);
          if (n >= 1 && n <= items.length && !items[n - 1].disabled) {
            return items[n - 1].id;
          }
        }
        const exact = items.find(
          (item) => !item.disabled && (item.id === trimmed || item.label === trimmed)
        );
        if (exact) return exact.id;
        const lower = trimmed.toLowerCase();
        const ci = items.find(
          (item) =>
            !item.disabled &&
            (String(item.id).toLowerCase() === lower || String(item.label).toLowerCase() === lower)
        );
        if (ci) return ci.id;
        stdout.write('Invalid selection.\n');
      }
    }

    ensureKeypressReady();
    const findNextEnabled = (start, step) => {
      const len = items.length;
      let idx = ((start % len) + len) % len;
      for (let count = 0; count < len; count += 1) {
        if (!items[idx].disabled) return idx;
        idx = ((idx + step) % len + len) % len;
      }
      return Math.max(0, Math.min(len - 1, initialIndex));
    };

    const findNearestEnabled = (target, dir) => {
      const clamped = Math.max(0, Math.min(items.length - 1, target));
      if (!items[clamped].disabled) return clamped;
      for (let i = clamped + dir; i >= 0 && i < items.length; i += dir) {
        if (!items[i].disabled) return i;
      }
      for (let i = clamped - dir; i >= 0 && i < items.length; i -= dir) {
        if (!items[i].disabled) return i;
      }
      return clamped;
    };

    let selected = findNextEnabled(Math.max(0, Math.min(items.length - 1, initialIndex)), 1);
    let scrollOffset = 0;
    let lastBodyHeight = 3;
    const showQuickNumbers = items.length <= 9;
    const normalizedActionKeys = new Set(
      Array.isArray(actionKeys)
        ? actionKeys
            .filter((k) => typeof k === 'string' && k.length === 1)
            .map((k) => k.toLowerCase())
        : []
    );

    const quickPickSegment = showQuickNumbers ? '1-9 Quick pick  ·  ' : '';
    const hint =
      footerHint ??
      (allowBack
        ? `↑/↓ Move  ·  ${quickPickSegment}Enter Select  ·  Esc/q ${sanitizeTerminalText(backLabel)}  ·  Ctrl+C Exit`
        : `↑/↓ Move  ·  ${quickPickSegment}Enter Select  ·  Ctrl+C Exit`);

    const render = () => {
      const probe = buildChrome({
        breadcrumb,
        subtitle,
        details,
        footerHint: hint,
        reserveIndicator: false,
      });
      const needsScroll = items.length > probe.bodyHeight;
      const chrome = needsScroll
        ? buildChrome({
            breadcrumb,
            subtitle,
            details,
            footerHint: hint,
            reserveIndicator: true,
          })
        : probe;
      lastBodyHeight = chrome.bodyHeight;

      if (selected < scrollOffset) {
        scrollOffset = selected;
      } else if (selected >= scrollOffset + chrome.bodyHeight) {
        scrollOffset = selected - chrome.bodyHeight + 1;
      }
      const maxOffset = Math.max(0, items.length - chrome.bodyHeight);
      scrollOffset = Math.max(0, Math.min(scrollOffset, maxOffset));

      const slice = items.slice(scrollOffset, scrollOffset + chrome.bodyHeight);
      const bodyLines = slice.map((item, relIdx) => {
        const idx = scrollOffset + relIdx;
        const isSel = idx === selected;
        const pointer = isSel ? palette.cyan('❯ ') : '  ';
        const numPrefix = showQuickNumbers ? `${idx + 1}. ` : '';
        const rawTag = item.tag ? sanitizeTerminalText(item.tag) : '';
        const tagPart = rawTag
          ? `${item.disabled ? palette.dim(rawTag) : item.tagTone ? applyTone(rawTag, item.tagTone, palette) : rawTag}  `
          : '';
        const rawLabel = sanitizeTerminalText(item.label);
        let label;
        if (item.disabled) {
          label = palette.dim(rawLabel);
        } else if (rawTag) {
          label = isSel ? palette.bold(rawLabel) : rawLabel;
        } else if (isSel) {
          label = item.tone
            ? palette.bold(applyTone(rawLabel, item.tone, palette))
            : palette.bold(palette.cyan(rawLabel));
        } else if (item.tone) {
          label = applyTone(rawLabel, item.tone, palette);
        } else {
          label = rawLabel;
        }
        const statsPart = item.stats ? `  ${palette.dim(sanitizeTerminalText(item.stats))}` : '';
        const badge = item.badge ? ` ${styleBadge(item.badge, palette)}` : '';
        const desc = item.description ? palette.dim(` — ${sanitizeTerminalText(item.description)}`) : '';
        return `${pointer}${numPrefix}${tagPart}${label}${statsPart}${badge}${desc}`;
      });

      const indicatorLine = needsScroll
        ? palette.dim(
            `Showing ${scrollOffset + 1}–${Math.min(items.length, scrollOffset + chrome.bodyHeight)} of ${items.length}`
          )
        : null;

      writeFrame({
        headerLines: chrome.headerLines,
        bodyLines,
        indicatorLine,
        bottomRule: chrome.bottomRule,
        footerLine: chrome.footerLine,
        columns: chrome.columns,
        rows: chrome.rows,
      });
    };

    return new Promise((resolve, reject) => {
      const finish = (fn, arg) => {
        detachWidgetListeners();
        fn(arg);
      };

      activeAbort = (err) => finish(reject, err);
      currentRender = render;

      activeEndHandler = () => finish(resolve, null);
      stdin.once('end', activeEndHandler);
      stdin.once('close', activeEndHandler);

      activeKeypressHandler = (str, key) => {
        if (isCtrlC(str, key)) {
          finish(reject, new TuiInterruptError('SIGINT', 130));
          return;
        }
        if (key?.name === 'up' || str === 'k') {
          selected = findNextEnabled(selected - 1, -1);
          render();
          return;
        }
        if (key?.name === 'down' || str === 'j') {
          selected = findNextEnabled(selected + 1, 1);
          render();
          return;
        }
        if (key?.name === 'home') {
          selected = findNearestEnabled(0, 1);
          render();
          return;
        }
        if (key?.name === 'end') {
          selected = findNearestEnabled(items.length - 1, -1);
          render();
          return;
        }
        if (key?.name === 'pageup') {
          selected = findNearestEnabled(selected - lastBodyHeight, -1);
          render();
          return;
        }
        if (key?.name === 'pagedown') {
          selected = findNearestEnabled(selected + lastBodyHeight, 1);
          render();
          return;
        }
        if (
          showQuickNumbers &&
          !key?.ctrl &&
          !key?.meta &&
          typeof str === 'string' &&
          str.length === 1 &&
          str >= '1' &&
          str <= '9'
        ) {
          const idx = Number(str) - 1;
          if (idx < items.length && !items[idx].disabled) {
            finish(resolve, items[idx].id);
          }
          return;
        }
        if (isEnterKey(str, key)) {
          if (!items[selected]?.disabled) {
            finish(resolve, items[selected].id);
          }
          return;
        }
        if ((key?.name === 'escape' || str === 'q') && allowBack) {
          finish(resolve, null);
          return;
        }
        if (
          normalizedActionKeys.size > 0 &&
          !key?.ctrl &&
          !key?.meta &&
          typeof str === 'string' &&
          str.length === 1 &&
          normalizedActionKeys.has(str.toLowerCase())
        ) {
          if (items[selected] && !items[selected].disabled) {
            finish(resolve, {
              __tuiAction: true,
              key: str.toLowerCase(),
              id: items[selected].id,
              index: selected,
            });
          }
        }
      };

      stdin.on('keypress', activeKeypressHandler);
      render();
    });
  }

  async function input({
    breadcrumb = '',
    subtitle = '',
    details = [],
    prompt = '',
    defaultValue = '',
    placeholder = '',
    allowEmpty = false,
    footerHint,
  } = {}) {
    if (!fullScreen) {
      if (typeof subtitle === 'string' && subtitle.length > 0) {
        for (const l of splitSanitizedLines(subtitle)) {
          stdout.write(`${l}\n`);
        }
      }
      for (const l of splitSanitizedLines(details)) {
        stdout.write(`${l}\n`);
      }
      const cleanPrompt = sanitizeTerminalText(prompt);
      let promptStr;
      if (defaultValue) {
        const base = cleanPrompt.replace(/[:\s]+$/, '');
        promptStr = `${base} [${sanitizeTerminalText(defaultValue)}]: `;
      } else {
        promptStr = cleanPrompt.endsWith(' ') ? cleanPrompt : `${cleanPrompt} `;
      }
      const raw = await readLineFallback(promptStr);
      if (raw === null) return null;
      if (raw === '') {
        if (defaultValue) return String(defaultValue);
        if (allowEmpty) return '';
        return null;
      }
      return raw;
    }

    ensureKeypressReady();
    let value = String(defaultValue ?? '');
    let warning = '';
    const cleanPrompt = sanitizeTerminalText(prompt);
    const cleanPlaceholder = sanitizeTerminalText(placeholder);
    const hint =
      footerHint ??
      'Type value  ·  Backspace Delete  ·  Ctrl+U Clear  ·  Enter Submit  ·  Esc Cancel  ·  Ctrl+C Exit';

    const render = () => {
      const chrome = buildChrome({
        breadcrumb,
        subtitle,
        details,
        footerHint: hint,
        reserveIndicator: Boolean(warning),
      });
      const shownVal =
        value.length > 0
          ? sanitizeTerminalText(value)
          : cleanPlaceholder
            ? palette.dim(cleanPlaceholder)
            : '';
      const promptLine = `${palette.bold(cleanPrompt)} ${shownVal}`;
      const indicatorLine = warning ? palette.yellow(warning) : null;

      writeFrame({
        headerLines: chrome.headerLines,
        bodyLines: [promptLine],
        indicatorLine,
        bottomRule: chrome.bottomRule,
        footerLine: chrome.footerLine,
        columns: chrome.columns,
        rows: chrome.rows,
      });
      stdout.write(ANSI.cursorShow);
    };

    try {
      return await new Promise((resolve, reject) => {
        const finish = (fn, arg) => {
          detachWidgetListeners();
          fn(arg);
        };

        activeAbort = (err) => finish(reject, err);
        currentRender = render;

        activeEndHandler = () => finish(resolve, null);
        stdin.once('end', activeEndHandler);
        stdin.once('close', activeEndHandler);

        activeKeypressHandler = (str, key) => {
          if (isCtrlC(str, key)) {
            finish(reject, new TuiInterruptError('SIGINT', 130));
            return;
          }
          if (key?.name === 'escape') {
            finish(resolve, null);
            return;
          }
          if (isEnterKey(str, key)) {
            if (value.length === 0 && !allowEmpty) {
              warning = 'Value is required (press Esc to cancel).';
              render();
              return;
            }
            finish(resolve, value);
            return;
          }
          if (key?.name === 'backspace' || str === '\x7f' || str === '\x08') {
            const chars = [...value];
            chars.pop();
            value = chars.join('');
            warning = '';
            render();
            return;
          }
          if (key?.ctrl && key?.name === 'u') {
            value = '';
            warning = '';
            render();
            return;
          }
          if (key?.ctrl || key?.meta) return;
          if (key?.name && NON_PRINTABLE_KEY_NAMES.has(key.name)) return;
          if (typeof str === 'string' && str.length > 0 && !str.startsWith('\x1b')) {
            const printable = str.replace(/[\x00-\x1f\x7f]/g, '');
            if (printable.length > 0) {
              value += printable;
              warning = '';
              render();
            }
          }
        };

        stdin.on('keypress', activeKeypressHandler);
        render();
      });
    } finally {
      if (entered) {
        stdout.write(ANSI.cursorHide);
      }
    }
  }

  async function confirm({
    breadcrumb = '',
    subtitle = '',
    details = [],
    message = '',
    defaultYes = false,
    footerHint,
  } = {}) {
    if (!fullScreen) {
      if (typeof subtitle === 'string' && subtitle.length > 0) {
        for (const l of splitSanitizedLines(subtitle)) {
          stdout.write(`${l}\n`);
        }
      }
      for (const l of splitSanitizedLines(details)) {
        stdout.write(`${l}\n`);
      }
      const promptStr = `${sanitizeTerminalText(message)} (${defaultYes ? 'Y/n' : 'y/N'}): `;
      while (true) {
        const raw = await readLineFallback(promptStr);
        if (raw === null) return false;
        const norm = raw.trim().toLowerCase();
        if (norm === '') return Boolean(defaultYes);
        if (norm === 'y' || norm === 'yes') return true;
        if (norm === 'n' || norm === 'no') return false;
        stdout.write('Please enter y or n.\n');
      }
    }

    ensureKeypressReady();
    let choice = Boolean(defaultYes);
    const cleanMessage = sanitizeTerminalText(message);
    const hint =
      footerHint ?? '←/→/Tab Toggle  ·  y/n Quick answer  ·  Enter Confirm  ·  Esc/q No  ·  Ctrl+C Exit';

    const render = () => {
      const chrome = buildChrome({
        breadcrumb,
        subtitle,
        details,
        footerHint: hint,
        reserveIndicator: false,
      });

      const yesBtn = choice
        ? colorOn
          ? palette.inverse(palette.bold(' [ Yes ] '))
          : '❯ [ Yes ]'
        : colorOn
          ? palette.dim(' [ Yes ] ')
          : '  [ Yes ]';
      const noBtn = !choice
        ? colorOn
          ? palette.inverse(palette.bold(' [ No ] '))
          : '❯ [ No ]'
        : colorOn
          ? palette.dim(' [ No ] ')
          : '  [ No ]';

      const wrappedMsg = wrapLineToWidth(cleanMessage, chrome.columns).map((wl) => palette.bold(wl));
      writeFrame({
        headerLines: chrome.headerLines,
        bodyLines: [...wrappedMsg, `${yesBtn}  ${noBtn}`],
        indicatorLine: null,
        bottomRule: chrome.bottomRule,
        footerLine: chrome.footerLine,
        columns: chrome.columns,
        rows: chrome.rows,
      });
    };

    return new Promise((resolve, reject) => {
      const finish = (fn, arg) => {
        detachWidgetListeners();
        fn(arg);
      };

      activeAbort = (err) => finish(reject, err);
      currentRender = render;

      activeEndHandler = () => finish(resolve, false);
      stdin.once('end', activeEndHandler);
      stdin.once('close', activeEndHandler);

      activeKeypressHandler = (str, key) => {
        if (isCtrlC(str, key)) {
          finish(reject, new TuiInterruptError('SIGINT', 130));
          return;
        }
        if (
          ['left', 'right', 'up', 'down', 'tab'].includes(key?.name) ||
          str === 'h' ||
          str === 'l'
        ) {
          choice = !choice;
          render();
          return;
        }
        if (str === 'y' || str === 'Y') {
          finish(resolve, true);
          return;
        }
        if (str === 'n' || str === 'N' || key?.name === 'escape' || str === 'q') {
          finish(resolve, false);
          return;
        }
        if (isEnterKey(str, key)) {
          finish(resolve, choice);
        }
      };

      stdin.on('keypress', activeKeypressHandler);
      render();
    });
  }

  async function withSpinner({ breadcrumb = '', message = 'Working...' } = {}, asyncFn) {
    const ac = new AbortController();
    let currentMessage = sanitizeTerminalText(message);
    let summaryLine = '';
    let progressLines = [];
    let active = true;

    if (!fullScreen) {
      stdout.write(`${currentMessage}\n`);
      const progress = {
        signal: ac.signal,
        setMessage(msg) {
          if (!active) return;
          currentMessage = sanitizeTerminalText(String(msg ?? ''));
          stdout.write(`${currentMessage}\n`);
        },
        setSummary(line) {
          if (!active) return;
          summaryLine = line ? sanitizeTerminalText(String(line)).split(/\r?\n/)[0] : '';
        },
        setLines(lines) {
          if (!active) return;
          progressLines = splitSanitizedLines(lines);
        },
        pushLine(line) {
          if (!active) return;
          const parts = splitSanitizedLines(line);
          progressLines.push(...parts);
          for (const part of parts) {
            stdout.write(`${part}\n`);
          }
        },
      };

      let rejectInterrupt;
      const interruptPromise = new Promise((_, reject) => {
        rejectInterrupt = reject;
      });
      activeAbort = (err) => {
        if (!ac.signal.aborted) {
          ac.abort(err);
        }
        rejectInterrupt(err);
      };
      let fnPromise;
      try {
        fnPromise = Promise.resolve(asyncFn(progress));
      } catch (err) {
        fnPromise = Promise.reject(err);
      }
      try {
        return await Promise.race([fnPromise, interruptPromise]);
      } catch (err) {
        fnPromise.catch(() => {});
        throw err;
      } finally {
        active = false;
        activeAbort = null;
      }
    }

    ensureKeypressReady();
    const frames = colorOn
      ? ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
      : ['|', '/', '-', '\\'];
    let frameIdx = 0;
    const startedAt = Date.now();

    const render = () => {
      if (!active) return;
      const chrome = buildChrome({
        breadcrumb,
        footerHint: 'Working…  ·  Ctrl+C Cancel',
        reserveIndicator: false,
      });
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const glyph = colorOn ? palette.cyan(frames[frameIdx]) : frames[frameIdx];
      const headerLine = `${glyph} ${currentMessage} ${palette.dim(`(${elapsedSec}s)`)}`;
      const topLines = summaryLine ? [headerLine, summaryLine] : [headerLine];
      const maxProgress = Math.max(0, chrome.bodyHeight - topLines.length);
      let visibleProgress;
      if (maxProgress === 0) {
        visibleProgress = [];
      } else if (progressLines.length <= maxProgress) {
        visibleProgress = progressLines;
      } else if (maxProgress === 1) {
        visibleProgress = progressLines.slice(-1);
      } else {
        const shownCount = maxProgress - 1;
        const hiddenCount = progressLines.length - shownCount;
        visibleProgress = [
          palette.dim(`  … +${hiddenCount} earlier`),
          ...progressLines.slice(-shownCount),
        ];
      }

      writeFrame({
        headerLines: chrome.headerLines,
        bodyLines: [...topLines, ...visibleProgress],
        indicatorLine: null,
        bottomRule: chrome.bottomRule,
        footerLine: chrome.footerLine,
        columns: chrome.columns,
        rows: chrome.rows,
      });
    };

    const progress = {
      signal: ac.signal,
      setMessage(msg) {
        if (!active) return;
        currentMessage = sanitizeTerminalText(String(msg ?? ''));
        render();
      },
      setSummary(line) {
        if (!active) return;
        summaryLine = line ? sanitizeTerminalText(String(line)).split(/\r?\n/)[0] : '';
        render();
      },
      setLines(lines) {
        if (!active) return;
        progressLines = splitSanitizedLines(lines);
        render();
      },
      pushLine(line) {
        if (!active) return;
        progressLines.push(...splitSanitizedLines(line));
        render();
      },
    };

    currentRender = render;
    // Render frame 0 synchronously before running asyncFn
    render();

    activeSpinnerTimer = setInterval(() => {
      frameIdx = (frameIdx + 1) % frames.length;
      render();
    }, 80);
    if (typeof activeSpinnerTimer.unref === 'function') {
      activeSpinnerTimer.unref();
    }

    let rejectInterrupt;
    const interruptPromise = new Promise((_, reject) => {
      rejectInterrupt = reject;
    });

    const triggerInterrupt = (err) => {
      if (!ac.signal.aborted) {
        ac.abort(err);
      }
      rejectInterrupt(err);
    };

    activeAbort = triggerInterrupt;
    activeKeypressHandler = (str, key) => {
      if (isCtrlC(str, key)) {
        triggerInterrupt(new TuiInterruptError('SIGINT', 130));
      }
    };
    stdin.on('keypress', activeKeypressHandler);

    let fnPromise;
    try {
      fnPromise = Promise.resolve(asyncFn(progress));
    } catch (err) {
      fnPromise = Promise.reject(err);
    }

    try {
      return await Promise.race([fnPromise, interruptPromise]);
    } catch (err) {
      // Prevent unhandled rejection if fnPromise rejects after interrupt
      fnPromise.catch(() => {});
      throw err;
    } finally {
      active = false;
      clearSpinnerTimer();
      detachWidgetListeners();
    }
  }

  async function view({
    breadcrumb = '',
    subtitle = '',
    lines = [],
    footerHint,
    initialOffset = 0,
    actionKeys = [],
  } = {}) {
    const entries = normalizeViewEntries(lines);

    if (!fullScreen) {
      if (typeof subtitle === 'string' && subtitle.length > 0) {
        for (const l of splitSanitizedLines(subtitle)) {
          stdout.write(`${l}\n`);
        }
      }
      for (const entry of entries) {
        stdout.write(`${colorOn && entry.tone ? applyTone(entry.text, entry.tone, palette) : entry.text}\n`);
      }
      return true;
    }

    ensureKeypressReady();
    let offset =
      Number.isFinite(Number(initialOffset)) && Number(initialOffset) > 0
        ? Math.floor(Number(initialOffset))
        : 0;
    let lastBodyHeight = 3;
    let lastWrappedCount = entries.length;
    const normalizedActionKeys = new Set(
      Array.isArray(actionKeys)
        ? actionKeys
            .filter((k) => typeof k === 'string' && k.length === 1)
            .map((k) => k.toLowerCase())
        : []
    );
    const hint =
      footerHint ?? '↑/↓/PgUp/PgDn Scroll  ·  Enter Continue  ·  Esc/q Back  ·  Ctrl+C Exit';

    const render = () => {
      const probe = buildChrome({
        breadcrumb,
        subtitle,
        footerHint: hint,
        reserveIndicator: false,
      });
      const wrappedLines = [];
      for (const entry of entries) {
        for (const part of wrapLineToWidth(entry.text, probe.columns)) {
          wrappedLines.push(colorOn && entry.tone ? applyTone(part, entry.tone, palette) : part);
        }
      }
      lastWrappedCount = wrappedLines.length;

      const needsScroll = wrappedLines.length > probe.bodyHeight;
      const chrome = needsScroll
        ? buildChrome({
            breadcrumb,
            subtitle,
            footerHint: hint,
            reserveIndicator: true,
          })
        : probe;
      lastBodyHeight = chrome.bodyHeight;

      const maxOffset = Math.max(0, wrappedLines.length - chrome.bodyHeight);
      offset = Math.max(0, Math.min(offset, maxOffset));

      const bodyLines = wrappedLines.slice(offset, offset + chrome.bodyHeight);
      const indicatorLine = needsScroll
        ? palette.dim(
            `Lines ${offset + 1}–${Math.min(wrappedLines.length, offset + chrome.bodyHeight)} of ${wrappedLines.length}`
          )
        : null;

      writeFrame({
        headerLines: chrome.headerLines,
        bodyLines,
        indicatorLine,
        bottomRule: chrome.bottomRule,
        footerLine: chrome.footerLine,
        columns: chrome.columns,
        rows: chrome.rows,
      });
    };

    return new Promise((resolve, reject) => {
      const finish = (fn, arg) => {
        detachWidgetListeners();
        fn(arg);
      };

      activeAbort = (err) => finish(reject, err);
      currentRender = render;

      activeEndHandler = () => finish(resolve, false);
      stdin.once('end', activeEndHandler);
      stdin.once('close', activeEndHandler);

      activeKeypressHandler = (str, key) => {
        if (isCtrlC(str, key)) {
          finish(reject, new TuiInterruptError('SIGINT', 130));
          return;
        }
        const maxOffset = Math.max(0, lastWrappedCount - lastBodyHeight);
        if (key?.name === 'up' || str === 'k') {
          offset = Math.max(0, offset - 1);
          render();
          return;
        }
        if (key?.name === 'down' || str === 'j') {
          offset = Math.min(maxOffset, offset + 1);
          render();
          return;
        }
        if (key?.name === 'pageup') {
          offset = Math.max(0, offset - lastBodyHeight);
          render();
          return;
        }
        if (key?.name === 'pagedown') {
          offset = Math.min(maxOffset, offset + lastBodyHeight);
          render();
          return;
        }
        if (key?.name === 'home') {
          offset = 0;
          render();
          return;
        }
        if (key?.name === 'end') {
          offset = maxOffset;
          render();
          return;
        }
        if (isEnterKey(str, key)) {
          finish(resolve, true);
          return;
        }
        if (key?.name === 'escape' || str === 'q') {
          finish(resolve, false);
          return;
        }
        if (
          normalizedActionKeys.size > 0 &&
          !key?.ctrl &&
          !key?.meta &&
          typeof str === 'string' &&
          str.length === 1 &&
          normalizedActionKeys.has(str.toLowerCase())
        ) {
          finish(resolve, {
            __tuiAction: true,
            key: str.toLowerCase(),
            offset,
          });
        }
      };

      stdin.on('keypress', activeKeypressHandler);
      render();
    });
  }

  return {
    mode,
    fullScreen,
    isFullScreen: fullScreen,
    palette,
    enter,
    exit,
    select,
    input,
    confirm,
    withSpinner,
    view,
  };
}
