# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Interface part of Riftspec Skills Manager — the `rsm` executable entry point, interactive full-screen redraw TUI menu (with line-oriented fallback), simplified first-run configuration walkthrough, headless subcommands, `--json` formatting, and non-TTY fail-safe guards.

### Interface (part)

#### 1. Responsibility

Provides the `rsm` command-line entry point supporting both a guided interactive terminal menu (full-screen redraw TUI on capable TTYs with line-oriented fallback and first-run runner auto-detection) and headless scriptable subcommands with `--json` output and strict non-TTY safety, dispatching all domain work to Intake, Vetter, and Lockstore without duplicating their business logic.

#### 2. Concepts and states

1. **Invocation mode:** `interactive` (bare `rsm` when both `stdin.isTTY` and `stdout.isTTY` are true and non-interactive overrides such as `CI=1`, `RSM_NON_INTERACTIVE=1`, or `--non-interactive` are absent) or `headless` (any subcommand, non-TTY execution, or forced non-interactive execution).
2. **Main menu options:** the exact 4-item menu: `Add Skills`, `Update Skills`, `Manage Skills`, and `Configure Model`.
3. **Headless subcommands:** `check`, `add`, `adopt`, `stage`, `vet`, `audit`, `apply`, `verify`, `rollback`, `remove`, `list`, and `config` (plus `--help` and `--version`).
4. **Output format:** concise human-readable terminal text by default, or single-document valid JSON on `stdout` when `--json` is supplied on supported commands (`check`, `stage`, `vet`, `audit`, `verify`, `list`, `config`, `adopt`, `apply`, `rollback`, `remove`).
5. **Exit status:** `0` for success (or clean `PASS`/`WARN`/up-to-date result), `1` for operational failure, gate refusal (`BLOCK` without override, missing audit, digest mismatch), audit `BLOCK`, or verification drift, `2` for invalid CLI usage or non-TTY prompt refusal, and `130` for `SIGINT` termination (with clean terminal teardown on both `SIGINT` and `SIGTERM`).
6. **Interactive presentation mode:** `full-screen-tui` (alternate-screen in-place redraws with raw-mode keyboard navigation when `stdin.isTTY && stdout.isTTY`, raw mode is supported, and `TERM !== 'dumb'`) or `line-fallback` (plain line-oriented prompts when raw mode is unavailable or `TERM=dumb`).

#### 3. Seams

1. The operator to Interface, offers: guided interactive TTY flows (full-screen redraw TUI with arrow-key navigation, status header, scrollable lists/reports, in-place progress spinner, and footer key-hint bar, falling back to plain line-oriented prompts when raw mode is unavailable or `TERM=dumb`) for first-run setup and the 4-item menu, plus direct CLI subcommands with concise status, findings, and diff summaries.
2. A coding agent to Interface, offers: headless scriptable subcommands (`check`, `add`, `adopt`, `stage`, `vet`, `audit`, `apply`, `verify`, `rollback`, `remove`, `list`, `config`), `--json` output, `--static-only`, `--print-brief`, and `--record <audit.md>`, guaranteed never to prompt or block on `stdin`.
3. Interface to Intake, needs: staging, package discovery, read-only installed-skill inspection, static scanning, trigger-collision analysis, diff summary, and upstream update checks.
4. Interface to Vetter, needs: runner and local HTTP `/v1/models` auto-detection, config load/save, standalone blind vetting, installed-skill auditing (static-only, standalone blind model, brief printing, and audit recording), brief printing, and audit recording.
5. Interface to Lockstore, needs: apply gate execution, integrity verification, skill listing, rollback, removal, unmanaged skill adoption, and audit-metadata recording for already-tracked skills.
6. Interface to the workstation environment, needs: `process.argv`, `process.stdin.isTTY`, `process.stdout.isTTY`, `process.stdin.setRawMode` (when supported), terminal dimensions (`stdout.rows`, `stdout.columns`, `COLUMNS`), environment variables (`RSM_HOME`, `NO_COLOR`, `TERM`, `CI`, `RSM_NON_INTERACTIVE`), process signals (`SIGINT`, `SIGTERM`), and interactive terminal I/O (raw-mode key events on the alternate screen or line-oriented readline fallback).

