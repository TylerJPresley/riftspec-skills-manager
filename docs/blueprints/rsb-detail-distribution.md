# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Distribution part of Riftspec Skills Manager — the local installer script (`scripts/install.mjs`) for the executable launcher shim and the bundled companion global skill (`skills/riftspec-skills-manager/SKILL.md`).

### Distribution (part)

#### 1. Responsibility

Installs, verifies, dry-runs, and uninstalls the workstation `~/.local/bin/rsm` launcher shim and the bundled companion global skill at `<home>/skills/riftspec-skills-manager/` so coding agents consistently follow the staged vetting and owner-approval workflow.

#### 2. Concepts and states

1. **Launcher shim:** an executable wrapper script at `<binDir>/rsm` (defaulting to `~/.local/bin/rsm`) that invokes `node <repoRoot>/bin/rsm.mjs "$@"` without modifying the user's global npm prefix.
2. **Companion global skill:** the bundled skill package at `skills/riftspec-skills-manager/SKILL.md` inside the repository, installed into `<home>/skills/riftspec-skills-manager/` and tracked cleanly or verified by digest during `--check`.
3. **Install mode:** `install` (default idempotent install/update), `--check` (verify installed launcher and companion skill match the repository), `--dry-run` (print planned actions with zero filesystem mutations), or `--uninstall` (remove launcher shim and companion global skill cleanly).
4. **Target paths:** `<binDir>` (default `~/.local/bin`, overridable via `--bin-dir` or derived from `--home` / `RSM_HOME` during isolated testing) and `<home>/skills/riftspec-skills-manager/` (default `~/.agents/skills/riftspec-skills-manager/`, overridable via `--home` or `RSM_HOME`).

#### 3. Seams

1. Distribution to a coding agent, offers: the installed companion global skill (`SKILL.md` with clear frontmatter triggers) instructing agents never to use `npx skills add`, `curl|sh`, or direct writes to `~/.agents/skills/`, mandating the `stage` -> blind `vet` (`--print-brief` + fresh read-only subagent + `--record`, or standalone `vet`) -> Owner summary -> STOP for approval -> `rsm apply <name> --commit <digest>` workflow, documenting read-only installed-skill auditing (`rsm audit <name>` and `rsm audit --all`, including `--print-brief` and `--record <audit.md>`), and listing strictly owner-directed digest approval (`rsm approve <name> [--reason "<note>"] [--clear]`) with an explicit prohibition against agent auto-approval.
2. Distribution to the workstation environment, needs: read access to repository `bin/rsm.mjs` and `skills/riftspec-skills-manager/`, and read/write/chmod/unlink access to `<binDir>/rsm` and `<home>/skills/riftspec-skills-manager/`.

#### 4. Rules

1. Realizes vision-3.9. Given the operator sets up the manager on their workstation, when they run the local installer, then Distribution creates `<binDir>` and `<home>/skills/` if needed, writes an executable `rsm` launcher shim pointing to the repository's `bin/rsm.mjs`, copies `skills/riftspec-skills-manager/` cleanly into `<home>/skills/riftspec-skills-manager/`, and verifies both targets.
2. Given `node scripts/install.mjs --dry-run` is invoked, when Distribution computes installation actions, then Distribution prints every path it would create or update and makes zero filesystem mutations.
3. Given `node scripts/install.mjs --check` is invoked, when Distribution compares `<binDir>/rsm` and every file under `<home>/skills/riftspec-skills-manager/` against the repository source, then Distribution exits `0` when both match identically (including executable permission on the launcher) and exits `1` listing exact mismatches or missing targets otherwise.
4. Given `node scripts/install.mjs --uninstall` is invoked, when Distribution removes managed artifacts, then Distribution deletes `<binDir>/rsm` (only if it carries the Riftspec Skills Manager launcher marker) and `<home>/skills/riftspec-skills-manager/`, leaving all other installed skills, `skills-lock.json`, `rsm-config.json`, `.audits/`, and `.backups/` untouched.
5. Given `RSM_HOME` or `--home <dir>` is supplied to `scripts/install.mjs` (optionally with `--bin-dir <dir>`), when Distribution runs install, check, dry-run, or uninstall, then Distribution confines 100% of reads and writes of target state to the specified directory and never touches the real `~/.agents` or `~/.local/bin`.
6. Given the bundled companion global skill `skills/riftspec-skills-manager/SKILL.md` is inspected, when a coding agent loads it, then it explicitly forbids running `npx skills add`, `curl|sh`, `wget|sh`, or directly writing into `~/.agents/skills/`, and prescribes the exact `rsm stage` -> blind `vet` (`--print-brief` / fresh read-only subagent / `--record`, or `rsm vet`) -> present Owner summary (source, digest, static risk signals, trigger collisions, diff, blind verdict) -> STOP and wait for explicit Owner approval -> `rsm apply <name> --commit <digest>` sequence.
7. Given `<binDir>` is not currently present in `$PATH` during a live install, when Distribution completes installation, then Distribution prints a single-line hint telling the operator to add `<binDir>` to `PATH`.
8. Given the bundled companion global skill `skills/riftspec-skills-manager/SKILL.md` is inspected, when a coding agent needs to inspect already-installed skills, then the companion skill documents `rsm audit <name>` and `rsm audit --all` (plus agent-initiated `--print-brief` and `--record <audit.md>` for single-skill blind review) for read-only blind model auditing without mutating active skills and without any `--static-only` flag.
9. Given the bundled companion global skill `skills/riftspec-skills-manager/SKILL.md` is inspected, when a coding agent consults routine lifecycle commands, then the companion skill documents `rsm approve <name> [--reason "<note>"] [--clear]` as a strictly owner-directed command for recording or clearing digest-bound approval on an audited tracked skill and explicitly forbids coding agents from auto-approving any skill without an explicit Owner request.

