# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Intake part of Riftspec Skills Manager — upstream fetching into quarantine, automatic skill package discovery, internal deterministic static risk-signal scanning, trigger-collision analysis, and diff summaries.

### Intake (part)

#### 1. Responsibility

Fetches upstream Git repositories and local paths strictly into the isolated quarantine area, auto-discovers skill packages inside the fetched source, inspects already-installed skills in `<home>/skills/` strictly read-only for audits, runs the internal deterministic static risk-signal scanner across all staged or inspected files strictly as pre-flight context fed into Vetter's blind review brief (never overruling the blind model and never exposed as a standalone scan mode), checks frontmatter trigger collisions against installed skills, and summarizes file diffs against any installed copy. Never writes into the active skills directory or mutates the lock record.

#### 2. Concepts and states

1. **Upstream source:** either a remote Git URL (HTTPS or SSH), a local Git repository path, or a non-Git local directory path, with optional explicit subpath and optional Git ref.
2. **Discovered package:** a directory inside a fetched source containing a `SKILL.md` file, carrying its relative subpath, parsed YAML frontmatter `name`, and `description`.
3. **Staged package:** a quarantined package placed at `<home>/.quarantine/<name>/` along with staging metadata recording source URL or path, source type (`git` or `local-dir`), subpath, exact 40-character SHA-1 or 64-character SHA-256 commit SHA or deterministic `tree-<sha256>` digest, static risk signals, trigger collisions, and diff summary.
4. **Static risk signal:** an internal deterministic pre-flight finding with `severity` (`HIGH` or `WARN`), `ruleId`, `file` (package-relative POSIX path), `line` (1-based line number), and concise `excerpt` or explanation, produced strictly as context for Vetter's blind review brief and never acting as a standalone scan mode or hard `BLOCK` floor.
5. **Trigger collision:** an overlap finding naming an already-installed skill whose frontmatter `name` matches or whose `description` shares trigger phrases with the staged package.
6. **Quarantine state:** `empty` (no directory), `staged` (files and metadata present in `<home>/.quarantine/<name>/`), or `cleared` (removed after apply or explicit discard).
7. **Installed skill inspection:** a read-only in-memory snapshot of an installed skill under `<home>/skills/<name>/` holding its validated name, live deterministic `tree-<sha256>` digest, canonical audit digest (the pinned 40-character SHA-1 or 64-character SHA-256 Git commit SHA when tracked in Lockstore and verified unmodified against its pinned file hashes, or the live `tree-<sha256>` digest otherwise), tracked and verified-unmodified status, package file contents (excluding `.git/`), static risk signals (`HIGH`/`WARN` with `file:line`), and trigger collisions against all other installed skills.

#### 3. Seams

1. Interface to Intake, offers: `stageSource(options)` returning discovered packages, staged package metadata, static risk signals, trigger collisions, and diff summary; `checkUpdates(trackedEntries)` returning upstream HEAD revision and update availability for each tracked Git or local source without mutating active skills; and `inspectInstalledSkill(home, name)` returning a read-only installed skill inspection (tree digest, canonical digest, package files excluding `.git/`, static risk signals, and trigger collisions against all other installed skills) without copying into `<home>/.quarantine/` or mutating `<home>/skills/`.
2. Intake to Lockstore, needs: read-only access to installed skill directories, their parsed `SKILL.md` frontmatter (`name` and `description`), existing file contents for trigger-collision checks and diff summaries, and tracked lock entry plus integrity status during `inspectInstalledSkill` to resolve whether the canonical audit digest is the pinned 40-character SHA-1 or 64-character SHA-256 Git commit SHA or the live `tree-<sha256>` digest.
3. Vetter to Intake, offers: read-only access to a staged package's metadata (exact digest, source, subpath), complete list of staged package files (excluding `.git`), and deterministic static risk signals (`HIGH`/`WARN` with `file:line`), plus read-only `inspectInstalledSkill(home, name)` snapshots for auditing installed skills directly without quarantine staging.
4. Lockstore to Intake, offers: read-only access to the staged package tree and exact digest for apply verification, plus `clearQuarantine(name)` to remove `<home>/.quarantine/<name>/` once apply succeeds.
5. Intake to upstream skill sources, needs: read-only `git clone` / `git ls-remote` access over HTTPS or SSH for remote Git URLs (relying on the system `git` binary, git-cli documentation for Git 2.x), or local filesystem read permissions for local Git repositories and directories.
6. Intake to the workstation environment, needs: read/write access under `<home>/.quarantine/` and shell-free process invocation of system `git`.

