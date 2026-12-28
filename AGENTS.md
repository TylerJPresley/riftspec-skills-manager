# Riftspec Skills Manager (`rsm`)

Local-first, model-powered Skills Manager for staging, statically scanning, blindly vetting, commit-pinning, verifying, updating, adopting, and rolling back personal AI agent skills under `~/.agents/skills/`.

Overview for people: [README.md](README.md).

## Commands

- Gate (syntax + temp-hygiene unit test suite): `node gate.mjs`
- Test (all): `node --test tests/*.test.mjs`
- Test (single): `node --test tests/<name>.test.mjs`
- Local install: `node scripts/install.mjs`
- Local install dry-run: `node scripts/install.mjs --dry-run`
- Local install verify: `node scripts/install.mjs --check`
- Local uninstall: `node scripts/install.mjs --uninstall`

Pre-flight: run `node gate.mjs` before every commit.

## Stack

Node.js 20+ ES modules (`.mjs`), zero external `npm` runtime dependencies, built-in `node:test` runner, and system `git` invoked strictly without a shell (`shell: false`).

## Map

- `docs/blueprints/` — Canonical 3-layer Riftspec Blueprints (`rsb-vision.md`, `rsb-structure.md`, `rsb-detail-*.md`), owned by `riftspec-architect` with Owner approval.
- `bin/rsm.mjs` — Executable CLI entry point delegating to `src/cli.mjs`.
- `src/` — Domain modules organized by blueprint part:
  - `src/paths.mjs` — Shared resolved `<home>` layout (`RSM_HOME` / `--home` / `~/.agents`) and skill-name validation.
  - `src/intake.mjs` — Quarantine fetch (hardened `git` / local dir), `SKILL.md` discovery, internal static `HIGH`/`WARN` risk-signal scanner, trigger-collision analysis, diff summary, and read-only `check`.
  - `src/vetter.mjs` — `$PATH` headless runner detection, execution-isolation rating, `rsm-config.json`, non-executing blind brief builder with per-run random nonce, HTTP/CLI runner adapters, and `.audits/` persistence.
  - `src/lockstore.mjs` — Canonical `skills-lock.json`, strict `apply` gate, atomic `.backups/`, SHA-256 `verify`, `rollback`, `remove`, and zero-overwrite `adopt`.
  - `src/tui.mjs` — Zero-dependency full-screen alternate-screen redraw TUI (with line-oriented fallback, word-wrapped report viewer, live progress spinner, `NO_COLOR`/`TERM=dumb` adaptation, and unconditional `SIGINT`/`SIGTERM` teardown).
  - `src/cli.mjs` — Guided 4-item interactive TTY menu, headless subcommands, `--json` formatting, and non-TTY fail-safe guards.
- `skills/riftspec-skills-manager/` — Bundled companion global agent skill (`SKILL.md`).
- `scripts/install.mjs` — Local installer for `~/.local/bin/rsm` and `~/.agents/skills/riftspec-skills-manager/`.
- `tests/` — Unit and integration test suite (`*.test.mjs`) using isolated `os.tmpdir()` `RSM_HOME` fixtures.

## Conventions

- Use array-based `execFileSync` / `spawnSync` with `shell: false` for every external binary; never build shell command strings.
- Prepend `-c core.hooksPath=/dev/null`, `-c core.fsmonitor=false`, `-c filter.lfs.smudge=`, `-c filter.lfs.process=`, `-c core.symlinks=false`, `-c submodule.recurse=false` and `GIT_TERMINAL_PROMPT=0` on every `git` call.
- Every test in `tests/*.test.mjs` isolates state via a temporary `RSM_HOME` inside `os.tmpdir()` and cleans it up in `finally` / `after()`; `node gate.mjs` fails if any temp entry leaks.
- Never write raw API keys or credentials into `rsm-config.json`, `skills-lock.json`, or `.audits/*.md`.

## Boundaries

- Always: run `node gate.mjs` before finishing; keep runtime dependencies at zero; evaluate quarantined skills strictly without execution.
- Ask first: changing `AGENTS.md`, `docs/blueprints/rsb-*.md`, security gate rules, or loosening `gate.mjs`.
- Never: commit secrets, personal paths, or `_internal/` working files; never add external `npm` runtime dependencies; never auto-apply staged skills without explicit `--commit <digest>` approval.

## PR review guidelines

- Flag: failing or missing `node gate.mjs` checks, weakened test assertions, shell interpolation, missing Git execution-hardening flags, weakened blind-model `BLOCK` apply gate, external npm dependencies, secrets or personal paths, or out-of-scope changes.
- Ignore: generated `_internal/` working state (gitignored).

Licenses allowed: MIT

Git, changelog, dependencies and review rules: [CONTRIBUTING.md](CONTRIBUTING.md).
