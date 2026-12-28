# Riftspec Skills Manager

Version: 0.2.0
Status: Approved
Blueprint status: Approved

## Layer 1: Vision

Scope: the whole Riftspec Skills Manager, its human operator, its coding-agent actors, and the upstream sources, local harnesses, and workstation environment beyond its boundary.

### 1. Need

A person who relies on personal AI coding agents installs reusable skill packages from public repositories and local folders, yet common installation flows pull unreviewed remote code straight into active agent directories or execute opaque remote package runners without pinning commits. Malicious or drifting skill instructions can hide prompt overrides, credential-exfiltration directives, or unexpected scripts that an agent loads automatically on the following session. The operator wants a local-first manager that stages every incoming skill in quarantine, scans and blindly vets both staged and already-installed skills read-only with their own model runner, pins exact commits and file digests, and never updates or activates a skill without explicit human approval.

### 2. Actors and outsiders

1. **The operator (actor):** the workstation owner who adds, reviews, approves, audits, updates, verifies, rolls back, adopts, or removes personal AI agent skills.
2. **A coding agent (actor):** an AI coding assistant running in a harness on the workstation that loads installed skills and may orchestrate staged vetting and read-only installed-skill audits on the operator's behalf without bypassing human approval.
3. **Upstream skill sources (outsider):** remote Git repositories reachable over HTTPS or SSH and local Git repositories or plain directories containing skill packages.
4. **Local model runners (outsider):** headless-capable CLI coding harnesses present on the workstation or a local OpenAI-compatible HTTP model endpoint invoked to perform read-only blind vetting.
5. **The workstation environment (outsider):** the local filesystem, user home directory, executable search path, terminal TTY, and system Git binary that host installed skills and manager state.

### 3. Value

1. Given the operator has not configured a vetting runner yet, when they start the manager interactively or configure a runner, then the manager detects available local headless harnesses and optional local model endpoints and saves the chosen default runner.
2. Given the operator wants to install or update a skill from a Git repository or local path, when they stage the source, then the manager places the source in quarantine, discovers skill packages automatically, scans every file for internal static risk signals (`HIGH` and `WARN` findings with exact file and line citations), checks trigger overlap against installed skills, and summarizes differences against any existing installed copy.
3. Given a skill package is staged in quarantine, when the operator runs standalone vetting, then the manager invokes the configured runner in a fresh read-only session treating quarantined files strictly as untrusted data and saves a commit-bound audit report with a structured verdict.
4. Given a coding agent orchestrates a skill install or update on the operator's behalf, when the agent requests a review brief and submits its fresh blind reviewer's report, then the manager prints the untrusted-data review brief without nested runner spawns and saves the commit-bound audit report.
5. Given a staged skill has a verified digest and a matching audit report, when the operator explicitly applies that exact digest, then the manager enforces the audit verdict gate, backs up any prior installed copy, installs only the audited package files without version-control metadata, pins the source digest and per-file hashes in the lock record, and removes the quarantine copy.
6. Given the operator has tracked skills installed, when they check for upstream updates, verify installed integrity, roll back to a backup, or remove a skill, then the manager reports available updates or file drift, restores or removes copies cleanly, and keeps the lock record accurate.
7. Given the operator already has unmanaged skills installed locally, when they adopt those skills, then the manager records their provenance and per-file integrity digests in the lock record without overwriting their installed files.
8. Given the operator works in an interactive terminal or a coding agent runs automated commands, when either invokes the manager, then an interactive terminal presents the guided menu while non-interactive invocations run headless commands with machine-readable output and never hang on prompts.
9. Given the operator sets up the manager on their workstation, when they run the local installer, then both the executable launcher and the companion global skill are installed so coding agents follow the staged vetting and approval workflow.
10. Given the operator already has tracked or unmanaged skills installed locally, when they audit one or more installed skills, then the manager inspects their installed files strictly read-only without execution or quarantine copying, gathers internal static risk-signal context and trigger collisions for blind model review, supports standalone blind model review or agent-initiated brief recording, and updates audit metadata only on already-tracked skills while leaving active skill files and unmanaged skills untouched.

### 4. Focus

Riftspec Skills Manager covers vetting, auditing already-installed skills, commit-pinning, installing, updating, verifying, adopting, rolling back, and removing personal global AI agent skills on one workstation, together with its interactive menu, headless CLI, local installer, and companion global agent skill. It does not cover project-scoped repository skill installations in v1, hosted cloud vulnerability scanners, automatic background updates, package registries or remote skill marketplaces, or executing untrusted remote installers.

### 5. Success measures