#### 5. Inside

1. Launcher manager (piece), which generates, installs (`chmod 0o755`), verifies, and safely uninstalls the marked `rsm` launcher shim.
2. Companion skill syncer (piece), which copies, hashes/verifies, and removes `skills/riftspec-skills-manager/` inside `<home>/skills/`.
3. Bundled companion skill (piece), the `skills/riftspec-skills-manager/SKILL.md` document enforcing agent behavior.

#### 6. Limits

1. `scripts/install.mjs` uses zero external npm dependencies and zero shell execution (Layer 1, vision-6.1).
2. `--dry-run` and `--check` mutate zero files on disk (Layer 1, vision-6.4).
3. `--uninstall` refuses to delete a `<binDir>/rsm` file that lacks the Riftspec Skills Manager launcher marker, preventing accidental removal of an unrelated user binary (Layer 1, vision-6.4).
4. Isolated `--home` / `RSM_HOME` runs never read or write outside the specified temporary home and bin directories (Layer 1, vision-6.5).
5. The installed launcher shim is executable (`0o755`) and handles arguments containing spaces cleanly (`"$@"`) (Layer 1, vision-6.6).
6. The companion global skill explicitly prohibits coding agents from running `rsm approve` without an explicit Owner request (Layer 1, vision-6.4).

#### 7. Construction

1. Generate the POSIX launcher shim at `<binDir>/rsm` with a `# Managed by riftspec-skills-manager` marker line and `exec node "<escapedRepoRoot>/bin/rsm.mjs" "$@"` using `chmod 0o755`. Reason: avoids brittle symlinks across package managers, meets detail.distribution-6.3 and detail.distribution-6.5, and requires zero npm global install.
2. When `--home <dir>` or `RSM_HOME` is provided without an explicit `--bin-dir`, default `<binDir>` to `path.join(resolvedHome, "bin")` so isolated temp tests never accidentally touch `~/.local/bin/rsm`; when neither `--home` nor `RSM_HOME` is set, default `<home>` to `~/.agents` and `<binDir>` to `~/.local/bin`. Reason: meets detail.distribution-6.4 safely by default.
3. Sync `skills/riftspec-skills-manager/` atomically via a temporary sibling directory inside `<home>/skills/` and verify file-by-file SHA-256 digests in `--check`. Reason: ensures the companion skill is never half-written and `--check` detects any drift accurately.

#### 8. Costs

None.

#### 9. Risks

1. Given the operator moves the `riftspec-skills-manager` repository folder after installation, when they run `rsm`, then the launcher shim's hardcoded repo path will fail until `node scripts/install.mjs` is re-run from the new path. Severity: Not rated. Answered by detail.distribution-4.3.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. The workstation runs a POSIX shell (`/bin/sh`) for the launcher shim on Linux or macOS. Basis: target workstation environment (`~/.local/bin/rsm` and `~/.agents/skills/`). If wrong: Windows native support would require generating a companion `rsm.cmd` shim.

#### 12. Decisions

1. Install a marked wrapper script shim in `~/.local/bin/rsm` pointing to `bin/rsm.mjs` rather than publishing to npm or copying the whole codebase into `~/.local/bin`. Reason: keeps updates instant after `git pull`, avoids npm global permission issues, and satisfies zero-dependency local-first operation (`vision-6.1`).
2. Keep `skills/riftspec-skills-manager/SKILL.md` focused strictly on agent workflow guardrails and exact `rsm` commands without duplicating internal scanner heuristics. Reason: keeps agent context lightweight while enforcing the mandatory quarantine, blind-vet, and Owner-approval boundary.
