# Riftspec Skills Manager (`rsm`)

**AI agents:** start with [AGENTS.md](AGENTS.md) for commands, project map and rules.

Local-first, zero-dependency, model-powered Skills Manager for vetting, commit-pinning, verifying, updating, and rolling back personal AI agent skills.

## Table of Contents

- [Why Riftspec Skills Manager](#why-riftspec-skills-manager)
- [How It Works](#how-it-works)
- [Install](#install)
- [Usage](#usage)
- [Contributing](#contributing)
- [License](#license)

## Why Riftspec Skills Manager

Common AI skill install commands pull unreviewed remote repositories directly into `~/.agents/skills/` or execute opaque package runners (`npx`, `curl | sh`) without commit pinning or auditing. Riftspec Skills Manager stages every upstream source in quarantine, scans and blindly vets it without executing any code, binds every installed copy to an exact commit or tree digest with per-file SHA-256 hashes, and never activates or updates a skill without explicit approval.

## How It Works

1. **Stage in quarantine (`Intake`):** Fetches Git HTTPS/SSH URLs or local paths into `~/.agents/.quarantine/` using hardened, shell-free Git flags (hooks, filters, symlinks, and submodules disabled), auto-discovers `SKILL.md` packages, runs internal static `HIGH`/`WARN` risk-signal checks with `file:line` citations as pre-flight context for vetting, checks trigger overlap, and computes file diffs.
2. **Blind vet without execution (`Vetter`):** Evaluates quarantined or already-installed skill files strictly as inert text wrapped in a per-run random hex nonce—using Intake's static `HIGH`/`WARN` findings as pre-flight context while the blind model acts as the sole `PASS`/`WARN`/`BLOCK` verdict authority—either via a local OpenAI-compatible HTTP endpoint (`toolless-http`) or detected CLI harness (`tool-disabled-cli` / `cli-best-effort`), or via agent-initiated `--print-brief` + `--record`. `rsm audit [name... | --all]` also audits already-installed tracked and unmanaged skills strictly read-only (standalone blind review or `--print-brief` / `--record`) without quarantine copies or auto-adoption.
3. **Explicit apply & lock (`Lockstore`):** `rsm apply <name> --commit <digest>` verifies exact digest and matching audit, backs up any existing copy to `~/.agents/.backups/`, installs audited files only (zero `.git`), pins per-file SHA-256 digests in `~/.agents/skills-lock.json`, and clears quarantine. Owners can record or clear digest-bound review sign-off via `rsm approve <name> [--reason "<note>"] [--clear]` (or press `a` in the full-screen TUI) without mutating `auditVerdict` or `.audits/`; approval expires automatically on update, rollback, or file drift.
4. **Companion global skill (`Distribution`):** Bundles `skills/riftspec-skills-manager/SKILL.md` so coding agents follow the staged vetting and owner-approval workflow instead of bypassing `rsm`.

Full 3-layer specification: [docs/blueprints/rsb-vision.md](docs/blueprints/rsb-vision.md).

## Install

Requires Node.js 20+ and system `git`.

```bash
node scripts/install.mjs
node scripts/install.mjs --check
```

This installs `~/.local/bin/rsm` and `~/.agents/skills/riftspec-skills-manager/`.

## Usage

Run `rsm` in a terminal for first-run runner detection and the guided 4-item menu (`Add Skills`, `Update Skills`, `Manage Skills`, `Configure Model`), or run headless commands directly:

```bash
rsm stage https://github.com/org/skills-repo --skill my-skill
rsm vet my-skill
rsm apply my-skill --commit <40-char-sha>

rsm check
rsm verify
rsm audit --all           # reuses valid digest-bound audits for unchanged skills
rsm audit --all --force   # forces fresh blind review for every installed skill
rsm audit my-skill        # always runs fresh blind review
rsm approve my-skill --reason "Reviewed warning"  # digest-bound approval (clears via --clear)
rsm config --mode http --base-url http://127.0.0.1:11434 --model qwen2.5-coder --reasoning-effort low --max-tokens 1024 --temperature 0
rsm adopt --all
rsm rollback my-skill
```

All commands support `--json` and non-interactive safety for scripting and agent orchestration. See [AGENTS.md](AGENTS.md) for test and development commands.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT (see [LICENSE](LICENSE)).
