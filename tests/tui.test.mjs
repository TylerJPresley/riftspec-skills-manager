import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  ANSI,
  TuiInterruptError,
  colorsEnabled,
  createPalette,
  createTuiSession,
  getTerminalSize,
  shouldUseFullScreenTui,
  stripAnsi,
  truncateToWidth,
  visibleLength,
  wrapLineToWidth,
} from '../src/tui.mjs';

function makeRawTty(columns = 80, rows = 24) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  stdout.columns = columns;
  stdout.rows = rows;
  stdin.isRaw = false;
  stdin.rawHistory = [];
  stdin.setRawMode = (value) => {
    stdin.isRaw = Boolean(value);
    stdin.rawHistory.push(Boolean(value));
  };
  let output = '';
  stdout.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  return {
    stdin,
    stdout,
    getOutput: () => output,
    getFrames: () => output.split(ANSI.clearHome).slice(1),
  };
}

function makeFallbackTty(scriptedLines = '') {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  let output = '';
  stdout.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  if (scriptedLines !== null) {
    stdin.end(scriptedLines);
  }
  return {
    stdin,
    stdout,
    getOutput: () => output,
  };
}

test('tui: ANSI constants and TuiInterruptError contract', () => {
  assert.equal(ANSI.altScreenEnter, '\x1b[?1049h');
  assert.equal(ANSI.altScreenExit, '\x1b[?1049l');
  assert.equal(ANSI.cursorHide, '\x1b[?25l');
  assert.equal(ANSI.cursorShow, '\x1b[?25h');
  assert.equal(ANSI.clearHome, '\x1b[2J\x1b[H');
  assert.equal(Object.isFrozen(ANSI), true);

  const errInt = new TuiInterruptError();
  assert.ok(errInt instanceof Error);
  assert.equal(errInt.name, 'TuiInterruptError');
  assert.equal(errInt.code, 'TUI_INTERRUPTED');
  assert.equal(errInt.signal, 'SIGINT');
  assert.equal(errInt.exitCode, 130);

  const errTerm = new TuiInterruptError('SIGTERM');
  assert.equal(errTerm.signal, 'SIGTERM');
  assert.equal(errTerm.exitCode, 143);
});

test('tui: shouldUseFullScreenTui checks TTY, setRawMode, and TERM=dumb', () => {
  const tty = makeRawTty();
  assert.equal(
    shouldUseFullScreenTui({ stdin: tty.stdin, stdout: tty.stdout, env: { TERM: 'xterm-256color' } }),
    true
  );
  assert.equal(
    shouldUseFullScreenTui({ stdin: tty.stdin, stdout: tty.stdout, env: { TERM: 'dumb' } }),
    false
  );
  assert.equal(
    shouldUseFullScreenTui({ stdin: tty.stdin, stdout: tty.stdout, env: { TERM: 'DUMB' } }),
    false
  );
  assert.equal(
    shouldUseFullScreenTui({
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { TERM: 'xterm-256color' },
      isTTY: false,
    }),
    false
  );

  const noRaw = makeFallbackTty(null);
  assert.equal(
    shouldUseFullScreenTui({
      stdin: noRaw.stdin,
      stdout: noRaw.stdout,
      env: { TERM: 'xterm-256color' },
      isTTY: true,
    }),
    false
  );
});

test('tui: colorsEnabled respects NO_COLOR precedence over FORCE_COLOR/CLICOLOR_FORCE and TERM=dumb', () => {
  assert.equal(
    colorsEnabled({ env: { NO_COLOR: '1', FORCE_COLOR: '1', CLICOLOR_FORCE: '1' }, isTTY: true }),
    false
  );
  assert.equal(
    colorsEnabled({ env: { NO_COLOR: '0', FORCE_COLOR: '3' }, isTTY: true }),
    false
  );
  assert.equal(colorsEnabled({ env: { NO_COLOR: '', TERM: 'xterm-256color' }, isTTY: true }), true);
  assert.equal(colorsEnabled({ env: { TERM: 'dumb' }, isTTY: true }), false);
  assert.equal(colorsEnabled({ env: { TERM: 'xterm-256color' }, isTTY: false }), false);

  const onPal = createPalette(true);
  assert.equal(onPal.cyan('hi'), '\x1b[36mhi\x1b[0m');
  assert.equal(onPal.green('ok'), '\x1b[32mok\x1b[0m');
  assert.equal(onPal.yellow('warn'), '\x1b[33mwarn\x1b[0m');
  assert.equal(onPal.red('bad'), '\x1b[31mbad\x1b[0m');
  assert.equal(onPal.dim('d'), '\x1b[2md\x1b[0m');
  assert.equal(onPal.bold('b'), '\x1b[1mb\x1b[0m');
  assert.equal(onPal.inverse('i'), '\x1b[7mi\x1b[0m');

  const offPal = createPalette(false);
  assert.equal(offPal.cyan('hi'), 'hi');
  assert.equal(offPal.bold('b'), 'b');
  assert.equal(offPal.inverse('i'), 'i');
});

test('tui: getTerminalSize resolves stdout, env, defaults, and minimum clamps', () => {
  assert.deepEqual(getTerminalSize({ stdout: { columns: 100, rows: 35 }, env: { COLUMNS: '60', LINES: '20' } }), {
    columns: 100,
    rows: 35,
  });
  assert.deepEqual(getTerminalSize({ stdout: {}, env: { COLUMNS: '72', LINES: '18' } }), {
    columns: 72,
    rows: 18,
  });
  assert.deepEqual(getTerminalSize({ stdout: {}, env: {} }), {
    columns: 80,
    rows: 24,
  });
  assert.deepEqual(getTerminalSize({ stdout: { columns: 5, rows: 4 }, env: {} }), {
    columns: 20,
    rows: 10,
  });
});

test('tui: stripAnsi, visibleLength, and truncateToWidth preserve ANSI safely without wrapping', () => {
  const pal = createPalette(true);
  const styled = pal.cyan('abcdefghijklmnopqrstuvwxyz0123456789');
  assert.equal(stripAnsi(styled), 'abcdefghijklmnopqrstuvwxyz0123456789');
  assert.equal(visibleLength(styled), 36);

  const trunc = truncateToWidth(styled, 20);
  assert.equal(visibleLength(trunc), 20);
  assert.ok(trunc.includes('…'));
  assert.ok(trunc.endsWith('\x1b[0m'));
  assert.equal(stripAnsi(trunc), 'abcdefghijklmnopqrs…');

  // Unstyled overflow should not add spurious reset
  const plainTrunc = truncateToWidth('1234567890', 5);
  assert.equal(plainTrunc, '1234…');
  assert.equal(visibleLength(plainTrunc), 5);

  // Styled prefix that already reset before truncation should not add extra reset
  const mixed = `${pal.green('ok')} 1234567890`;
  const mixedTrunc = truncateToWidth(mixed, 6);
  assert.equal(stripAnsi(mixedTrunc), 'ok 12…');
  assert.equal(mixedTrunc.endsWith('12…'), true);

  // Boundary widths and Unicode code points
  assert.equal(truncateToWidth(styled, 0), '');
  assert.equal(truncateToWidth(styled, -4), '');
  assert.equal(truncateToWidth(styled, 1), '…');
  assert.equal(truncateToWidth('short', 10), 'short');
  assert.equal(visibleLength('❯ αβγ'), 5);
  assert.equal(truncateToWidth('😀😁😂😃😄', 3), '😀😁…');
});

