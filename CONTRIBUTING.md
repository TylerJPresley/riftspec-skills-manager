# Contributing to Riftspec Skills Manager

Rules and execution commands for AI agents live in [AGENTS.md](AGENTS.md). What follows binds people and agents alike.

## How to Contribute

- **Bugs and small fixes:** Open a pull request directly with a regression test in `tests/*.test.mjs`.
- **Architecture, security gate, or blueprint changes:** Discuss the change and update `docs/blueprints/rsb-*.md` first before changing code.
- **AI assistance:** AI-assisted pull requests are welcome. Disclose the harness/model used in the pull request description and confirm a human reviewed the diff and verified `node gate.mjs`.

## Git

Branch model: trunk only
Release branch: `main`
Integration branch: none
Engineer branch: `feature/<slug>` (and `spike/<slug>` for throwaway exploration)
Worktrees: recommended (default sibling path: `../riftspec-skills-manager-wt-<slug>`)
Merge: local (maintainer integrates `feature/<slug>` to `main`; external contributors open pull requests)

- Commits: conventional types (`feat`, `fix`, `refactor`, `test`, `docs`, `chore`). One coherent change per commit. Each commit builds and passes `node gate.mjs`.
- Only the repository owner commits directly to `main` or creates release tags. Never force-push or delete remote branches.

## Standards

- **Testing:** Every module and CLI command must have deterministic offline tests in `tests/*.test.mjs` running inside isolated `RSM_HOME` temp directories. Exact test commands: [AGENTS.md](AGENTS.md).
- **Dependencies:** Zero external `npm` runtime dependencies. MIT license only.
- **Changelog:** Add a concise entry under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.

## Licensing

Contributions are licensed under the MIT License ([LICENSE](LICENSE)).
