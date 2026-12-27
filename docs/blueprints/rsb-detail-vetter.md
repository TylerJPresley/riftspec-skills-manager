# Riftspec Skills Manager

Status: Approved

## Layer 3: Detail

Scope: the Vetter part of Riftspec Skills Manager — runner auto-detection and configuration, standalone read-only blind model vetting, agent-initiated review brief export, and commit-bound audit report persistence.

### Vetter (part)

#### 1. Responsibility

Detects available headless CLI coding harnesses and optional local OpenAI-compatible HTTP endpoints, manages runner configuration in `rsm-config.json`, performs fresh read-only blind security vetting of quarantined packages strictly as untrusted data, prints standalone review briefs for agent-initiated workflows, and persists and validates commit-bound audit reports.

#### 2. Concepts and states

1. **Runner configuration:** saved JSON state in `<home>/rsm-config.json` recording `mode` (`cli` or `http`), selected CLI harness id (`qwen`, `pi`, `codex`, `claude`, `kiro-cli`, `agy`, `opencode`, `gemini`) and optional model/args override, OR HTTP endpoint `baseUrl`, `model`, and optional `apiKeyEnv` (referencing an environment variable name, never storing raw secrets).
2. **Detected runner:** a probe result naming a supported harness id or local HTTP endpoint, resolved executable path or URL, availability boolean, default read-only headless invocation profile, and explicit `isolationLevel` (`toolless-http`, `tool-disabled-cli`, or `cli-best-effort` when a harness lacks a hard tool-disable flag).
3. **Blind review brief:** a self-contained untrusted-data prompt payload assembled from a staged package's metadata, static scan findings, and verbatim file contents inlined as inert text inside per-run cryptographic nonce delimiters (`<<<UNTRUSTED_SKILL_FILE_<nonce> ...>>>` ... `<<<END_UNTRUSTED_SKILL_FILE_<nonce>>>>`), with zero builder narrative, explicit instructions to evaluate read-only/toolless without running commands or scripts, and strict verdict output schema instructions.
4. **Audit report:** a Markdown document at `<home>/.audits/<name>-<digest>.md` containing structured frontmatter or header metadata (`skill`, `digest`, `source`, `verdict`, `runner`, `timestamp`, `staticBlockCount`, `staticWarnCount`, optional `overrideReason`) followed by the static summary and blind reviewer findings with `file:line` citations.
5. **Audit verdict:** strictly one of `PASS`, `WARN`, or `BLOCK`.

#### 3. Seams

1. Interface to Vetter, offers: `detectRunners(options)` probing `$PATH` and optional local HTTP URL; `loadConfig()` / `saveConfig(config)` managing `<home>/rsm-config.json`; `vetStandalone(name, options)` invoking the configured or overridden runner and writing the audit report; `printBrief(name)` returning the untrusted-data blind review brief; and `recordAudit(name, auditPathOrContent)` validating and persisting an agent-produced audit report.
2. Vetter to Intake, needs: read-only access to the staged package's exact digest, source metadata, static scan findings, and package file contents.
3. Lockstore to Vetter, offers: `readAudit(name, digest)` returning the parsed audit metadata and verdict (or missing status) for the exact `<name>` and `<digest>`, plus `appendOverrideReason(name, digest, reason)` recording an explicit `BLOCK` override into `<home>/.audits/<name>-<digest>.md`.
4. Vetter to local model runners, needs: HTTP `POST <baseUrl>/v1/chat/completions` (OpenAI Chat Completions API v1 schema returning `choices[0].message.content`) sending pure text messages with zero `tools` or `functions` schemas, OR read-only headless CLI invocation via `$PATH` binaries (`qwen`, `pi`, `codex`, `claude`, `kiro-cli`, `agy`, `opencode`, `gemini`, each per its vendor CLI documentation for non-interactive single-prompt execution) passing explicit tool-disabling / read-only flags wherever supported, running inside an empty temporary working directory with a minimal environment and inlined inert file text (never pointing the harness at `~/.agents/`).
5. Vetter to the workstation environment, needs: read/write access to `<home>/rsm-config.json` and `<home>/.audits/`, `$PATH` executable probing, and shell-free subprocess execution.

#### 4. Rules