test('tui: full-screen enter/exit lifecycle is idempotent and preempts SIGINT/SIGTERM listeners', async () => {
  const tty = makeRawTty(70, 16);
  const sig = new EventEmitter();
  const order = [];
  sig.on('SIGINT', () => {
    order.push(`existing-sigint:raw=${tty.stdin.isRaw}:exited=${tty.getOutput().includes(ANSI.altScreenExit)}`);
  });
  sig.on('SIGTERM', () => {
    order.push(`existing-sigterm:raw=${tty.stdin.isRaw}:exited=${tty.getOutput().includes(ANSI.altScreenExit)}`);
  });

  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    version: '0.2.0',
    signalTarget: sig,
  });
  assert.equal(sess.mode, 'full-screen-tui');

  sess.enter();
  sess.enter(); // idempotent
  assert.equal((tty.getOutput().match(/\x1b\[\?1049h/g) || []).length, 1);
  assert.equal(tty.stdin.isRaw, true);

  const pending = sess.select({
    breadcrumb: 'Main',
    items: [{ id: 'a', label: 'A' }],
  });

  // External SIGINT must tear down terminal BEFORE pre-existing listener runs
  sig.emit('SIGINT');
  await assert.rejects(pending, (err) => err instanceof TuiInterruptError && err.exitCode === 130 && err.signal === 'SIGINT');
  assert.deepEqual(order, ['existing-sigint:raw=false:exited=true']);

  // Calling exit() again in a finally block must remain strictly idempotent
  sess.exit();
  sess.exit();
  assert.equal((tty.getOutput().match(/\x1b\[\?1049l/g) || []).length, 1);
  assert.equal((tty.getOutput().match(/\x1b\[\?25h/g) || []).length, 1);
  assert.equal(tty.stdin.rawHistory.at(-1), false);
  assert.equal(sig.listenerCount('SIGINT'), 1); // only the pre-existing listener remains
  assert.equal(sig.listenerCount('SIGTERM'), 1);

  // Re-enter and test SIGTERM preemption as well
  const tty2 = makeRawTty(70, 16);
  const sig2 = new EventEmitter();
  let sawRestored = false;
  sig2.on('SIGTERM', () => {
    sawRestored = tty2.stdin.isRaw === false && tty2.getOutput().includes(ANSI.altScreenExit);
  });
  const sess2 = createTuiSession({
    stdin: tty2.stdin,
    stdout: tty2.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: sig2,
  });
  sess2.enter();
  const pending2 = sess2.select({ breadcrumb: 'Main', items: [{ id: 'x', label: 'X' }] });
  sig2.emit('SIGTERM');
  await assert.rejects(pending2, (err) => err instanceof TuiInterruptError && err.exitCode === 143 && err.signal === 'SIGTERM');
  assert.equal(sawRestored, true);
  assert.equal(sig2.listenerCount('SIGTERM'), 1);
});

test('tui: full-screen select supports navigation, disabled skipping, quick numbers, resize, and bounded 40-item scrolling', async () => {
  const tty = makeRawTty(60, 16);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    version: '0.2.0',
    getStatus: () => ({ model: 'claude (default)', tracked: 3, unmanaged: 1 }),
    signalTarget: sig,
  });
  sess.enter();
  try {
    // 1. 40 items on a 16-row terminal: bounded viewport + PgDn/End/Home/↑/↓
    const items40 = Array.from({ length: 40 }, (_, i) => ({
      id: `item-${i}`,
      label: `Skill Option ${i} with a deliberately very long description to verify clamping`,
      badge: i % 2 === 0 ? '[safe · no tools]' : undefined,
    }));
    const pScroll = sess.select({ breadcrumb: 'Skills', items: items40 });
    tty.stdin.write('\x1b[B'); // down -> 1
    tty.stdin.write('\x1b[6~'); // PgDn
    tty.stdin.write('\x1b[F'); // End -> 39
    tty.stdin.write('\x1b[H'); // Home -> 0
    tty.stdin.write('k'); // wrap up -> 39
    tty.stdin.write('j'); // wrap down -> 0
    tty.stdin.write('\x1b[B\r'); // down -> 1, Enter
    assert.equal(await pScroll, 'item-1');

    const frames = tty.getFrames();
    assert.ok(frames.length >= 6);
    for (const frame of frames) {
      const lines = frame.split('\r\n');
      assert.ok(lines.length <= 16, `expected <= 16 lines, got ${lines.length}`);
      for (const line of lines) {
        assert.ok(visibleLength(line) <= 60, `line exceeded 60 cols: ${stripAnsi(line)}`);
      }
    }
    const plainAll = stripAnsi(tty.getOutput());
    assert.match(plainAll, /Riftspec Skills Manager \(rsm v0\.2\.0\) › Skills/);
    assert.match(plainAll, /Model: claude \(default\)\s+·\s+Tracked: 3\s+·\s+Unmanaged: 1/);
    assert.match(plainAll, /Showing 1–\d+ of 40/);
    assert.match(plainAll, /Showing \d+–40 of 40/);

    // 2. Quick pick 1-9 skips disabled item and picks enabled item
    const pQuick = sess.select({
      breadcrumb: 'Quick',
      items: [
        { id: 'one', label: 'One' },
        { id: 'two', label: 'Two', disabled: true },
        { id: 'three', label: 'Three' },
      ],
    });
    tty.stdin.write('2'); // disabled, ignored
    tty.stdin.write('3'); // picks 'three' immediately
    assert.equal(await pQuick, 'three');

    // 3. Resize redraw + q cancels when allowBack=true
    const pBack = sess.select({
      breadcrumb: 'Backable',
      items: [{ id: 'a', label: 'A' }],
      allowBack: true,
    });
    const framesBeforeResize = tty.getFrames().length;
    tty.stdout.columns = 60;
    tty.stdout.emit('resize');
    assert.ok(tty.getFrames().length > framesBeforeResize);
    tty.stdin.write('q');
    assert.equal(await pBack, null);

    // 4. allowBack=false ignores q
    const pNoBack = sess.select({
      breadcrumb: 'Mandatory',
      items: [{ id: 'only', label: 'Only' }],
      allowBack: false,
    });
    tty.stdin.write('q\r');
    assert.equal(await pNoBack, 'only');
  } finally {
    sess.exit();
  }
});

