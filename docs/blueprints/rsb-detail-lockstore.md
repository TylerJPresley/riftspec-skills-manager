# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Lockstore part of Riftspec Skills Manager — canonical lockfile management, verified apply gate, atomic backups, per-file SHA-256 integrity verification, rollback, removal, and adoption of unmanaged skills.

### Lockstore (part)

#### 1. Responsibility

Owns `<home>/skills-lock.json`, the active `<home>/skills/` directory for tracked skills, and `<home>/.backups/`; enforces the digest and audit-verdict apply gate, performs atomic backups and installations, verifies installed file integrity against pinned digests, rolls back to prior backups, removes tracked skills, adopts existing unmanaged skills cleanly, and updates audit metadata and digest-bound owner approval metadata on already-tracked lock entries without touching unmanaged skills.

#### 2. Concepts and states

1. **Lock record (`skills-lock.json`):** JSON manifest with `schemaVersion` (`1`) and a `skills` map keyed by skill name, where each entry stores `name`, `sourceType` (`git`, `local-dir`, or `adopted`), `source` (URL, local path, or original provenance), `subpath`, `commit` (40-char SHA-1, 64-char SHA-256, or `tree-<sha256>`), `installedAt` (UTC ISO-8601), `auditFile`, `auditVerdict` (`PASS`, `WARN`, `BLOCK`, or `ADOPTED`), optional `overrideReason`, optional `approvedDigest` (exact pinned 40-char SHA-1, 64-char SHA-256, or `tree-<sha256>`, or `null`), optional `approvedAt` (UTC ISO-8601 or `null`), optional `approvedReason` (string or `null`), and `files` (sorted map of package-relative POSIX path to lowercase 64-char SHA-256 hex digest); approval fields never alter `auditVerdict` or `<home>/.audits/<name>-<digest>.md`.
2. **Backup snapshot:** a timestamped directory at `<home>/.backups/<name>-<YYYYMMDDTHHMMSSZ>/` holding the prior active skill copy plus a small `backup-meta.json` recording prior lock entry if tracked.
3. **Integrity report:** per-skill verification result classifying each tracked skill as `OK`, `DRIFT` (listing `modified`, `added`, and `missing` relative file paths), or `MISSING` (skill directory absent), plus a list of untracked directories under `<home>/skills/`.
4. **Skill lifecycle state:** `untracked` (exists in `<home>/skills/` without lock entry), `tracked` (present and recorded in `skills-lock.json`), `rolled-back` (restored from backup and lock entry updated), or `removed` (deleted from active skills and lock record, with optional pre-removal backup retained).
5. **Digest-bound approval:** optional owner review sign-off stored on a tracked lock entry (`approvedDigest`, `approvedAt`, `approvedReason`) that is active strictly while the skill verifies `OK` on disk and its current pinned `commit` equals `approvedDigest`, expiring automatically on any digest change or file drift without altering `auditVerdict` or `<home>/.audits/<name>-<digest>.md`.

#### 3. Seams

1. Interface to Lockstore, offers: `applySkill(name, options)`, `verifySkills(nameOrAll)`, `listSkills()`, `rollbackSkill(name, options)`, `removeSkill(name, options)`, `adoptSkills(namesOrAll, options)`, `recordAuditMetadata(home, name, { auditFile, auditVerdict })` to update audit metadata on an already-tracked skill entry in `<home>/skills-lock.json` without mutating `<home>/skills/` or adopting unmanaged skills, and `approveSkill(home, name, { reason, clear })` to bind or clear digest-bound owner approval on an already-tracked skill verified `OK` on disk without mutating `<home>/skills/` or `.audits/`.
2. Intake to Lockstore, offers: read-only enumeration of installed skills under `<home>/skills/`, their `SKILL.md` frontmatter, and current file trees for trigger-collision and diff checks, plus tracked lock entries for `check`.
3. Lockstore to Intake, needs: the staged package metadata (exact digest, source, subpath) and staged files directory `<home>/.quarantine/<name>/files/`, plus `clearQuarantine(name)` after successful activation.
4. Lockstore to Vetter, needs: `readAudit(name, digest)` to verify that `<home>/.audits/<name>-<digest>.md` exists and read its verdict, and `appendOverrideReason(name, digest, reason)` when `--allow-block --reason` is used.
5. Lockstore to the workstation environment, needs: atomic read/write/rename filesystem operations under `<home>/skills/`, `<home>/.backups/`, and `<home>/skills-lock.json`.

