# Riftspec Skills Manager

Status: Approved

## Layer 2: Structure

Scope: the whole Riftspec Skills Manager, divided into five parts, with the seams between them and with the outside.

### 1. Parts

1. Intake (part): fetches upstream sources into quarantine, discovers skill packages, inspects installed skills read-only for audits, runs internal static risk-signal scanning for Vetter context, checks trigger collisions, and summarizes diffs against installed copies.
2. Vetter (part): detects and configures local model runners, performs fresh read-only blind vetting or prints agent review briefs for staged and installed skills as the sole verdict authority, and persists digest-bound audit reports.
3. Lockstore (part): owns the lock record (including recording audit metadata for already-tracked skills), active skill installation gate, atomic backups, integrity drift verification, rollback, removal, and adoption of unmanaged skills.
4. Interface (part): provides the guided interactive terminal menu and headless scriptable CLI subcommands, routing requests across parts with non-interactive safety and machine-readable output.
5. Distribution (part): installs, verifies, and removes the local executable launcher and the bundled companion global skill that enforces the staged vetting workflow for coding agents.

### 2. Standing

1. Intake: rsb-detail-intake.md
2. Vetter: rsb-detail-vetter.md
3. Lockstore: rsb-detail-lockstore.md
4. Interface: rsb-detail-interface.md
5. Distribution: rsb-detail-distribution.md

### 3. Seams between parts

1. Interface to Intake: a staging, update-check, or read-only installed-skill inspection request crosses to Intake, and a staging or installed-skill inspection summary (discovered packages, exact digest, internal static risk signals, trigger collisions, and diff summary where staged) crosses back. Interface initiates when the operator or agent stages, adds, checks updates, or audits installed skills.
2. Interface to Vetter: a runner-configuration, standalone-vetting, installed-skill audit, brief-generation, or audit-recording request crosses to Vetter, and detected runners, saved configuration, review briefs, or persisted audit verdicts cross back. Interface initiates during first-run setup, configuration, vetting, or installed-skill auditing.
3. Interface to Lockstore: an apply, list, verify, adopt, audit-metadata update, rollback, or remove request crosses to Lockstore, and gate outcomes, lock entries, drift findings, updated audit metadata, backup listings, or mutation results cross back. Interface initiates when the operator or agent inspects, audits, or mutates installed skills.
4. Intake to Lockstore: a read-only request for currently installed skill metadata and file trees crosses from Intake to Lockstore so Intake can detect trigger collisions, compute diffs against installed copies, inspect installed skills read-only for audits, and check tracked upstream revisions. Intake initiates during staging, installed-skill auditing, and update checks.
5. Vetter to Intake: a read-only request for quarantined or installed package files, exact canonical digest, and internal static risk-signal results crosses from Vetter to Intake so Vetter can build the untrusted-data review payload without mutating active skills or quarantine. Vetter initiates during standalone vetting, installed-skill auditing, brief printing, or audit recording.
6. Lockstore to Intake: a read and cleanup request for a staged quarantine package and its exact digest crosses from Lockstore to Intake so Lockstore can verify the staged digest, copy audited files into the active directory, and delete the quarantine copy after apply. Lockstore initiates during apply.
7. Lockstore to Vetter: a read and annotation request for the commit-bound audit report matching a skill name and digest crosses from Lockstore to Vetter so Lockstore can enforce the audit verdict gate and append any explicit override reason. Lockstore initiates during apply.

### 4. Seams with the outside

1. The operator to Interface: interactive menu selections, configuration choices, CLI subcommands, flags, and approval commands cross in, and formatted summaries, menus, or structured output cross back. The operator initiates each terminal session.
2. A coding agent to Interface: headless CLI commands and flags cross in, and structured machine-readable results or review briefs cross back without interactive prompts. A coding agent initiates when orchestrating skill management.
3. Intake to upstream skill sources: read-only fetch, revision lookup, or local directory reads cross to upstream Git repositories or local paths, and package files plus exact commit revisions cross back. Intake initiates during staging and update checks.
4. Vetter to local model runners: executable probes and non-executing, read-only blind-vetting prompts carrying quarantined or installed skill files inlined as inert untrusted text (with zero tool schemas on local HTTP endpoints and explicit tool-disabling isolation on CLI harnesses) cross out, and runner availability with execution-isolation levels or structured review verdicts cross back. Vetter initiates during runner detection, standalone vetting, and installed-skill auditing.
5. Intake, Vetter, Lockstore, and Distribution to the workstation environment: filesystem reads and atomic writes under the resolved home directory, terminal TTY inspection, executable path probes, and shell-free system Git invocations cross to the workstation environment, and process exit codes, file contents, and metadata cross back. Each part initiates for its own state or environment checks.
6. Distribution to a coding agent: the installed companion global skill document crosses to coding agents via the global skills directory so agents obey the staged vetting and owner-approval workflow. Distribution initiates when the operator runs the installer.