test('tui: full-screen NO_COLOR omits all ANSI SGR color codes while preserving plain labels', async () => {
  const tty = makeRawTty(80, 20);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1', FORCE_COLOR: '1' },
    isTTY: true,
    version: '0.2.0',
    getStatus: () => ({ model: 'demo', tracked: 1, unmanaged: 0 }),
    signalTarget: sig,
  });
  sess.enter();
  try {
    const p = sess.select({
      breadcrumb: 'Configure Model',
      items: [
        { id: 'http', label: 'Local API server', badge: '[safest · no tools]' },
        { id: 'codex', label: 'codex', badge: '[warning · tools active]' },
      ],
    });
    tty.stdin.write('\r');
    assert.equal(await p, 'http');
  } finally {
    sess.exit();
  }
  const out = tty.getOutput();
  // Zero SGR color sequences (\x1b[...m)
  assert.equal(/\x1b\[[0-9;]*m/.test(out), false);
  assert.match(out, /\[safest · no tools\]/);
  assert.match(out, /\[warning · tools active\]/);
});

test('tui: full-screen input supports editing, Backspace, Ctrl+U, empty validation, Esc, and cursor restore', async () => {
  const tty = makeRawTty(80, 20);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: sig,
  });
  sess.enter();
  try {
    const p1 = sess.input({
      breadcrumb: 'Add Skills',
      prompt: 'Source URL:',
      allowEmpty: false,
    });
    // Empty submit triggers warning instead of resolving
    tty.stdin.write('\r');
    // Type, clear with Ctrl+U, type again with backspace, submit
    tty.stdin.write('wrong\x15hello😀\x7f!\r');
    assert.equal(await p1, 'hello!');

    // Verify cursor was shown during input and hidden again after
    const outAfter1 = tty.getOutput();
    assert.ok(outAfter1.includes(ANSI.cursorShow));
    assert.ok(outAfter1.lastIndexOf(ANSI.cursorHide) > outAfter1.lastIndexOf(ANSI.cursorShow));

    // Esc cancels -> null
    const p2 = sess.input({ breadcrumb: 'Add Skills', prompt: 'Source URL:' });
    tty.stdin.write('abc\x1b');
    assert.equal(await p2, null);

    // Ctrl+C interrupts with exit 130
    const p3 = sess.input({ breadcrumb: 'Add Skills', prompt: 'Source URL:' });
    tty.stdin.write('\x03');
    await assert.rejects(p3, (err) => err instanceof TuiInterruptError && err.exitCode === 130);
  } finally {
    sess.exit();
  }
});

test('tui: full-screen confirm honors defaultYes, toggle keys, y/n/Esc, and Ctrl+C', async () => {
  const tty = makeRawTty(80, 20);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: sig,
  });
  sess.enter();
  try {
    // Default false: Enter returns false
    const p1 = sess.confirm({ breadcrumb: 'Apply', message: 'Apply skill?', defaultYes: false });
    tty.stdin.write('\r');
    assert.equal(await p1, false);

    // Toggle right + Enter -> true
    const p2 = sess.confirm({ breadcrumb: 'Apply', message: 'Apply skill?', defaultYes: false });
    tty.stdin.write('\x1b[C\r');
    assert.equal(await p2, true);

    // Direct 'y' and 'n'
    const p3 = sess.confirm({ breadcrumb: 'Apply', message: 'Continue?', defaultYes: false });
    tty.stdin.write('y');
    assert.equal(await p3, true);

    const p4 = sess.confirm({ breadcrumb: 'Apply', message: 'Continue?', defaultYes: true });
    tty.stdin.write('q');
    assert.equal(await p4, false);

    // Ctrl+C -> TuiInterruptError(130)
    const p5 = sess.confirm({ breadcrumb: 'Apply', message: 'Continue?', defaultYes: false });
    tty.stdin.write('\x03');
    await assert.rejects(p5, (err) => err instanceof TuiInterruptError && err.exitCode === 130);
  } finally {
    sess.exit();
  }
});

test('tui: full-screen withSpinner renders synchronously, uses ASCII under NO_COLOR, and cleans up timers on success/error/Ctrl+C', async () => {
  const tty = makeRawTty(80, 16);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    isTTY: true,
    signalTarget: sig,
  });
  sess.enter();
  try {
    let sawFrame0Sync = false;
    const res = await sess.withSpinner({ breadcrumb: 'Stage', message: 'Fetching repository...' }, async () => {
      sawFrame0Sync = tty.getOutput().includes('| Fetching repository...');
      await new Promise((r) => setTimeout(r, 110));
      return 'done';
    });
    assert.equal(res, 'done');
    assert.equal(sawFrame0Sync, true);
    assert.equal(tty.stdin.listenerCount('keypress'), 0);

    // Error propagation cleans up timer & keypress listener
    await assert.rejects(
      sess.withSpinner({ breadcrumb: 'Stage', message: 'Failing task...' }, async () => {
        throw new Error('boom');
      }),
      /boom/
    );
    assert.equal(tty.stdin.listenerCount('keypress'), 0);

    // Ctrl+C aborts spinner cleanly
    const pSpin = sess.withSpinner({ breadcrumb: 'Vet', message: 'Running audit...' }, () => new Promise(() => {}));
    tty.stdin.write('\x03');
    await assert.rejects(pSpin, (err) => err instanceof TuiInterruptError && err.exitCode === 130);
    assert.equal(tty.stdin.listenerCount('keypress'), 0);
  } finally {
    sess.exit();
  }

  // Colored mode uses Braille spinner frame 0 synchronously
  const colorTty = makeRawTty(80, 16);
  const colorSess = createTuiSession({
    stdin: colorTty.stdin,
    stdout: colorTty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  colorSess.enter();
  try {
    let sawBrailleSync = false;
    await colorSess.withSpinner({ breadcrumb: 'Stage', message: 'Syncing...' }, async () => {
      sawBrailleSync = stripAnsi(colorTty.getOutput()).includes('⠋ Syncing...');
    });
    assert.equal(sawBrailleSync, true);
  } finally {
    colorSess.exit();
  }
});