#### 4. Rules

1. Realizes vision-3.1. Given the operator has not configured a vetting runner yet, when they start the manager interactively or configure a runner, then Interface detects that `<home>/rsm-config.json` is absent (or `rsm config` is invoked), calls Vetter to probe local headless harnesses and optional HTTP endpoint, displays each detected runner with plain-English isolation labels (`[safest · no tools]` for `toolless-http`, `[safe · no tools]` for `tool-disabled-cli`, `[warning · tools active]` for `cli-best-effort`) without raw executable paths and with strictly non-executing runners preferred, displays an explicit warning if the operator selects a `cli-best-effort` harness, saves a picked CLI harness immediately with its default model in interactive mode (omitting any interactive "Optional model override" prompt while preserving `--model` on headless `rsm config`), probes `/v1/models` via Vetter when configuring a local HTTP server so the operator can arrow-select from detected models (with a custom-name fallback), saves the configuration via Vetter, and proceeds to the main menu in bare TTY mode.
2. Realizes vision-3.8. Given the operator works in an interactive terminal or a coding agent runs automated commands, when either invokes the manager, then bare `rsm` in an interactive TTY renders the exact 4-item main menu (`Add Skills`, `Update Skills`, `Manage Skills`, `Configure Model`)—using the full-screen redraw TUI on capable TTYs or plain numbered line-oriented prompts (`1. Add Skills`, `2. Update Skills`, `3. Manage Skills`, `4. Configure Model`) when raw mode is unavailable or `TERM=dumb`—while bare `rsm` or any incomplete command in a non-TTY (or under `CI=1`, `RSM_NON_INTERACTIVE=1`, or `--non-interactive`) exits immediately with code `2` and usage guidance without reading `stdin`, and headless subcommands execute non-interactively with valid JSON on `stdout` whenever `--json` is passed.
3. Given the operator selects `Add Skills` in interactive mode, when they enter a Git URL or local path, then Interface calls Intake to stage and discover packages, lets the operator pick a package if multiple were discovered, displays static findings, trigger collisions, and diff summary, offers to run `vet` via Vetter, displays the verdict and audit report path, and asks for explicit confirmation of the exact digest (plus explicit override reason if `BLOCK`) before calling Lockstore to apply.
4. Given the operator selects `Update Skills` in interactive mode, when Interface checks tracked skills via Intake and Lockstore, then Interface lists skills with available updates, lets the operator choose which skill to stage, vet, review diff/audit, and explicitly approve apply.
5. Given the operator selects `Manage Skills` in interactive mode, when the submenu opens, then Interface offers `List tracked and unmanaged skills`, `Verify integrity`, `Audit installed skills`, `Adopt existing unmanaged skills`, `Rollback a skill`, and `Remove a skill`, routing Lockstore operations to Lockstore and installed-skill audits across Intake, Vetter, and Lockstore.
6. Given the operator selects `Configure Model` in interactive mode, when the flow runs, then Interface displays the current runner and its plain-English isolation label from Vetter, re-runs runner auto-detection displaying each candidate with plain-English isolation labels (`[safest · no tools]`, `[safe · no tools]`, `[warning · tools active]`) without raw executable paths, warns explicitly if a `cli-best-effort` harness (`[warning · tools active]`) is selected, saves a picked CLI harness immediately with its default model (dropping the interactive "Optional model override" prompt while preserving `--model` on headless `rsm config`), and when configuring a local OpenAI-compatible HTTP server probes `/v1/models` via Vetter and lets the operator arrow-select from the detected models (with a custom-name fallback).
7. Given the headless subcommand `rsm add <source> [--subpath <p>] [--skill <name>] [--ref <ref>] [--runner <r>] [--json]` is invoked, when Interface executes it, then Interface runs `stage` via Intake followed by `vet` via Vetter (unless `--no-vet` is passed) and stops before `apply`, printing the staged digest, audit verdict, findings, and the exact `rsm apply <name> --commit <digest>` command required for explicit approval.
8. Given `--json` is passed on any command, when Interface prints output, then `stdout` contains strictly one valid JSON object (including `ok`, `command`, and command-specific payload or `error`), and any human progress notices go exclusively to `stderr` or are suppressed.
9. Given a multi-skill repository is passed to `rsm stage` or `rsm add` in non-TTY mode without `--subpath` or `--skill`, when Intake returns multiple discovered packages, then Interface does not prompt, outputs the discovered package list (as JSON when `--json` is set), and exits with code `2`.
10. Given `rsm vet <name> --print-brief` is invoked, when Vetter returns the review brief, then Interface writes the exact brief to `stdout` (or inside JSON `{ "ok": true, "brief": ... }` when `--json` is passed) without invoking any external runner.
11. Given `rsm vet <name> --record <audit.md>` is invoked, when Interface calls Vetter to validate and persist the audit report, then Interface outputs the persisted audit path and effective verdict (`PASS`, `WARN`, or `BLOCK`).
12. Given `rsm apply <name> --commit <digest> [--allow-block --reason "<text>"]` is invoked, when Lockstore succeeds or refuses, then Interface reports the exact installed digest, backup path (if any), and file count on success, or prints the exact gate refusal reason and exits with code `1` on failure.
13. Realizes vision-3.10. Given the operator already has tracked or unmanaged skills installed locally, when they audit one or more installed skills, then headless `rsm audit [name... | --all] [--static-only] [--runner <r>] [--print-brief] [--record <file>] [--json]` inspects each targeted skill read-only via Intake and executes Vetter in the selected mode, calls Lockstore `recordAuditMetadata` only when a real model or recorded audit completes for an already-tracked skill verified unmodified against its pinned state, prints concise human summaries or single-document `--json` output, and exits `0` when all audited skills finish `PASS` or `WARN` and `1` when any audited skill finishes `BLOCK` or errors.
14. Given `rsm audit` is invoked with invalid arguments—no skill names and no `--all`, both explicit skill names and `--all`, `--print-brief` combined with `--record` or `--static-only`, or `--print-brief` or `--record` combined with `--all` or multiple skill names—when Interface validates CLI usage, then Interface exits immediately with code `2` and actionable usage guidance without mutating state or spawning any runner.
15. Given the operator selects `Audit installed skills` in the interactive `Manage Skills` submenu, when the flow runs, then Interface offers a fast static scan of all installed skills as well as full non-executing blind model auditing of a single chosen skill or all installed skills, and displays a clear per-skill summary of `PASS`, `WARN`, and `BLOCK` findings (including static counts, trigger collisions, and persisted audit report paths when written).
16. Given `rsm audit --all` is invoked when `<home>/skills/` contains zero installed skills, when Interface enumerates installed skills via Lockstore, then Interface reports zero audited skills cleanly (valid JSON when `--json` is set) and exits with code `0`.
17. Given bare `rsm` runs in an interactive TTY (`stdin.isTTY && stdout.isTTY`) with raw mode supported and `TERM !== 'dumb'` (and not forced non-interactive), when the operator navigates interactive flows, then Interface renders on the terminal alternate screen with in-place screen redraws featuring a compact status header (version, active model summary, and tracked/unmanaged skill counts), supports arrow-key (`↑`/`↓`, `j`/`k`) plus `Enter` and `Esc`/`q` navigation, provides scrollable lists and report views bounded to the terminal height, renders an in-place progress spinner during Git and vetting operations, and displays a compact footer key-hint bar on every screen.
18. Given `NO_COLOR` is set in the environment, when Interface renders terminal output, then Interface disables ANSI color codes while preserving plain-text labels; and given `TERM=dumb` or raw mode is unavailable in an interactive TTY, when bare `rsm` runs, then Interface skips alternate-screen raw mode and falls back to plain line-oriented prompts supporting the verbatim 4-item menu and all interactive flows.
19. Given the full-screen redraw TUI is active, when the session exits normally, terminates due to an error, or receives `SIGINT` or `SIGTERM`, then Interface unconditionally restores terminal state (raw mode disabled, cursor visible, alternate screen exited) before exit, returning exit code `130` on `SIGINT` and terminating cleanly on `SIGTERM`.

