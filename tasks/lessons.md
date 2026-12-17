# Lessons

> Team-wide lessons captured during /mtk workflows.

## Don't gate an action on a state transition you read from a field with a non-obvious default
- **What happened:** Idle notifications were gated on `!pty.idle` read before `setIdle(true)`. `PtySession._idle` defaults to `true`, so a session whose first hook event was `Stop` (no preceding `prompt_submit`) had `wasIdle === true` and the first notification was silently dropped.
- **Rule:** When firing on a transition, track the decision in state you own (here a per-session `Set` cleared on the opposite event) rather than inferring it from another component's field whose initial value you don't control.
- **Why it matters:** The feature's whole purpose (alert when a background session finishes) failed exactly in the common "started already running" path.
- **When it applies:** Any "notify/act once per edge" logic layered on top of pre-existing status state.

## Worktree dev setup: `npm ci`, don't symlink node_modules across diverged branches
- **What happened:** Symlinking the parent checkout's `node_modules` into a fresh worktree produced phantom `tsc` errors (`Cannot find module 'hono'/'zod'`) because the parent predated deps added by a newer merged PR.
- **Rule:** Run `npm ci` inside a new worktree instead of symlinking, unless you've confirmed `package.json` is identical to the source of the linked `node_modules`.
- **When it applies:** Any background-session worktree isolation where the base branch is ahead of the working checkout.

## Control-char regexes: write `\uXXXX`, not raw bytes
- **What happened:** Typing a literal control-character range into a regex via the editor embedded raw bytes, making the line un-matchable for later edits and unclear in review.
- **Rule:** Always express control-character classes as explicit escapes, e.g. `/[\u0000-\u001f\u007f]/g`.

## Test files escape `tsc` — type-check them explicitly
- **What happened:** A subagent-written test (`tests/core/status/status-hooks.test.ts`) had real type errors (untyped `vi.fn()` mock spread into, then `mock.calls[0][1]` indexed). `npx tsc --noEmit` passed and `vitest` passed too, so it looked green — but the editor/LSP flagged it. Root cause: `tsconfig.json` has `"exclude": ["tests"]`, and vitest transpiles via esbuild without type-checking.
- **Rule:** A green `tsc` + green `vitest` does NOT mean the tests are type-correct. When a test mocks a function and inspects `mock.calls`, give the `vi.fn()` a variadic signature (`vi.fn((..._a: unknown[]) => ...)`). To verify a test's types, run `tsc` against a temp config that `include`s the test (`{ "extends": "./tsconfig.json", "include": ["src/**/*", "<the.test.ts>"] }`).
- **Why it matters:** Type bugs in tests rot silently and mislead future readers about the contract under test.
- **When it applies:** Any repo where `tests/` is excluded from the typecheck config (this one) — especially for subagent-authored tests.
- **Since:** this repo now type-checks its tests: `npm run typecheck` runs `tsc -p tests/tsconfig.json` (CI too), so the temp-config step is not needed here. The rule still holds for a repo whose typecheck leaves its tests out.

## Claude transcripts repeat a message's usage on every content-block line
Claude Code writes one JSONL line per content block of one API message, each carrying the same `message.usage`; summing per line overcounts tokens. Count a message once by `message.id` (`ConversationEntry.message`), and read `<conversation>/subagents/agent-*.jsonl` too (`usageFiles`) — subagents were ~28% of output here. Applies to any new token or cost figure read from transcripts.

## A read path must not create ~/.work
`getConfigDir()` makes `~/.work` as a side effect; postinstall (the skills install) must write nothing there (`tests/functional/postinstall-real.test.ts`). A lookup that only reads config — a cache, an account list — takes the path from `configDirPath()`, never `getConfigDir()`. Unit tests don't catch it (temp HOMEs); only the functional test that runs the built postinstall does — run `tests/functional` after a change that touches what installs or config reads.

## 2026-12-10 — repo scripts (setup and archive)
- A new component on a page breaks every test whose module mock of `api/panes.js` lacks the calls it makes: run the page's own test file in the batch that adds the component.
- `plugins/dirigent/skills/dirigent-sessions/SKILL.md` has a 9,500-character guard test; shorten the text, never the limit.
- A feature that runs a command "in the session's folder" must exclude a repo's own checkout at the source (`isOwnCheckout`), not rely on the later teardown refusing.
- A guard added to `ensurePty` does not cover `work attach` (it calls the host's spawn directly): check every direct `host.spawn` caller.
- Take a queued item out of its row only after the thing it starts has settled; "delete, then hand over" loses it on a crash.
- New tests that run shell commands use the node-probe pattern (`"${process.execPath}" probe.cjs`), not `$VAR`/`sleep`: CI runs on Windows.