#### 4. Rules

1. Realizes vision-3.5. Given a staged skill has a verified digest and a matching audit report, when the operator explicitly applies that exact digest, then Lockstore verifies that the requested `--commit` matches the staged digest verbatim, verifies that `<home>/.audits/<name>-<digest>.md` exists, enforces the audit verdict gate (refusing `BLOCK` unless `--allow-block` and non-empty `--reason` are both provided), atomically backs up any prior `<home>/skills/<name>` into `<home>/.backups/<name>-<timestamp>/`, installs only the audited package files (excluding `.git`) into `<home>/skills/<name>`, computes and writes per-file SHA-256 digests and provenance (including any `overrideReason`) into `<home>/skills-lock.json`, records any override reason in the audit report via Vetter, and instructs Intake to delete `<home>/.quarantine/<name>/`.
2. Realizes vision-3.6. Given the operator has tracked skills installed, when they check for upstream updates, verify installed integrity, roll back to a backup, or remove a skill, then Lockstore supplies tracked entries for update checks, hashes every file under tracked skills against `skills-lock.json` to report exact drift (`modified`, `added`, `missing`), restores the latest or selected backup snapshot atomically on rollback while updating `skills-lock.json`, or removes the active skill directory and its lock entry cleanly while retaining a pre-removal backup snapshot.
3. Realizes vision-3.7. Given the operator already has unmanaged skills installed locally, when they adopt those skills, then Lockstore inspects each targeted directory under `<home>/skills/` (including migrating legacy provenance from a prototype `skills-sources.json` when present or accepting explicit `--source`/`--subpath` flags, covering existing skills such as `kami`, `docx`, `xlsx`, `doc-coauthoring`, and `copy-editing`), computes the deterministic tree digest and per-file SHA-256 hashes, and writes lock entries into `<home>/skills-lock.json` without modifying or overwriting any installed file.
4. Given `apply` is invoked without `--commit <digest>` or with a digest that does not exactly match the staged package digest, when Lockstore checks preconditions, then Lockstore refuses with a clear mismatch error and leaves `<home>/skills/` and `<home>/.quarantine/` untouched.
5. Given `apply` is invoked when `<home>/.audits/<name>-<digest>.md` is missing, when Lockstore checks preconditions, then Lockstore refuses with a clear message instructing the operator to run `rsm vet <name>` first.
6. Given the matching audit report has verdict `BLOCK` and `--allow-block` is absent or `--reason` is empty/whitespace-only, when Lockstore checks preconditions, then Lockstore refuses activation and leaves `<home>/skills/` untouched.
7. Given an error occurs while copying files into the staging sibling directory before swap, when Lockstore handles the failure, then Lockstore removes the incomplete sibling directory and leaves any prior `<home>/skills/<name>` and `<home>/skills-lock.json` intact.
8. Given `rollback <name>` is invoked when no backup snapshot exists under `<home>/.backups/<name>-*/`, when Lockstore looks up snapshots, then Lockstore exits with a clear error listing zero available backups.
9. Given `skills-lock.json` does not exist yet on a clean workstation, when Lockstore performs a read operation (`list`, `verify`), then Lockstore treats the tracked set as empty without error and still reports any unmanaged directories present under `<home>/skills/`.
10. Realizes vision-3.10. Given the operator already has tracked or unmanaged skills installed locally, when they audit one or more installed skills, then Lockstore updates `auditFile` and `auditVerdict` in `<home>/skills-lock.json` via `recordAuditMetadata(home, name, { auditFile, auditVerdict })` strictly when the skill is already tracked, a real model or recorded audit completed, and its installed files match its pinned state, while leaving unmanaged skills strictly untouched with zero auto-adoption and zero mutations to `<home>/skills/`.
11. Given `recordAuditMetadata(home, name, { auditFile, auditVerdict })` is called for an unmanaged skill absent from `skills-lock.json` (or when `skills-lock.json` does not exist), when Lockstore checks the lock record, then Lockstore performs zero writes to `skills-lock.json` and `<home>/skills/` and returns a clean no-op result indicating the skill is untracked.
12. Given `approveSkill(home, name, { reason, clear })` is called for a tracked skill whose on-disk files verify as `OK` against its pinned `files` digests, when `clear` is falsy, then Lockstore binds `approvedDigest` to the skill's exact pinned `commit` (40-char SHA-1, 64-char SHA-256, or `tree-<sha256>`), records `approvedAt` (UTC ISO-8601) and `approvedReason` (trimmed string or `null`), writes `skills-lock.json` atomically, and leaves `auditVerdict`, `<home>/.audits/<name>-<digest>.md`, and `<home>/skills/<name>/` untouched; when `clear: true`, Lockstore clears `approvedDigest`, `approvedAt`, and `approvedReason` to `null` atomically while leaving `auditVerdict`, `.audits/`, and `<home>/skills/<name>/` untouched.
13. Given `approveSkill(home, name, { reason, clear })` is called for an untracked skill (absent from `skills-lock.json` or `skills-lock.json` missing) or a tracked skill whose integrity verification reports `DRIFT` or `MISSING`, when Lockstore validates preconditions, then Lockstore refuses with a clear error naming the condition (`untracked`, `DRIFT`, or `MISSING`) and performs zero writes to `skills-lock.json` and `<home>/skills/`.
14. Given a tracked skill has an existing `approvedDigest`, when the skill is updated via `applySkill` to a new commit differing from `approvedDigest`, rolled back via `rollbackSkill` to a backup with a different commit, or altered on disk producing `DRIFT` or `MISSING`, then approval automatically expires (no longer applies to the skill), and `applySkill` clears stale `approvedDigest`, `approvedAt`, and `approvedReason` fields whenever the newly applied commit differs from any prior `approvedDigest`.