### 5. Shared things

1. The resolved home directory layout (active skills directory, lock record, runner configuration, quarantine directory, audits directory, and backups directory), established by the workstation environment home resolution rule and relied on identically by Intake, Vetter, Lockstore, Interface, and Distribution.
2. The canonical skill digest format (40-character SHA-1 or 64-character SHA-256 hexadecimal Git commit SHA for Git sources, or deterministic SHA-256 tree digest for non-Git local directories), established by Intake and relied on identically by Vetter and Lockstore to bind staged trees, installed-skill audit snapshots, audit reports, and lock entries.
3. The structured audit verdict vocabulary (`PASS`, `WARN`, `BLOCK`) and audit report filename convention tying skill name and digest, established by Vetter and relied on by Lockstore and Interface.
4. The internal static risk-signal severity vocabulary (`HIGH`, `WARN`) with exact `file:line` location format, established by Intake strictly as pre-flight context for Vetter (never a standalone verdict or hard `BLOCK` floor) and surfaced in summaries by Vetter and Interface.
5. The shell-free process execution and zero-execution-of-untrusted-code discipline (invoking external binaries without shell interpolation and never executing quarantined scripts, repository hooks, filters, submodules, or package installers), relied on identically by Intake, Vetter, and Distribution.

### 6. Scenario paths

1. Realizes vision-3.1. Given the operator has not configured a vetting runner yet, when they start the manager interactively or configure a runner, then Interface detects missing configuration and calls Vetter to probe local model runners, presents the choices, and has Vetter persist the chosen default runner.
2. Realizes vision-3.2. Given the operator wants to install or update a skill from a Git repository or local path, when they stage the source, then Interface invokes Intake, which fetches the upstream source into quarantine, discovers skill packages, reads installed skills from Lockstore for trigger-collision and diff checks, runs the internal static risk-signal scan, and returns the staged report.
3. Realizes vision-3.3. Given a skill package is staged in quarantine, when the operator runs standalone vetting, then Interface invokes Vetter, which reads the quarantined files and internal static risk signals from Intake, invokes the configured local model runner in a fresh read-only session as the verdict authority, and persists the commit-bound audit report.
4. Realizes vision-3.4. Given a coding agent orchestrates a skill install or update on the operator's behalf, when the agent requests a review brief and submits its fresh blind reviewer's report, then Interface invokes Vetter to print the brief from Intake's quarantined files without spawning a runner, and later invokes Vetter to validate and persist the submitted commit-bound audit report.
5. Realizes vision-3.5. Given a staged skill has a verified digest and a matching audit report, when the operator explicitly applies that exact digest, then Interface invokes Lockstore, which checks the staged digest with Intake and the audit verdict with Vetter, backs up any prior installed copy, copies only the audited files without version-control metadata, updates the lock record with per-file hashes, and instructs Intake to clear quarantine.
6. Realizes vision-3.6. Given the operator has tracked skills installed, when they check for upstream updates, verify installed integrity, roll back to a backup, or remove a skill, then Interface calls Intake and Lockstore for update checks or calls Lockstore directly to hash installed files against the lock record, restore a timestamped backup, or remove a skill and its lock entry.
7. Realizes vision-3.7. Given the operator already has unmanaged skills installed locally, when they adopt those skills, then Interface calls Lockstore to inspect the existing installed skill directories, compute per-file digests, and record provenance entries in the lock record without overwriting active files.
8. Realizes vision-3.8. Given the operator works in an interactive terminal or a coding agent runs automated commands, when either invokes the manager, then Interface inspects terminal interactivity, renders the guided menu for bare TTY runs, and dispatches headless subcommands with structured output and non-TTY fail-safe errors for automated runs.
9. Realizes vision-3.9. Given the operator sets up the manager on their workstation, when they run the local installer, then Distribution installs the executable launcher pointing at Interface and installs the companion global skill into the active skills directory.
10. Realizes vision-3.10. Given the operator already has tracked or unmanaged skills installed locally, when they audit one or more installed skills, then Interface invokes Intake and Vetter to inspect each targeted installed skill strictly read-only without copying into quarantine, run internal static risk-signal scanning and trigger-collision checks against other installed skills, resolve its canonical digest, execute standalone non-executing blind model review or agent-initiated brief printing and report recording, and calls Lockstore to update audit metadata only on already-tracked skills whose on-disk state matches their lock record while leaving active skill files and unmanaged skills untouched.