#### 5. Inside

1. Argument parser (piece), which parses subcommands, positional arguments, and flags (`--json`, `--home`, `--commit`, `--subpath`, `--skill`, `--ref`, `--runner`, `--static-only`, `--print-brief`, `--record`, `--allow-block`, `--reason`, `--backup`, `--all`, `--source`, `--help`, `--version`) using zero-dependency Node.js parsing.
2. Guided menu controller (piece), which orchestrates interactive flows for first-run setup, `Add Skills`, `Update Skills`, `Manage Skills`, and `Configure Model`.
3. Headless dispatcher (piece), which routes each subcommand to Intake, Vetter, and Lockstore and enforces non-TTY guards.
4. Output formatter (piece), which renders concise human tables/summaries or strict single-document JSON responses.
5. Terminal UI renderer (piece), which manages alternate-screen lifecycle, in-place screen redraws (status header, selectable lists, scrollable reports, in-place progress spinner, and footer key-hint bar), keyboard input decoding, `NO_COLOR`/`TERM=dumb` adaptation, line-oriented fallback prompts, and unconditional terminal state restoration.

#### 6. Limits

1. Zero invocations hang waiting on `stdin` when `!process.stdin.isTTY` (Layer 1, vision-6.6).
2. `rsm add` never auto-applies a staged skill; activation occurs exclusively through explicit `rsm apply <name> --commit <digest>` or explicit interactive confirmation displaying the exact digest and audit verdict (Layer 1, vision-6.4).
3. `--json` output always parses cleanly via `JSON.parse()` with zero interleaved non-JSON lines on `stdout` (Layer 1, vision-6.6).
4. Zero external CLI argument-parsing, TUI, or prompt libraries are used (Layer 1, vision-6.1).
5. `rsm audit` never copies installed skills into `<home>/.quarantine/`, never mutates `<home>/skills/`, and never auto-adopts unmanaged skills (Layer 1, vision-6.2).
6. `rsm audit` exits `0` only when all audited skills finish `PASS` or `WARN`, `1` when any audited skill finishes `BLOCK` or errors, and `2` on invalid CLI usage without prompting on `stdin` (Layer 1, vision-6.6).
7. Zero alternate-screen or raw-mode terminal control sequences are emitted in non-TTY, `CI=1`, `--non-interactive`, `TERM=dumb`, or headless subcommand invocations (Layer 1, vision-6.6).