#### 5. Inside

1. Lockfile manager (piece), which reads, validates, and atomically writes `<home>/skills-lock.json`.
2. Apply gate and installer (piece), which verifies digest and audit preconditions, backs up prior copies, swaps in audited files, and triggers quarantine cleanup.
3. Integrity verifier (piece), which walks installed skill trees, computes SHA-256 digests, and compares them against pinned file maps.
4. Backup and adoption manager (piece), which manages timestamped backup snapshots, executes rollback and safe removal, and adopts unmanaged skills into the lock record.

#### 6. Limits

1. Every active skill replacement creates a complete backup snapshot in `<home>/.backups/<name>-<timestamp>/` before the active directory is swapped (Layer 1, vision-6.4).
2. Zero `.git` directories or quarantine metadata files (`stage.json`) ever appear inside `<home>/skills/<name>/` after apply (Layer 1, vision-6.2).
3. `skills-lock.json` is written atomically (write temporary sibling file in `<home>` then `fs.renameSync`) so an interrupted process never corrupts the lockfile (Layer 1, vision-6.4).
4. `verify` checks 100% of files inside every tracked skill directory (detecting single-byte modifications, unexpected extra files, and deleted files) using Node.js `node:crypto` SHA-256 (Layer 1, vision-6.4).
5. `adopt` performs strictly read-only inspection on `<home>/skills/<name>/` and mutates zero files inside the adopted skill directory (Layer 1, vision-6.4).
6. `recordAuditMetadata` mutates zero files under `<home>/skills/`, never creates new skill entries in `skills-lock.json` (zero auto-adoption), validates `auditVerdict` is strictly one of `PASS`, `WARN`, or `BLOCK`, and writes `skills-lock.json` atomically only for an already-tracked entry (Layer 1, vision-6.4).
7. `approveSkill` mutates zero files under `<home>/skills/` and `<home>/.audits/`, never alters `auditVerdict`, refuses any untracked, `DRIFT`, or `MISSING` skill, binds `approvedDigest` strictly to the skill's verified pinned digest, and writes `skills-lock.json` atomically (Layer 1, vision-6.4).

#### 7. Construction

