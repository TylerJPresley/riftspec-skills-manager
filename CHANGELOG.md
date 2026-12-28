# Changelog

All notable changes to Riftspec Skills Manager (`rsm`) are documented in this file.

## [Unreleased]

- Upgrade interactive `rsm` TTY mode to a zero-dependency full-screen alternate-screen redraw TUI (`src/tui.mjs`) with arrow-key navigation, live status header, bounded scrollable lists/reports, in-place progress spinner, `NO_COLOR`/`TERM=dumb` adaptation, unconditional `SIGINT`/`SIGTERM` teardown, safe confirmation prompts for Rollback/Remove, and simplified `Configure Model` (plain-English isolation badges, immediate default-model CLI save, and Local API `/v1/models` arrow-selection).
- Add `rsm audit [name... | --all]` for read-only static scanning and non-executing blind model vetting of already-installed skills (v0.2.0).
- Initial v0.1.0 implementation: quarantine intake & static scanner, non-executing blind model vetter, SHA-pinned lockstore with backups/verify/rollback/adopt, guided 4-item TTY + headless `--json` CLI, local installer, and companion global skill.