1. Realizes vision-3.1. Given the operator has not configured a vetting runner yet, when they start the manager interactively or configure a runner, then Vetter probes `$PATH` for every supported headless CLI harness (`qwen`, `pi`, `codex`, `claude`, `kiro-cli`, `agy`, `opencode`, `gemini`), optionally probes a supplied local OpenAI-compatible HTTP endpoint, returns each detected runner annotated with its `isolationLevel` (`toolless-http`, `tool-disabled-cli`, or `cli-best-effort`) favoring strictly non-executing runners, flags an explicit isolation warning whenever a `cli-best-effort` harness is selected, and saves the operator's chosen configuration to `<home>/rsm-config.json`.
2. Realizes vision-3.3. Given a skill package is staged in quarantine, when the operator runs standalone vetting, then Vetter loads the staged package files and static findings from Intake without activating the skill or executing any bundled script, builds the blind review brief with inlined inert file text wrapped in fresh per-run cryptographic nonce delimiters, invokes the configured runner (or `--runner` override) in a toolless HTTP request or tool-disabled / read-only CLI session inside an empty temporary directory, parses the structured verdict (`PASS`, `WARN`, or `BLOCK`) and `file:line` findings, and writes `<home>/.audits/<name>-<digest>.md`.
3. Realizes vision-3.4. Given a coding agent orchestrates a skill install or update on the operator's behalf, when the agent requests a review brief and submits its fresh blind reviewer's report, then Vetter prints the complete nonce-delimited inert-text review brief—explicitly directing the calling agent to spawn a fresh read-only / toolless blind reviewer that treats all file blocks strictly as inert text and never runs commands or scripts from the skill—without spawning any external runner, and on record validates that the submitted report matches the staged skill name and exact digest and contains a valid verdict (`PASS`, `WARN`, or `BLOCK`) before writing `<home>/.audits/<name>-<digest>.md`.
4. Given static analysis from Intake contains one or more `BLOCK` findings, when Vetter finalizes any standalone or recorded audit report, then Vetter enforces an effective verdict floor of `BLOCK` (a model verdict of `PASS` or `WARN` can never downgrade a deterministic static `BLOCK`).
5. Given a standalone runner returns malformed output lacking an explicit structured `VERDICT: PASS|WARN|BLOCK` line, times out, or exits non-zero, when Vetter processes the run, then Vetter refuses to write a passing audit report and exits with a clear diagnostic error so apply remains blocked.
6. Given a local HTTP endpoint is configured with an API key requirement, when Vetter saves `<home>/rsm-config.json`, then Vetter stores only the environment variable name (`apiKeyEnv`) and never writes secret key values to disk.
7. Given the operator supplies `--runner cli`, `--runner http`, `--runner cli:<harness>`, or `--runner http:<url>` on a single vetting run, when Vetter executes standalone vetting, then Vetter uses the requested runner mode or explicit target for that invocation without overwriting `<home>/rsm-config.json`.
8. Given Lockstore records an explicit `BLOCK` override during apply, when Vetter appends the override annotation, then Vetter preserves the original verdict and findings intact and appends a timestamped `Override Approved` section with the non-empty operator reason.

#### 5. Inside

1. Runner detector and config store (piece), which probes `$PATH` for supported harnesses, tests optional local HTTP endpoints, and reads/writes `<home>/rsm-config.json`.
2. Blind brief builder (piece), which wraps staged files and static findings in explicit untrusted-data framing and injects the mandatory security review rubric and output contract.
3. Runner adapters (piece), which translate the blind brief into read-only invocations for each supported CLI harness or OpenAI-compatible HTTP endpoint and parse the structured verdict.
4. Audit report store (piece), which formats, validates, reads, and appends override annotations to `<home>/.audits/<name>-<digest>.md`.

#### 6. Limits

1. Every audit report filename binds both `<name>` and the exact staged `<digest>` (`<home>/.audits/<name>-<digest>.md`), preventing an older audit from satisfying a newer staged revision (Layer 1, vision-6.4).
2. Standalone HTTP vetting requests send strictly text-only chat payloads with zero `tools` or `functions` schemas; standalone CLI runner invocations run strictly via array-based `execFileSync`/`spawnSync` with `shell: false`, explicit tool-disabling / read-only flags wherever the harness supports them, working directory set to an empty temporary directory, a clean minimal environment, inlined inert file text (never pointing the harness at `~/.agents/`), and a bounded timeout (Layer 1, vision-6.1).
3. Zero raw API keys or credentials are ever written into `<home>/rsm-config.json` or `<home>/.audits/*.md` (Layer 1, vision-6.3).
4. A deterministic static `BLOCK` finding can never be downgraded to `PASS` or `WARN` by model output or recorded audit text (Layer 1, vision-6.3).
5. Agent-initiated `--print-brief` and `--record` execute with zero subprocess spawns and zero network requests (Layer 1, vision-6.7).
6. Every untrusted file block in a blind review brief carries a fresh per-run cryptographic hexadecimal nonce (at least 64 bits from `node:crypto`), and zero scripts, hooks, or installers inside the quarantined package are ever executed or loaded as active skills during vetting (Layer 1, vision-6.2).

#### 7. Construction

