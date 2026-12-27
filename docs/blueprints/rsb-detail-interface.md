# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Interface part of Riftspec Skills Manager — the `rsm` executable entry point, interactive guided TTY menu, first-run configuration walkthrough, headless subcommands, `--json` formatting, and non-TTY fail-safe guards.

### Interface (part)

#### 1. Responsibility

Provides the `rsm` command-line entry point supporting both a guided interactive terminal menu (with first-run runner auto-detection) and headless scriptable subcommands with `--json` output and strict non-TTY safety, dispatching all domain work to Intake, Vetter, and Lockstore without duplicating their business logic.

#### 2. Concepts and states

1. **Invocation mode:** `interactive` (bare `rsm` when both `stdin.isTTY` and `stdout.isTTY` are true) or `headless` (any subcommand or non-TTY execution).
2. **Main menu options:** the exact 4-item menu: `Add Skills`, `Update Skills`, `Manage Skills`, and `Configure Model`.
3. **Headless subcommands:** `check`, `add`, `adopt`, `stage`, `vet`, `apply`, `verify`, `rollback`, `remove`, `list`, and `config` (plus `--help` and `--version`).
4. **Output format:** concise human-readable terminal text by default, or single-document valid JSON on `stdout` when `--json` is supplied on supported commands (`check`, `stage`, `vet`, `verify`, `list`, `config`, `adopt`, `apply`, `rollback`, `remove`).
5. **Exit status:** `0` for success (or clean `PASS`/`WARN`/up-to-date result), `1` for operational failure, gate refusal (`BLOCK` without override, missing audit, digest mismatch), or verification drift, and `2` for invalid CLI usage or non-TTY prompt refusal.

#### 3. Seams

1. The operator to Interface, offers: guided interactive TTY flows (first-run setup and the 4-item menu) and direct CLI subcommands with concise status, findings, and diff summaries.
2. A coding agent to Interface, offers: headless scriptable subcommands (`check`, `add`, `adopt`, `stage`, `vet`, `apply`, `verify`, `rollback`, `remove`, `list`, `config`), `--json` output, `--print-brief`, and `--record <audit.md>`, guaranteed never to prompt or block on `stdin`.
3. Interface to Intake, needs: staging, package discovery, static scanning, trigger-collision analysis, diff summary, and upstream update checks.
4. Interface to Vetter, needs: runner auto-detection, config load/save, standalone blind vetting, brief printing, and audit recording.
5. Interface to Lockstore, needs: apply gate execution, integrity verification, skill listing, rollback, removal, and unmanaged skill adoption.
6. Interface to the workstation environment, needs: `process.argv`, `process.stdin.isTTY`, `process.stdout.isTTY`, `process.env.RSM_HOME`, and terminal readline I/O in interactive mode.

#### 4. Rules

1. Realizes vision-3.1. Given the operator has not configured a vetting runner yet, when they start the manager interactively or configure a runner, then Interface detects that `<home>/rsm-config.json` is absent (or `rsm config` is invoked), calls Vetter to probe local headless harnesses and optional HTTP endpoint, displays each detected runner's execution-isolation level (`toolless-http`, `tool-disabled-cli`, or `cli-best-effort`) with strictly non-executing runners preferred, displays an explicit warning if the operator selects a `cli-best-effort` harness, walks the operator through choosing a runner in TTY mode (or accepts explicit flags in headless `rsm config`), saves the configuration via Vetter, and proceeds to the main menu in bare TTY mode.
2. Realizes vision-3.8. Given the operator works in an interactive terminal or a coding agent runs automated commands, when either invokes the manager, then bare `rsm` in a TTY renders the exact 4-item menu (`1. Add Skills`, `2. Update Skills`, `3. Manage Skills`, `4. Configure Model`) while bare `rsm` or any incomplete command in a non-TTY exits immediately with code `2` and usage guidance without reading `stdin`, and headless subcommands execute non-interactively with valid JSON on `stdout` whenever `--json` is passed.
3. Given the operator selects `Add Skills` in interactive mode, when they enter a Git URL or local path, then Interface calls Intake to stage and discover packages, lets the operator pick a package if multiple were discovered, displays static findings, trigger collisions, and diff summary, offers to run `vet` via Vetter, displays the verdict and audit report path, and asks for explicit confirmation of the exact digest (plus explicit override reason if `BLOCK`) before calling Lockstore to apply.
4. Given the operator selects `Update Skills` in interactive mode, when Interface checks tracked skills via Intake and Lockstore, then Interface lists skills with available updates, lets the operator choose which skill to stage, vet, review diff/audit, and explicitly approve apply.
5. Given the operator selects `Manage Skills` in interactive mode, when the submenu opens, then Interface offers `List tracked and unmanaged skills`, `Verify integrity`, `Adopt existing unmanaged skills`, `Rollback a skill`, and `Remove a skill`, routing each choice to Lockstore.
6. Given the operator selects `Configure Model` in interactive mode, when the flow runs, then Interface displays the current runner and its isolation level from Vetter, re-runs runner auto-detection showing each candidate's `isolationLevel` (`toolless-http`, `tool-disabled-cli`, or `cli-best-effort`), warns explicitly if a `cli-best-effort` harness is selected, and lets the operator select a detected CLI harness or enter a local OpenAI-compatible HTTP endpoint URL and model name.
7. Given the headless subcommand `rsm add <source> [--subpath <p>] [--skill <name>] [--ref <ref>] [--runner <r>] [--json]` is invoked, when Interface executes it, then Interface runs `stage` via Intake followed by `vet` via Vetter (unless `--no-vet` is passed) and stops before `apply`, printing the staged digest, audit verdict, findings, and the exact `rsm apply <name> --commit <digest>` command required for explicit approval.
8. Given `--json` is passed on any command, when Interface prints output, then `stdout` contains strictly one valid JSON object (including `ok`, `command`, and command-specific payload or `error`), and any human progress notices go exclusively to `stderr` or are suppressed.
9. Given a multi-skill repository is passed to `rsm stage` or `rsm add` in non-TTY mode without `--subpath` or `--skill`, when Intake returns multiple discovered packages, then Interface does not prompt, outputs the discovered package list (as JSON when `--json` is set), and exits with code `2`.
10. Given `rsm vet <name> --print-brief` is invoked, when Vetter returns the review brief, then Interface writes the exact brief to `stdout` (or inside JSON `{ "ok": true, "brief": ... }` when `--json` is passed) without invoking any external runner.
11. Given `rsm vet <name> --record <audit.md>` is invoked, when Interface calls Vetter to validate and persist the audit report, then Interface outputs the persisted audit path and effective verdict (`PASS`, `WARN`, or `BLOCK`).
12. Given `rsm apply <name> --commit <digest> [--allow-block --reason "<text>"]` is invoked, when Lockstore succeeds or refuses, then Interface reports the exact installed digest, backup path (if any), and file count on success, or prints the exact gate refusal reason and exits with code `1` on failure.