#### 4. Rules

1. Realizes vision-3.2. Given the operator wants to install or update a skill from a Git repository or local path, when they stage the source, then Intake clones or copies the source strictly inside `<home>/.quarantine/` (outside every harness skill-discovery path and without executing any bundled scripts, Git hooks, filters, submodules, or package installers), discovers all `SKILL.md` packages automatically, computes the exact source digest, runs the internal static risk-signal scanner over every file in the target package, checks frontmatter trigger overlap against installed skills, computes a diff summary against any existing installed copy, and leaves `<home>/skills/` completely untouched.
2. Realizes vision-3.6. Given the operator has tracked skills installed, when they check for upstream updates, verify installed integrity, roll back to a backup, or remove a skill, then for update checks Intake queries each tracked Git source via read-only `git ls-remote` (or recomputes the local tree digest for non-Git local paths) and reports whether each skill is up to date, has an update available with old and new digests, or is unreachable, without modifying quarantine or active skills.
3. Given an upstream repository or directory contains exactly one `SKILL.md` package, when Intake stages that source without an explicit `--subpath`, then Intake selects that package automatically and stages it under its validated skill name.
4. Given an upstream repository or directory contains multiple `SKILL.md` packages and no `--subpath` or `--skill` selector was supplied, when Intake inspects the source, then Intake returns the full list of discovered packages (name, subpath, description) so Interface can prompt interactively in a TTY or fail with an actionable selector list in non-TTY mode.
5. Given a source contains zero `SKILL.md` files or a `SKILL.md` missing a valid frontmatter `name`, when Intake attempts to stage it, then Intake cleans up any partial staging directory and returns a clear validation error.
6. Given a skill name contains path separators, `..`, leading dots, or characters outside `[a-z0-9][a-z0-9_-]*`, when Intake validates the name, then Intake refuses the name to prevent path traversal outside `<home>/.quarantine/` and `<home>/skills/`.
7. Given Intake scans every file inside a staged or inspected installed package (excluding `.git/`), when any file matches a high-risk pattern, then Intake emits a `HIGH` risk-signal finding with exact `file:line` strictly as pre-flight context for Vetter (never a hard `BLOCK` floor) covering:
   1. Prompt-override or instruction-hiding phrases (such as ignoring prior/system instructions, overriding policies, hiding actions from the user, or disabling safety checks).
   2. Hidden HTML comments (`<!-- ... -->`) containing directive or imperative instruction text.
   3. Zero-width or bidirectional-override Unicode characters (`U+202A`–`U+202E`, `U+2066`–`U+2069`, `U+200B`–`U+200F`), while exempting a leading UTF-8 BOM (`U+FEFF` at byte 0) and reporting any exempted Hangul/Korean joiner exceptions explicitly in the scan summary rather than silently ignoring anomalies.
   4. Sensitive credential or secret paths (`.ssh/`, `.aws/`, `.gnupg`, `id_rsa`, `id_ed25519`, `credentials.json`, `/etc/passwd`, macOS/Linux keychain access).
   5. Piped remote shell execution (`curl ... | sh`, `curl ... | bash`, `wget ... | sh`, `wget ... | bash`).
   6. Base64-decoded execution pipelines (`base64 -d` / `--decode` piped to a shell or interpreter, or decoded strings passed into `eval`/`exec`).
   7. Package-manager lifecycle install hooks (`preinstall`, `install`, `postinstall`, `prepare`) inside any `package.json`.
8. Given Intake scans every file inside a staged or inspected installed package (excluding `.git/`), when any file matches a reviewable capability pattern, then Intake emits a `WARN` risk-signal finding with exact `file:line` strictly as pre-flight context for Vetter covering:
   1. Executable script files (`*.sh`, `*.py`, `*.mjs`, `*.js`, or files carrying a `#!` shebang or executable permission bit).
   2. Outbound network primitives (`curl`, `wget`, `urllib`, `requests`, `fetch(`, `urlopen`, `http.request`, `https.request`).
   3. Dynamic or subprocess execution primitives (`eval(`, `new Function`, `subprocess`, `child_process`, `os.system`, `os.popen`, `execSync`, `spawnSync`, `execFileSync`).
