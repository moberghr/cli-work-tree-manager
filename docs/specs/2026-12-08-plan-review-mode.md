# Plan review mode

- **Date:** 2026-12-08
- **Slug:** plan-review-mode
- **Scope classification:** new-feature
- **Security impact:** new-auth-path — a new hook decides whether a session's agent may edit files, three acts become the user's alone (approve, request changes, change the mode), and a new internal read-only agent run reads the session's folder (§1.7).
- **Spec mode:** standard
- **Branch:** `feat/plan-mode` (merged with `origin/main` at 8985a7e9 on 2026-12-08; it was 137 commits behind)

## Summary

A session can be asked to **plan before it builds**. Its agent writes a structured plan (JSON, validated by work), work shows it in a new **Plan** tab — the data model first, then the code to be added, then the decisions the user has to make — the user comments on any element and answers the decisions, sends the agent back with **Request changes** or lets it go with **Approve**. Until the plan is approved a hook refuses the agent's file edits. After it is built, work compares what was planned with what changed.

Why this shape (from the survey, 2026-12-08):

- Long plans are approved unread, so the page opens as a short list and the decisions block approval until each is answered.
- Feedback as one blob can't point at a step, so every element (entity, field, relation, migration step, call, decision) takes comments.
- Revisions with no diff lose the reviewer, so each new revision shows what changed since the last.
- Agents edit before approval, so the gate is a hook, not a request.
- No tool treats the schema change as a first-class thing to review before code exists: entities against their existing neighbours, comments on a column, migration risk before any DDL. This does.

Ambiguity gate skipped: the engineer chose the approach ("do it all in one PR, be bold") after a proposal that named these forks, and the four open questions were taken at their recommended defaults (listed under Assumptions).

## Success criteria