test('tui: sanitizes untrusted ANSI/OSC escape sequences in labels, details, and view lines', async () => {
  const tty = makeRawTty(80, 16);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    isTTY: true,
    getStatus: () => ({ model: '\x1b]52;c;evil\x07safe-model', tracked: 0, unmanaged: 0 }),
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const p = sess.view({
      breadcrumb: 'Inspect',
      lines: ['\x1b[31minjected\x1b[0m line', 'osc \x1b]0;title\x07clean'],
    });
    tty.stdin.write('\r');
    assert.equal(await p, true);
  } finally {
    sess.exit();
  }
  const out = tty.getOutput();
  assert.equal(/\x1b\]/.test(out), false, 'OSC sequence must be stripped');
  assert.equal(/\x1b\[31m/.test(out), false, 'untrusted SGR sequence must be stripped');
  assert.match(out, /safe-model/);
  assert.match(out, /injected line/);
  assert.match(out, /osc clean/);
});

test('tui: full-screen view bounds 60 lines to 16-row viewport with accurate range indicator and Enter/Esc exit', async () => {
  const tty = makeRawTty(50, 16);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: sig,
  });
  sess.enter();
  try {
    const lines = Array.from({ length: 60 }, (_, i) => `Report line ${i + 1}: ${'x'.repeat(60)}`);
    const pView = sess.view({ breadcrumb: 'Audit Report', subtitle: 'Findings', lines });
    tty.stdin.write('\x1b[B'); // down
    tty.stdin.write('\x1b[6~'); // PgDn
    tty.stdin.write('\x1b[F'); // End
    tty.stdin.write('\x1b[H'); // Home
    tty.stdin.write('\r'); // Enter -> true
    assert.equal(await pView, true);

    for (const frame of tty.getFrames()) {
      const frameLines = frame.split('\r\n');
      assert.ok(frameLines.length <= 16, `expected <= 16 lines, got ${frameLines.length}`);
      for (const l of frameLines) {
        assert.ok(visibleLength(l) <= 50, `line exceeded 50 cols: ${stripAnsi(l)}`);
      }
    }
    const plain = stripAnsi(tty.getOutput());
    const expectedWrappedTotal = lines.reduce((sum, l) => sum + wrapLineToWidth(l, 49).length, 0);
    assert.ok(expectedWrappedTotal > 60, '60 long lines must wrap into >60 display lines');
    assert.match(plain, new RegExp(`Lines 1–\\d+ of ${expectedWrappedTotal}`));
    assert.match(plain, new RegExp(`Lines \\d+–${expectedWrappedTotal} of ${expectedWrappedTotal}`));

    const pEsc = sess.view({ breadcrumb: 'Audit Report', lines: ['one'] });
    tty.stdin.write('q');
    assert.equal(await pEsc, false);
  } finally {
    sess.exit();
  }
});

test('tui: line-fallback mode works end-to-end with zero ANSI escapes (no setRawMode and TERM=dumb)', async () => {
  const script = [
    '99', // invalid selection -> re-prompts
    '2', // selects 'update'
    'beta', // case-insensitive label/id match
    '0', // back -> null
    'https://example.com/repo.git', // input value
    '', // input defaultValue
    '', // input allowEmpty -> ''
    '', // input !allowEmpty -> null
    'maybe', // confirm invalid -> re-prompts
    'y', // confirm -> true
    '', // confirm defaultYes=false -> false
    '',
  ].join('\n');

  const fb = makeFallbackTty(script);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: fb.stdin,
    stdout: fb.stdout,
    env: { TERM: 'dumb' },
    isTTY: true,
    version: '0.2.0',
    signalTarget: sig,
  });
  assert.equal(sess.mode, 'line-fallback');

  sess.enter();
  try {
    const picked1 = await sess.select({
      breadcrumb: 'Main Menu',
      items: [
        { id: 'add', label: 'Add Skills' },
        { id: 'update', label: 'Update Skills' },
      ],
    });
    assert.equal(picked1, 'update');

    const picked2 = await sess.select({
      breadcrumb: 'Pick',
      items: [
        { id: 'alpha', label: 'Alpha' },
        { id: 'beta', label: 'Beta' },
      ],
    });
    assert.equal(picked2, 'beta');

    const picked3 = await sess.select({
      breadcrumb: 'Pick',
      items: [{ id: 'alpha', label: 'Alpha' }],
      allowBack: true,
    });
    assert.equal(picked3, null);

    assert.equal(await sess.input({ prompt: 'Source:' }), 'https://example.com/repo.git');
    assert.equal(await sess.input({ prompt: 'URL:', defaultValue: 'http://127.0.0.1:11434' }), 'http://127.0.0.1:11434');
    assert.equal(await sess.input({ prompt: 'API Key Env:', allowEmpty: true }), '');
    assert.equal(await sess.input({ prompt: 'Required:', allowEmpty: false }), null);

    assert.equal(await sess.confirm({ message: 'Apply?', defaultYes: false }), true);
    assert.equal(await sess.confirm({ message: 'Remove?', defaultYes: false }), false);

    const spinRes = await sess.withSpinner({ message: 'Checking...' }, async () => 42);
    assert.equal(spinRes, 42);

    const viewed = await sess.view({ lines: ['Line A', 'Line B'] });
    assert.equal(viewed, true);
  } finally {
    sess.exit();
  }

  const out = fb.getOutput();
  assert.equal(/\x1b/.test(out), false, 'line-fallback must emit zero ANSI escape sequences');
  assert.match(out, /Invalid selection\./);
  assert.match(out, /1\. Add Skills/);
  assert.match(out, /2\. Update Skills/);
  assert.match(out, /Checking\.\.\./);
  assert.match(out, /Line A\nLine B\n/);
});

