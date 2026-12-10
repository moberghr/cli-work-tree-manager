# Plan: plan review mode

- **Spec:** `docs/specs/2026-12-08-plan-review-mode.md` (sidecar `.json`, `plan.batches`)
- **Branch:** `feat/plan-mode` — one PR
- **Path:** one fresh implementer per batch, strictly in order B1 → B15; the orchestrator checks each batch against its file list and runs its verification before the next

## Stops

I report after B6 (core and the gate work), after B9 (command line, server and demo done), after B13 (the tab done), and at the end.

## Batches

### B1 — The plan format: types, validation, elements, example

- **Implementer model:** opus
- **Depends on:** nothing
- **Acceptance:** parsePlan accepts the example and rejects each bound and reference error with its path; every element has a unique id and label
- **Verification:** `npm run typecheck && npx vitest run tests/core/plan (per CLAUDE.md Tech Stack)`
- **Boundary (must stay true):** These modules stay pure: no fs, no db, no import outside src/core/plan; plan-types has types only
- **Governing rules:** §0.1, §2.6, §2.8, §4.2
- **Files:**
  - `src/core/plan/plan-types.ts`
  - `src/core/plan/plan-schema.ts`
  - `src/core/plan/plan-elements.ts`
  - `src/core/plan/plan-example.ts`
  - `tests/core/plan/plan-schema.test.ts`
  - `tests/core/plan/plan-elements.test.ts`
  - `tests/core/plan/plan-example.test.ts`

### B2 — Lint, revision diff, Markdown export

- **Implementer model:** opus
- **Depends on:** B1
- **Acceptance:** SC9, SC10, SC13
- **Verification:** `npm run typecheck && npx vitest run tests/core/plan`
- **Boundary (must stay true):** Pure; file existence comes in as a function
- **Governing rules:** §0.1, §2.6, §2.8, §4.2
- **Files:**
  - `src/core/plan/plan-lint.ts`
  - `src/core/plan/plan-diff.ts`
  - `src/core/plan/plan-markdown.ts`
  - `tests/core/plan/plan-lint.test.ts`
  - `tests/core/plan/plan-diff.test.ts`
  - `tests/core/plan/plan-markdown.test.ts`

### B3 — The record: transitions and the store

- **Implementer model:** opus
- **Depends on:** B2
- **Acceptance:** SC1 (core part), SC4, SC14; notes for the agent built here
- **Verification:** `npm run typecheck && npx vitest run tests/core/plan tests/core/platform`
- **Boundary (must stay true):** Transitions stay pure (plan-state imports no db); every read-then-write of the row is one tx(); stored rows are parsed as unknown and shape-checked
- **Governing rules:** §0.1, §0.2, §5.2, §5.5, §2.8
- **Files:**
  - `src/core/plan/plan-state.ts`
  - `src/core/plan/plan-store.ts`
  - `src/core/platform/db.ts`
  - `src/core/platform/db-export.ts`
  - `tests/core/plan/plan-state.test.ts`
  - `tests/core/plan/plan-store.test.ts`
  - `tests/core/platform/db.test.ts`

### B4 — Settings: global and per repo

- **Implementer model:** sonnet
- **Depends on:** B3
- **Acceptance:** plan.mode and plan.critic settable from Settings and work settings; planMode and planPaths from work config repo and the Repos page; typecheck green including tests
- **Verification:** `npm run typecheck && npx vitest run tests/core/settings tests/web tests/architecture`
- **Boundary (must stay true):** Repo keys are stored where REPO_SETTING_PATH says and nowhere else; the Repos panel places shared pieces only
- **Governing rules:** §0.1, §0.3, §5.1
- **Files:**
  - `src/core/settings/settings-schema.ts`
  - `src/core/platform/config.ts`
  - `src/core/api-types.ts`
  - `src/commands/shared/config-repo.ts`
  - `src/commands/config.ts`
  - `src/server/demo/demo-settings.ts`
  - `src/web/src/components/Dashboard/RepoSettings.tsx`
  - `tests/core/settings/settings.test.ts`
  - `tests/web/settings-page.test.ts`

### B5 — Modes and the gate decision

- **Implementer model:** opus
- **Depends on:** B4
- **Acceptance:** SC2 (decision), SC3; plan-mode reads the setting paths from settings-schema; the edited path and the refusal output come from the agent adapter (AgentEvents.editGate), never from core/plan; the reason names `work plan schema` and `work plan submit`
- **Verification:** `npm run typecheck && npx vitest run tests/core/plan tests/core/platform tests/core/agents tests/architecture`
- **Boundary (must stay true):** core/plan knows no agent: Claude Code hook fields and output live in agents/claude; the gate only denies or stays silent
- **Governing rules:** §0.1, §1.7, §2.7, §2.8
- **Files:**
  - `src/core/plan/plan-mode.ts`
  - `src/core/plan/plan-gate.ts`
  - `src/core/platform/agent-shell.ts`
  - `src/core/agents/types.ts`
  - `src/core/agents/claude/hooks.ts`
  - `tests/core/plan/plan-mode.test.ts`
  - `tests/core/plan/plan-gate.test.ts`
  - `tests/core/platform/agent-shell.test.ts`
  - `tests/core/agents/claude/hooks.test.ts`