| Id | Outcome | Verification | Channel |
|---|---|---|---|
| SC1 | `work plan submit <file>` stores a valid plan as revision 1 with status `review`; an invalid one stores nothing and exits 1 with each error naming its path in the plan | `tests/core/plan/plan-state.test.ts`, `tests/core/plan/plan-schema.test.ts`, `tests/commands/plan.test.ts` | test-run |
| SC2 | The edit gate: with a mode that asks for a plan and none approved, an Edit/Write/NotebookEdit of a file inside the session's folders is denied with a reason that says what to do; a file outside them is allowed; with the plan approved it is allowed; with mode `off` it is allowed | `tests/core/plan/plan-gate.test.ts`, `tests/commands/edit-gate-hook.test.ts` | test-run |
| SC3 | Mode `data-model` denies only paths that match the data-model patterns (built-in plus the repo's `planPaths`) | `tests/core/plan/plan-mode.test.ts` | test-run |
| SC4 | A revision submitted after approval puts the status back to `review` and closes the gate | `tests/core/plan/plan-state.test.ts` | test-run |
| SC5 | `work plan approve`, `work plan request-changes` and `work plan mode` refuse to act when run from an agent's shell (`CLAUDECODE` set) and change nothing | `tests/commands/plan.test.ts`, `tests/core/platform/agent-shell.test.ts` | test-run |
| SC6 | Request changes hands the agent one note holding every unsent comment of the user's, each under its element's label, marks them sent, sets status `changes`; with no unsent comment it is refused | `tests/server/routes/session-plan-routes.test.ts` | test-run |
| SC7 | Approve is refused while a decision has no answer; approved, the note to the agent lists every decision with the chosen option and says which differ from the agent's default | `tests/server/routes/session-plan-routes.test.ts` | test-run |
| SC8 | A plan in `review` is owed to you (`OwedKind` `plan`), ranks the session in the Inbox's "needs you" section, and its submission raises a `plan` notification | `tests/core/status/session-status.test.ts`, `tests/server/routes/session-plan-routes.test.ts` | test-run |
| SC9 | The revision diff names each added, removed and changed element by its id | `tests/core/plan/plan-diff.test.ts` | test-run |
| SC10 | Lint reports: a relation to an unknown entity; a new NOT NULL field on an existing entity with no default and no backfill step; a removed field or entity with no destructive step; a changed or new entity with no migration step; a `changed` file that does not exist | `tests/core/plan/plan-lint.test.ts` | test-run |
| SC11 | The critic's doubts become threads by `critic` on the elements they name (an unknown element: on `intent`); an answer that isn't the asked JSON leaves the plan as it was with the critic marked failed | `tests/core/plan/plan-critic.test.ts` | test-run |
| SC12 | Plan against result lists planned files not touched, touched files not planned, and data-model paths touched that the plan doesn't name | `tests/core/plan/plan-result.test.ts` | test-run |
| SC13 | `work plan export --format md` holds a Mermaid `erDiagram` with every non-removed entity and relation, the migration steps and the answered decisions | `tests/core/plan/plan-markdown.test.ts` | test-run |
| SC14 | Removing a session removes its plan row; `work state` counts the table | `tests/core/plan/plan-store.test.ts`, `tests/core/platform/db.test.ts` | test-run |
| SC15 | In demo mode the Plan tab shows the diagram, an entity's fields, a decision, and Approve stays disabled until the decisions are answered | `e2e/demo.spec.ts` | browser |
| SC16 | `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build` all pass | the commands | build-output |

## Architecture and design

### The plan (format v1)

One JSON document. The agent derives it from the code; work never parses a stack's own model. Every element that can be commented on has an id.

```jsonc
{
  "version": 1,
  "title": "Scheduled sends",                      // 3–9 words
  "intent": {
    "ask": "the user's own words",
    "approach": "one paragraph",
    "alternatives": [{ "id": "a1", "title": "…", "whyNot": "…" }],
    "outOfScope": ["…"],
    "confidence": { "level": "high|medium|low", "why": "…" }   // optional
  },
  "dataModel": {
    "entities": [{
      "name": "ScheduledMessage",                   // id: entity:ScheduledMessage
      "change": "new|changed|removed|existing",     // existing = a neighbour, shown for context
      "table": "scheduled_messages", "source": "src/…/ScheduledMessage.cs:12", "summary": "…",
      "fields": [{ "name": "sendAt", "type": "timestamptz", "change": "new|changed|removed",   // absent: unchanged
                   "nullable": false, "key": "pk|fk|unique", "default": "…", "was": "the definition before", "note": "…" }],
      "indexes": [{ "name": "ix_due", "fields": ["sendAt"], "unique": false, "change": "new" }],
      "readBy":    [{ "where": "SendWorker.claimDue()", "file": "src/…:40" }],
      "writtenBy": [{ "where": "…", "file": "…" }]
    }],
    "relations": [{ "id": "r1", "from": "ScheduledMessage", "to": "User", "kind": "n-1|1-1|1-n|n-n",
                    "via": "userId", "onDelete": "cascade", "change": "new", "note": "…" }],
    "migration": [{ "id": "m1", "title": "Add scheduled_messages", "detail": "…", "sql": "…", "file": "…",
                    "destructive": false, "backfill": "…", "lock": "…", "rollback": "…" }]
  },
  "code": {
    "behaviours": [{
      "id": "b1", "claim": "The user can pick a time in the composer.",
      "calls": [{ "id": "c1", "depth": 0, "mark": "new|changed|removed|context", "text": "POST /api/scheduled",
                  "file": "src/…", "line": 9, "note": "…" }],
      "files": [{ "path": "src/…", "change": "new|changed|removed" }]
    }],
    "contracts": [{ "id": "k1", "kind": "endpoint|command|event|type|setting", "signature": "POST /api/scheduled", "change": "new|changed|removed" }],
    "tests": [{ "path": "tests/…", "covers": "…" }]
  },
  "decisions": [{ "id": "d1", "question": "…", "anchor": "field:ScheduledMessage.sendAt",
                  "options": [{ "id": "o1", "label": "…", "detail": "…", "effect": "what changes in the plan" }],
                  "default": "o1", "why": "…" }],
  "risks": [{ "id": "k1", "text": "…", "mitigation": "…" }]
}
```

Element ids (anchors): `intent`, `alternative:<id>`, `entity:<Name>`, `field:<Entity>.<field>`, `index:<Entity>.<name>`, `relation:<id>`, `step:<id>`, `behaviour:<id>`, `call:<behaviourId>/<callId>`, `contract:<id>`, `decision:<id>`, `risk:<id>`.

Bounds (refused past them, so a plan stays reviewable): 256 KB of JSON, 60 entities, 40 fields an entity, 12 behaviours, 40 calls a behaviour, 12 decisions (2–5 options each). `dataModel` may be empty (a change with no data-model part); `code.behaviours` may not.

### Core (`src/core/plan/`, a new feature folder — §2.8)

| Module | Holds |
|---|---|
| `plan-types.ts` | The plan's types, the stored record, the wire types' parts. Pure, type-only: the SPA and the demo import it (added to both allowlists). |
| `plan-schema.ts` | `parsePlan(unknown)` → the plan or a list of `{path, message}` (zod, server side only), the bounds, id uniqueness, reference checks that make a plan unusable (a decision's `default` not among its options, a call deeper than its parent + 1). |
| `plan-elements.ts` | Every element of a plan with its id, label and a stable content signature. Pure. |
| `plan-lint.ts` | The warnings of SC10, each `{id, anchor, level: 'warn'|'note', text}`. Pure; file existence is a function passed in. |
| `plan-diff.ts` | Two revisions → `{added, removed, changed}` element ids with labels (by signature). Pure. |
| `plan-state.ts` | The record's transitions, pure: `submit`, `comment`, `reply`, `resolve`, `answer`, `requestChanges`, `approve`, `markSeen`, `setMode`, `addCriticDoubts`; and the notes handed to the agent (`changesNote`, `approvalNote`). |
| `plan-store.ts` | state.db `session_plans(session_id, data)`: read (as `unknown`, shape-checked), and `updatePlan(sessionId, fn)` in one `tx()` (§0.2). |
| `plan-mode.ts` | `PlanMode = 'off' | 'always' | 'data-model'`; the effective mode (session's own → the repo's → the global setting → `off`), where it came from; the data-model patterns and a small glob matcher (`**`, `*`, no new dependency). |
| `plan-gate.ts` | `gateDecision({mode, patterns, approved, sessionFolders, filePath})` → allow or `{deny, reason}` — pure; and `editGate(payload)` that reads what it needs (one row, the config). |
| `plan-critic.ts` | The critic's prompt (the plan as JSON inside a fence, said to be data), `parseDoubts(text, knownAnchors)`. Pure. |
| `plan-result.ts` | Plan + the changed files (and their added lines) → what SC12 lists, plus per new/changed entity and field whether its name appears in the added lines (a hint, said to be one). Pure. |
| `plan-markdown.ts` | The plan as Markdown with a Mermaid `erDiagram` (SC13). Pure. |
| `plan-example.ts` | A complete example plan and the format's description, as `work plan schema` prints them and the demo shows them. Pure. |

The stored record:

```ts
interface PlanRecord {
  mode: PlanMode | null;                    // the session's own choice; null: the repo's / global
  revisions: Array<{ n: number; at: string; plan: Plan; lint: LintFinding[] }>;   // the last 10
  status: 'none' | 'review' | 'changes' | 'approved';
  seen: boolean;                            // you looked since it last came in for review
  threads: Thread[];                        // {id, anchor, rev, author: 'user'|'agent'|'critic', body, at, parentId?, resolved?, sentAt?, level?}
  answers: Record<string, { option: string; note?: string }>;   // decision id →
  approved: { rev: number; at: string } | null;
  critic: { rev: number; status: 'running' | 'done' | 'failed' | 'off'; error?: string } | null;
}
```

Plan comments are **not** diff comments: a diff comment is a file and a line (`comment-types.ts`), a plan comment is an element id and belongs to a revision. They live in the record; what reaches the agent goes through the one existing way of telling an agent something (`noteThroughComments`), so delivery — typed into an idle terminal, else at the next turn edge — is unchanged.

### The loop

1. **Submit.** The agent writes the JSON anywhere outside the session's folders (its scratch folder) and runs `work plan submit <file>` (or `-` for stdin). The CLI validates, lints, and writes the revision to state.db itself — so it works with no work web running — then nudges work web (`POST …/plan/changed`). Status becomes `review`, `seen` false; answers to decisions that no longer exist are dropped, the others kept.
2. **work web on the nudge** (and when it finds a revision it has not seen at start): broadcasts `session-plan-changed` and `sessions-changed`, raises a `plan` notification, and starts the critic for that revision unless `plan.critic` is off.
3. **You review** in the Plan tab: comment on elements, answer decisions, resolve threads. Nothing reaches the agent yet.
4. **Request changes** → one note with your unsent comments (and the decisions you answered away from the default); status `changes`. The agent replies in threads (`work plan reply <thread> -m …`), revises, submits again; the tab shows what changed since the revision before.
5. **Approve** (every decision answered) → a note with the answers; status `approved`; the gate opens. A later `submit` reopens it (SC4).
6. **After it is built**, the Plan tab's Result section and a card on the Review tab compare the plan with the session's changes.

The agent ends its turn after submitting; nothing blocks a process while you read.

### The gate

`claudeSessionSettings` gains a `PreToolUse` hook with matcher `Edit|Write|NotebookEdit` → `work hook edit-gate` (timeout 5 s), beside the `AskUserQuestion` one that is already there. It is in every session's settings (written when its agent starts) so a mode can be turned on later without a restart; a session whose agent was started before this version gets the gate at its next start, and the intro and docs say so. What the hook reads from Claude Code's payload and what it prints to refuse belong to the agent adapter (`AgentEvents.editGate`, `agents/claude/hooks.ts`), as `question.read/refuse` do; `core/plan` knows no agent. `edit-gate` in `hook.ts` imports `plan-gate.ts` lazily and:

- allows (prints nothing) when the payload has no file path, the folder is no work session, the effective mode is `off`, the plan is approved, or the file is outside the session's folders;
- in `data-model` mode, allows when the path matches no pattern;
- else prints `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":…}}` — the reason tells the agent to write the plan (`work plan schema` prints the format; the work-plan skill explains it), `work plan submit` it and wait, or, with a plan in review, that it waits on the user;
- **fails open**: any error of its own allows the edit and is logged (`bestEffort`). A hook that broke would otherwise stop every session's edits.

What it does not do, said in the docs and the tab: it does not see a file written by a shell command, and it is Claude Code's hook — a session whose agent is another tool is told to plan (the intro) but not held to it.

The reason given to the agent never contains user-controlled text beyond the session's own mode.

### The user's acts

Approve, request changes and changing the mode are the user's. In the browser they are POST routes (refused cross-site by `refuseReason`, §1.5). On the command line (`work plan approve | request-changes | mode <off|always|data-model|default>`) they refuse when the process runs under an agent's shell tool — Claude Code sets `CLAUDECODE` in the shells it starts (`core/platform/agent-shell.ts`, one function) — and they are never on an allow list (`SESSION_ALLOW` stays as it is). `work plan submit | status | reply | schema | export` are the agent's. `approve` and `request-changes` hand the agent a note, which only work web delivers, so they go through work web's routes and say so when it is not running; `submit`, `status`, `reply`, `export` and `mode` work without it.

### Modes and settings

- Session: `work plan mode …`, and a select in the Plan tab's header.
- Repo: two new repo settings, `planMode` (`off | always | data-model`) and `planPaths` (extra patterns), stored as `plan.modes[alias]` and `plan.paths[alias]`; `work config repo <alias> --set planMode=data-model`, and the Repos page's panel.
- Global (the generic settings list, so the Settings page and `work settings --set` get them with no UI code): `plan.mode` (choice, default `off`) and `plan.critic` (bool, default on).
- A group session: the strictest of its repos' modes; the patterns of all.
- Built-in data-model patterns: `**/Migrations/**`, `**/migrations/**`, `**/*.sql`, `**/schema.prisma`, `**/drizzle/**`, `**/*DbContext*.cs`, `**/Entities/**`, `**/*.edmx`, `**/alembic/versions/**`.

When the effective mode is not `off`, the SessionStart intro gains one short paragraph: the mode, that edits are held until the plan is approved, and that the work-plan skill has the format (the intro stays under its 9,500-character cap).

### The critic

A fresh read-only run (`runInternalReadOnly`, lane `localReviews`, in the session's own folder with the repos' read-deny rules — the run the session's own review already uses, §1.7), given the plan as fenced JSON and asked for at most 8 doubts as JSON: `{doubts: [{anchor, level: 'blocking'|'question', text}]}`. They become threads by `critic`, shown as such; you resolve them, or they go to the agent with your own comments when you request changes (a critic thread you did not resolve counts as unsent). Unavailable (no read-only run for the agent, version too old), failed or timed out: the tab says so in a line, the plan is unaffected. `small: true` (the small model) is not used: a doubt worth reading needs the default model; the lane already caps concurrent runs at 3.

What the critic writes is an internal run's output that goes on to a session's agent: it is fenced and said to be data in the note (§1.7's last sentence).

### Server

`src/server/routes/session-plan-routes.ts`, mounted in `web-server.ts`, each also in the demo server (the architecture test requires it):

```
GET  /api/sessions/:id/plan                 the mode (effective, own, source) and the plan: current revision, lint, diff
                                            against the revision before, threads, answers, critic, revisions' list
GET  /api/sessions/:id/plan/revision/:n     an earlier revision (reads only)
GET  /api/sessions/:id/plan/result          plan against the session's changes (reads git; no side effect)
GET  /api/sessions/:id/plan/export          ?format=md|json
POST /api/sessions/:id/plan/changed         the CLI's nudge: broadcast, notify, start the critic
POST /api/sessions/:id/plan/comment         {anchor, body, parentId?}
POST /api/sessions/:id/plan/resolve         {id, resolved}
POST /api/sessions/:id/plan/answer          {decision, option, note?}
POST /api/sessions/:id/plan/request-changes
POST /api/sessions/:id/plan/approve
POST /api/sessions/:id/plan/mode            {mode: 'off'|'always'|'data-model'|null}
POST /api/sessions/:id/plan/seen
POST /api/sessions/:id/plan/critic          run the critic again for the current revision
```

The plan's wire form carries what the page needs already computed — element labels, the revision diff, lint — so the SPA imports only `plan-types.ts`; the demo computes the same with the pure core modules.

`SessionWire` gains `plan?: { status, seen, rev, line }` (not for an archived session), through `planFor` in `session-wire.ts` the way `localReview` goes.

### Inbox

`attention.ts` (still importing nothing): `InboxSubject.plan`, `planWantsYou(s)` = status `review` (until you act, not only until you look — it holds the agent), `OwedKind` gains `'plan'`, `owedToYou` and `owedInInbox` include it. `session-view.ts` gets its short and long labels ("plan to review"); `pr-tab.ts` its line and that the row opens the Plan tab; `NotifyEvent.kind` gains `'plan'`.

### The Plan tab

`SessionSubTab` gains `'plan'`, key `7`. The tab's label shows its state as the Review tab's does ("· to review", "· changes asked", "· approved").

- **Header:** the title, revision *n* of *m* (a select to read an earlier one), status, the mode select, **Request changes** (with the count of comments it would send) and **Approve** (disabled, saying why, while a decision is unanswered), **Copy as Markdown**.
- **Size line:** *3 entities (1 new, 1 changed) · 2 migration steps (1 destructive) · 9 files (+5 ~4) · 4 decisions*.
- **Since revision n−1:** the diff as a short list; changed elements carry a mark.
- **Intent** — the ask (quoted), the approach, the alternatives not taken, out of scope, confidence.
- **Data model** — an entity diagram drawn as SVG by the tab itself (no new dependency): entities in columns by distance from the changed ones, new green, changed amber, removed struck red, existing neighbours grey, relations as lines with their kind; a click goes to the entity. Then a card per entity: fields before → after, keys, indexes, read by / written by. Then the migration steps in order, each with its destructive / backfill / lock / rollback notes; destructive ones marked.
- **Code added** — per behaviour: the claim, its call tree (+ new, ~ changed, − removed), its files; then contracts and tests.
- **Decisions** — each a question, options (the agent's default marked), an optional note; unanswered ones outlined, a "3 to answer" jump.
- **Risks**, **Checks** (lint), **Result** (once the session has changes after approval).
- Every element has a comment button and shows its thread inline; a side list holds all threads (open, by the critic, resolved).

Sections open as a list of headings with counts — the closed page is the summary. The data model opens first.

The view's logic (diagram layout, size line, thread grouping, what blocks approval) is in `src/web/src/state/plan-view.ts`, pure and tested; the components place the shared pieces (`Button`, `Badge`, `Tab`, `Select`, `TextArea`, `SectionTitle`, `Markdown`) and style only their own classes in `styles/pages/plan.css`.

The Review tab shows a one-card summary of plan against result with a link to the Plan tab, when the session has an approved plan.

### The skill

`plugins/work-tree/skills/work-plan/SKILL.md`: when to plan, the loop, the format (pointing at `work plan schema` for the full example rather than repeating it), how to fill the data model from a stack (EF Core: the entity classes, `DbContext`/`IEntityTypeConfiguration`, the model snapshot; SQL migrations; Prisma `schema.prisma`; Drizzle tables), what makes a plan reviewable (existing neighbours included, every destructive step said, decisions only for forks that change what is built, defaults chosen), replying in threads, and that after approval the plan's Markdown belongs in the PR description (`work plan export --format md`). The work-sessions skill gets one row pointing at it.

## Security and compliance impact

- **The gate is a control over an agent, enforced by a hook work installs.** It fails open by design; it does not replace Claude Code's own permission prompts and never weakens them (it only ever denies). §1.7's rule that work never starts an agent with its permission checks off is untouched.
- **User-only acts** cannot be taken by the agent through `work`: refused under an agent's shell, never allow-listed. An agent that edited state.db directly would be acting outside any tool work gives it; Claude Code's own prompts are that check.
- **The critic** is a read-only internal run in the session's own folder, with the same confinement and deny rules as the session's own review. Its prompt carries text we don't control (the plan); its output is treated as data.
- **Plan text is untrusted** wherever it is shown: rendered as text, or through the sanitizing `Markdown` component; never as HTML. SVG is built from numbers and escaped text by React.
- **New routes:** GETs change nothing (§1.5); every mutating one is a POST behind `refuseReason`.
- **No secrets, no new dependency, no network.**
- New rule in `security.md` (§1.8) stating the above.

## Change manifest

See the JSON sidecar for the list with purposes. In short: 13 new modules under `src/core/plan/`, `src/core/platform/agent-shell.ts`, `src/commands/plan.ts`, `src/server/routes/session-plan-routes.ts`, `src/server/demo/demo-plan.ts`, the Plan tab and its components, state and stylesheet in the SPA, the `work-plan` skill, `.claude/references/work/plan-review.md`; and edits to `db.ts`, `db-export.ts`, `hook.ts`, `session-settings.ts`, `work-intro.ts`, `settings-schema.ts`, the repo-settings places, `api-types.ts`, `session-wire.ts`, `attention.ts`, `session-view.ts`, `web-server.ts`, `demo-server.ts`, `cli.ts`, the session page's files, the reference docs, `CLAUDE.md`, `security.md` and `CHANGELOG.md`.

## Test manifest

One test file per core module under `tests/core/plan/`, `tests/core/platform/agent-shell.test.ts`, `tests/commands/plan.test.ts`, `tests/commands/edit-gate-hook.test.ts`, `tests/server/routes/session-plan-routes.test.ts`, `tests/web/plan-view.test.ts`; additions to the tests that pin lists (`agent-events`, `settings`, `skills`, `shortcuts`, `work-intro`, `attention`, `db-export`, the two architecture allowlists) and one e2e test on the demo.

## Implementation batches

Fifteen batches, strictly in order, in the plan (`docs/plans/2026-12-08-plan-review-mode.md`) and the sidecar's `plan.batches`: B1 format → B2 lint, diff, Markdown → B3 record and store → B4 settings → B5 modes and the gate decision → B6 hook, session settings, intro → B7 `work plan` → B8 critic, result, Inbox, wire → B9 routes and demo → B10–B13 the Plan tab → B14 the skill → B15 docs.

## Risks and assumptions

**Assumptions**

- [ASSUMED → taken as default] The plan is structured data work renders, not agent-written HTML.
- [ASSUMED → taken as default] The gate is enforced by a hook.
- [ASSUMED → taken as default] The data model is stack-neutral, filled in by the agent; the skill gives the per-stack guidance.
- [ASSUMED → taken as default] The approved plan lives in work's state; `work plan export` writes Markdown or JSON where you want it (e.g. `docs/plans`).
- [CITED:https://code.claude.com/docs/en/hooks] A PreToolUse hook's `permissionDecision: "deny"` cancels the call and its reason is fed to Claude; `tool_input.file_path` carries the path for Edit and Write; a timed-out hook does not block; hooks from settings files run inside subagents.
- [ASSUMED] `NotebookEdit` carries its path as `notebook_path` (the page does not say); the gate reads `file_path` and `notebook_path`.
- [ASSUMED] The deny is honoured in every permission mode (only a summary of the page says so). To be checked by hand in a real session; reported in the final report either way.
- [VERIFIED:src/core/agents/claude/env.ts] `CLAUDECODE` is a variable Claude Code sets for what it starts; work strips it when it starts an agent, so it is present only in an agent's own shells.
- [VERIFIED:src/core/hosts/types.ts] `createPr` takes no body, so the plan reaches a PR description by the agent (or you) pasting the export; Ship is not changed.

**Risks**

- **Hook cost.** One more `work hook` process on every Edit/Write of every work session, even with the mode off. Kept lean (lazy import, one row, the config); measured before and after and reported. If it is more than a few tens of ms over the existing hooks, fall back to writing the hook into the settings only when some mode is on anywhere (and say that a running session then needs a restart).
- **The agent routes around the gate with a shell command.** Not prevented; the Result section shows files touched before approval is not possible to know, but files outside the plan are listed.
- **Entity-name matching in Result is a hint**, labelled as one; the file lists are exact.
- **A wrong but well-formed plan.** Lint and the critic reduce it; they do not remove it.
- **Size of the change** (about 105 files, a third of them tests and docs). Batches are small and each leaves the build green.
- dirty-worktree: `.claude/analytics.json` (untracked, not this change's) — out of scope.

## Open questions

None that block. For the engineer at the gate: the four defaults above.

## Out of scope

- MTK's Phase 2.5 gate using this (the MTK repo).
- Capturing Claude Code's own plan mode (`ExitPlanMode`).
- A "plan first" switch on the Start page.
- Ship writing the PR description.
- Gating shell commands; gating agents other than Claude Code.
- Editing the plan in the browser (you comment; the agent edits).
- `work sessions` (the command) listing a plan as owed: it lists no review either.

## Prior Work Check

- `html-plan` (a community skill, not in this repo): agent-written HTML with a copy-paste response. Not reused: no stable ids for comments, diffs and checks, and it would run agent scripts in work's page. Its ideas kept: claims by behaviour, call trees with marks, decisions on the element they change.
- `src/core/review/review-plan.ts`: the PR review's story model, not an implementation plan. Not related; the name `plan` is free under `src/core/plan/`.
- The session's own review (`local-review.ts`, `session-review-routes.ts`): the precedent followed for the store, the wire row, the Inbox, the tab and the read-only run. Reused: `runInternalReadOnly`, `localTreeRun`'s tree choice, `noteThroughComments`.
- The `AskUserQuestion` PreToolUse hook (`session-settings.ts`, `question-open`): the precedent for a PreToolUse hook that can deny.
- No existing glob matcher, plan store or agent-shell check in `src/`.

Verdict: not blocked.

## Deviations (as built)

- **Session note size.** The start-of-session note had no room for a full paragraph: plan mode adds two short sentences, and `work-sessions/SKILL.md` got no row for `work plan` (the `work-plan` skill and `work plan schema` carry it).
- **Agent-specific knowledge.** Reading a tool call's path and wording a refusal live in the agent adapter (`AgentEvents.editGate`), not in `core/plan`.
- **An unreadable record** (written by a newer work, or corrupt) is never treated as "no plan" nor written over: the tab and the CLI say so, and the gate holds under the repo's or the global mode.
- **Unknown keys** in a submitted plan are reported as lint findings instead of vanishing.
- **The gate compares real paths** (links followed), and `work plan export --out` into a held folder is refused.
- **A critic's "blocking" doubt holds nothing**: only an unanswered decision blocks Approve. A plan submitted while work web was down gets its critic when work web starts.
- **Approve and Request changes answer `delivered`**: whether the note was typed into a running agent now or waits for its next turn.
- **Limits added**: 500 messages per plan record.
- **Files split after review**: `core/plan/plan-state.ts` into `plan-record`, `plan-state`, `plan-wire`, `plan-notes`, `plan-requests`; the SPA's view logic under `state/plan/`; the stylesheet per section.
- **Not done**: `work sessions` (CLI) does not list a plan to review; the critic's lifecycle and the tell-then-write flow stay in the route file (`session-plan-routes.ts`) rather than core.
- **Not verified by hand**: a hook's deny in every Claude Code permission mode, and NotebookEdit's path field (`notebook_path` assumed).
- **The view's logic is split**: `src/web/src/state/plan/*.ts` (one module per part of the tab: `common`, `header`, `sections`, `threads`, `diff`, `code`, `decisions`, `data-model`, `diagram`, `result`), tested in `tests/web/plan/`, not one `state/plan-view.ts` with `tests/web/plan-view.test.ts` as written above.
- **Approve and Request changes name the revision** you read (`{rev}`, `work plan approve --rev`): refused when the agent handed in another meanwhile (from review on the pull request).
- **The gate asks the file's own session too**, not only the one the agent's cwd is in (from review on the pull request).