#### 7. Construction

1. Implement CLI entry point at `bin/rsm.mjs` (executable `#!/usr/bin/env node`) delegating to `src/cli.mjs` so unit tests can import and invoke `runCli(argv, io)` in-process with injected mock streams (covering TTY raw-mode, line-fallback, and non-TTY paths) and isolated `RSM_HOME` without spawning shells. Reason: meets vision-6.1 and makes TTY and non-TTY paths deterministically testable.
2. Use `node:readline/promises` for the plain line-oriented fallback (when raw mode is unavailable or `TERM=dumb`) and single-line text input prompts where needed, closing every readline interface in a `finally` block so Node.js exits cleanly without dangling handles. Reason: zero external dependencies (detail.interface-6.4) and clean process teardown.
3. Parse CLI arguments with a small dedicated parser supporting `--flag value`, `--flag=value`, boolean flags, and `--` end-of-options sentinel, rejecting unknown flags with exit code `2`. Reason: prevents silent flag typos in security-sensitive commands like `--allow-block` or `--commit`.
4. Read `package.json` version statically at runtime for `--version` output and the interactive TUI status header. Reason: keeps CLI version aligned with repository metadata.
5. Implement all interactive TUI primitives in a dedicated zero-dependency `src/tui.mjs` module imported by `src/cli.mjs`. When `stdin.isTTY && stdout.isTTY`, `typeof stdin.setRawMode === 'function'`, and `TERM !== 'dumb'` (and non-interactive overrides are absent), enter the terminal alternate screen (`\x1b[?1049h`), hide the cursor (`\x1b[?25l`), enable raw mode, and perform full-screen in-place redraws (`\x1b[2J\x1b[H`) rendering a compact status header (version, active model summary, tracked/unmanaged counts), arrow-key (`↑`/`↓`, `j`/`k`) + `Enter` + `Esc`/`q` menus and scrollable list/report viewports bounded to terminal height (`stdout.rows` / `stdout.columns`, falling back safely to `24x80`), an in-place progress spinner during Git and vetting operations, and a compact footer key-hint bar. Omit ANSI SGR color sequences whenever `NO_COLOR` is set while preserving plain-text labels (`[safest · no tools]`, `[safe · no tools]`, `[warning · tools active]`, `PASS`, `WARN`, `BLOCK`), fall back cleanly to line-oriented prompts when raw mode is unavailable or `TERM=dumb`, and guarantee idempotent terminal state restoration (raw mode off, cursor visible `\x1b[?25h`, alternate screen exited `\x1b[?1049l`) across normal exits, thrown errors, `SIGINT` (exit `130`), and `SIGTERM`. Reason: satisfies detail.interface-6.4, detail.interface-6.7, detail.interface-4.17, detail.interface-4.18, and detail.interface-4.19 with zero external dependencies.