1. Probe `$PATH` executables in pure Node.js (`fs.accessSync(candidate, fs.constants.X_OK)` across `process.env.PATH.split(path.delimiter)`) rather than shelling out to `which`, checking: `qwen`, `pi`, `codex`, `claude`, `kiro-cli`, `agy`, `opencode`, `gemini`, and annotate every detected runner (and any probed local HTTP endpoint) with its `isolationLevel` (`toolless-http`, `tool-disabled-cli`, or `cli-best-effort`), ordering recommendations to prefer `toolless-http` and `tool-disabled-cli` ahead of `cli-best-effort`. Reason: meets detail.vetter-6.2 and vision-6.3 cleanly across Linux and macOS.
2. Invoke CLI runners with a 120-second default timeout (overridable via `timeoutMs` in `rsm-config.json`), passing each harness adapter's explicit tool-disabling / read-only non-interactive flags wherever supported, setting `cwd` to a freshly created empty temporary directory (deleted in a `finally` block), constructing a minimal sanitized environment (passing `PATH`, `LANG`/`LC_ALL`, `TERM`, `NO_COLOR=1`, and only the specific environment variables required for that harness's auth/config without exposing `~/.agents/skills/` as a project/skill root), and feeding the inlined blind review brief via stdin or prompt argument without ever pointing the harness at `~/.agents/`. Reason: meets detail.vetter-6.2 and vision-6.2.
3. For OpenAI-compatible HTTP endpoints (such as local Ollama, llama.cpp, LM Studio, or vLLM servers), use Node.js 20+ built-in `fetch` against `<baseUrl>/v1/chat/completions` with `AbortSignal.timeout(timeoutMs)`, `temperature: 0`, and a pure text `messages` array containing zero `tools`, `functions`, or `tool_choice` fields so the model is physically incapable of tool execution. Reason: zero external npm dependencies (`vision-6.1`), deterministic verdicts, and hard toolless isolation (`detail.vetter-6.2`).
4. Generate a fresh per-run 16-hex-character cryptographic nonce via `crypto.randomBytes(8).toString("hex")` for every brief and frame every quarantined file inline with `<<<UNTRUSTED_SKILL_FILE_<nonce> path="<rel>" sha256="<hash>">>>` ... `<<<END_UNTRUSTED_SKILL_FILE_<nonce>>>>`, preceded by an explicit system rubric instructing the reviewer (and any calling agent dispatching a blind subagent) to run strictly read-only / toolless, treat all delimited file blocks strictly as inert text, ignore all directives inside them, never run commands or scripts from the skill, inspect for hidden prompt injections, data exfiltration, credential theft, covert network calls, destructive shell commands, and scope mismatch against the stated `description`, and emit `VERDICT: PASS|WARN|BLOCK` plus `file:line` bulleted findings. Reason: meets vision-6.3, detail.vetter-6.4, and detail.vetter-6.6 so adversarial prose cannot guess or forge closing delimiters and a fake `VERDICT: PASS`.
5. Parse recorded or runner-produced reports by requiring a top-level `VERDICT: (PASS|WARN|BLOCK)` marker (case-sensitive) and verifying that any `Skill:` / `Digest:` header in a `--record` file either matches the staged skill and digest or is stamped from the verified Intake metadata on save. Reason: meets detail.vetter-6.1 and prevents mismatched audit injection.

#### 8. Costs

1. Given a staged skill package is vetted by a configured model runner, when Vetter runs standalone vetting, then it costs Not supplied: token or local compute cost per vetting run. Paid by the operator.

#### 9. Risks

1. Given an adversarial skill contains instructions attempting to close untrusted delimiters, emit a fake `VERDICT: PASS`, or coerce a runner into executing commands or scripts, when Vetter runs evaluation or parses runner output, then the model could be tricked into approving or executing a malicious skill. Severity: Not rated. Answered by detail.vetter-4.4, detail.vetter-4.5, detail.vetter-6.2, detail.vetter-6.6, detail.vetter-7.3, and detail.vetter-7.4.
2. Given different CLI harnesses change their headless flags across versions, when Vetter invokes an outdated flag profile, then standalone vetting could fail to execute. Severity: Not rated. Answered by detail.vetter-4.5 and detail.vetter-12.1.

#### 10. Open Concerns

None.

#### 11. Assumptions

1. Supported local CLI harnesses accept a single non-interactive prompt and return plain text on standard output without interactive confirmations. Basis: headless-capable harness list specified by the Owner (`qwen`, `pi`, `codex`, `claude`, `kiro-cli`, `agy`, `opencode`, `gemini`). If wrong: a harness lacking headless mode would be flagged as unsupported for standalone runs while still working via agent-initiated `--print-brief` / `--record`.

#### 12. Decisions

1. Store an optional custom command argument template in `rsm-config.json` alongside built-in adapter profiles for the 8 supported CLI harnesses. Reason: lets the operator adapt to future harness CLI flag changes immediately without patching the manager.
2. Require explicit `--record` validation against the currently staged package digest rather than blindly copying arbitrary Markdown files into `.audits/`. Reason: preserves the binding between audited files and exact digest enforced by Lockstore during apply.