### B6 — The hook, session settings, the intro

- **Implementer model:** opus
- **Depends on:** B5
- **Acceptance:** SC2 (end to end through work hook edit-gate); fails open on its own error; hook.ts imports the gate lazily; the intro with the mode paragraph stays under 9,500 characters with room for the skill row B14 adds; the paragraph says a session started before this version needs a restart for the gate
- **Verification:** `npm run typecheck && npx vitest run tests/commands tests/core/agents tests/core/sessions tests/architecture`
- **Boundary (must stay true):** SESSION_ALLOW unchanged; a hook process loads nothing new at start
- **Governing rules:** §0.1, §1.7, §2.7
- **Files:**
  - `src/commands/hook.ts`
  - `src/core/agents/claude/session-settings.ts`
  - `src/core/sessions/work-intro.ts`
  - `tests/commands/edit-gate-hook.test.ts`
  - `tests/core/agents/agent-events.test.ts`
  - `tests/core/sessions/work-intro.test.ts`

### B7 — work plan

- **Implementer model:** opus
- **Depends on:** B6
- **Acceptance:** SC1, SC5. submit, status, reply, schema, export and mode read and write state.db through core and nudge work web when it runs; approve and request-changes go through work web (callWorkWeb to the routes B9 adds) and say plainly that work web must be running when it is not; --json on status
- **Verification:** `npm run typecheck && npx vitest run tests/commands tests/cli-commands.test.ts`
- **Boundary (must stay true):** A thin front-end: validation and transitions are core; the user-only acts refuse under an agent shell before reading anything
- **Governing rules:** §0.1, §2.6, §2.8, §4.2
- **Files:**
  - `src/commands/plan.ts`
  - `src/cli.ts`
  - `tests/commands/plan.test.ts`

### B8 — Critic, result, Inbox, wire

- **Implementer model:** opus
- **Depends on:** B7
- **Acceptance:** SC8 (core part), SC11, SC12; the plan wire carries element labels, the revision diff and lint computed on the server; pr-tab gives a plan-owed session its line and names the plan tab
- **Verification:** `npm run typecheck && npx vitest run tests/core tests/web tests/architecture`
- **Boundary (must stay true):** attention.ts still imports nothing; the critic output is only ever data
- **Governing rules:** §0.1, §1.7, §2.1
- **Files:**
  - `src/core/plan/plan-critic.ts`
  - `src/core/plan/plan-result.ts`
  - `src/core/api-types.ts`
  - `src/core/sessions/session-wire.ts`
  - `src/core/status/attention.ts`
  - `src/core/sessions/session-view.ts`
  - `src/web/src/state/pr-tab.ts`
  - `tests/core/plan/plan-critic.test.ts`
  - `tests/core/plan/plan-result.test.ts`
  - `tests/core/status/session-status.test.ts`

### B9 — Routes, work web wiring, the demo

- **Implementer model:** opus
- **Depends on:** B8
- **Acceptance:** SC6, SC7, SC8; every route also in the demo; the SPA allowlist gains plan-types only; the demo allowlist gains plan-types, plan-example, plan-elements, plan-diff, plan-lint, plan-state, plan-markdown, each pure at any depth
- **Verification:** `npm run typecheck && npx vitest run tests/server tests/architecture`
- **Boundary (must stay true):** Routes are thin over core; GET routes have no side effect; mutating routes are POST
- **Governing rules:** §0.1, §1.5, §1.7, §2.1, §2.7
- **Files:**
  - `src/server/routes/session-plan-routes.ts`
  - `src/server/web-server.ts`
  - `src/server/demo/demo-plan.ts`
  - `src/server/demo/demo-server.ts`
  - `tests/architecture/boundaries.test.ts`
  - `tests/architecture/demo-separation.test.ts`
  - `tests/server/routes/session-plan-routes.test.ts`

### B10 — The Plan tab: shell and view state

- **Implementer model:** opus
- **Depends on:** B9
- **Acceptance:** The tab opens (key 7), loads the plan from the demo, shows header, status, mode select, size line, intent and the revision diff; client.ts session wire gains plan
- **Verification:** `npm run typecheck && npx vitest run tests/web tests/architecture && npm run build`
- **Boundary (must stay true):** The page places shared pieces and styles only its own classes; view logic is in plan-view.ts; plan text is never rendered as HTML
- **Governing rules:** §0.1, §0.3, §2.3
- **Files:**
  - `src/web/src/api/client.ts`
  - `src/web/src/state/plan-view.ts`
  - `src/web/src/state/dashboard-route.ts`
  - `src/web/src/state/shortcuts.ts`
  - `src/web/src/components/Dashboard/SessionDetail.tsx`
  - `src/web/src/components/Dashboard/tabs/SessionPlanTab.tsx`
  - `src/web/src/styles/pages/plan.css`
  - `src/web/src/main.tsx`
  - `tests/web/plan-view.test.ts`
  - `tests/web/shortcuts.test.ts`

