# Per-repo setup and archive scripts

Date: 2026-12-10 · Scope: new-feature · Spec mode: extended · Branch: `feat/repo-scripts` (from `docs/readme-and-site-refresh`)

Design approved by the user as an html-plan (all five decisions kept as proposed). Ambiguity gate skipped: every fork was answered there.

## Summary

A repo can have a **setup script** and an **archive script**, set in your own config (Repos page, `work config repo`).
work runs the setup script in each worktree it newly makes, after `copyFiles`; the session's agent starts when the script stops.
work runs the archive script before it removes a worktree. A session shows the setup run (chip, log, Run again), and `work script` does the same from the command line.

Decisions (answered):

| | |
|---|---|
| Where a script comes from | Only your config (`setupScripts` / `archiveScripts`, keyed by alias). Never a file work finds in the repo. |
| Agent and setup | The agent starts when the setup script stops. |
| Failed setup | The agent starts anyway and its prompt says what failed and where the log is. |
| Setup time limit | 15 minutes. Archive script: 2 minutes. |
| Failed archive script | The archive continues, with a warning. |

## Requirements

- The system shall take a setup or archive script only from the user's config (`setupScripts[alias]`, `archiveScripts[alias]`).
- When a call makes a new worktree for a repo that has a setup script, the system shall run that script in the worktree folder after `copyFiles`.
- When a call opens a worktree that already exists, the system shall run no script.
- While a setup script of a session runs, the system shall not start that session's agent.
- When the setup run of a session ends, the system shall start the agent that waited on it.
- If a setup script exits with a code other than 0, then the system shall start the agent with a note that names the repo, the exit code and the log.
- If a setup script runs longer than 15 minutes, then the system shall stop its process tree and record the run as failed.
- If an archive script runs longer than 2 minutes, then the system shall stop its process tree and continue the archive.
- When the system is about to remove a worktree of a repo that has an archive script, the system shall run that script in the worktree folder first.
- If an archive script exits with a code other than 0, then the system shall complete the archive and report a warning.
- When the system keeps the worktree of an archived session, the system shall run no archive script.
- The system shall pass session values to a script only as environment variables.
- When work web starts and finds a setup run recorded as running by an earlier process, the system shall mark it failed and start its pending agent with the note.
- The system shall keep `work script --run`, `work script --stop` and `work config repo --set` off every allow list.

## Success criteria