1. Format backup snapshot timestamps as compact UTC ISO timestamps `YYYYMMDDTHHMMSSZ` (appending `-2`, `-3` if two backups occur within the same second) so lexicographical sort equals chronological order. Reason: makes latest-backup selection deterministic and filesystem-safe across OSes.
2. Perform active skill swaps by copying `<home>/.quarantine/<name>/files/` into `<home>/skills/.tmp-<name>-<pid>/`, moving any existing `<home>/skills/<name>` into `<home>/.backups/<name>-<timestamp>/files/` (writing `backup-meta.json` alongside), renaming the temporary sibling into `<home>/skills/<name>`, atomically updating `<home>/skills-lock.json`, and finally removing `<home>/.quarantine/<name>/`. Reason: meets detail.lockstore-6.1 and detail.lockstore-6.2 on the same filesystem without partial installs.
3. During `adopt`, if `<home>/skills-sources.json` exists from a legacy prototype setup and the operator did not override `--source`, read matching source URL, subpath, and commit metadata from it (read-only, never deleting the legacy file automatically) while always recomputing fresh per-file SHA-256 digests from the live `<home>/skills/<name>/` tree. Reason: enables clean zero-loss migration of existing skills (`kami`, `docx`, `xlsx`, `doc-coauthoring`, `copy-editing`) per vision-3.7.
4. Store `skills-lock.json` with deterministic sorted keys (sorted skill names and sorted relative file paths) formatted with 2-space indentation and a trailing newline. Reason: keeps lockfile diffs human-readable and reproducible.
5. Implement `recordAuditMetadata(home, name, { auditFile, auditVerdict })` in the lockfile manager to read `<home>/skills-lock.json`, return `{ updated: false, reason: "untracked" }` with zero writes when `skills[name]` does not exist, validate that `auditFile` is non-empty and `auditVerdict` is strictly `PASS`, `WARN`, or `BLOCK`, update only `auditFile` and `auditVerdict` on `skills[name]`, and persist atomically via the sorted-key writer (`detail.lockstore-6.3`, `detail.lockstore-7.4`). Reason: keeps audit-metadata updates narrow, deterministic, and strictly non-destructive to unmanaged skills.
6. Implement `approveSkill(home, name, { reason = null, clear = false })` in the lockfile manager to check that `skills[name]` exists and passes integrity verification with status `OK` before mutating lock state; when approving, set `approvedDigest` to `entry.commit`, `approvedAt` to UTC ISO-8601 (`new Date().toISOString()`), and `approvedReason` to the trimmed string or `null`; when `clear: true`, reset `approvedDigest`, `approvedAt`, and `approvedReason` to `null`; persist atomically via the sorted-key writer (detail.lockstore-6.3, detail.lockstore-7.4). Evaluate active approval strictly by comparing `entry.approvedDigest === currentVerifiedDigest` on an `OK` (non-drifted) skill, and clear stale `approvedDigest`, `approvedAt`, and `approvedReason` in `applySkill` whenever the newly applied `commit` differs from any prior `approvedDigest`. Reason: satisfies detail.lockstore-6.7 and ensures approval expires automatically on update, rollback, or file drift while keeping audit history immutable.

#### 8. Costs

None.

#### 9. Risks

1. Given a crash occurs immediately after moving the prior skill to `.backups/` and before renaming the new sibling into `<home>/skills/<name>`, when the operator inspects the active directory, then the skill directory could appear missing temporarily. Severity: Not rated. Answered by detail.lockstore-6.1 and detail.lockstore-4.2.
2. Given the operator manually edits a tracked skill file without going through the manager, when `verify` runs later, then drift is flagged until the operator either reverts via rollback or re-adopts the edited state. Severity: Not rated. Answered by detail.lockstore-4.2 and detail.lockstore-4.3.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. `<home>/skills/`, `<home>/.backups/`, and `<home>/.quarantine/` reside on the same filesystem mount, so `fs.renameSync` is atomic within `<home>`. Basis: all manager state lives under the single resolved `<home>` directory (`structure-5.1`). If wrong: cross-device moves (`EXDEV`) would require copy-then-unlink fallback.

#### 12. Decisions

1. Retain a timestamped backup snapshot on `remove` as well as on update/replace. Reason: gives the operator an immediate undo path via `rollback` if a skill is removed by mistake.
2. Never delete a legacy `skills-sources.json` or prototype script automatically during `adopt`. Reason: keeps adoption strictly non-destructive so the operator can verify the new lockfile before retiring legacy files themselves.
3. Store owner approval in separate digest-bound lock fields (`approvedDigest`, `approvedAt`, `approvedReason`) rather than mutating `auditVerdict` or `.audits/<name>-<digest>.md`. Reason: keeps the blind model's audit report authentic and untouched while binding owner acceptance strictly to one exact verified digest.