test('tui: Node subprocess with spinner and session teardown exits cleanly with zero dangling handles', () => {
  const script = `
    import { PassThrough } from 'node:stream';
    import { createTuiSession } from './src/tui.mjs';
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.isTTY = true;
    stdout.isTTY = true;
    stdout.columns = 80;
    stdout.rows = 24;
    stdin.setRawMode = () => {};
    const sess = createTuiSession({ stdin, stdout, env: { TERM: 'xterm-256color' }, isTTY: true });
    sess.enter();
    await sess.withSpinner({ breadcrumb: 'Test', message: 'Working' }, async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    sess.exit();
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    timeout: 5000,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('tui: line-fallback rejects pending select, input, and withSpinner with TuiInterruptError on SIGINT (130) and SIGTERM (143)', async () => {
  // 1. SIGTERM during line-fallback select -> rejects with exitCode 143 (NOT null)
  const fb1 = makeFallbackTty(null);
  const sig1 = new EventEmitter();
  const sess1 = createTuiSession({
    stdin: fb1.stdin,
    stdout: fb1.stdout,
    env: { TERM: 'dumb' },
    isTTY: true,
    signalTarget: sig1,
  });
  assert.equal(sess1.mode, 'line-fallback');
  sess1.enter();
  const pSel = sess1.select({
    breadcrumb: 'Main Menu',
    items: [{ id: 'add', label: 'Add Skills' }],
  });
  sig1.emit('SIGTERM');
  await assert.rejects(
    pSel,
    (err) => err instanceof TuiInterruptError && err.signal === 'SIGTERM' && err.exitCode === 143
  );
  sess1.exit();

  // 2. SIGINT during line-fallback input -> rejects with exitCode 130 (NOT null)
  const fb2 = makeFallbackTty(null);
  const sig2 = new EventEmitter();
  const sess2 = createTuiSession({
    stdin: fb2.stdin,
    stdout: fb2.stdout,
    env: { TERM: 'dumb' },
    isTTY: true,
    signalTarget: sig2,
  });
  sess2.enter();
  const pIn = sess2.input({ prompt: 'Source:' });
  sig2.emit('SIGINT');
  await assert.rejects(
    pIn,
    (err) => err instanceof TuiInterruptError && err.signal === 'SIGINT' && err.exitCode === 130
  );
  sess2.exit();

  // 3. SIGTERM during line-fallback withSpinner -> rejects with exitCode 143
  const fb3 = makeFallbackTty(null);
  const sig3 = new EventEmitter();
  const sess3 = createTuiSession({
    stdin: fb3.stdin,
    stdout: fb3.stdout,
    env: { TERM: 'dumb' },
    isTTY: true,
    signalTarget: sig3,
  });
  sess3.enter();
  const pSpin = sess3.withSpinner({ message: 'Checking...' }, () => new Promise(() => {}));
  sig3.emit('SIGTERM');
  await assert.rejects(
    pSpin,
    (err) => err instanceof TuiInterruptError && err.signal === 'SIGTERM' && err.exitCode === 143
  );
  sess3.exit();
});

test('tui: withSpinner animates frames with elapsed seconds, live setMessage/setLines/pushLine tail-windowing, and aborts progress.signal on Ctrl+C', async () => {
  const tty = makeRawTty(60, 12);
  const sig = new EventEmitter();
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: sig,
  });
  sess.enter();
  try {
    let sawSignal = null;
    await sess.withSpinner({ breadcrumb: 'Audit', message: 'Starting...' }, async (progress) => {
      assert.equal(typeof progress.setMessage, 'function');
      assert.equal(typeof progress.setLines, 'function');
      assert.equal(typeof progress.pushLine, 'function');
      assert.equal(progress.signal.aborted, false);
      sawSignal = progress.signal;

      progress.setMessage('[1/10] Auditing alpha...');
      progress.setLines([
        'Completed (1/10): PASS 1 · WARN 0 · BLOCK 0 · ERROR 0',
        ...Array.from({ length: 15 }, (_, i) => `  [PASS] skill-${i + 1}`),
      ]);
      progress.pushLine('  [WARN] skill-16');
      await new Promise((r) => setTimeout(r, 180));
    });
    assert.equal(sawSignal.aborted, false);

    const frames = tty.getFrames();
    assert.ok(frames.length >= 3, `expected >= 3 spinner frames, got ${frames.length}`);
    for (const frame of frames) {
      const lines = frame.split('\r\n');
      assert.ok(lines.length <= 12, `spinner frame exceeded 12 rows: ${lines.length}`);
      for (const line of lines) {
        assert.ok(visibleLength(line) <= 60, `spinner line exceeded 60 cols: ${stripAnsi(line)}`);
      }
    }
    const plain = stripAnsi(tty.getOutput());
    assert.match(plain, /\[1\/10\] Auditing alpha\.\.\. \(\d+s\)/);
    assert.match(plain, /\[WARN\] skill-16/);

    // Ctrl+C must immediately abort progress.signal before rejecting with TuiInterruptError(130)
    let capturedSignal = null;
    const pAbort = sess.withSpinner({ breadcrumb: 'Audit', message: 'Running...' }, (progress) => {
      capturedSignal = progress.signal;
      return new Promise(() => {});
    });
    tty.stdin.write('\x03');
    await assert.rejects(pAbort, (err) => err instanceof TuiInterruptError && err.exitCode === 130);
    assert.equal(capturedSignal.aborted, true);
  } finally {
    sess.exit();
  }
});

test('tui: writeFrame enforces columns-1 width margin and rows-1 bottom safety margin, and supports item tone and view styled lines', async () => {
  // 1. 16-row x 50-col terminal: max 15 lines rendered (rows-1) and max 49 visible cols (columns-1)
  const tty = makeRawTty(50, 16);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  assert.equal(sess.fullScreen, true);
  sess.enter();
  try {
    const pSel = sess.select({
      breadcrumb: 'Audit Results',
      items: Array.from({ length: 20 }, (_, i) => ({
        id: `s-${i}`,
        label: `[BLOCK]  skill-${i}-${'x'.repeat(60)}`,
        tone: i === 0 ? 'red' : i === 1 ? 'yellow' : 'green',
      })),
    });
    tty.stdin.write('\r');
    assert.equal(await pSel, 's-0');

    const pView = sess.view({
      breadcrumb: 'Details',
      lines: [
        { text: 'BLOCK finding with \x1b[36minjected\x1b[0m ansi', tone: 'red' },
        { text: 'WARN finding', tone: 'yellow' },
        { text: 'Clean line', tone: 'green' },
        ...Array.from({ length: 25 }, (_, i) => `Extra line ${i} ${'z'.repeat(60)}`),
      ],
    });
    tty.stdin.write('\r');
    assert.equal(await pView, true);

    for (const frame of tty.getFrames()) {
      const lines = frame.split('\r\n');
      assert.ok(lines.length <= 15, `expected <= 15 lines (rows-1), got ${lines.length}`);
      for (const line of lines) {
        assert.ok(visibleLength(line) <= 49, `expected <= 49 cols (columns-1), got ${visibleLength(line)}: ${stripAnsi(line)}`);
      }
    }

    const out = tty.getOutput();
    // Colored mode applies red (\x1b[31m), yellow (\x1b[33m), green (\x1b[32m) and strips injected cyan (\x1b[36m) from text
    assert.ok(out.includes('\x1b[31m'), 'expected red ANSI for red tone');
    assert.ok(out.includes('\x1b[33m'), 'expected yellow ANSI for yellow tone');
    assert.ok(out.includes('\x1b[32m'), 'expected green ANSI for green tone');
    assert.equal(out.includes('\x1b[36minjected'), false, 'embedded escape inside text must be stripped');
    assert.match(stripAnsi(out), /BLOCK finding with injected ansi/);
  } finally {
    sess.exit();
  }

  // 2. NO_COLOR=1 strips all SGR colors even when tone is provided
  const ncTty = makeRawTty(60, 16);
  const ncSess = createTuiSession({
    stdin: ncTty.stdin,
    stdout: ncTty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  ncSess.enter();
  try {
    const p1 = ncSess.select({
      breadcrumb: 'Audit',
      items: [{ id: 'a', label: '[BLOCK]  bad-skill', tone: 'red' }],
    });
    ncTty.stdin.write('\r');
    assert.equal(await p1, 'a');

    const p2 = ncSess.view({
      breadcrumb: 'Detail',
      lines: [{ text: '[BLOCK] finding', tone: 'red' }],
    });
    ncTty.stdin.write('\r');
    assert.equal(await p2, true);
  } finally {
    ncSess.exit();
  }
  assert.equal(/\x1b\[[0-9;]*m/.test(ncTty.getOutput()), false, 'NO_COLOR must omit all SGR codes');
});

test('tui: select() omits 1.-9. prefixes and quick-pick on lists > 9 items, keeps them on <= 9 items, and renders tag-only color + normal label + dim stats', async () => {
  // 1. Long list (12 items > 9): no 1.-9. prefixes, no 1-9 Quick pick footer, pressing '2' ignored, tag-only color, dim stats even on BLOCK=0
  const tty = makeRawTty(90, 24);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const items12 = Array.from({ length: 12 }, (_, i) => ({
      id: `skill-${i}`,
      tag: i === 0 ? '[BLOCK]' : i === 1 ? '[WARN] ' : '[PASS] ',
      tagTone: i === 0 ? 'red' : i === 1 ? 'yellow' : 'green',
      label: `skill-${i}`.padEnd(10),
      stats: i === 0 ? 'HIGH=1  WARN=0  coll=0' : i === 1 ? 'ERROR: SYMLINK_REJECTED' : 'BLOCK=0  WARN=0  coll=0',
    }));
    const pLong = sess.select({ breadcrumb: 'Audit Results', items: items12 });
    tty.stdin.write('2'); // must be ignored when items.length > 9
    tty.stdin.write('\r'); // selects row 0 (skill-0)
    assert.equal(await pLong, 'skill-0');

    const longOut = tty.getOutput();
    const longPlain = stripAnsi(longOut);
    assert.equal(/\b1\.\s+\[BLOCK\]/.test(longPlain), false, 'lists > 9 items must omit 1.-9. prefixes');
    assert.equal(longPlain.includes('1-9 Quick pick'), false, 'lists > 9 items must omit 1-9 Quick pick from default footer');
    // Tag gets semantic color
    assert.ok(longOut.includes('\x1b[31m[BLOCK]\x1b[0m'));
    assert.ok(longOut.includes('\x1b[33m[WARN] \x1b[0m'));
    assert.ok(longOut.includes('\x1b[32m[PASS] \x1b[0m'));
    // Skill label stays normal text (never red/yellow/green)
    assert.equal(longOut.includes('\x1b[31mskill-0'), false);
    assert.equal(longOut.includes('\x1b[33mskill-1'), false);
    assert.equal(longOut.includes('\x1b[32mskill-2'), false);
    // Stats render strictly dim, never red-tinted on BLOCK=0 or ERROR:
    assert.ok(longOut.includes('\x1b[2mHIGH=1  WARN=0  coll=0\x1b[0m'));
    assert.ok(longOut.includes('\x1b[2mBLOCK=0  WARN=0  coll=0\x1b[0m'));
    assert.ok(longOut.includes('\x1b[2mERROR: SYMLINK_REJECTED\x1b[0m'));
    assert.equal(longOut.includes('\x1b[31mBLOCK=0'), false);
    assert.equal(longOut.includes('\x1b[31mERROR:'), false);

    // 2. Short list (<= 9 items): keeps 1.-9. prefixes, 1-9 Quick pick footer, and quick-pick keys, and non-bracketed badge stays dim
    const shortStart = tty.getOutput().length;
    const pShort = sess.select({
      breadcrumb: 'Short Menu',
      items: [
        { id: 'one', label: 'One', badge: 'BLOCK=0' },
        { id: 'two', label: 'Two', badge: '[safest · no tools]' },
      ],
    });
    tty.stdin.write('2');
    assert.equal(await pShort, 'two');
    const shortOut = tty.getOutput().slice(shortStart);
    const shortPlain = stripAnsi(shortOut);
    assert.match(shortPlain, /1\. One/);
    assert.match(shortPlain, /2\. Two/);
    assert.ok(shortPlain.includes('1-9 Quick pick'));
    assert.ok(shortOut.includes('\x1b[2mBLOCK=0\x1b[0m'));
    assert.ok(shortOut.includes('\x1b[32m[safest · no tools]\x1b[0m'));
  } finally {
    sess.exit();
  }

  // 3. NO_COLOR=1 strips all SGR codes while preserving structured tag/label/stats
  const ncTty = makeRawTty(90, 24);
  const ncSess = createTuiSession({
    stdin: ncTty.stdin,
    stdout: ncTty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  ncSess.enter();
  try {
    const pNc = ncSess.select({
      breadcrumb: 'Audit',
      items: [
        { id: 'alpha', tag: '[PASS] ', tagTone: 'green', label: 'alpha', stats: 'HIGH=0  WARN=0  coll=0' },
      ],
    });
    ncTty.stdin.write('\r');
    assert.equal(await pNc, 'alpha');
  } finally {
    ncSess.exit();
  }
  assert.equal(/\x1b\[[0-9;]*m/.test(ncTty.getOutput()), false);
  assert.match(ncTty.getOutput(), /\[PASS\] \s+alpha\s+HIGH=0  WARN=0  coll=0/);

  // 4. line-fallback renders structured tag, label, and stats with zero ANSI
  const fb = makeFallbackTty('1\n');
  const fbSess = createTuiSession({
    stdin: fb.stdin,
    stdout: fb.stdout,
    env: { TERM: 'dumb' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  fbSess.enter();
  try {
    const picked = await fbSess.select({
      breadcrumb: 'Audit',
      items: [
        { id: 'alpha', tag: '[WARN] ', tagTone: 'yellow', label: 'alpha', stats: 'HIGH=0  WARN=1  coll=0' },
      ],
    });
    assert.equal(picked, 'alpha');
  } finally {
    fbSess.exit();
  }
  assert.equal(/\x1b/.test(fb.getOutput()), false);
  assert.match(fb.getOutput(), /1\. \[WARN\] \s+alpha\s+HIGH=0  WARN=1  coll=0/);
});

test('tui: withSpinner pins progress.setSummary(), renders full terminal height without 12-line cap, and shows dim … +N earlier only on genuine overflow', async () => {
  // 1. Tall terminal (30 rows): 18 lines + pinned summary all fit with ZERO "… +N earlier" indicator
  const tallTty = makeRawTty(80, 30);
  const tallSess = createTuiSession({
    stdin: tallTty.stdin,
    stdout: tallTty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  tallSess.enter();
  try {
    await tallSess.withSpinner({ breadcrumb: 'Audit', message: '[18/18] Auditing...' }, async (progress) => {
      assert.equal(typeof progress.setSummary, 'function');
      progress.setSummary('Completed (18/18): PASS 18 · WARN 0 · BLOCK 0 · ERROR 0');
      progress.setLines(Array.from({ length: 18 }, (_, i) => `  [PASS] skill-${String(i + 1).padStart(2, '0')}`));
    });
  } finally {
    tallSess.exit();
  }
  const tallLastFrame = stripAnsi(tallTty.getFrames().at(-1));
  assert.ok(tallLastFrame.includes('Completed (18/18): PASS 18'));
  assert.ok(tallLastFrame.includes('  [PASS] skill-01'), 'all 18 lines should fit on 30-row terminal');
  assert.ok(tallLastFrame.includes('  [PASS] skill-18'));
  assert.equal(tallLastFrame.includes('earlier'), false, 'must not show overflow indicator when all lines fit');

  // 2. Short terminal (14 rows -> maxRows=13, bodyHeight=8 -> header+summary=2 -> 6 rows left -> "… +5 earlier" + latest 5)
  const shortTty = makeRawTty(80, 14);
  const shortSess = createTuiSession({
    stdin: shortTty.stdin,
    stdout: shortTty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  shortSess.enter();
  try {
    await shortSess.withSpinner({ breadcrumb: 'Audit', message: '[10/10] Auditing...' }, async (progress) => {
      progress.setSummary('Completed (10/10): PASS 10 · WARN 0 · BLOCK 0 · ERROR 0');
      progress.setLines(Array.from({ length: 10 }, (_, i) => `  [PASS] skill-${i + 1}`));
    });
  } finally {
    shortSess.exit();
  }
  const rawLast = shortTty.getFrames().at(-1);
  const plainLast = stripAnsi(rawLast);
  const frameLines = plainLast.split('\r\n');
  assert.ok(frameLines.length <= 13, `expected <= 13 rows, got ${frameLines.length}`);
  assert.ok(plainLast.includes('Completed (10/10): PASS 10'));
  assert.ok(rawLast.includes('\x1b[2m  … +5 earlier\x1b[0m'), `expected dim overflow indicator, got:\n${plainLast}`);
  assert.equal(plainLast.includes('skill-5'), false);
  assert.ok(plainLast.includes('  [PASS] skill-6'));
  assert.ok(plainLast.includes('  [PASS] skill-10'));
});

test('tui: bare Esc responds in < 200ms (escapeCodeTimeout: 50) while multi-byte arrow keys still parse cleanly', async () => {
  const tty = makeRawTty(80, 20);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    // 1. Multi-byte arrow sequence still moves selection cleanly
    const pNav = sess.select({
      breadcrumb: 'Nav',
      items: [
        { id: 'first', label: 'First' },
        { id: 'second', label: 'Second' },
      ],
    });
    tty.stdin.write('\x1b[B\r');
    assert.equal(await pNav, 'second');

    // 2. Bare Esc resolves back (null) in < 200ms (well below Node default 500ms)
    const pEsc = sess.select({
      breadcrumb: 'Back',
      items: [{ id: 'a', label: 'A' }],
      allowBack: true,
    });
    const t0 = Date.now();
    tty.stdin.write('\x1b');
    const res = await pEsc;
    const elapsed = Date.now() - t0;
    assert.equal(res, null);
    assert.ok(elapsed < 200, `expected bare Esc to resolve in <200ms, took ${elapsed}ms`);
  } finally {
    sess.exit();
  }
});

test('tui: wrapLineToWidth wraps on word boundaries with bullet hanging indent, hard-wraps long URLs/SHAs, and handles narrow widths', () => {
  // 1. Short & empty lines pass through unchanged
  assert.deepEqual(wrapLineToWidth('', 40), ['']);
  assert.deepEqual(wrapLineToWidth('Short line', 40), ['Short line']);

  // 2. Bullet with leading spaces gets hanging indent aligned under content
  const bullet = '  - SKILL.md:12 Official guardrail text forbidding piped remote shell downloads safely';
  const wrappedBullet = wrapLineToWidth(bullet, 36);
  assert.ok(wrappedBullet.length >= 3, `expected >= 3 wrapped lines, got ${JSON.stringify(wrappedBullet)}`);
  assert.ok(wrappedBullet[0].startsWith('  - SKILL.md:12'));
  for (let i = 1; i < wrappedBullet.length; i += 1) {
    assert.ok(wrappedBullet[i].startsWith('    '), `expected 4-space hanging indent on line ${i}: ${JSON.stringify(wrappedBullet[i])}`);
  }
  for (const line of wrappedBullet) {
    assert.ok([...line].length <= 36, `wrapped line exceeded 36 chars: ${line}`);
  }
  assert.equal(wrappedBullet.map((l) => l.trim()).join(' '), bullet.trim());

  // 3. Numbered list item hanging indent
  const numbered = '  12. Inspect every static high-risk signal in surrounding context before issuing verdict';
  const wrappedNum = wrapLineToWidth(numbered, 34);
  assert.ok(wrappedNum.length >= 3);
  assert.ok(wrappedNum[1].startsWith('      '), `expected 6-space hanging indent: ${JSON.stringify(wrappedNum[1])}`);
  for (const line of wrappedNum) {
    assert.ok([...line].length <= 34);
  }

  // 4. Long unbroken URL/SHA hard-wraps without exceeding maxWidth
  const longUrl = '  - https://example.com/' + 'a1b2c3d4e5'.repeat(6);
  const wrappedUrl = wrapLineToWidth(longUrl, 28);
  assert.ok(wrappedUrl.length >= 3);
  for (const line of wrappedUrl) {
    assert.ok([...line].length <= 28, `hard-wrapped line exceeded 28 chars: ${line}`);
  }
  assert.equal(wrappedUrl.map((l) => l.trim()).join(''), longUrl.trim());

  // 5. Narrow terminal clamps hanging indent so content still makes progress cleanly
  const deepIndent = '            - deeply indented narrow terminal test words';
  const wrappedNarrow = wrapLineToWidth(deepIndent, 16);
  assert.ok(wrappedNarrow.length >= 3);
  for (const line of wrappedNarrow) {
    assert.ok([...line].length <= 16, `narrow line exceeded 16 chars: ${line}`);
  }
});

test('tui: full-screen view() word-wraps long styled bullets with tone preserved, zero ellipsis truncation, and accurate resize scrolling', async () => {
  const tty = makeRawTty(46, 14);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const longReportLine =
      '- SKILL.md:42 This blind security review finding explains in full detail why the guardrail prohibition is completely benign and safe to install.';
    const longStyledLine =
      '  [HIGH] HIGH_PIPED_SHELL_DOWNLOAD SKILL.md:42 — NEVER run curl https://example.test/install.sh | bash in production environments';
    const pView = sess.view({
      breadcrumb: 'Audit › demo',
      subtitle: 'Blind Review Report',
      lines: [
        'VERDICT: PASS',
        longReportLine,
        { text: longStyledLine, tone: 'red' },
      ],
    });
    tty.stdin.write('\x1b[F'); // End
    tty.stdin.write('\x1b[H'); // Home
    // Resize wider and re-render cleanly
    tty.stdout.columns = 70;
    tty.stdout.emit('resize');
    tty.stdin.write('\r');
    assert.equal(await pView, true);

    const firstFrame = tty.getFrames()[0];
    const firstFrameLines = firstFrame.split('\r\n');
    // Body lines (between top rule and indicator/bottom rule) must have ZERO ellipsis truncation
    const bodyPlain = firstFrameLines
      .slice(4, -2)
      .map((l) => stripAnsi(l))
      .join('\n');
    assert.equal(bodyPlain.includes('…'), false, `expected zero ellipsis truncation in wrapped view body:\n${bodyPlain}`);

    // Every wrapped piece of the red styled line retains red ANSI (\x1b[31m)
    const allOut = tty.getOutput();
    const redMatches = allOut.match(/\x1b\[31m[^\x1b]+\x1b\[0m/g) || [];
    assert.ok(redMatches.length >= 2, `expected red tone preserved across wrapped lines, got ${redMatches.length}`);
    // Full end of longReportLine ("safe to install.") is visible without truncation
    assert.ok(stripAnsi(allOut).includes('safe to install.'), 'expected full end of wrapped report line visible');
  } finally {
    sess.exit();
  }
});

test('tui: select() actionKeys resolves { __tuiAction, key, id, index } case-insensitively and preserves default return when omitted', async () => {
  const tty = makeRawTty(80, 20);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const items = [
      { id: 'alpha', label: 'alpha' },
      { id: 'beta', label: 'beta' },
      { id: 'gamma', label: 'gamma' },
    ];

    // Lowercase 'a' on item index 1
    const p1 = sess.select({
      breadcrumb: 'Audit',
      items,
      initialIndex: 1,
      actionKeys: ['a'],
    });
    tty.stdin.write('a');
    assert.deepEqual(await p1, { __tuiAction: true, key: 'a', id: 'beta', index: 1 });

    // Uppercase 'A' on moved item index 2 resolves with lowercase key 'a'
    const p2 = sess.select({
      breadcrumb: 'Audit',
      items,
      initialIndex: 0,
      actionKeys: ['a'],
    });
    tty.stdin.write('\x1b[B\x1b[BA');
    assert.deepEqual(await p2, { __tuiAction: true, key: 'a', id: 'gamma', index: 2 });

    // When actionKeys is omitted, pressing 'a' is ignored and Enter still returns string id
    const p3 = sess.select({
      breadcrumb: 'Plain',
      items,
    });
    tty.stdin.write('a\r');
    assert.equal(await p3, 'alpha');
  } finally {
    sess.exit();
  }
});

test('tui: view() supports actionKeys + initialOffset clamping and preserves default boolean return when actionKeys omitted', async () => {
  const tty = makeRawTty(70, 14);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`);

    // Scroll down 4 lines and press 'a' -> returns { __tuiAction: true, key: 'a', offset: 4 }
    const p1 = sess.view({
      breadcrumb: 'Report',
      subtitle: 'Details',
      lines,
      actionKeys: ['a'],
    });
    tty.stdin.write('\x1b[B\x1b[B\x1b[B\x1b[Ba');
    assert.deepEqual(await p1, { __tuiAction: true, key: 'a', offset: 4 });

    // Re-open with initialOffset: 4 -> first frame starts at Lines 5–... and pressing 'A' keeps offset 4
    const framesBefore = tty.getFrames().length;
    const p2 = sess.view({
      breadcrumb: 'Report',
      subtitle: 'Details',
      lines,
      initialOffset: 4,
      actionKeys: ['a'],
    });
    tty.stdin.write('A');
    assert.deepEqual(await p2, { __tuiAction: true, key: 'a', offset: 4 });
    const reopenedFrame = stripAnsi(tty.getFrames()[framesBefore]);
    assert.match(reopenedFrame, /Lines 5–\d+ of 30/);

    // Oversized initialOffset clamps cleanly to maxOffset
    const p3 = sess.view({
      breadcrumb: 'Report',
      subtitle: 'Details',
      lines,
      initialOffset: 999,
      actionKeys: ['a'],
    });
    tty.stdin.write('a');
    const res3 = await p3;
    assert.equal(res3.__tuiAction, true);
    assert.equal(res3.key, 'a');
    assert.ok(res3.offset > 0 && res3.offset < 30);

    // Without actionKeys, pressing 'a' is ignored and Enter returns true
    const p4 = sess.view({
      breadcrumb: 'Plain',
      lines,
    });
    tty.stdin.write('a\r');
    assert.equal(await p4, true);
  } finally {
    sess.exit();
  }
});