#### 8. Costs

None.

#### 9. Risks

1. Given a user runs `rsm add` expecting immediate installation, when `rsm add` stages and vets then stops awaiting `rsm apply`, then the user might be confused unless the output clearly prints the next command. Severity: Not rated. Answered by detail.interface-4.7.
2. Given an agent runs `rsm` in a pseudo-TTY harness by accident without arguments, when `stdin.isTTY` is true, then the interactive menu could open instead of failing fast. Severity: Not rated. Answered by detail.interface-12.1.
3. Given the full-screen TUI enables raw mode, hides the cursor, and switches to the alternate screen, when an operational error, `SIGINT`, or `SIGTERM` interrupts execution, then the operator's terminal could remain corrupted unless teardown runs on every exit path. Severity: Not rated. Answered by detail.interface-4.19 and detail.interface-7.5.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. Coding agents invoke `rsm` with explicit subcommands and `--json` as instructed by the companion global skill rather than calling bare `rsm`. Basis: companion global skill contract (`vision-3.9`). If wrong: an explicit `--non-interactive` / `CI=1` flag override ensures deterministic non-TTY behavior even under pseudo-TTYs.

#### 12. Decisions

1. Honor `CI=1`, `RSM_NON_INTERACTIVE=1`, or `--non-interactive` to force headless non-TTY mode even if a harness allocates a pseudo-TTY. Reason: prevents automated agent sessions running inside PTY wrappers from ever blocking on interactive menus.
2. Keep `rsm add` as a safe `stage` + `vet` convenience command that stops before `apply` instead of auto-applying. Reason: preserves explicit human approval and commit-pinning (`vision-6.4`) in headless and agent-driven workflows.
3. Simplify interactive `Configure Model` and first-run setup to display plain-English isolation labels (`[safest · no tools]`, `[safe · no tools]`, `[warning · tools active]`) without raw executable paths, save a picked CLI harness immediately with its default model (keeping `--model` on headless `rsm config`), and probe `/v1/models` on local HTTP endpoints for arrow-selection with a custom-name fallback. Reason: reduces operator friction during setup while maintaining clear execution-isolation transparency and full headless flag control.