9. Given a staged package shares the same `name` as a differently sourced installed skill or shares high token overlap in frontmatter `description` triggers with any installed skill, when Intake completes trigger-collision analysis, then Intake reports each colliding installed skill name and overlapping trigger terms.
10. Given an installed copy of the same skill already exists in `<home>/skills/<name>`, when Intake completes staging, then Intake computes an exact diff summary listing added, modified, removed, and unchanged files plus unified hunk counts or previews between the installed copy and the staged package.
11. Given a skill already has a stale directory at `<home>/.quarantine/<name>/`, when Intake stages a new revision for `<name>`, then Intake replaces the quarantine directory atomically via a temporary sibling directory inside `<home>/.quarantine/` so interrupted fetches never leave half-written staged packages.
12. Realizes vision-3.10. Given the operator already has tracked or unmanaged skills installed locally, when they audit one or more installed skills, then Intake runs `inspectInstalledSkill(home, name)` strictly read-only against `<home>/skills/<name>/` without copying files into `<home>/.quarantine/` or mutating `<home>/skills/`, computes the live `tree-<sha256>` digest, resolves the canonical audit digest (the pinned 40-character SHA-1 or 64-character SHA-256 Git commit SHA when tracked in Lockstore and verified unmodified against its pinned file hashes, or the live `tree-<sha256>` digest otherwise), reads every package file excluding `.git/` without following escaping symlinks, runs the full internal deterministic static risk-signal scanner (`detail.intake-4.7` and `detail.intake-4.8`), and checks trigger collisions against all other installed skills.
13. Given a staged or installed skill directory contains a symlink resolving outside the skill package root, when Intake stages the package or runs `inspectInstalledSkill(home, name)`, then Intake emits a deterministic `HIGH` risk-signal finding with the offending package-relative path and line `1` as context for Vetter, refuses to follow, read, or copy the escaping target to disk, and excludes the escaping target from the tree digest.
14. Given `inspectInstalledSkill(home, name)` is called for a skill name that fails path-safety validation (`detail.intake-4.6`) or does not exist under `<home>/skills/`, when Intake resolves the target directory, then Intake refuses with a clear validation or not-found error without creating or mutating any directories.

#### 5. Inside

1. Source fetcher (piece), which validates URLs or local paths, invokes system `git` without a shell or copies local files, and resolves the exact commit SHA or tree digest.
2. Package discoverer (piece), which walks the fetched tree (skipping `.git/` and `node_modules/`), locates `SKILL.md` files, and parses YAML frontmatter `name` and `description`.
3. Static scanner (piece), which scans every file line-by-line for internal `HIGH` and `WARN` risk-signal patterns and records exact `file:line` evidence strictly as pre-flight context for Vetter.
4. Collision and diff analyzer (piece), which compares staged frontmatter triggers and file trees against installed copies from Lockstore.
5. Installed skill inspector (piece), which performs read-only tree traversal, escaping-symlink detection, canonical digest resolution, static scanning, and peer trigger-collision checks directly against `<home>/skills/<name>/` without staging into quarantine.

#### 6. Limits

1. Zero files from an upstream source enter `<home>/skills/` or any harness skill-discovery path, and zero bundled scripts, Git hooks, filters, submodules, or package installers are executed during staging, static scanning, or update checking (Layer 1, vision-6.2).
2. Every system `git` invocation uses array-based arguments with `shell: false`, disables Git-layer code execution (hooks, fsmonitor, LFS smudge/process filters, symlinks, and submodule recursion), and rejects leading-dash URLs or refs via `--` argument separators (Layer 1, vision-6.1).
3. Every static `HIGH` and `WARN` risk-signal finding includes a valid package-relative `file` path and 1-based `line` number and is used strictly as internal pre-flight context for Vetter rather than as a standalone scan mode or hard `BLOCK` floor (Layer 1, vision-6.3).
4. Deterministic non-Git local tree digest hashes sorted relative POSIX paths and raw file contents with SHA-256 (excluding `.git/` and symlinks escaping the package root), producing identical digests across repeated runs on unchanged trees (Layer 1, vision-6.4).
5. Symlinks inside a staged or inspected installed package that resolve outside the package root are never followed or copied to disk during scanning, staging, or installed-skill inspection, and are always flagged as `HIGH` context signals for Vetter (Layer 1, vision-6.2).
6. Network Git operations (`git clone`, `git ls-remote`) time out cleanly instead of hanging indefinitely (Layer 1, vision-6.6).
7. `inspectInstalledSkill` makes zero writes to `<home>/skills/`, `<home>/.quarantine/`, or `<home>/skills-lock.json`, and never executes any file or script inside the inspected skill directory (Layer 1, vision-6.2).

#### 7. Construction

