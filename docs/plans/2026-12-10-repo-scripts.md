# Plan: per-repo setup and archive scripts

Spec: `docs/specs/2026-12-10-repo-scripts.md` · Branch: `feat/repo-scripts`

Wave schedule: W0: B1 · W1: B2 B3 · W2: B4 · W3: B5 · W4: B6 · W5: B7 B8 · W6: B9

Verification commands are quoted from CLAUDE.md → Tech Stack (`npx vitest run <file>`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`).

Files in two batches on purpose (each pair has a dependency edge): `src/core/api-types.ts` (B1, B6), `src/server/web-server.ts` (B5, B6), `src/server/routes/worktree-routes.ts` and its test (B5, B8).

## B1 — Settings keys in core

- **Files:** `src/core/settings/settings-schema.ts`, `src/core/platform/config.ts`, `src/core/api-types.ts`, `src/server/demo/demo-settings.ts`, `tests/core/settings/settings.test.ts`
- **Acceptance:** The two keys read from and write to setupScripts/archiveScripts[alias]; a non-string value is refused; RepoSettingsWire and the demo settings have them
- **Verification:** `npx vitest run tests/core/settings/settings.test.ts tests/architecture && npm run typecheck && npm run lint`
- **Boundary:** Scripts are plain text settings keyed by alias in the user's config; no other source of a command exists
- **Depends:** none (first batch, settings only)
- **Governing constraints:** §5.3, §2.8

## B2 — Settings in the CLI and the Repos page

- **Files:** `src/commands/shared/config-repo.ts`, `src/commands/config.ts`, `src/web/src/components/Dashboard/RepoSettings.tsx`, `tests/commands/config-repo.test.ts`
- **Acceptance:** work config repo shows and sets both keys; the Repos page has both fields saving through the existing PUT
- **Verification:** `npx vitest run tests/commands/config-repo.test.ts && npm run typecheck && npm run lint`
- **Boundary:** Fronts stay thin over settings-admin; a page never restyles the shared SettingInput
- **Depends:** B1
- **Governing constraints:** §2.1, §2.3

## B3 — The script runner and its record

- **Files:** `src/core/worktree/repo-scripts.ts`, `src/core/platform/db.ts`, `src/core/platform/db-export.ts`, `src/core/sessions/session-store.ts`, `tests/core/worktree/repo-scripts.test.ts`, `tests/architecture/program-path.test.ts`, `tests/core/sessions/session-store.test.ts`, `tests/core/platform/db.test.ts`
- **Acceptance:** SC2, SC3, SC4 hold in tests that run real short commands; stopSetup starts the pending start with the note, cancelSetup drops it; interruptedSetups lists rows of an earlier process; purge cancels and removes row and logs
- **Verification:** `npx vitest run tests/core/worktree/repo-scripts.test.ts tests/architecture/program-path.test.ts tests/core/sessions/session-store.test.ts tests/core/platform/db.test.ts && npm run typecheck && npm run lint`
- **Boundary:** repo-scripts.ts is the only module that spawns a script; nothing is interpolated into the command; core does not print; a remembered pid is checked before a kill; no transaction is held across an await
- **Depends:** B1
- **Governing constraints:** §1.1, §1.6, §2.7, §5.2, §5.5, §0.2, §4.6

## B4 — Setup starts where worktrees are made

- **Files:** `src/core/worktree/worktree.ts`, `src/core/worktree/setup-child.ts`, `src/commands/tree.ts`, `src/commands/fork.ts`, `src/core/move/move.ts`, `tests/core/worktree/worktree.test.ts`, `tests/core/worktree/setup-child.test.ts`, `tests/commands/tree-agent.test.ts`, `tests/commands/fork.test.ts`
- **Acceptance:** created names exactly the worktrees this call made, also through the --setup-only child; createInProcess/createInChild start setup for created in the calling process per the setup mode; work tree runs it in the foreground then launches; work fork awaits; move import runs none
- **Verification:** `npx vitest run tests/core/worktree/worktree.test.ts tests/core/worktree/setup-child.test.ts tests/commands/tree-agent.test.ts tests/commands/fork.test.ts && npm run typecheck && npm run lint`
- **Boundary:** Creation stays off the web server's event loop; a script never runs inside a child that has the 5 minute limit; an existing worktree gets no run
- **Depends:** B3
- **Governing constraints:** §2.1, §0.4, §4.7

## B5 — The agent waits for setup

- **Files:** `src/core/sessions/session-start.ts`, `src/core/archive/archiving.ts`, `src/server/web-server.ts`, `src/server/routes/worktree-routes.ts`, `src/server/routes/session-repo-routes.ts`, `src/commands/add-repo.ts`, `tests/core/sessions/session-start.test.ts`, `tests/core/archive/archiving.test.ts`, `tests/server/routes/worktree-routes.test.ts`, `tests/server/routes/session-repo-routes.test.ts`, `tests/commands/add-repo.test.ts`
- **Acceptance:** SC5, SC8: ensurePty refuses while a setup runs; startSessionWithPrompt returns 'after-setup' and the agent starts when the run ends, with the note after a failure; the web route answers at once; work web sweeps interrupted runs at start; Add a repo runs the new repo's setup outside its child
- **Verification:** `npx vitest run tests/core/sessions/session-start.test.ts tests/core/archive/archiving.test.ts tests/server/routes/worktree-routes.test.ts tests/server/routes/session-repo-routes.test.ts tests/commands/add-repo.test.ts tests/core/pty/pty-pool.test.ts && npm run typecheck && npm run lint`
- **Boundary:** At most one agent start per session and a prompt is never dropped silently; the agent is started only through the PTY host; no request waits on a script
- **Depends:** B4
- **Governing constraints:** §2.1, §2.4, §2.7, §0.2, §1.5

## B6 — Setup routes and work script

- **Files:** `src/server/routes/script-routes.ts`, `src/server/demo/demo-server.ts`, `src/server/web-server.ts`, `src/commands/script.ts`, `src/cli.ts`, `src/core/api-types.ts`, `tests/server/routes/script-routes.test.ts`, `tests/commands/script.test.ts`, `tests/core/agents/assistant.test.ts`
- **Acceptance:** SC9, SC13: four routes, mutating ones POST and broadcasting setup-changed, stubs in the demo; work script prints state, --log, --run, --stop, --json; the allow-list test asserts the three commands are not allowed
- **Verification:** `npx vitest run tests/server/routes/script-routes.test.ts tests/commands/script.test.ts tests/core/agents/assistant.test.ts tests/architecture && npm run typecheck && npm run lint`
- **Boundary:** Routes and the command are thin fronts over repo-scripts.ts; GET routes have no side effects; the demo runs nothing
- **Depends:** B5, B1
- **Governing constraints:** §1.5, §1.7, §2.1, §2.2, §2.7

## B7 — The setup chip

- **Files:** `src/web/src/api/panes.ts`, `src/web/src/components/Dashboard/SetupChip.tsx`, `src/web/src/components/Dashboard/SessionDetail.tsx`, `tests/web/setup-chip.test.ts`
- **Acceptance:** SC10: chip shows running / done / failed with the failing repo, Log, Stop, Run again; hidden with no script and no run
- **Verification:** `npx vitest run tests/web/setup-chip.test.ts && npm run typecheck && npm run lint`
- **Boundary:** The chip uses the shared chip pieces as DevChip does and restyles none
- **Depends:** B6
- **Governing constraints:** §2.3

## B8 — The archive script

- **Files:** `src/core/archive/session-archive.ts`, `src/core/archive/session-archive-deps.ts`, `src/server/routes/ship-routes.ts`, `src/commands/remove.ts`, `src/core/cleanup/cleanup-deps.ts`, `src/server/routes/worktree-routes.ts`, `tests/core/archive/session-archive.test.ts`, `tests/server/routes/ship-routes.test.ts`, `tests/core/cleanup/cleanup-deps.test.ts`, `tests/commands/remove.test.ts`, `tests/server/routes/worktree-routes.test.ts`
- **Acceptance:** SC11, SC12: the script runs after the verdict and before saveIgnored only when the folder goes; failure is a warning that reaches the route's response; plain remove, tracked cleanup delete and the DELETE route cancel setup and run it once; --worktree-only runs none
- **Verification:** `npx vitest run tests/core/archive/session-archive.test.ts tests/server/routes/ship-routes.test.ts tests/core/cleanup/cleanup-deps.test.ts tests/commands/remove.test.ts tests/server/routes/worktree-routes.test.ts tests/core/archive/restore-roundtrip.test.ts && npm run typecheck && npm run lint`
- **Boundary:** What Archive saves and Restore brings back does not change; an unattended archive never waits past the 2 minute limit and never fails because of a script; the script runs at most once per removal
- **Depends:** B3, B5
- **Governing constraints:** §2.1, §2.7, §1.6

## B9 — Docs and rules

- **Files:** `.claude/references/work/repo-scripts.md`, `CLAUDE.md`, `.claude/rules/security.md`, `.claude/references/work/configuration.md`, `docs/features.md`, `docs/reference.md`, `CHANGELOG.md`, `plugins/work-tree/skills/work-sessions/SKILL.md`
- **Acceptance:** The reference file states the area's rules; security.md lists work script --run/--stop as never pre-allowed; features, reference, changelog and the sessions skill describe the feature
- **Verification:** `npm run format:check && npx vitest run tests/architecture`
- **Boundary:** Docs describe what was built; no behaviour changes in this batch
- **Depends:** B2, B7, B8
- **Governing constraints:** §1.7