### B11 — The Plan tab: data model

- **Implementer model:** opus
- **Depends on:** B10
- **Acceptance:** The entity diagram (SVG), entity cards with before/after fields, relations, indexes, read by / written by, migration steps with their marks
- **Verification:** `npm run typecheck && npx vitest run tests/web && npm run build`
- **Boundary (must stay true):** As B10; the diagram is built from numbers and escaped text only
- **Governing rules:** §0.1, §0.3, §2.3
- **Files:**
  - `src/web/src/components/Plan/PlanDiagram.tsx`
  - `src/web/src/components/Plan/PlanDataModel.tsx`
  - `src/web/src/components/Dashboard/tabs/SessionPlanTab.tsx`
  - `src/web/src/styles/pages/plan.css`

### B12 — The Plan tab: code, decisions, threads

- **Implementer model:** opus
- **Depends on:** B11
- **Acceptance:** Comments on any element, answers, resolve, Request changes and Approve work against the demo; Approve is disabled with its reason while a decision is unanswered
- **Verification:** `npm run typecheck && npx vitest run tests/web && npm run build`
- **Boundary (must stay true):** As B10
- **Governing rules:** §0.1, §0.3, §2.3
- **Files:**
  - `src/web/src/components/Plan/PlanCode.tsx`
  - `src/web/src/components/Plan/PlanDecisions.tsx`
  - `src/web/src/components/Plan/PlanThreads.tsx`
  - `src/web/src/components/Dashboard/tabs/SessionPlanTab.tsx`
  - `src/web/src/styles/pages/plan.css`

### B13 — Result, Inbox, Review tab, e2e

- **Implementer model:** opus
- **Depends on:** B12
- **Acceptance:** SC15; a plan row and a plan notification open the Plan tab; the Review tab shows the plan-against-result card
- **Verification:** `npm run typecheck && npx vitest run tests/web && npm run build && npx playwright test e2e/demo.spec.ts`
- **Boundary (must stay true):** As B10
- **Governing rules:** §0.1, §0.3, §2.3
- **Files:**
  - `src/web/src/components/Plan/PlanResult.tsx`
  - `src/web/src/components/Dashboard/tabs/SessionPlanTab.tsx`
  - `src/web/src/components/Dashboard/tabs/InboxTab.tsx`
  - `src/web/src/apps/DashboardApp.tsx`
  - `src/web/src/components/Dashboard/tabs/SessionReviewTab.tsx`
  - `src/web/src/components/Dashboard/StatusLegend.tsx`
  - `e2e/demo.spec.ts`

### B14 — The skill

- **Implementer model:** sonnet
- **Depends on:** B13
- **Acceptance:** The skill names every command and the format as built; the intro with the longer work-sessions skill stays under its cap
- **Verification:** `npm run typecheck && npx vitest run tests/core/agents tests/core/sessions tests/packaging`
- **Boundary (must stay true):** The skill states what was built, read from the code
- **Governing rules:** §1.4, §9.4
- **Files:**
  - `plugins/work-tree/skills/work-plan/SKILL.md`
  - `plugins/work-tree/skills/work-sessions/SKILL.md`
  - `plugins/work-tree/.claude-plugin/plugin.json`
  - `.claude-plugin/marketplace.json`
  - `tests/core/agents/skills.test.ts`

### B15 — Reference docs, security rule, changelog

- **Implementer model:** sonnet
- **Depends on:** B14
- **Acceptance:** Each reference says what the code does, including: the gate reaches sessions started on this version, shell writes are not gated, work sessions does not list plan-owed (as it does not list reviews)
- **Verification:** `npm run typecheck && npx vitest run tests/architecture tests/packaging`
- **Boundary (must stay true):** Docs only (17 files, no code): written from the code, not from this spec
- **Governing rules:** §1.4
- **Files:**
  - `.claude/references/work/plan-review.md`
  - `.claude/references/work/state-storage.md`
  - `.claude/references/work/attention-inbox.md`
  - `.claude/references/work/cli-commands.md`
  - `.claude/references/work/settings.md`
  - `.claude/references/work/session-navigation.md`
  - `.claude/references/work/source-layout.md`
  - `.claude/references/work/repos-page.md`
  - `.claude/references/work/reviews.md`
  - `.claude/references/work/agents.md`
  - `.claude/references/work/configuration.md`
  - `.claude/references/work/demo-mode.md`
  - `.claude/rules/security.md`
  - `CLAUDE.md`
  - `CHANGELOG.md`
  - `docs/features.md`
  - `docs/reference.md`

## After the batches

1. Whole suite: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`, then `npx playwright test e2e/demo.spec.ts`.
2. Measure the hook: `work hook edit-gate` with the mode off against `work hook question-open`; report both.
3. By hand in a real session: a deny is honoured in the session's permission mode; `NotebookEdit`'s path field.
4. Spec-drift check, then review lanes (Sonnet), fix what they find.
5. Commit. Push and open the PR only on your yes.