1. First-run detection discovers every installed supported harness on the workstation and saves a usable runner configuration in one guided step (vision-3.1).
2. Zero quarantined files appear inside the active global skills directory before explicit apply completes, and every static risk signal reports an exact file path and line number (vision-3.2).
3. Every standalone or agent-initiated vetting run produces a commit-bound audit report carrying an explicit structured verdict (`PASS`, `WARN`, or `BLOCK`) before apply is allowed (vision-3.3, vision-3.4).
4. Applying a staged skill fails unless the exact staged digest matches and a matching audit report exists, and fails on a `BLOCK` verdict unless an explicit override with a non-empty reason is supplied and persisted (vision-3.5).
5. Integrity verification detects any modified, added, or missing file inside every tracked skill against its pinned digests, and rollback restores a prior backup cleanly (vision-3.6).
6. Existing unmanaged personal skills can be adopted into the lock record with zero file loss (vision-3.7).
7. Every non-interactive invocation terminates cleanly without hanging on standard input and emits valid structured output where requested (vision-3.8).
8. The local installer installs, verifies, dry-runs, and uninstalls both the launcher and the companion global skill cleanly, including inside isolated test home directories (vision-3.9).
9. Auditing one or all installed skills inspects both tracked and unmanaged skills strictly read-only with zero file mutations and zero quarantine writes, runs standalone or agent-initiated blind model audits informed by internal static risk-signal context, persists reports bound to each skill's current verified digest, and updates lock audit metadata only for already-tracked skills (vision-3.10).

### 6. Qualities and constraints

1. **Zero-dependency local runtime:** MIT-licensed, zero external npm runtime dependencies, built on Node.js 20+ ES modules and system Git invoked strictly without a shell, set by the Owner.
2. **Quarantine isolation:** staged upstream files stay hidden from agent skill loaders, are never placed on any harness skill-discovery path or loaded as active skills, and zero bundled scripts, version-control hooks, submodules, or package installers are ever executed during staging, static scanning, vetting, or auditing already-installed skills; version-control metadata never enters the active skills directory, set by the Owner.
3. **Defense-in-depth vetting:** every incoming or audited installed skill passes internal deterministic static analysis (flagging `HIGH` risk signals for prompt overrides, hidden directives, bidirectional or zero-width spoofing, credential paths, piped shell downloads, base64 execution, npm lifecycle install hooks, and escaping symlinks; and `WARN` signals for scripts, outbound network primitives, and dynamic execution) strictly as pre-flight risk-signal context fed into blind model review, where the blind model—treating skill content strictly as inert untrusted data in a non-executing or tool-disabled evaluation session, preferring toolless text-only evaluation or hard tool-disabled runners and surfacing each runner's execution-isolation level to the operator—inspects every `HIGH` signal in context and holds sole verdict authority (`PASS`, `WARN`, or `BLOCK`) without raw static heuristics overruling the model or exposing a standalone user-facing static-only scan mode, set by the Owner.
4. **Explicit approval and pinning:** no silent auto-updates and no unvetted activation; every installed copy is bound to an exact upstream commit or local tree digest plus per-file cryptographic digests, with backups before replacement, set by the Owner.
5. **Global personal scope for v1:** all active skills and manager state live under the user's global agents directory (overridable for isolated testing), set by the Owner.
6. **Non-interactive safety:** automated and agent-driven runs never block waiting for interactive terminal input and support machine-readable output, set by the Owner.
7. **Dual vetting ergonomy:** standalone terminal operators can vet using an auto-detected local runner while coding agents with subagents can vet via a printed review brief without spawning nested CLI sessions, set by the Owner.

### 7. Vocabulary

1. **Skill package:** a directory containing a skill definition document (`SKILL.md`) with frontmatter metadata (`name` and `description`) plus any supporting references, assets, or scripts.
2. **Quarantine area:** an isolated staging directory outside the active skills folder where incoming skill packages are inspected before activation.
3. **Static scan:** internal deterministic local inspection of every quarantined or audited installed file producing structured risk-signal context (`HIGH` risk signals and `WARN` capability signals) with exact file and line citations fed into blind vetting, never exposed as a standalone scan mode and never overruling the blind model verdict.
4. **Trigger collision:** an overlap in skill name or frontmatter description triggers between a staged skill and an already-installed skill.
5. **Blind vetting:** model-powered review executed in a fresh read-only session that receives only the quarantined or audited installed files and static risk-signal context as untrusted data, inspects every `HIGH` signal in surrounding context, and serves as the sole verdict authority (`PASS`, `WARN`, or `BLOCK`).
6. **Audit report:** a persisted record tied to one skill name and exact source digest holding the static risk-signal context summary, blind review findings, model verdict, and any explicit override reason.
7. **Lock record:** the canonical local manifest pinning each tracked skill's upstream source, subpath, exact commit or tree digest, audit verdict reference, and per-file SHA-256 digests.
8. **Backup snapshot:** a timestamped copy of a previously installed skill preserved before replacement or rollback.
9. **Companion global skill:** a bundled skill installed for coding agents that prohibits bypassing the manager and enforces the staged vetting and owner-approval workflow.

