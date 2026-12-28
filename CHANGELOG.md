# Changelog

All notable changes to Riftspec Skills Manager (`rsm`) are documented in this file.

## [Unreleased]

- Tighten the blind-review rubric so clean packages with zero `[HIGH]` hotspots return `VERDICT: PASS` plus a single concise summary line (preserving every security invariant and mandatory `[HIGH]` context inspection), add optional HTTP endpoint tuning parameters (`http.reasoningEffort`, `http.maxTokens`, `http.temperature` via `rsm config --reasoning-effort|--max-tokens|--temperature <val|auto>` and interactive Local API setup, omitting `null` fields from `/v1/chat/completions`), and add digest-cached audit reuse on `rsm audit --all` (with `--force` and interactive `Force re-audit all` to run fresh).
- Make deterministic static scanning internal `HIGH`/`WARN` pre-flight context for the blind model vetter (removing the static `BLOCK` floor and `--static-only` user mode so the blind model is the sole `PASS`/`WARN`/`BLOCK` verdict authority) and polish TUI audit summary tables (aligned columns, tag-only semantic coloring, dim stats, and omitting `1.`–`9.` prefixes on lists longer than 9 items).
- Upgrade interactive `rsm` TTY mode to a zero-dependency full-screen alternate-screen redraw TUI (`src/tui.mjs`) with arrow-key navigation, live status header, bounded scrollable lists/reports, in-place progress spinner, `NO_COLOR`/`TERM=dumb` adaptation, unconditional `SIGINT`/`SIGTERM` teardown, safe confirmation prompts for Rollback/Remove, and simplified `Configure Model` (plain-English isolation badges, immediate default-model CLI save, and Local API `/v1/models` arrow-selection).
- Add `rsm audit [name... | --all]` for read-only static scanning and non-executing blind model vetting of already-installed skills (v0.2.0).
- Initial v0.1.0 implementation: quarantine intake & static scanner, non-executing blind model vetter, SHA-pinned lockstore with backups/verify/rollback/adopt, guided 4-item TTY + headless `--json` CLI, local installer, and companion global skill.