### 7. Costs

None.

### 8. Risks

1. Given Intake, Vetter, and Lockstore share the home directory layout and digest naming convention, when any part computes a different digest or path for the same staged skill, then apply could reject a valid audit or mismatch a quarantined package. Severity: Not rated. Answered by structure-5.1 and structure-5.2.
2. Given Interface exposes both interactive guided flows and headless commands, when a headless invocation accidentally triggers an interactive prompt, then coding agents or scripts hang indefinitely. Severity: Not rated. Answered by structure-11.4.
3. Given Vetter reads quarantined files produced by Intake, when Vetter runs a local model runner with active tools, write access, or network permissions, then untrusted skill text could manipulate the runner into executing commands or modifying workstation files. Severity: Not rated. Answered by vision-6.2, vision-6.3, and structure-11.2.

### 9. Open Concerns

None.

### 10. Assumptions

1. Operations on one workstation run serially by one operator or agent at a time, so lockfile and quarantine paths do not face high-concurrency multi-host contention. Basis: single-workstation personal manager scope from vision-11.1. If wrong: Lockstore and Intake would need advisory file locking across concurrent processes.
2. Every installed skill directory under the global skills folder contains a root `SKILL.md` file with YAML frontmatter. Basis: standard skill package definition from vision-7.1. If wrong: Intake trigger-collision checks and Lockstore adoption would need fallback metadata rules.

### 11. Decisions

1. Separate Intake from Lockstore so untrusted upstream code never enters the same part that writes active skills. Reason: keeps quarantine isolation enforceable at a clear part boundary so active skills are mutated only through Lockstore's verified apply gate.
2. Keep Vetter as a dedicated part separate from Intake and Interface. Reason: isolates toolless and tool-disabled evaluation, runner execution-isolation classification, cryptographic untrusted-data prompt framing, and audit-verdict parsing from both static scanning and CLI orchestration, enabling both standalone runners and agent-initiated brief workflows through one seam.
3. Isolate Distribution from Interface. Reason: installation, verification, dry-run, and uninstallation of the workstation launcher and companion global skill run as maintainer setup operations independent of daily skill management commands.
4. Route every actor interaction through Interface with explicit TTY detection. Reason: guarantees consistent argument parsing, machine-readable output, and non-TTY fail-safe behavior across all commands while keeping business logic in Intake, Vetter, and Lockstore.

## View: Lifecycle

Scope: how Riftspec Skills Manager is produced, installed, operated, updated, and retired on a workstation.

1. Given a new release of Riftspec Skills Manager is ready in its repository, when the operator installs or updates it via Distribution, then the executable launcher and companion global skill are placed or refreshed idempotently without modifying existing tracked skills or lock entries.
2. Given the operator already has unmanaged personal skills or a legacy prototype script on the workstation, when they migrate to Riftspec Skills Manager, then Lockstore adopts each existing skill into the lock record with per-file digests so the legacy script can be retired safely.
3. Given the operator adds or updates skills over time, when upstream changes arrive, then Intake stages and scans them in quarantine, Vetter produces commit-bound audits, and Lockstore applies only explicitly approved digests while retaining timestamped backups for rollback.
4. Given an installed skill drifts locally or misbehaves after an update, when the operator verifies integrity or rolls back, then Lockstore detects exact file mismatches or restores the chosen backup snapshot and recalculates pinned digests.
5. Given the operator uninstalls Riftspec Skills Manager, when Distribution runs uninstall, then the executable launcher and companion global skill are removed while preserving the operator's other installed skills, lock record, audit history, and backups unless the operator removes them separately.
6. Given skills are already installed on the workstation (tracked or unmanaged), when the operator runs an on-demand audit, then Intake and Vetter inspect them strictly read-only without execution or quarantine staging, feed internal static risk-signal context into blind model review to produce model-authored verdicts and findings, and Lockstore updates audit metadata only on already-tracked verified skills without altering active files or auto-adopting unmanaged skills.
