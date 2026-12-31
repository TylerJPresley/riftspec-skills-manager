# Riftspec Skills Manager (`rsm`)

[![CI](https://github.com/TylerJPresley/riftspec-skills-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/TylerJPresley/riftspec-skills-manager/actions/workflows/ci.yml)
[![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-blue)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**AI agents:** start with [AGENTS.md](AGENTS.md) for commands, project map, and rules.

Local-first, zero-dependency, model-powered Skills Manager for staging, blindly vetting without execution, commit-pinning, auditing, verifying, updating, and rolling back personal AI agent skills in `~/.agents/skills/`.

## Table of Contents

- [Why Riftspec Skills Manager](#why-riftspec-skills-manager)
- [How It Works](#how-it-works)
- [Security Model](#security-model)
- [Supported Vetting Runners](#supported-vetting-runners)
- [Install](#install)
- [Usage](#usage)
- [On-Disk Layout](#on-disk-layout)
- [Documentation & Contributing](#documentation--contributing)
- [License](#license)

## Why Riftspec Skills Manager

Typical skill install commands pull unreviewed remote repositories straight into `~/.agents/skills/` or run opaque package executors (`npx`, `curl | sh`) without commit pinning, auditing, or integrity checks. A malicious `SKILL.md` or bundled script can inject prompts, abuse Git hooks, or silently change between updates.

`rsm` quarantines every upstream source first, evaluates its files strictly as inert text in a fresh blind model session without executing code, pins every installed skill to an exact Git commit or deterministic tree digest with per-file SHA-256 hashes, and never activates or updates a skill without explicit approval.

## How It Works

```mermaid
flowchart LR
  Upstream["Git URL or Local Path"] --> Intake["1. Intake (.quarantine/)"]
  Intake --> Vetter["2. Blind Vetter (.audits/)"]
  Vetter --> Lockstore["3. Apply & Lock (skills/ + skills-lock.json)"]
  Lockstore -. "rsm audit (read-only)" .-> Vetter
```

1. **Stage in quarantine (`Intake`):** Fetches remote Git HTTPS/SSH URLs or local paths into `~/.agents/.quarantine/` using hardened, shell-free `git` flags, auto-discovers `SKILL.md` packages, runs internal `HIGH`/`WARN` static risk-signal checks with `file:line` citations as pre-flight context for the model, detects trigger collisions with installed skills, and computes file diffs.
2. **Blind vet without execution (`Vetter`):** Reads quarantined or already-installed skill files strictly as inert text wrapped in a fresh per-run 64-bit random hex nonce. Uses Intake's static signals as context while the blind model serves as sole `PASS` / `WARN` / `BLOCK` verdict authority, persisting digest-bound reports to `~/.agents/.audits/<name>-<digest>.md`. Supports standalone local HTTP or CLI runners plus agent-initiated `--print-brief` / `--record`.
3. **Explicit apply & lock (`Lockstore`):** `rsm apply <name> --commit <digest>` verifies the staged digest, matching audit report, and post-copy file hashes, backs up any prior version to `~/.agents/.backups/`, installs audited files only (zero `.git`), writes per-file SHA-256 digests to `~/.agents/skills-lock.json`, and clears quarantine.
4. **Companion global skill (`Distribution`):** Installs `skills/riftspec-skills-manager/SKILL.md` so coding agents follow the staged vetting and owner-approval workflow instead of bypassing `rsm`.

## Security Model

- **Zero execution of untrusted code:** Staging, vetting, and auditing never execute bundled scripts, package installers, Git hooks, `fsmonitor`, LFS filters, symlinks, or submodules (`core.hooksPath=/dev/null`, `core.fsmonitor=false`, `filter.lfs.smudge=`, `filter.lfs.process=`, `core.symlinks=false`, `submodule.recurse=false`, `GIT_TERMINAL_PROMPT=0`, `shell: false`).
- **Dual SHA-1 & SHA-256 Git support:** Accepts and verifies both 40-character SHA-1 and 64-character SHA-256 Git commit hashes (plus deterministic `tree-<sha256>` digests for non-Git local directories).
- **Prompt-injection containment:** Every review brief wraps untrusted file contents in a fresh per-run 64-bit random hex nonce delimiter and runs inside a toolless HTTP request or isolated empty temp directory.
- **Escaping-symlink defense:** Filesystem symlinks and Git mode `120000` entries resolving outside the skill root are never followed or copied and are flagged `HIGH` for the reviewer.
- **Explicit override & digest-bound approval:** `BLOCK` verdicts fail closed on `rsm apply` unless `--allow-block --reason "<why>"` is supplied. Owner approvals (`rsm approve` or `a` in the TUI) bind to the exact pinned digest without modifying `auditVerdict` or `.audits/` and expire automatically on update, rollback, or 1-byte file drift.
- **Zero-secret configuration:** `~/.agents/rsm-config.json` stores only environment variable names (`apiKeyEnv`), never raw API keys.

## Supported Vetting Runners

Runners are auto-detected on first launch (`rsm`) or via `rsm config --detect`, ranked by execution isolation:

| Isolation Level | Runner | How It Runs |
|-----------------|--------|-------------|
| `toolless-http` | Local OpenAI-compatible HTTP endpoints (Ollama, llama.cpp, vLLM, LM Studio, etc.) | `POST /v1/chat/completions` with zero `tools`/`functions` schemas and optional `reasoningEffort`, `maxTokens`, `temperature` |
| `tool-disabled-cli` | `claude`, `pi`, `kiro-cli` | Headless CLI subprocess with tools disabled, sanitized env, and empty temp `cwd` |
| `cli-best-effort` | `codex`, `qwen`, `gemini`, `opencode`, `agy` | Headless CLI subprocess inside an empty temp `cwd` (explicit best-effort notice shown) |
| Agent-initiated | Calling coding agent (`--print-brief` + `--record`) | Zero subprocess spawns or network calls from `rsm`; calling agent runs a fresh read-only blind reviewer and submits the report |

Large skills are handled automatically via runner context-window discovery and adaptive split-on-overflow chunking with fail-closed verdict aggregation (`BLOCK` > `WARN` > `PASS`).

## Install

Requires **Node.js 20+** and **Git 2.29+** (this repository uses SHA-256 Git object format).

```bash
git clone https://github.com/TylerJPresley/riftspec-skills-manager.git
cd riftspec-skills-manager
node scripts/install.mjs
node scripts/install.mjs --check
```

This installs:
- Launcher shim: `~/.local/bin/rsm` (ensure `~/.local/bin` is on your `PATH`)
- Companion global skill: `~/.agents/skills/riftspec-skills-manager/`

Useful installer options:

```bash
node scripts/install.mjs --dry-run                    # preview paths without writing
node scripts/install.mjs --home /custom/agents        # isolated state directory (or set RSM_HOME)
node scripts/install.mjs --uninstall                  # cleanly remove managed shim and companion skill
```

## Usage

### Interactive TUI

Run `rsm` in a TTY for first-run runner detection and the full-screen 4-item menu:

1. **Add Skills** — stage, vet, inspect report, and apply new skills
2. **Update Skills** — check tracked upstream repos, stage diffs, vet, and apply updates
3. **Manage Skills** — list tracked/unmanaged skills, verify file integrity, audit installed skills (single, cached all, or force re-audit all), toggle digest-bound approval (`a`), adopt unmanaged skills, roll back, or remove
4. **Configure Model** — switch between detected CLI harnesses or local HTTP endpoints and optional request tuning

Supports arrow-key navigation, live progress spinner with `Ctrl+C` cancel, word-wrapped report scrolling, `NO_COLOR`, and `TERM=dumb` line fallback.

### Headless CLI

Every command supports `--json`, `--non-interactive`, and `--home <dir>` (or `RSM_HOME`) for scripting and agent orchestration:

| Command | Purpose |
|---------|---------|
| `rsm stage <source> [--skill <name>] [--subpath <dir>] [--ref <ref>]` | Fetch into quarantine, run internal static risk scan, check trigger overlap, and compute diff |
| `rsm vet <name> [--runner <spec>] [--print-brief \| --record <file>]` | Run blind security vetting on a staged skill and write `.audits/<name>-<digest>.md` |
| `rsm add <source> [stage/vet options]` | Stage + vet in one step and print the exact `rsm apply` command (never auto-applies) |
| `rsm apply <name> --commit <digest> [--allow-block --reason "<why>"]` | Verify staged digest and audit, back up prior copy, install files, and update `skills-lock.json` |
| `rsm audit [name... \| --all] [--force] [--print-brief \| --record <file>]` | Read-only blind security audit of installed skills (`--all` reuses valid digest-bound audits unless `--force`) |
| `rsm approve <name> [--reason "<note>"] [--clear]` | Record or clear digest-bound owner review sign-off on a verified tracked skill |
| `rsm check [name]` | Read-only upstream update check (`git ls-remote` or local tree digest) |
| `rsm list` | List tracked and unmanaged skills with verdicts, integrity, and approval status |
| `rsm verify [name]` | Byte-level SHA-256 integrity verification (`OK`, `DRIFT`, `MISSING`) |
| `rsm adopt [name... \| --all]` | Track existing unmanaged skills in `skills-lock.json` without overwriting files |
| `rsm rollback <name> [--backup <id>]` | Atomically restore a skill from a timestamped backup snapshot |
| `rsm remove <name>` | Remove a tracked skill and its lock entry while retaining a backup snapshot |
| `rsm config [--detect \| --show \| --mode cli\|http ...]` | Detect, inspect, or configure the default vetting runner |

### Common Examples

```bash
# Stage, blind-vet, and explicitly apply a skill
rsm stage https://github.com/org/skills-repo --skill my-skill
rsm vet my-skill
rsm apply my-skill --commit <commit-sha>

# Agent-initiated vetting (no runner spawned by rsm)
rsm vet my-skill --print-brief
rsm vet my-skill --record /path/to/blind-review.md

# Audit already-installed skills and approve a reviewed warning
rsm audit --all           # reuses valid digest-bound audits for unchanged skills
rsm audit --all --force   # forces fresh blind review for every installed skill
rsm audit my-skill        # always runs fresh blind review
rsm approve my-skill --reason "Reviewed warning"
rsm approve my-skill --clear

# Ongoing maintenance
rsm check
rsm verify
rsm list --json
rsm adopt --all
rsm rollback my-skill
rsm remove my-skill

# Configure a local OpenAI-compatible HTTP endpoint
rsm config --mode http \
  --base-url http://127.0.0.1:11434 \
  --model qwen2.5-coder \
  --reasoning-effort low \
  --max-tokens 1024 \
  --temperature 0

# Or switch to a detected headless CLI harness
rsm config --detect
rsm config --mode cli --harness pi
```

## On-Disk Layout

By default all state lives under `~/.agents/` (override with `RSM_HOME` or `--home <dir>`):

```text
~/.agents/
├── skills/               # Active installed skills (never touched until rsm apply)
├── .quarantine/          # Isolated staging area (outside harness discovery paths)
├── .audits/              # Digest-bound blind review reports (<name>-<digest>.md)
├── .backups/             # Timestamped pre-update/pre-removal snapshots
├── skills-lock.json      # Canonical lockfile (provenance, commit/tree digest, per-file SHA-256, approvals)
└── rsm-config.json       # Vetting runner configuration (env var names only, never raw keys)
```

## Documentation & Contributing

- Full 3-layer blueprint specification: [docs/blueprints/rsb-vision.md](docs/blueprints/rsb-vision.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)
- Development commands and quality gate (`node gate.mjs`): [AGENTS.md](AGENTS.md)
- Contribution guidelines: [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT — see [LICENSE](LICENSE).
