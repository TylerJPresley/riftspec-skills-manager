# Changelog

All notable changes to Riftspec Skills Manager (`rsm`) are documented in this file.

## [Unreleased]

## [0.2.0] - 2026-12-31

### Added
- **Quarantine intake & static risk-signal context (`src/intake.mjs`):** Hardened, shell-free Git fetching (hooks, `fsmonitor`, LFS smudge/process filters, symlinks, and submodule recursion disabled), local directory staging, automatic `SKILL.md` discovery, deterministic `tree-<sha256>` digests, escaping-symlink protection (filesystem & Git mode `120000`), internal `HIGH`/`WARN` `file:line` risk-signal scanning as pre-flight model context, trigger-overlap checks, diff summaries, and read-only `rsm check`.
- **Non-executing blind model vetter (`src/vetter.mjs`):** `$PATH` headless CLI detection (`claude`, `kiro-cli`, `pi`, `agy`, `codex`, `qwen`, `opencode`, `gemini`) and local OpenAI-compatible HTTP endpoint probing with execution-isolation ranking (`toolless-http` > `tool-disabled-cli` > `cli-best-effort`), optional HTTP tuning (`reasoningEffort`, `maxTokens`, `temperature`), per-run 64-bit random nonce untrusted-data framing, runner context-window discovery + adaptive split-on-overflow chunking, blind-model verdict authority (`PASS`/`WARN`/`BLOCK`), crisp `PASS` rubric, agent-initiated `--print-brief` / `--record`, and digest-bound `.audits/<name>-<digest>.md` persistence.
- **SHA-pinned lockstore (`src/lockstore.mjs`):** Canonical atomic `skills-lock.json`, strict `rsm apply <name> --commit <digest>` gate (verifying staged digest, matching audit, post-copy quarantine hashes, and `--allow-block --reason`), atomic timestamped `.backups/`, byte-level SHA-256 `rsm verify`, `rsm rollback`, `rsm remove`, zero-overwrite `rsm adopt`, and digest-bound owner approval (`rsm approve <name> [--reason "<note>"] [--clear]`) that auto-expires on update, rollback, or file drift.
- **Installed-skill auditing (`rsm audit`):** Read-only `rsm audit [name... | --all]` with digest-cached reuse on `--all` (`--force` to re-audit fresh) and non-mutating lock metadata updates for verified tracked skills.
- **Full-screen redraw TUI & headless CLI (`src/tui.mjs`, `src/cli.mjs`, `bin/rsm.mjs`):** Zero-dependency alternate-screen TUI with arrow-key navigation, live status header, animated non-blocking spinner with live `[k/N]` progress and `AbortSignal` cancel, summary-first audit drill-down, word-wrapped report viewer with hanging indents, in-place `a` approval toggling across List, Audit Summary, and Report Details, `NO_COLOR`/`TERM=dumb` adaptation, 50ms `Esc` latency, and unconditional `SIGINT`/`SIGTERM` teardown (`130`/`143`), alongside strict `--json` and non-TTY/`CI=1` headless subcommands.
- **Local installer & companion global skill (`scripts/install.mjs`, `skills/riftspec-skills-manager/SKILL.md`):** Idempotent installation, `--dry-run`, `--check`, and `--uninstall` for `~/.local/bin/rsm` and `~/.agents/skills/riftspec-skills-manager/` with isolated `RSM_HOME` support.
- **GitHub Actions CI (`.github/workflows/ci.yml`):** Offline deterministic `node gate.mjs` and `node scripts/install.mjs --dry-run` checks across Linux and macOS on Node.js 20 and 22.