#### 5. Inside

1. Argument parser (piece), which parses subcommands, positional arguments, and flags (`--json`, `--home`, `--commit`, `--subpath`, `--skill`, `--ref`, `--runner`, `--print-brief`, `--record`, `--allow-block`, `--reason`, `--backup`, `--all`, `--source`, `--help`, `--version`) using zero-dependency Node.js parsing.
2. Guided menu controller (piece), which manages TTY readline menus for first-run setup, `Add Skills`, `Update Skills`, `Manage Skills`, and `Configure Model`.
3. Headless dispatcher (piece), which routes each subcommand to Intake, Vetter, and Lockstore and enforces non-TTY guards.
4. Output formatter (piece), which renders concise human tables/summaries or strict single-document JSON responses.

#### 6. Limits

1. Zero invocations hang waiting on `stdin` when `!process.stdin.isTTY` (Layer 1, vision-6.6).
2. `rsm add` never auto-applies a staged skill; activation occurs exclusively through explicit `rsm apply <name> --commit <digest>` or explicit interactive confirmation displaying the exact digest and audit verdict (Layer 1, vision-6.4).
3. `--json` output always parses cleanly via `JSON.parse()` with zero interleaved non-JSON lines on `stdout` (Layer 1, vision-6.6).
4. Zero external CLI argument-parsing or prompt libraries are used (Layer 1, vision-6.1).

#### 7. Construction

1. Implement CLI entry point at `bin/rsm.mjs` (executable `#!/usr/bin/env node`) delegating to `src/cli.mjs` so unit tests can import and invoke `runCli(argv, io)` in-process with injected mock streams and isolated `RSM_HOME` without spawning shells. Reason: meets vision-6.1 and makes TTY and non-TTY paths deterministically testable.
2. Use `node:readline/promises` for interactive TTY prompts, closing the readline interface in a `finally` block so Node.js exits cleanly without dangling handles. Reason: zero external dependencies (`detail.interface-6.4`) and clean process teardown.
3. Parse CLI arguments with a small dedicated parser supporting `--flag value`, `--flag=value`, boolean flags, and `--` end-of-options sentinel, rejecting unknown flags with exit code `2`. Reason: prevents silent flag typos in security-sensitive commands like `--allow-block` or `--commit`.
4. Read `package.json` version statically at runtime for `--version` output. Reason: keeps CLI version aligned with repository metadata.

#### 8. Costs

None.

#### 9. Risks

1. Given a user runs `rsm add` expecting immediate installation, when `rsm add` stages and vets then stops awaiting `rsm apply`, then the user might be confused unless the output clearly prints the next command. Severity: Not rated. Answered by detail.interface-4.7.
2. Given an agent runs `rsm` in a pseudo-TTY harness by accident without arguments, when `stdin.isTTY` is true, then the interactive menu could open instead of failing fast. Severity: Not rated. Answered by detail.interface-12.1.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. Coding agents invoke `rsm` with explicit subcommands and `--json` as instructed by the companion global skill rather than calling bare `rsm`. Basis: companion global skill contract (`vision-3.9`). If wrong: an explicit `--non-interactive` / `CI=1` flag override ensures deterministic non-TTY behavior even under pseudo-TTYs.

#### 12. Decisions

1. Honor `CI=1`, `RSM_NON_INTERACTIVE=1`, or `--non-interactive` to force headless non-TTY mode even if a harness allocates a pseudo-TTY. Reason: prevents automated agent sessions running inside PTY wrappers from ever blocking on interactive menus.
2. Keep `rsm add` as a safe `stage` + `vet` convenience command that stops before `apply` instead of auto-applying. Reason: preserves explicit human approval and commit-pinning (`vision-6.4`) in headless and agent-driven workflows.