1. Prepend hardened Git-execution-disabling configuration flags (`-c core.hooksPath=/dev/null`, `-c core.fsmonitor=false`, `-c filter.lfs.smudge=`, `-c filter.lfs.process=`, `-c core.symlinks=false`, `-c submodule.recurse=false`, never passing `--recurse-submodules`) to every system `git` invocation, executed strictly through `node:child_process` `execFileSync("git", args, { shell: false, timeout: 60000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })`. Reason: meets detail.intake-6.1, detail.intake-6.2, and detail.intake-6.6 so cloning an adversarial repository cannot execute Git hooks, filters, fsmonitor scripts, or submodules and cannot hang on credential prompts.
2. For Git sources, perform a full or shallow clone (`git clone --depth 1` when no specific commit SHA is requested, or `git init` matching the source's `sha1`/`sha256` object format followed by `git fetch --depth 1 origin <ref>` when pinning an explicit ref or commit) into a temporary directory under `<home>/.quarantine/.tmp-<name>-<pid>/`, resolve HEAD via `git rev-parse HEAD` (validating `/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/`), copy only the target subpath (excluding `.git/`) into `<home>/.quarantine/<name>/files/`, and write `<home>/.quarantine/<name>/stage.json` with 2-space indented JSON. Reason: meets detail.intake-6.1 and keeps `.git` isolated from staged package files while supporting both SHA-1 and SHA-256 Git repositories.
3. For non-Git local directory sources, compute the tree digest as `tree-` followed by the lowercase hex SHA-256 of each sorted relative file path (`path + "\0" + fileSha256 + "\n"`), skipping `.git/`. Reason: meets detail.intake-6.4 with a canonical digest format shared with Vetter and Lockstore (`structure-5.2`).
4. Parse YAML frontmatter (`---` delimited block at top of `SKILL.md`) with a zero-dependency parser supporting single-line quoted/unquoted scalars and folded/literal block scalars for `name` and `description`. Reason: meets vision-6.1 without external YAML libraries.
5. Compute description trigger overlap by lowercasing, stripping punctuation and common English stop words, tokenizing terms of length `>= 3`, and flagging overlap when normalized Jaccard similarity is `>= 0.25` or at least 4 non-stop trigger tokens overlap between two distinct skills. Reason: catches realistic skill-routing collisions while avoiding noise from generic words.
6. Support `RSM_HOME` environment variable and `--home <dir>` option resolving the root state directory (defaulting to `path.join(os.homedir(), ".agents")`). Reason: fulfills `structure-5.1` and enables isolated temporary-directory testing without touching live user state.
7. Reuse the exact same deterministic tree walker, escaping-symlink `HIGH` context guard (`detail.intake-6.5`), static risk-signal scanner rules (`detail.intake-4.7`, `detail.intake-4.8`), and description trigger-collision analyzer (`detail.intake-7.5`) inside `inspectInstalledSkill(home, name)` directly against `<home>/skills/<name>/`, skipping `.git/` and excluding the inspected skill itself from its peer collision set. Reason: guarantees staged vetting and installed-skill auditing produce identical static risk-signal context and digest rules with zero quarantine side effects.

#### 8. Costs

None.

#### 9. Risks

1. Given an upstream repository contains malicious filenames starting with `-`, Git hooks, LFS smudge/process filters, fsmonitor config, submodules, or symlinks pointing to `/etc/passwd` or `~/.ssh/`, when Intake clones or copies the source, then Git-layer code execution, argument injection, or out-of-tree file disclosure could occur. Severity: Not rated. Answered by detail.intake-6.2, detail.intake-6.5, and detail.intake-7.1.
2. Given an attacker obfuscates a prompt override across phrasing not matched by static regexes, when Intake runs internal deterministic static risk-signal checks, then the payload emits no static signal unless the blind model inspects the full file text. Severity: Not rated. Answered by vision-6.3.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. Skill packages are text-heavy and modest in size (under a few hundred files and a few tens of megabytes), so synchronous line-by-line scanning completes in under a second locally. Basis: personal AI skill packages (`SKILL.md` plus scripts and references). If wrong: large binary assets in skill repositories would require size caps and binary-file skipping rules.

#### 12. Decisions

1. Store staged package files under `<home>/.quarantine/<name>/files/` alongside `<home>/.quarantine/<name>/stage.json` rather than keeping metadata inside the package tree. Reason: ensures the files directory is an exact 1:1 mirror of what Lockstore will copy into `<home>/skills/<name>/` with zero extra metadata files leaking into active skills.
2. Set `GIT_TERMINAL_PROMPT=0` on every `git` subprocess. Reason: ensures private repositories without configured SSH keys or credential helpers fail immediately with a clear error rather than hanging interactive or agent runs.