### 8. Costs

1. Given the manager runs locally with zero hosted vendor scanners, when the operator vets or updates skills, then it costs 0 USD per month in hosted scanner fees. Paid by the operator.
2. Given the operator runs blind vetting through a local or cloud model runner, when a skill package is vetted, then it costs Not supplied: token or local compute cost per vetting run. Paid by the operator.
3. Given the operator maintains the manager over time, when updates or new runner adapters are added, then it costs Not supplied: maintenance hours per month. Paid by the operator.

### 9. Risks

1. Given an upstream skill embeds prompt-injection text or malicious scripts inside documentation, comments, or repository hooks, when the manager fetches or vets the package, then a runner or repository tool could be manipulated into executing code or returning a false pass verdict. Severity: Not rated. Answered by vision-6.2 and vision-6.3.
2. Given an upstream repository force-pushes or mutates a branch after staging, when the operator applies the skill, then unvetted code could be activated if the apply step does not pin the exact staged digest. Severity: Not rated. Answered by vision-6.4.
3. Given a coding agent attempts to install a skill directly using an external package runner or raw shell download, when it bypasses the manager, then unvetted instructions enter the active skills directory. Severity: Not rated. Answered by vision-12.4.
4. Given a skill update breaks an existing workflow or introduces drift, when the operator notices the regression, then work is disrupted unless prior copies are backed up and integrity can be checked. Severity: Not rated. Answered by vision-6.4.

### 10. Open Concerns

None.

### 11. Assumptions

1. The operator manages tens to low hundreds of personal skills on a single workstation rather than an enterprise multi-tenant registry. Basis: global personal skills scope for v1. If wrong: lockfile concurrency, storage indexing, and multi-user permissions would need redesign.
2. System Git and Node.js 20+ are available on the workstation where the manager is installed. Basis: Owner runtime constraint for zero-dependency ESM plus system Git. If wrong: the manager would require a bundled runtime or Git library, contradicting vision-6.1.
3. At least one supported headless coding harness or local OpenAI-compatible HTTP endpoint is available when standalone blind vetting is used, or the operator uses agent-initiated vetting. Basis: local-first model-powered vetting without hosted vendor scanners. If wrong: standalone vetting would require a built-in fallback or manual audit workflow.

### 12. Decisions

1. Keep v1 scoped strictly to the global personal skills directory rather than project-local skill directories. Reason: focuses v1 on one canonical lock record, quarantine area, and backup store without multiplying per-repo state.
2. Accept any Git HTTPS/SSH URL as well as local Git repositories and local directories, with automatic package discovery. Reason: removes reliance on a single registry or memorized subpaths while supporting local authoring and private repositories.
3. Require zero external npm runtime dependencies on MIT-licensed Node.js 20+ ESM and shell-free system Git calls. Reason: keeps the security tool itself auditable, supply-chain clean, and free of third-party install scripts.
4. Bundle a companion global skill alongside the executable launcher and migrate existing unmanaged skills via adoption. Reason: closes the behavioral bypass path where coding agents might run external installers directly and brings existing skills cleanly under digest tracking.
5. Provide both a guided interactive terminal menu and headless scriptable subcommands with dual standalone/agent-initiated vetting. Reason: serves human operators interactively without sacrificing automation, CI verification, or subagent-native review workflows.
6. Support read-only auditing of already-installed tracked and unmanaged skills in standalone blind-model and agent-initiated brief modes without auto-adoption, removing any user-facing static-only scan mode. Reason: lets the operator verify existing skills on disk with the same non-executing blind model verdict authority used for incoming skills while preserving explicit human control over tracking and mutations.
7. Treat deterministic static analysis strictly as internal risk-signal context (`HIGH` and `WARN` with `file:line`) fed into the blind model vetter, making the blind model the sole verdict authority (`PASS`, `WARN`, `BLOCK`) with zero static `BLOCK` floor. Reason: raw regex rules cannot distinguish malicious directives from legitimate documentation, security guardrails, or exclusion lists, so requiring the blind model to inspect every `HIGH` signal in context eliminates false-positive hard blocks while keeping human-gated `BLOCK` enforcement whenever the model returns `BLOCK`.