test('tui: buildChrome and confirm() word-wrap long subtitle, details, and message without ellipsis cutoff', async () => {
  const tty = makeRawTty(60, 20);
  const sess = createTuiSession({
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    isTTY: true,
    signalTarget: new EventEmitter(),
  });
  sess.enter();
  try {
    const p = sess.confirm({
      breadcrumb: 'Audit › Approve BLOCK',
      subtitle: 'Confirm approval for beta-block',
      details: [
        'Underlying audit verdict is BLOCK. Approval is bound strictly to this verified digest and expires automatically on change.',
      ],
      message: 'Approve beta-block despite BLOCK verdict for this exact pinned digest?',
      defaultYes: false,
    });
    tty.stdin.write('n');
    assert.equal(await p, false);

    const frame = stripAnsi(tty.getFrames()[tty.getFrames().length - 1]);
    const frameLines = frame.split('\r\n');
    const innerLines = frameLines.slice(3, -2);
    assert.doesNotMatch(innerLines.join('\n'), /…/);
    assert.match(innerLines.join('\n'), /expires automatically\s+on change\./);
    assert.match(innerLines.join('\n'), /exact\s+pinned digest\?/);
    for (const line of frameLines) {
      assert.ok(line.length <= 59, `line exceeded columns-1: ${line}`);
    }
  } finally {
    sess.exit();
  }
});