- **SC1** `setupScript` / `archiveScript` are repo settings: read, validated (text), written to `setupScripts[alias]` / `archiveScripts[alias]`, shown and set by `work config repo` and the Repos page.
- **SC2** `runSetup` runs each repo's setup script of a session in that repo's folder, one after another, with `WORK_ROOT`, `WORK_WORKTREE`, `WORK_SESSION_ID`, `WORK_BRANCH`, `WORK_REPO`, `PORT`, `WORK_PORT` in the environment and nothing interpolated into the command; a failed repo does not stop the next; the log has a header and an exit line per repo.
- **SC3** A run is recorded in `script_runs` (`running` → `done` | `failed`), one row per session, removed by `purgeSessionRows`; its log is in `sessionStatePaths`. A `running` row whose process is not ours any more reads as `failed` (interrupted).
- **SC4** A script that passes its time limit has its process tree stopped and is recorded `timedOut`; `stopSetup` stops a running one only after the same-boot / same-executable check (§1.6).
- **SC5** While a session's setup runs, no path starts its agent: `ensurePty` refuses with the setting-up reason, and `startSessionWithPrompt` returns `'after-setup'` at once and the agent starts when the run ends, with the failure note after a failed run. With no setup script nothing changes.
- **SC6** Setup runs only for worktrees made in that call, started by `createInProcess` / `createInChild` in the calling process (so the app's New worktree, Restore, Fork, Jira watch and Fix it myself all get it), by `session-repo-routes.ts` for Add a repo (that repo only), awaited by `work fork` and `work add-repo`, skipped by `work move import`. Opening an existing worktree runs none. It never runs inside a 5-minute child.
- **SC7** `work tree` (not `--setup-only`) runs the setup script in the foreground, shows its output, then launches the agent; a failure is a warning, not an exit.
- **SC8** A pending agent start survives nothing silently: on work web start, a `running` row from an earlier process is stopped if still ours, marked failed (interrupted), and its pending prompt is started with the note.
- **SC9** `GET /api/sessions/:id/setup`, `GET …/setup/log`, `POST …/setup/run`, `POST …/setup/stop` exist; mutating ones are POST and broadcast `setup-changed`; `work script [--log|--run|--stop|--json]` uses them.
- **SC10** The session page shows a setup chip (running / done / failed, with the failing repo), a log link, Stop while running and Run again otherwise; hidden when the session's repos have no setup script and no run.
- **SC11** Archive runs each repo's archive script after the removal verdict and before `saveIgnored` / `removeWorktree`, only when the verdict says the worktree goes; a failure or timeout becomes `ArchiveOutcome.warnings`, returned by the route, and the archive completes. A running setup is cancelled first (its pending start dropped).
- **SC12** Plain `work remove`, Cleanup delete of a tracked session and `DELETE /api/sessions/:id/worktree` cancel a running setup and run the archive script once before `teardownWorktree`; `work remove --worktree-only` (Archive's child) runs none.
- **SC13** `work script --run|--stop` and `work config repo --set` are on no allow list (`ASSISTANT_ALLOW`, `SESSION_ALLOW`), asserted in `tests/core/agents/assistant.test.ts`; `script_runs` is in the export list (`db-export.ts`); the demo has the routes as stubs (`demo-separation.test.ts`).
- **SC14** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build` pass.

## Architecture and design

Revised after the plan-gap review (8 blocking findings, all folded in below).

**Core (`src/core/worktree/repo-scripts.ts`, new)** — the only place that runs a script. Patterned on `startDev` (`dev-server.ts:141`): `spawn(entry.command, { shell: true, cwd, detached on POSIX, windowsHide, stdio to the log, env: shellEnv(...) })`. The command is the user's own config text, as `devCommands` and `statusHooks` are; values travel in the environment only (§1.1). `tests/architecture/program-path.test.ts` names this file and expression among the allowed shell starts.

- `scriptsFor(kind, session, config, only?)` → `{ alias, command, cwd, root }[]`.
- `runSetup(session, config, opts?: { only?: string[]; onOutput? })` → `Promise<ScriptRun>`. Single flight per session. Writes `~/.work/scripts/<id>-setup.log` and the `script_runs` row (inside `tx()`, never across the await).
- `setupState(id)` (a `running` row whose process is not ours reads `failed`, interrupted), `isSettingUp(id)`, `setupLogTail(id)`, `setupFailureNote(run)`.
- `stopSetup(id)` — the user's Stop: the run ends `failed`, and what waits on it starts with the note. `cancelSetup(id)` — archive, delete, purge: the run is stopped and its pending start is dropped.
- `setPendingStart(id, { prompt, images })` and `setSetupStarter(fn)`: when a run ends in this process, its pending start is handed to the starter (wired to `startSessionWithPrompt`).
- `interruptedSetups()` — rows left `running` by an earlier process.
- `runArchiveScripts(session, config)` → `string[]` warnings. Log `~/.work/scripts/<id>-archive.log`. No row.
- `SETUP_TIMEOUT_MS = 15 min`, `ARCHIVE_TIMEOUT_MS = 2 min`.

```ts
export interface ScriptRun {
  state: 'running' | 'done' | 'failed';
  pid?: number;
  image?: string;           // processName(pid), for §1.6
  startedAt: string;
  endedAt?: string;
  interrupted?: boolean;
  stopped?: boolean;
  repos: { alias: string; command: string; exitCode: number | null; timedOut?: boolean; seconds?: number }[];
  /** The agent start that waits on this run. */
  pendingStart?: { prompt: string; images?: string[] };
}
```

**Setup starts where worktrees are made.** `setupWorktree` reports `created: string[]` (aliases whose worktree this call made); the `--setup-only` child prints it with its warnings. `createInProcess` and `createInChild` (`setup-child.ts`) take `setup: 'background' | 'await' | 'none'` (default `background`) and, after the worktree exists, start `runSetup` for `created` in the calling process — never in the child. So every caller that creates through them gets setup with no change: `POST /api/worktrees`, Restore (`ship-routes.ts`), Fork, Jira watch (`jira-watch-routes.ts`), Reviews' Fix it myself (`review-deps.ts`, `review-fix.ts`). CLI callers whose process ends await it: `work fork` (`commands/fork.ts`, `await`), `work tree` (foreground, output shown). `work move import` passes `none` (many sessions at once; the chip's Run again is there). Add a repo: `session-repo-routes.ts` starts setup for the new repo after its 5-minute child returns `created`; the CLI `work add-repo` awaits it.

**The agent waits, in one place.** Two guards make "no agent while setup runs" true for every start path:

1. `noClaudeBecause` (`core/archive/archiving.ts:68`, read by `ensurePty`) refuses while `isSettingUp(id)`: "Setting up: the agent starts when the setup script ends." This covers the Terminal tab, `work start`, wake-ups — across processes, since it reads the row.
2. `startSessionWithPrompt` (`core/sessions/session-start.ts`): while a setup run of this process is running for the session, it records the prompt as the run's pending start and returns the new outcome `'after-setup'` at once (callers that await it do not hang). When the run ends, the starter starts the agent with the prompt, plus `setupFailureNote` when it failed. If the run belongs to another process (a `work tree` in a terminal), the start is refused by guard 1 with that reason.

Because of guard 1 no agent can already be running when the pending start fires for a new session, so the "queued, never typed" path of `startSessionWithPrompt` is not relied on.

On start, work web sweeps `interruptedSetups()`: stops what is still ours, marks it failed, and starts its pending start with the note (SC8).

**Archive.** `archiveSteps` gets two optional deps: `cancelSetup` (beside `stopDev`) and `runArchiveScript` (inside the `verdict.ok && runningThere.length === 0` branch, before `saveIgnored`). `ArchiveOutcome` gains `warnings?: string[]`, which `ship-routes.ts` returns (the client already shows a route's `warnings` in a toast). If git then refuses the removal, the worktree is kept as today and the warning says the script already ran. Outside Archive the script runs before `teardownWorktree` in exactly three places: plain `work remove` (`remove.ts:88`, not the `--worktree-only` branch at `:57` that Archive's own child uses), Cleanup delete of a tracked session (`cleanup-deps.ts:181`; an untracked folder has no session and runs none), and `DELETE /api/sessions/:id/worktree` (`worktree-routes.ts:305`). Each of those, and `purgeSession` (`session-store.ts`, beside the dev-server stop), calls `cancelSetup` first.

**Web.** `SetupChip.tsx` beside `DevChip` in `SessionDetail.tsx`; two `SettingInput`s in `RepoSettings.tsx`. The demo server gets stub setup routes and the two keys in `demo-settings.ts` (it runs nothing).

## Security and compliance impact

`security_impact: requires-audit-trail` — a new path that runs commands on the user's machine.

- The command source is the user's config only; nothing in a repo or a branch can add or change one (decision 1).
- No user/branch/path value is interpolated into the command (§1.1); `shellEnv` keeps a bare name PATH's on Windows.
- Killing a remembered pid checks boot and executable first (§1.6).
- `work script --run|--stop` make a session's processes start/stop: never pre-allowed, added to security.md §1.7's list. `work config repo --set` stays off every allow list (it can now set what runs).
- Mutating routes are POST behind `refuseReason` (§1.5); the GET routes have no side effects.
- Core and server do not print (§2.7): output goes to the log file; the CLI prints.

## Constitution Check

- **§0.1 / §2.5** every new relative import ends in `.js`.
- **§0.2 / §5.2** the `script_runs` read-then-write (single flight, state changes) is inside one `tx()`, never held across the `await` on the script.
- **§0.3 / §2.3** React only in `SetupChip.tsx` under `src/web/`.
- **§0.4 / §1.1** the script is the user's own config text run by a shell, as `devCommands` is (dev-server-preview.md); no branch, path or id is interpolated — they go in `env`. Git calls stay argv.
- **§1.5** mutating setup routes are POST behind `refuseReason`; GET state/log have no side effects.
- **§1.6** `stopSetup` and the interrupted sweep check boot time and executable before a kill (`sameRun`).
- **§1.7** `work script --run|--stop` added to the never-pre-allowed list; a script's output shown to an agent in the failure note is the log's path and exit code only, not its text.
- **§2.1 / §2.7** the runner is core; routes and commands are thin; core and server report, never print.
- **§2.4** the agent is still started only through the PTY host (`startSessionWithPrompt`).
- **§2.8 / §4.2** `src/core/worktree/repo-scripts.ts`, test mirrored at `tests/core/worktree/`.
- **§4.6** tests that start real processes record pids and sweep them with `killTree`.
- **§5.5** `script_runs` keyed by `session_id`, deleted in `purgeSessionRows`; rows parsed as `unknown` and shape-checked.
- **ship-archive.md §** Restore still means "as if it had never been archived": Archive saves and Restore brings back the same things; setup runs again only because the folder was made again.
- No exception to any rule is taken.

INVEST+C: scored against the Claude-ready checklist in the gate summary.

## Change manifest

See the JSON sidecar (`2026-12-10-repo-scripts.json`).

## Test manifest

See the sidecar's `test_manifest`; each success criterion maps to at least one test file there.

## Implementation batches

B1 settings in core · B2 settings fronts · B3 runner · B4 setup where worktrees are made · B5 the agent waits · B6 routes and `work script` · B7 chip · B8 archive script · B9 docs. Three files are touched by two batches on purpose, each with a dependency edge: `api-types.ts` (B1, B6), `web-server.ts` (B5, B6), `worktree-routes.ts` and its test (B5, B8). Detail in `docs/plans/2026-12-10-repo-scripts.md`.

## Risks and assumptions

- **Terminal during setup** shows the setting-up reason instead of starting the agent (guard 1). A session made with no prompt starts when the user opens it after setup.
- **work web restarts mid-setup.** Handled as interrupted (SC8); the script is not resumed.
- **The archive script runs, then git refuses the removal.** The worktree is kept as today; the warning says the script ran. Accepted.
- **Windows.** `shell: true` is `cmd.exe`; a POSIX-only script fails with its own error in the log.
- **Long installs hold the agent** up to 15 minutes. Accepted (decision 2); Stop ends the wait and starts the agent with the note.
- **dirty-worktree:** `.vitest/` is untracked and not part of this change.
- A `--setup-only` child from an older build prints no `created`: treated as nothing new (no setup).
- Rollback: unset the two config maps; nothing runs without them.

## Open questions

None.

## Prior Work Check

No existing capability runs a per-repo command at worktree creation or removal: `copyFiles` only copies, `devCommands` is started by hand, `statusHooks` fire on status changes. `startDev`/`stopDev`/`devLogTail` (`dev-server.ts`) are the pattern to follow, and `sameRun`, `shellEnv`, `processName` are reused, not duplicated. Verdict: CLEAR.
