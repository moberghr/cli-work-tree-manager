# Changelog

Notable changes per release. Releases up to 1.16.0 are described in the
[GitHub Releases](https://github.com/moberghr/dirigent/releases).

## 3.0.4 — 2026-12-18

- **A switch carries on a turn the usage limit stopped.** A session whose turn had ended on an API error — the usage limit mostly, also a login or billing error, an overloaded or failing API, a network error — and that nothing happened in since is told to continue after Claude account… or Move all sessions here moves it, the way an interrupted turn is: after the restart and the owner question, held behind a draft in its prompt. One that wasn't running (asleep) is told at its next start, within a day. Activity, the toast and the debug log say so.
- **A session moved while it wasn't running gets the switch's follow-up when it next starts, however late.** Opening it, `dirigent start`, a message to it asleep or a wake answers Claude Code's "This session belongs to another account" with Copy … and continue (the same checks as after a restart), and carries on a turn the limit had stopped. Before, that answer was given only within 10 minutes of the switch, and was lost when dirigent web restarted.
- **The desktop app is called Dirigent everywhere.** On a Mac the menu bar, "About", "Hide" and "Quit" said `work`, and the app in Applications was `work.app`. A new install is `Dirigent.app`; one you already have renames itself the first time it starts after this update, and opens again by itself. If you keep it in the Dock, it stays there. On Windows and Linux the Start menu shortcut and the launcher entry are named Dirigent too; an old one named `work` may be left beside it, and can be deleted.
- **The About box says more (macOS).** The release's version (it showed "0.1.0" beside the real one), who made it, the licence, where to read more, and where your sessions and settings are kept.

## 3.0.3 — 2026-12-17

- **Homebrew says Dirigent too.** The desktop app is `brew install --cask moberghr/dirigent/dirigent` and the CLI `brew install moberghr/dirigent/dirigent-cli`. If you installed `work` or `work-desktop` from `moberghr/work-tree`, nothing to do: `brew upgrade` moves you to the new names.
- **The desktop app says Dirigent in its menu and About box.** On a Mac the menu bar, "About", "Hide" and "Quit" said `work`, and About showed "Version 0.1.0" beside the real one. They now say Dirigent and the release's version. The app in your Applications folder and the Start menu shortcut are still named `work`: an update doesn't rename them.

## 3.0.2 — 2026-12-17

- **Dirigent no longer types into a message you are writing.** A note for a session (a comment, `dirigent send`, a child's report, the PR watch, a plan note, `continue` after a restart or an account switch) was typed into its terminal whenever its agent was idle. If you were halfway through a message there, your text was cut and sent joined with "Dirigent has new notes for you (…)". Now Dirigent types only when nobody has typed in that terminal for two seconds and its prompt is empty. It reads Claude Code's prompt box on screen, so its dim suggestion text doesn't count as a draft. Your keys are held while it types and go in right after its Enter, so nothing of yours is merged or sent with it. Otherwise the note waits: it goes in once you clear the prompt, or rides along with the message you send, however long that takes. The sender is told so: `dirigent send` and the plan tab say it is waiting for unsent text in the terminal, not "typed". Answering a permission prompt from the dashboard while a message of yours sits in that terminal is refused with the reason, because Enter there would send your message. **Restart the terminal host once after updating** (`dirigent pty-host --restart`; your sessions carry on): until then Dirigent types a note only when no terminal has the session open and its prompt is plainly empty, and holds it otherwise, and Allow / Deny from the dashboard works only while no terminal has that session open.
- **Allow, Deny and question answers from the dashboard can no longer be changed by what you type in that terminal.** Dirigent checks the screen and presses the answer's keys as one step, holding your keys until it's done, and it won't answer while you are typing there. After a restart of the terminal host or a switch of account, a `continue` that waits for you to finish typing is said as queued, not as sent. A turn left to your own message after 30 minutes of a draft is said as left to you, not as failed. Both now show in Activity. So does a note that waited 10 minutes because Dirigent couldn't find the session's prompt on screen.
- **A page that fails now says so, and leaves a trace.** The desktop app's window went black during a Move all sessions here, and only restarting the app brought it back, with nothing in any log to say why. Now an error while the page draws shows what failed and a Reload button instead of an empty window; the page's errors, and a terminal losing its GPU drawing (WebGL), are written to `~/.work/debug.log` with the page's route and the app's version; on macOS the app notices when the page's process ends (killed for memory, or crashed), writes it to `desktop.log` and reloads the page; the app also writes to `desktop.log` when the page stops answering for 15 seconds while the window is shown, and when it answers again; and every account switch (one session or all of them) writes which sessions it moves, from and to which account, and how each one went, including the answer to Claude Code's "This session belongs to another account", to `debug.log`.

## 3.0.1 — 2026-12-16

- **Switching a session to another login no longer stops it at Claude Code's "This session belongs to another account".** Claude Code asks this when a conversation started on one login is resumed on another. It asks as soon as the conversation resumes, with the cursor on Exit Claude Code, so the session just sat there and the turn the switch interrupted never carried on. A switch you ask for (one session, `dirigent account switch --all`, or Move all sessions here) now counts as your yes to carry the conversation over: Dirigent picks **Copy to <login> and continue** for that session, and only within ten minutes of the switch. Claude Code then carries on in a copy of the conversation on the new login, the original stays with the old one, and later restarts resume the copy. Dirigent never picks Exit or Change login. If the login on screen isn't the account it switched to, or the screen doesn't look exactly like that question, the session shows as needing you in the Inbox and Activity says why. The switch dialog says so when the two accounts are different logins.

## 3.0.0 — 2026-12-16

- **What waits for you is easier to see and to reach.** A session that needs you now has its own colour, coral, in the rail, the Inbox and the Sessions page, and the browser tab's icon shows how many wait. `Alt+I` goes to the next session that wants you and `Alt+Shift+I` to the one before, landing on the tab that holds the question; `Alt+O` goes back to the session you were in last; `Alt+H` hides the rail and the top bar so one session fills the window. The Sessions page lists what needs you first and sorts by any column you click. Pointing at a rail row shows what the session wants, with Allow and Deny on a permission prompt, in every view. An empty Inbox says so. The Sessions page and the Inbox fit a window 720 to 1,100 px wide. A sound when a session starts to need you is off by default: turn it on in the ? menu, per browser.
- **A huge diff no longer eats the page.** A branch made from another branch that has since reached main showed all of main's commits as its own (2,482 files instead of 77 in one case); its diff is now taken from main. Whatever the base, the Diff tab draws at most 20,000 changed lines of a repo's files, and the rest wait for Load diff.
- **A dashboard with many busy sessions is lighter.** A terminal in the deck that isn't shown now draws its output once a second instead of every frame, and at once when it is shown again.
- **work is now called Dirigent.** A new name, logo and icon: the app's window, its top bar, the browser tab, the website and the README say Dirigent. The commands are now `dirigent` and `dg`; `work` and `wd` still run them, so scripts, hooks and habits keep working. Help, messages and the docs say `dirigent`. **Restart the terminal host once after updating** (`dirigent pty-host --restart`; your sessions carry on): a host from before the update lets a session's agent run `work child` and `work report` without asking but not `dirigent child` and `dirigent report`, so a session started by another one would stop at a permission prompt when it reports back. The npm package is now `@moberg_hr/dirigent`: `npm uninstall -g @moberg_hr/work-tree && npm install -g @moberg_hr/dirigent` moves you over; restart the host after that too, because sessions started before the move still call the old package's files for their hooks (status, and holding edits until a plan is approved) until their host restarts. The Homebrew formula keeps its name, and your settings and sessions stay in `~/.work`.
- **An agent's `dirigent` is the one that started it.** An agent that typed `work …` ran whichever `work` came first on its PATH — on a Mac with an older Homebrew `work` before the app's, `work review session prepare` failed with "Unknown argument". Every agent Dirigent starts (new, restored, the Ctrl+K assistant, child sessions, `dirigent tree` in your terminal) now has its own `dirigent`, `dg`, `work` and `wd` first on its PATH: the app's `~/.work/bin`, or for an npm, Homebrew or checkout install, four small scripts in `~/.work/agent-bin`. Agents already running get it once the terminal host restarts (`dirigent pty-host --restart`).

## 2.28.1 — 2026-12-14

- **Dialogs look right, and alike.** Two clashing styles made every dialog look off (the archive question had a grey bar inside a padded box). Every dialog now has one look: a title, the text, the buttons on the right. Archiving asks “Archive “name”?”; with work still waiting in it, it lists what waits and the button says **Archive anyway**.

## 2.28.0 — 2026-12-13

- **Keyboard shortcuts, rethought: they work from the terminal now.** The
  single-letter keys (`e`, `z`, `j`/`k`, `g i`, `1`–`7`…) never fired while
  you were in a terminal, which is most of the time. The defaults are now all
  modifier keys and fire from anywhere: `Alt+J`/`Alt+K` next / previous
  session, `Alt+I` next that wants you, `Alt+N` New worktree (also `Ctrl+N`
  in the desktop app), `Ctrl+1…7` the session's tabs (`Alt+Shift+1…7` in a
  browser), `Alt+S` Ship, `Alt+]`/`Alt+[` diff comments, `Ctrl+/` the shortcuts list; `Ctrl+P`, `Ctrl+K`, `Ctrl+T`,
  `Alt+1…9` and `F2` are as before. Letters are the letter they type (`z` snoozes on a
  Croatian keyboard too); other keys are physical keys, so `Alt+]` is `Alt+Đ`
  on a Croatian keyboard, no AltGr needed.
- **Want the letters back? Turn on the leader** (Settings → Keyboard →
  Leader, e.g. Ctrl+Space): the leader then `e` archives, `z` snoozes, `s`
  ships, `g` then `i` goes to the Inbox — one plain letter each, no Shift. A
  strip shows what can follow; it waits until you press a key (Esc cancels).
- **Reviews: the same keys everywhere.** A session's Review tab now takes
  the Reviews page's keys: `Alt+]` / `Alt+[` (`Alt+Đ` / `Alt+Š` on Croatian)
  the next / previous story or note of the view shown, `Alt+Shift+O/S/M/F`
  Overview, Stories, Notes, Files.
- **Tasks opened by a key start in its Add field**; ↓/↑ (and `j`/`k`) move
  through the tasks, and the menus (⋯, Send a prompt…) take `j`/`k` too.
- **Command palette.** In `Ctrl+P`, type `>` (or press `Ctrl+Shift+P`) for
  every command that applies now — Archive, Snooze, Ship, Go to Settings… —
  each with its key.
- **Session tab keys match the tab bar.** `Ctrl+5` is Review, `Ctrl+6` Plan and
  `Ctrl+7` Branches, in the bar's order; the key of a tab that isn't shown (PR without
  a PR, Branches with one branch) does nothing instead of opening an empty
  tab.
- **New worktree asks for the project first.** It no longer picks the first
  project in the list for you; you start in the project field (unless you
  have only one), and picking one moves you on to what Claude should do.
- **Every key is configurable** in Settings → Keyboard (Record, remove,
  Reset; a key two commands share says which one runs), or by hand in
  config.json's `keys`.
- **Plan before building.** Ask a session's agent to hand in a plan before it edits anything: turn it on for one session (its Plan tab or `work plan mode`), for a repo (Repos → Settings) or for everything (Settings → Plans), as off, when the data model is touched, or always. The agent writes the plan and submits it with `work plan submit`; the new **Plan** tab (`Ctrl+6` in the app, `Alt+Shift+6` in a browser) shows it as an entity diagram with what is new, changed or an existing neighbour, each field before and after, the migration steps with what is destructive, what needs a backfill, how long it locks and how to roll it back, then the code by behaviour, then the decisions you have to make. Comment on any element; **Request changes** sends your comments in one message, the agent answers in threads and submits again, and each revision shows what changed since the last. **Approve** needs every decision answered. Until you approve, the agent's file edits are refused (Claude Code's Edit, Write and NotebookEdit — not a command it runs in a shell, and not another agent), and a session that is waiting on your plan is in the Inbox's Needs you. A second agent reads each plan first and leaves its doubts as comments (Settings → Plans turns it off), and once it is built the plan is compared with what changed. `work plan export --format md` gives the plan, with the diagram, for the PR description.
- **See which Claude account a session is on, and who that account is.** With more than one account, a session on the default one now shows its account too: in its header (`account: default · Acme`) and in its row's tooltip in the rail. Claude account… lists each account with the email and organisation it is logged in as, and says `same login as …` when two accounts are one login, since switching between them changes nothing about limits. On macOS an account whose login couldn't be checked reads "logged in" once it is known who it is (read from Claude Code's own file, not a credential check; it never decides whether you can switch to it). From a terminal: `work account list` shows the same, and `--json` gains `identity`. Without a second account nothing changes in the dashboard.
- **Setup and archive scripts per repo.** Set a setup script and an archive script for a repo on the Repos page, or with `work config repo <alias> --set setupScript=…` (`archiveScript=…`). work runs the setup script in every worktree it newly makes, after the copied files, and starts the session's agent when it ends (a failed one starts it with a note naming the repo, the exit code and the log; the limit is 15 minutes per repo's script). The session page shows the run with a log, Stop and Run again, and `work script [--log|--run|--stop]` does the same. The archive script runs before work removes a worktree (Archive, `work remove`, Cleanup, Delete worktree), once per removal and only when the worktree is removed (`work remove --worktree-only`, deleting only the session, a refused removal and an untracked folder run none), with a 2-minute limit per repo's script; if it fails, times out or cannot run, the archive goes on with a warning, and if git then refuses the removal the worktree is kept and a warning says the script already ran. A script comes only from your own config, never from a file in the repo, and gets the session's values in its environment (`WORK_ROOT`, `WORK_WORKTREE`, `WORK_SESSION_ID`, `WORK_BRANCH`, `WORK_REPO`, `PORT`, `WORK_PORT`).

## 2.27.0 — 2026-12-08

- **A guided tour, on demo data.** "Take a 2-minute tour?" — offered at the end of the Welcome page and once on the dashboard after setup (Not now is remembered for you, on every browser and in the app), and always in the version menu and the keyboard shortcuts (`?`). It opens a made-up day of work in the same window (a banner says "Demo — nothing here is real · Leave tour") and points at the real app one stop at a time: the rail, the Inbox, an agent asking for permission in its terminal, dictation, the Diff tab, the PR and Ship, Ask, Settings. Enter or → for the next stop, ← back, Esc leaves; the end brings you back to your own dashboard. Nothing of yours is read or written: the demo world lives in memory and goes when the tour ends. `work web --demo --tour` opens the demo with the tour running.
- **Dictation tells the agent it was dictated.** A message from the dictation box that you spoke (any of it) now reaches the session's agent with "(dictated: may contain speech-to-text errors)" before it, on the same line, so it reads a misheard word as what it sounds like. Typed-only text gets nothing, and it is never added in a plain shell. Send and Insert both; turn it off in Settings → Agents & terminals ("Tell the agent a message was dictated") or with `work settings --set dictation.marker=off`.
- **The Accounts page reads at a glance.** Each account is a card with its facts first: its name, a **Default** badge on the one new sessions use, a logged in / not logged in pill, its sessions as numbers ("12 live · 1 archived", the live count large; click it to list them), its last usage reading and its folder in small grey text. The default account comes first, then the rest by name. Beside the facts is at most one main action for the account's state (Log in when nobody is logged in to it, Make default otherwise), Move all sessions here where it's offered, and a ⋯ menu with the rest (Log in again, Copy setup from…, and Remove last, in red; Remove on an account sessions still run on says why).

## 2.26.1 — 2026-12-07

- **Dictation: fixing the text stops the mic.** Typing in the dictation box, or clicking in it to put the caret somewhere, now stops listening, so a phrase no longer lands at the end while you fix a word; what was still being heard is kept as text. The mic button now says what it does (■ Stop listening / ● Listen), with the state beside it. Listen or `⌘'` (`Ctrl+'`) listens again, adding at the end.

## 2.26.0 — 2026-12-06

- **Dictate into a terminal.** 🎤 Dictate on the Terminal tab, or `⌘'` (`Ctrl+'` on Windows and Linux), opens a box over the bottom of the terminal that starts listening at once: words appear as they are recognized (the phrase still being heard greyed), and the box stays a text box you can fix by hand. Enter types it into the terminal as a paste and presses Enter; ⇧Enter is a new line, Insert (Alt+Enter) types it without Enter, Esc discards. Say "send it", "new line" or "cancel" at the end of a phrase. It never sends on its own (Send with an empty box does nothing), and stops listening after a minute of silence or when you leave the tab; switch to another session and back, and the box is there again with its text, the mic off. It uses the browser's speech recognition and says where your audio goes: Apple in the macOS app and Safari, Google in Chrome (on this computer when Chrome has its on-device model), Microsoft in Edge; work records and stores nothing. Where none works (the Windows and Linux apps), the box is a plain text box for your system's dictation (Win+H on Windows, Fn twice on a Mac). English for now. The macOS app now asks for the microphone and speech recognition when you first dictate.

## 2.25.1 — 2026-12-04

- **Archiving deletes a branch squash-merged through its PR.** A session's
  local branch went only when git saw it merged into the main branch, so a
  squash- or rebase-merged one was kept forever. Now it goes too when the
  session's PR for it is merged and the branch is exactly at that PR's head
  (a commit beyond it, or no known head, keeps it); its tip is kept under the
  archive's own ref, so Restore brings the branch back however long ago it
  was archived. The archive's message and Activity note say which branches
  went and why ("merged via PR #12").

## 2.25.0 — 2026-12-04

- **Pins, colors and sections set from the CLI show at once.** `work pin`,
  `work color` and `work section --to|--none` now go through work web when
  it runs, so an open dashboard updates right away instead of on its next
  reload.

- **Accounts' login and first-run setup from the CLI.** `work account login
  <name>` opens an account's login terminal (the Accounts page's Log in
  shows it; `--stop` closes it, `--here` logs in in your own terminal);
  `copy-setup` and `switch` take `--json`. `work setup [--json]` shows where
  first-run setup stands (folders, repos, the tools check) and `work setup
  --worktrees <dir> --repos <dir>` saves the folders without a question.

- **Read and answer a PR's conversation from the CLI.** `work pr comments
  [repo] [number]` lists a pull request's general comments (not its review
  threads), on GitHub and Azure DevOps; the text of people without write
  access to the repo is held back unless you ask (`--untrusted`).
  `work pr comment … -m "…"` posts one in your name: it first shows exactly
  what would go out, and posts only with that preview's token, so an agent
  posts only after you said yes to it.

- **Connect Tempo and Outlook & Teams from the CLI.** `work time tempo`
  says whether posting to Tempo is set up and as which Jira account;
  `work time tempo connect` asks for the token with echo off (or reads it
  from stdin) — never as an argument — and `disconnect` forgets it.
  `work time graph` shows the Outlook & Teams sign-in; `connect` prints
  the code to enter at Microsoft (`--wait` until you have), `disconnect`
  signs out.

- **`work time --log` asks before writing to Jira.** It now prints what
  it would log and a token; `--yes <token>` logs it, and only if that is
  still what would go.

- **The Settings page, the rail and app updates from the CLI.** `work settings`
  lists every setting with its value, default and what it does, and
  `--set path=value` / `--unset path` change one, checked as the page checks
  it. `work rail` shows the rail (its view, sections, the sessions in order
  with pins and colours), `--view` picks the view a window opens in;
  `work order` moves a session as dragging it does; `work section` now also
  adds, renames, moves and removes sections. `work updates` says what runs
  and what's out, with the release notes; `--check` checks again and
  `--restart` installs an update the desktop app downloaded. With work web
  running, open windows show each change at once.

## 2.24.1 — 2026-12-04

- **A session whose folder is gone says so.** When its folder was removed
  outside work (by hand, `git worktree remove`, an unmounted drive), the
  session shows **Folder gone** in the header and the list, and its
  Terminal tab says why Claude can't start, with Forget, instead of
  retrying to start Claude forever.

- **PR numbers are back in the session list when there's room.** A row
  shows its PRs as numbered pills again whenever all of them fit without
  cutting its project (or its name); otherwise it keeps a dot each.
  Widening the list brings the pills back.

## 2.24.0 — 2026-12-03

- **Paste images into a new session's prompt.** In the New worktree
  dialog, pasting a screenshot into "What should Claude do?" puts
  `[Image #N]` at the cursor and a thumbnail under the box, as in Claude
  Code; the session's agent gets the images with the prompt. The dialog
  also no longer gets wider as you type.

- **Fixed: a table copied from a session fell apart when pasted into
  Teams.** A plain drag over Claude Code selects in Claude Code, which
  copies plain text only. Now Cmd+C right after the drag copies it again
  with the table as a real table beside the text, so Teams, Outlook and
  Word paste it as one.

- **Reviews from the command line.** `work review session` takes a
  session (`[alias] [branch]`, so a coordinator can read a child's) and
  gains `prepare` (`--wait` until it is ready, then prints it), `send`,
  `dismiss` and `recommendation` — the Review tab's buttons. A PR review's
  actions have commands too: `work review draft add|edit|delete` (a draft's
  text can now be edited), `clear-dropped`, `in-doubt`, `fix` (Fix it
  myself) and `submit`. `submit` posts in your name: without `--yes` it
  prints exactly what would be posted and a token of it, and posts nothing.
  `--yes <token>` posts only if what would go out is still exactly that,
  and an agent adds it only once you said yes to it.

- **A session's lifecycle from the CLI.** `work ship` shows the Ship
  panel's preflight per repo and pushes (`--push`), opens PRs (`--open-pr
  [--draft]`) and merges (`--merge --head <repo>=<sha>`: only at the PR heads
  `work ship` showed you). `work archive` archives a
  session (`--off` restores it), saying what still waits in it and how to
  go ahead. `work ci` shows its PRs' checks and `work ci fix` sends the
  failing ones to its agent. `work title --set "…"` renames it. So an agent
  can do what the dashboard's buttons do; anything that writes to the git
  host still waits for your yes.

- **More of the dashboard from the command line.** `work dev [start|stop]`
  (a session's dev server and its URL), `work processes` (what a session
  runs, `--stop <pid>`, `--stop-all`, `--background`), `work revert <repo>
  <file> [--lines a-b]` (the Diff tab's Revert: discards that uncommitted
  change), `work update --pull` (fetch and fast-forward only), and `work config repo <alias>
  [--set key=value]`, `work config ignore` and `work config root` (a repo's
  settings, the Repos page's Ignore and folders to scan). An agent can now do
  these for you, each behind Claude Code's permission prompt.

## 2.23.9 — 2026-12-03

- **A Kanagawa theme.** Kanagawa (Wave) joins Midnight, Dracula and Tokyo
  Night as an app theme and terminal palette. The named dark themes' diffs
  now take their colours from their own palette, so a changed line no
  longer looks as dark as the page.

- **The Needs-you bar opens the Review tab when the review is all that
  waits.** It always opened the PR tab, so a session with a ready review
  and no pull request yet landed on "No pull request yet".

- **Sessions a coordinator started take less room in the sessions list.**
  The "2 started by it" line under each coordinator is gone: click the line
  down the left of its sessions to fold them. Folded, one slim line says how
  many there are and whether any needs you, and a click on it shows them
  again.

- **Fixed: "Restarting the terminal host: sessions resume in a moment."
  stayed up after the restart.** It now goes away once the new terminal
  host answers, up to date.

## 2.23.8 — 2026-12-02

- **Fixed: a session started by another one stuck at "Adding a new
  directory".** It shares its coordinator's scratch folder, and Claude Code
  now asks whether you trust that folder before it starts, with "No, exit"
  selected. work now marks that folder trusted, as it already did the
  session's own. The question, should it show anyway, now reads as needing
  you instead of Idle.

## 2.23.7 — 2026-12-02

- **A session you ask to start another one for a task makes it its own.**
  Asked to "create a work session and fix X", an agent ran `work tree`, and
  the new session stood alone: not under it in the sessions list, and with
  no way to report back. Agents are now told to use `work child spawn` for
  that (asking you for the grant if they need it), never `work tree`.

## 2.23.6 — 2026-12-02

- **Cmd+Backspace, Cmd+← and Cmd+→ in a terminal** (on a Mac) delete the
  line you are typing, or go to its start or end, as macOS terminals do.

- **Fixed: no terminal could start after a few desktop app updates in a
  day** ("posix_spawnp failed"). The app removed old copies of work it had
  unpacked, including the one the terminal host still ran from. It now
  keeps any copy a running process was started from.

- **Fixed: an idle session told to continue after an account switch.**
  Opening its terminal made it look busy, so the switch counted a turn as
  interrupted. The note to continue is also no longer typed in before the
  restarted Claude is ready for it.

- **Fixed: terminals full of broken characters after a GPU reset**, while
  the page stayed open. Every terminal's characters are drawn again.

- **Token counts keep a decimal up to 100M** (13.7M and 14.1M both read
  "14M").

- **Security update** to ws.

## 2.23.5 — 2026-12-01

- **A session's question menu now waits on you.** When an agent asks you to
  pick from options, the session shows "needs input" with the question, in
  the Inbox and `work sessions`, instead of reading as idle. `work answer`
  shows it, and `--choose 2` (an option's number, or your own words) answers
  it, once per question.

- **A coordinator can answer for its sessions.** Settings → Agents &
  terminals → "A coordinator answers for its sessions" (off by default). The
  sessions it started then never ask you: their questions go to it as
  reports, and it answers their permission prompts with
  `work child answer … --allow | --deny`, asking you in its own conversation
  when it wants to.

- **Choose which PRs the Reviews tab shows, apart from which it reviews.**
  Your own PRs, drafts, and (in a project that reviews only PRs asking for
  you) the others can each be hidden, listed for you to prepare with a click,
  or reviewed automatically: Settings → Reviews, or Which PRs… on the tab.
  All three stay hidden by default. On GitHub you can only comment on your
  own PR, so Approve and Request changes are left out there.

- **Fixed: a terminal full of broken characters after the terminal host
  restarted.** Terminals on a page share one set of drawn characters. Each
  one cleared that set for itself when it reconnected, and the terminals
  that had already redrawn kept pointing at characters that were now gone.
  Now they are all cleared and redrawn together.

- **Security updates** to cross-spawn, hono and @hono/node-server.

## 2.23.4 — 2026-12-01

- **The Moberg toolkit (mtk) comes with work.** work installs it into every
  Claude account next to its own plugin and keeps it up to date. Settings →
  Agents & terminals → "Claude plugins installed with work" names the
  plugins from Moberg's marketplace (mtk by default; empty for none).

- **Fixed: work's own Claude plugin was never installed with Homebrew.** The
  formula runs none of work's install scripts. work web now checks itself a
  little after it starts, and installs what's missing.

## 2.23.3 — 2026-11-30

- **work keeps Claude Code up to date.** Every hour it checks for a newer
  Claude Code and installs it the way you installed it (Homebrew, Claude's
  own installer or npm). Sessions then restart onto it by themselves: idle
  ones once their terminal has been quiet for a few minutes, working ones
  when their turn ends, conversations kept. Settings → Agents & terminals →
  "Keep Claude Code up to date" turns it off.

- **Every work session knows `work`'s commands from the start.** The
  work-sessions skill (now shorter) comes with the note each session's
  Claude gets when its conversation starts, instead of waiting for Claude
  to think of reading it. It is given again after `/clear` and compaction.

- **Fixed: a session a coordinator started lost its task.** Since 2.23.0,
  Claude took the task for another working folder (`--add-dir` takes any
  number of them), so every `work child spawn` started an agent with no
  task. Coordinators re-sent each task by hand; it arrived without "answer
  with `work report`", so the children answered in the review UI and the
  coordinator, never told, sat idle next to them.

- **`work send` from a coordinator to its own child** now says who it's
  from and to answer with `work report`, as `work child send` does.

- **Coordinating without asking per session.** Tick **Coordinate** under
  More options when you start a session, and its Claude may start and drive
  sessions of its own straight away. Or turn on Settings → Agents &
  terminals → "A repo's own checkout may coordinate" once for all of them.
  `work coordinate --off` in one still takes it back there.

- **A child's report goes to its coordinator, not your Inbox.** A session a
  coordinator started that reported back (`work report`) no longer shows as
  needing you, or notifies you, when its turn ends. Its permission prompts
  still come to you.

## 2.23.2 — 2026-11-30

- **Sessions a coordinator started sit under it in the rail.** The sessions
  an orchestrating session started (`work child`) are indented right under
  it, with a line that folds them ("▾ 3 started by it"); folded, it says how
  many need you. A child in another group (State's Needs you, another
  section or card) stays there.

- **A terminal host restart carries on the turns it cut off.** Sessions that
  were working or waiting on you when the host restarted (`work pty-host
  --restart`, Restart it, an update) are told to continue once their Claude
  is back, as an account switch does. One that waited on a permission
  question asks it again. Idle sessions are left alone.

- **Set up Tempo from the app.** The Time tab says why posting is off and
  offers **Set up Tempo**: paste a Tempo API token, and work finds your Jira
  account id itself, checks the pair with Tempo, and keeps the token for you
  alone. No environment variable needed, which the desktop app never had.
- **The Time tab never puts work on your sick/leave ticket.** Its AI step
  could place unlabelled commits (here, two on a Sunday) on the time-off
  ticket; leave now comes only from days you mark off.
- **The Month view's totals count only what you'd log.** A weekend's or
  holiday's own suggestion (the whole day on the gap ticket) is still shown,
  but no longer added to the month's per-ticket hours.

## 2.23.1 — 2026-11-30

- **Open in terminal works on macOS and Linux.** It opens the session in
  Terminal.app or iTerm on macOS, and in `$TERMINAL` or the first terminal
  found on Linux; Settings → General → Terminal app picks one. It used to work
  only with Windows Terminal.

- **Text copied in a session pastes with its characters.** A table or any
  text with characters past ASCII (box lines, ð, ó, −) copied with Claude
  Code's own copy came out as `‚îå‚îÄ Bygg√∞ab√≥l` where it was pasted: the
  sessions work runs had no locale, so macOS read the copy as Mac Roman.
  They now run with a UTF-8 encoding when none is set.

- **A terminal no longer loses its characters on macOS.** After the app was
  hidden, the Mac slept or the terminal reconnected (a terminal host
  restart), a terminal could show its colours and layout with most letters
  missing. Its glyphs are now drawn again at those moments.
- **Reviews mark whitespace-only files on macOS.** Apple's git still lists a
  file whose only change is whitespace when asked to ignore whitespace, so on
  macOS no file was ever marked "whitespace only".
- **`work attach` finds the session from a folder reached through a link.** A
  worktree recorded by a path through a symlink (macOS's `/var`, a linked
  folder of repos) said "not inside a work session".
- **`work web --stop` doesn't say a stopped server "did not stop".** One left
  as a zombie by a parent that never collected it counts as stopped on macOS
  too, as it already did on Linux.

## 2.23.0 — 2026-11-30

- **The macOS app draws at your screen's rate.** On a 120 Hz MacBook the app
  drew 60 frames a second where a browser tab draws 120: scrolling, the
  terminal and every animation ran at half rate. It now follows the screen.
- **A key shows sooner in a terminal.** While you type, the page's spinners
  and other animations wait (they held each key's echo back by a frame, about
  14 ms to draw where it is now under 3 on a 120 Hz screen), and carry on a
  second after your last key.
- **A reloaded page shows its terminal at once.** The terminal of the page you
  reload or open by its address used to wait about 300 ms on an empty pane.
- **Switching back to a quiet session is quicker.** A session that printed
  nothing since you last looked is sent its screen without being read out
  again: its terminal draws in about 15 ms where it took 21.

- **The rail remembers its view.** Mine, State or Project stays picked across
  restarts of work web, which used to open in Mine every time.
- **Rows under Older keep their project.** In the rail's Project view, a
  session under Older names its project again, instead of only its branch.
- **What a session's agent started stops with it.** Stopping, archiving,
  restarting or switching the account of a session now also stops what its
  Claude left running: background commands, a `dotnet run` or dev server it
  started, and their children. On macOS and Linux those used to keep running
  for days after the Claude was gone.
- **Background commands left running are flagged, with a Stop.** When a
  session's Claude has sat at its prompt for 30 minutes with background
  commands still running, its page says what runs and for how long, with
  **Stop…** (it asks first). Nothing is stopped by itself: a dev server or a
  wait may be on purpose.
- **The Diff tab is never empty while the session changed something.** When
  nothing is uncommitted (Claude committed it), it shows everything on the
  branch; when that's empty too (your own checkout on main, a merged branch),
  the last turn, then every turn, then what the session did on its other
  branches. Only when all of those are empty does it say the session hasn't
  changed anything. The toolbar says what it switched to, and a pick of yours
  always stays.
- **A session started by another can use its scratch folder.** A child
  session gets its coordinator's scratch folder as one of its own folders,
  so reading the task files and screenshots there no longer stops at
  "read outside the working directories?", which the coordinator can't
  answer for it.
- **Stop dev server works on macOS.** It used to forget the server without
  stopping it, because the shell it starts in replaces itself with the
  server's program.

## 2.22.5 — 2026-11-29

- **No more "work would like to access files on a network volume".** A path
  printed in a terminal on a network volume (a CI log's `/home/runner/…`,
  which is an automount on macOS, or an NFS share like OrbStack's in your
  home folder) is no longer checked on disk to make it a link, so macOS
  stops asking.

## 2.22.4 — 2026-11-29

- **No more "do you trust this folder?" for your own sessions.** work marks
  the folder a session's Claude starts in as trusted on that session's
  account before starting it: a new worktree, a repo you added, a session
  moved to another Claude account. (Trusting the folder your repos are in
  once can't do it: Claude Code looks no higher than each repo's own root.)
- **A session stopped at Claude Code's trust question shows as needing you**
  in its newer layout too ("No, exit" listed first, without numbers), where
  it showed as idle.

## 2.22.3 — 2026-11-28

- **A Claude account switch carries on the turn it interrupted.** When a
  session's account is switched while it is working or waiting on you, work
  tells it to `continue` as soon as the restarted Claude is ready, instead of
  asking you to. An idle session is left alone.

## 2.22.2 — 2026-11-27

- **Project view: a card per project.** Each project in the rail's Project
  view is a card: its name on top (a click opens the repo's own checkout),
  that checkout first, marked with a house, then its worktrees. A project's
  color is the card's edge; a session with a color of its own keeps its bar.
- **The rail's view switch fits a narrow rail.** Below about 260 px the
  Mine · State · Project labels become one button naming the view, with a
  menu of the three, instead of running past the rail's edge.
- **A path broken over two lines is one link.** When Claude Code wraps a long
  path early (at a `/`, its size at the end of the next line), the two halves
  are one link again; and a path printed right after a label, like
  `[image]/tmp/shot.png`, is found without the label.

## 2.22.1 — 2026-11-27

- **Copied text keeps its characters on macOS.** A copy from a session's
  terminal (or a reply copied with its formatting) pasted with every
  character past ASCII mangled where the other app read the formatted copy:
  `❯` came out as `‚ùØ`, `·` as `¬∑`. The formatted copy now says it is UTF-8.
- **`work start` restores an archived session.** It brings the session back
  as it was (worktree, uncommitted work, conversation), then starts its agent.
  `work send` to an archived session now says to `work start` it, instead of
  "restore it first", which left Claude trying commands until one worked.

## 2.22.0 — 2026-11-27

- **Diff, Code and Review beside the terminal.** The pane beside a session's
  terminal now has tabs: the file it shows, and the session's Diff, Code and
  Review, so you can read the changes while you talk to Claude. Open it with
  "Open side pane" on the Terminal tab, or "Beside the terminal" on the Diff,
  Code or Review tab; drag its edge to make it wider or narrower (remembered).
  Claude can open it too: `work show --diff`, `--review`, or
  `--code src/file.ts:42` to show the code at a line.
- **HTML and artifacts beside the terminal.** The pane beside a session's
  terminal now draws HTML as a page — Claude's artifacts included, read from
  its scratch folder before they are published — interactive, in a sandbox
  that keeps it away from work and your terminals. A click on an HTML,
  Markdown or image path in the terminal opens it there (right-click → Show
  beside the terminal), and the pane has Open in app and Show in Finder.
  Published claude.ai artifacts still open in the browser.
- **Click a file path in the terminal.** A path a session prints in its
  terminal is a link: a click opens it (Markdown, HTML and images beside the
  terminal, others in your editor), and right-click has Open, Open in editor,
  Reveal in Finder and Copy path. A bare file name that several files share
  opens the code search with it typed in.
- **The session rail, reshaped.** Every row has one shape: the name and a
  time, then the project, one status and a dot per PR in its stage's colour.
  Older sessions fold under an "Older" heading, and / opens the Ctrl+P
  switcher (the rail's search box is gone). A switch in the rail's header
  picks the view: **Mine** (your order and sections), **State** (Needs you,
  Working, Idle, Snoozed, Older, each with its count) or **Project** (one
  heading per project, with a + for a new worktree in it, and a card with the
  session's branch, state and PRs when you point at a row).
- **A turn that ends on an API error ends the turn.** When a rate limit, an
  overload or a network error stops Claude mid-turn, the session goes idle
  with a line saying what happened, instead of reading "working" until its
  next prompt, and a coordinator waiting on it is told how to carry on.
- **Context shown against 1M for current models.** Fable, Sonnet 5, Haiku 5.5
  and the other current models read their context against a 1M window, not
  200k; only older models (Claude 3.x and 4 up to 4.5) count 200k.
- **A session's branches are its own.** A session on a repo's own checkout no
  longer lists every branch that checkout ever had: its branches are read
  from the reflog only since the session began.

## 2.21.1 — 2026-11-25

- **Spinners on macOS keep turning.** A working session's spinner in the
  desktop app on macOS started over every time its row updated, so it
  stuttered; it now turns smoothly, and all of them in step.

## 2.10.0 – 2.21.0

Described in the [GitHub Releases](https://github.com/moberghr/dirigent/releases);
these shipped among them:

- **Color your sessions.** Right-click a session in the rail → Color, and pick
  one of six (red, orange, yellow, green, blue, purple). Its row gets a thin
  bar down its left edge, so sessions of one color stand out as a group
  without moving under a heading; a pinned session or one in a section can
  have one too. The Sessions table, Ctrl+P and the Inbox show it as a small
  square before the name, the Sessions table's View ▾ filters by it, and the
  bulk bar's Rail ▾ colors several at once. From a terminal:
  `work color --set orange`, `--off` to take it off.
- **Click the project field and type.** In New worktree, a click on the
  project field selects the project in it, so what you type replaces it and
  searches. The click used to leave the cursor after the name, and what you
  typed was added to it. A double-click keeps the whole name selected, a
  right- or middle-click is the browser's again (menu, paste), and a tap on a
  phone or tablet still brings up its keyboard.
- **New worktree no longer closes while you edit the prompt.** Selecting text
  in "What should Claude do?" with a drag that ended outside the dialog closed
  it, and what you had typed was lost. Only a click that starts and ends on
  the backdrop closes it now.

## 2.9.3 — 2026-11-02

- **No more two Claudes on one session.** A PTY host that hung (stuck starting
  a terminal) was taken for gone when it reset a connection, so a second host
  started and resumed every session again beside the first. Only a refused
  connection now means no host.
- **A terminal that can't start says so, and tries again.** Instead of
  "Starting Claude… resuming conversation" for good, the Terminal tab shows why
  the start failed and tries again after 3, 10, 30 and 60 seconds, with Try now.
- **Restart the PTY host from the dashboard.** The host outlives updates; when
  it runs an older release than work, or stops answering, the banner says so
  and has **Restart it**. Sessions come back with their conversations.
  `work pty-host --restart --force` does the same from a terminal: a host that
  doesn't answer is stopped too, once its process proves to be work's.
- **No freeze after each turn.** A turn's checkpoint ran git while holding up
  every request (terminals, statuses) until it finished; it now runs alongside.
- **How work web ended is recorded.** A work web that stops says how (a signal,
  `--stop`, an exit code), and one killed from outside is named at the next
  start with when it was last alive; the desktop app logs how its work web
  exited.
- **Optional: Windows Terminal's console for terminals.** Config
  `"useBundledConpty": true` starts terminals on the console node-pty ships
  instead of Windows' own, whose start hung a host once. Off by default. A
  terminal start that takes over 5 seconds is now logged as a warning.
- **The terminal's last row shows.** A session's terminal sized its grid 16px
  too tall and wide, so its bottom row (Claude's status line) was cut off, and
  what the rows didn't cover showed as a black bar under it and down the right
  edge. It now fits its box, in the terminal's own colour.

## 2.9.2 — 2026-11-02

- **PR tab: review comments on their code, as Markdown.** Each review
  thread shows the lines of code it is about (numbered, added and removed
  lines coloured, the commented lines marked; "Outdated" when the code has
  changed since), then the reviewer's whole comment rendered as Markdown —
  code, lists, links, and GitHub's suggestion blocks labelled "Suggested
  change". Before, it was the first 400 characters as plain text. Threads
  already handed over get theirs at the PR watch's next check.
- **New worktrees don't copy `cdk.out`.** The AWS CDK's build output is left
  out when copying config files into a worktree.
- **Questions work in the macOS app.** "Are you sure?" questions (Archive, "It's
  not running — start it here…", Revert, Discard drafts, leaving an unsaved day
  on the Time tab) are now a dialog in the page. The macOS app's webview shows
  no browser pop-up and answered "no", so those buttons did nothing there.

## 2.9.1 — 2026-10-30

- **Time: each row says how it got its hours.** Under every ticket in a
  day (and on hover over a cell of the Month view): the Claude minutes and
  the multiplier ("51 min of Claude × 5 = 4.25 h"), meetings, the minimum
  for a ticket only touched, a cut when the tickets came to more than the
  day has room for, and what it came from — the sessions, commits and
  meetings, and whether the AI step placed them because none named the
  ticket. Rows you changed say "Your hours", with what work had suggested.
  The Ctrl+K assistant sees it too when you ask about a day.
- **Time: tasks and service desk.** Set `time.deskProjects` (e.g.
  `["SSD"]`) and `time.taskMinHours` (e.g. `2`): any other project's ticket
  is a task, and a task's row on a day is at least that many hours (when
  the day can't fit them all, the smallest go, and the rest-of-day row says
  which). With `time.storyPointsField` (your Jira's story points field,
  e.g. `customfield_10010`), a task's story points weigh its share of the
  day — × (1 + 0.25 × (points − 1)), `time.pointsWeight` to change it — and
  its row says so. Off until you set them.
- **Time: edit in the Month view.** Click a cell and type the hours (empty
  or 0 takes the ticket off that day); Enter saves the day as your rows.
  The tab remembers whether you left it on Days or Month.
- **Time: ask the assistant about the month.** On the Month view, Ask about
  this month (or Ctrl+K) opens the assistant with every day's rows and how
  each got its hours. It can change days (`work timesheet set`) and gather
  them again (`work timesheet gather <day>` or `gather 2026-10`), asking
  you first; posting stays yours. `work timesheet month [YYYY-MM]` prints
  a month in a terminal.

## 2.9.0 — 2026-10-30

- **Time: post a whole month at once.** The Time tab now has the whole
  month, not only the last two weeks: work gathers every day from the 1st
  (or further back when `time.catchUpDays` says so), Claude minutes
  included. ‹ › steps between months, and **Days | Month** switches the
  view. Month shows every ticket against every day, with each ticket's
  total and each day's (amber when it isn't the full day), a dot per day
  for where it stands (in Tempo, changed since, edited, suggested); a
  day's column opens it. **Post N days to Tempo…** shows the hours per
  ticket across the days that go, then posts them one after another, each
  as its own Post does (Tempo's day read first, your hand-made worklogs left
  alone), with progress, Stop after this day, and a line naming anything
  Tempo refused. Left out, with the reason: today, days already in Tempo,
  days with a placeholder ticket, days not gathered yet, and weekends or
  holidays you haven't saved rows for (their suggestion would be a whole
  day). For an earlier month, **Gather N days** fetches the days work never
  looked at.

## 2.8.0 — 2026-10-30

- After updating, run `work pty-host --restart` once: a PTY host from before this release refuses sessions on another account, and says so.

- **Claude accounts:** use more than one Claude Code login from work, for
  when the first one's weekly limit runs out. Add one with `work account
  add <name>` (it starts `claude` on the new account's own folder so you
  `/login` once); `work account list` shows each account, whether it is
  logged in and its last usage reading, `work account default <name>` picks
  the one new sessions use. New sessions can take another account with
  `work tree … --account <name>` or New worktree's "More options". To move a
  running session, use ⋯ → Claude account… (⇧C, or the rail's right-click
  menu) or `work account switch --to <name>`: its conversation moves to the
  new account and its Claude starts again where it was, in the same
  terminal — after its current turn when it is working. A session on another
  account shows "account: <name>" in its header, and the Usage panel names
  each account. Without a second account nothing changes. With accounts
  set up, a session on the default account no longer picks up a
  `CLAUDE_CONFIG_DIR` from the shell you started it in: it runs on
  `~/.claude`, as its account says. `work account remove` also refuses an
  account archived sessions still use (`--force` removes it anyway).

## 2.7.0 — 2026-10-29

- **Usage on the top bar:** a small meter shows the plan limit nearest its
  end ("Claude wk 18%", amber from 70%, red from 90%). Click it for every
  window with its reset time, how old the reading is, the tokens your
  sessions used today and this week (per model), and the sessions that used
  most. The limits are read from Claude Code's status line: work web puts
  itself in front of it and passes your own status line through, so it looks
  the same. The wrapper stays in place when work web stops (it is a plain
  `work hook statusline` call, with your own command after `||`, so your
  line still shows should `work` ever be uninstalled); `usage.statusLine:
  false` in config (applied at the next work web start) or `work usage
  --restore` gives your status line back. `work usage` prints the same in a
  terminal.

## 2.6.4 — 2026-10-28

- **A finished turn to review is a badge, not the status.** The status icon
  now says only what its Claude is doing: a session that finished a turn
  you haven't looked at reads Idle (or Asleep, "z z"), with a blue
  **review** pill on the right, beside the pink ones for what waits on you
  on GitHub. The Inbox's Done section, bold rows, `n` and Review all are
  as they were.

## 2.6.3 — 2026-10-28

- **Idle Claudes sleep after 10 minutes, and only when truly idle.** The
  default was 2 hours (at least 30 minutes); it's now 10 (at least 5). A
  Claude is stopped only when nothing is attached, it printed nothing for
  that long, and nothing of it is still at work: not working or waiting on
  you, no background agent, no background command it started still running,
  nothing running from its folder. When a check can't tell, it stays awake,
  and the Activity panel says why. Opening a slept session starts it again
  at once (it used to say "running in another terminal" for half an hour).
- **Asleep:** a session whose Claude was put to sleep shows a grey "z z"
  instead of the idle ring.
- **The Ctrl+K assistant runs only when you use it:** it's no longer
  brought back by every PTY host restart, and it sleeps like a session.
- **Diff colours:** a hunk starting inside a raw string or a comment was
  coloured from the middle — the closing `"""` read as an opening one, and
  everything after it as a string. Each file is now coloured whole, hunks
  and the lines you expand alike.
- **Comments in the diff's side panel:** a click on one that isn't in the
  changes on screen (a resolved one, often) used to do nothing; it now opens
  there, in full with its replies. One on screen that's resolved is unfolded.
- More room between text boxes and their buttons: the Submit review
  summary, line comments, the general note, notes and reply drafts.

## 2.6.2 — 2026-10-28

- **PR replies never get stuck.** A session entered with `work tree` more
  than 30 days ago dropped out of the PR watch, even when you worked in it
  every day: its new review threads were never read, so Claude's
  `work pr reply` refused them, and the session got no PR stage, CI notes or
  auto-archive. The watch now counts the agent's work too. `work pr reply`
  also asks GitHub itself when work's last check doesn't have a thread
  (accepted on the same terms: open, on this session's PR, last word not
  yours). And a draft whose thread was resolved on GitHub (a bot resolves
  its own outdated ones) is cleared, instead of saying "1 reply to post"
  forever.
- **Bold and italic copy from the terminal**, and paragraphs keep a blank
  line between them when pasted into Teams or Outlook.

## 2.6.1 — 2026-10-28

- **One update, not two.** When an update had downloaded and was waiting
  for Restart, the desktop app stopped looking for a newer one: with 2.5.3
  waiting and 2.6.0 out, you restarted into 2.5.3, then updated again. It now
  keeps looking and downloads the newer release in its place, so Restart goes
  straight to the newest. (It takes effect from the update after this one.)

## 2.6.0 — 2026-10-28

- **Two signals per session: what its Claude is doing, and what waits on
  you.** The status icon now says only what Claude is doing (working, needs
  your input, done, idle…). What waits on *you* is a pink badge on the right
  of its row — "1 reply", "2 threads", "merge", "CI", "conflict" (hover for
  all of it) — whatever Claude is doing. A session with nothing left but a
  reply to post used to read Idle and stayed out of the Inbox; it now shows
  the badge and is in the Inbox's **Needs you** section. A PR that only waits
  on reviewers says "in review", quietly. The header's Needs you line, the
  Sessions table and `work sessions` read the same list, and now include
  "ready to merge".
- **Copying from the terminal comes out clean.** Lines Claude Code wrapped at
  the screen's edge are joined back, and its indent, padding and markers are
  gone. A table you select pastes into Teams, Outlook or Word as a table.
- **Copy Claude's last reply** (⋯ menu, or ⇧Y): the reply as Claude wrote it,
  from the conversation, not the screen — and formatted, so tables, lists and
  code paste into Teams as such.

## 2.5.3 — 2026-10-28

- **Archiving and restoring show.** A session being archived — by you, by
  Ship, by a merged pull request or by Clean up — shows **Archiving** (a grey
  turning icon, "archiving…" on the rail) everywhere until it's gone. A
  session you restore is back on the rail at once as **Restoring**, until it's
  ready. Both show in every open window.
- **Searching Sessions no longer hides the list.** The matches in
  conversations squeezed the table above them away a few seconds into a
  search; they now come after it, in one scrolling list. Archived shows only
  archived conversations.
- The CHANGELOG's 2.5.1 entry is put right (it repeated 2.5.2's).

## 2.5.2 — 2026-10-27

- **A review thread resolved on GitHub leaves the dashboard.** Resolving a
  thread doesn't change the pull request's last-updated time, which is what
  the PR watch went by, so a thread you resolved on GitHub stayed "open" in
  work until something else happened on the PR. A PR with open threads is now
  read again every 10 minutes.
- **Ask Claude to reply works.** A reply Claude drafted for a thread you
  handed it with Ask Claude to reply was refused ("wasn't handed to this
  session"). It's accepted now, as is a new reply to a thread the reviewer
  answered after your last one.
- **A pull request that's ready to merge keeps its icon.** Once you had
  looked at an approved, ready-to-merge PR (or one with a conflict or failing
  checks), its session went back to a plain Idle ring on the rail. It now
  keeps the Pull request icon until it's merged; looking only takes it out of
  the Inbox.
- More room between a PR's failing checks and Ask Claude to fix.
## 2.5.1 — 2026-10-26

- **Archive asks first.** Archiving a session from the dashboard (its button,
  `e`, the rail's menu, a Sessions row) now asks before it goes, naming the
  session; the bulk bar asks once for all the ticked ones. Restore doesn't ask,
  and nothing asks when work archives a session itself (a merged pull request,
  Ship, Clean up).

## 2.5.0 — 2026-10-26

- **In background.** A session whose turn ended while a background agent it
  started (a review, a long check) is still at work now says so: the same
  turning arc in teal, "In background", and what the agent is in the rail's
  tooltip. Its Claude's prompt is free, so you can talk to it meanwhile.
- **Background work is seen sooner and longer.** An agent started just as the
  turn ended counts right away (it read Idle until it wrote again), and one
  waiting on a long run stays counted for an hour instead of 15 minutes.

## 2.4.1 — 2026-10-26

- **C# raw strings are coloured right.** An interpolated raw string
  (`$"""…"""`, `$$"""…"""`) is now one string in the Diff and Code tabs. Before,
  a JSON body in one came out coloured as code, and a URL in it as a comment
  from its `//`.
- **zod 4.6.7**, past a high-severity advisory (GHSA-mrhx-c7xc-m3w5: memory
  exhausted validating oversized collections).

## 2.4.0 — 2026-10-22

- **The branch field starts empty.** In New worktree, the suggested branch
  is only shown greyed out: type your own without deleting anything first.
  Left empty with a prompt, the suggestion is used.
- **Add a repo to a session** (⋯ → Add a repo…, `⇧A`, or `work add-repo
  <alias>`). A group session's folder gets another repo, checked out on the
  session's branch. Its Claude is told, and the Diff tab keeps its turns.
- **Session folders, opt in** (`"sessionFolders": true` in config.json,
  experimental). Every new session is a folder of repos, a single repo's
  too, so a repo can be added to any new session. Its folder is named after
  its branch with a short id (`worktrees/fix-login-a3f9c2/<repo>/`), so the
  same branch name in two projects never shares a folder. Its instructions file
  imports each repo's own instead of a generated summary. Sessions you
  already have keep their layout and instructions, whatever the switch says.
- **A session keeps its own repo list.** New sessions record which repos
  they hold; sessions from before go on following their group's config as
  they always did. One visible change with the switch off: removing a repo
  that a live group session records now asks first (**Do it anyway**), and
  the Repos page counts those sessions.

## 2.3.2 — 2026-10-20

- **Only the changed files, in the Code tab.** **Changed · N** under the
  file filter shows just the files changed on the branch, as a tree with
  their folders open. With a filter typed, it searches among them.
- **Filter matches as a tree.** While you filter, **List | Tree** shows the
  matching files flat, as before, or in their folders. The choice is
  remembered.

## 2.3.1 — 2026-10-20

- **Merge conflicts go to the session's Claude.** When one of a session's
  pull requests gets a merge conflict, its Claude is asked to merge the base
  branch in (never a rebase or force push), resolve it, check the build and
  tests, and push. A conflict that takes a decision comes to you as a
  question instead of a guess. On by default; `prWatch.fixConflicts: false`
  turns it off.
- **Sessions start on a Mac app opened from the Dock.** The app got the
  system's minimal PATH, so `claude` wasn't found and every session ended at
  once with "session exited with code 1". work now takes the PATH your login
  shell sets up when it can't find the agent. If you hit this before, run
  `work pty-host --restart` once in Terminal after updating.
- **A worktrees folder you can't create is refused in words.** `work init`
  now creates the folder as you enter it (and expands `~`), and asks again
  when it can't. Creating a worktree under one says what's wrong and where
  to change it (`worktreesRoot`, `work config edit`), instead of a
  permission error's stack trace.

## 2.3.0 — 2026-10-16

- **A session that handed its work to a background agent reads Working.**
  When Claude ends its turn by starting a background agent, the session no
  longer shows Idle while that agent works: it reads Working until the
  agent's result comes back as a new turn. One whose agent has been quiet
  for 15 minutes is taken as finished.
- **Pull requests show right after a restart.** work keeps each session's
  last pull-request check, so after work web or the app restarts the rail
  and the session header show its PRs at once, instead of after the first
  check reaches it a minute or two later.
- **A worktree on another branch finds its PR.** When Claude (or you)
  switched a session's worktree to another branch, its pull request on that
  branch now shows in the rail and the header, and Start links that PR to
  the session.
- **No more console windows flashing on Windows.** Open in editor, desktop
  notifications, status hooks and opening a link each flashed a console
  window for a moment; they no longer do.

## 2.2.1 — 2026-10-15

- **A space in a branch name becomes a dash.** In New worktree's and
  Fork's branch field, `fix login bug` becomes `fix-login-bug` as you type
  or paste; several spaces (and dashes around them) become one dash, and the
  cursor stays where you were typing.
- A new README and [website](https://moberghr.github.io/dirigent/):
  the app first, with every feature and what it does for you.

## 2.2.0 — 2026-10-15

- **Code tab.** A session has a fourth tab, **Code** (key `4`): its files,
  read only. The tree lists what git does (tracked files and new ones that
  aren't ignored), a group's repos as folders. Files changed on the branch
  have a dot, with **See the change** to the Diff. A file Claude changes
  while you read it isn't swapped under you: "File changed · Reload".
  **Open in editor** opens the file in your editor at the line you're
  reading (VS Code in the worktree's window; JetBrains and Sublime at the
  line too).
- **Search the code (Ctrl+T).** As in Visual Studio: one box for types and
  members by name (C#, TypeScript/JavaScript, Python; `GPJ` finds
  `GetPendingJobs`), files by path, and lines with the text in them, across
  a group's repos. Enter opens the place in the Code tab at its line. Ctrl+T
  works from any tab in the desktop app; in a browser tab, which keeps
  Ctrl+T for itself, use the Code tab's search button.
- **Archived sessions in the Sessions list.** **Live · Archived · All** in
  its header, **Restore** on each archived row, and a Project column. An
  archived session says who archived it: you, Ship's merge, its pull
  request merging (the PR watch), or Clean up. The Archived list's time
  column shows when it was archived.
- **A group's repos in the Diff toolbar.** The repo switch moved from above
  the diff to the start of the toolbar. It's always there, listing every
  repo with its file count. Before, picking one repo's commit hid the other
  repos, and the only way back was through Uncommitted.
- **Archive stops what still runs from the worktree.** A dev server or
  `vite` that Claude left running held files open, so the worktree was only
  partly removed. Archive now stops processes whose program is in the
  worktree, and says what it stopped. Never your editor, its language
  servers, or a tool of yours that was only handed a file there. The PR
  watch's automatic archive stops nothing: a worktree with something still
  running is kept. Restore names what still holds a half-removed folder and
  offers to stop it.
- **New worktree names the branch from what you ask.** A Jira key gives
  `feat/<KEY>`, a pasted exception `fix/<its name>`, a question `tmp/…`,
  then a few words from your prompt. Instant, no Claude call.
- **The Inbox uses the whole width** of the window, so names and summaries
  aren't cut short on a wide screen.
- The Diff tab no longer has a reviewed checkbox or Revert on each hunk;
  **Revert file** stays.
- Timeline moved to the session's ⋯ menu.
- A restored session's Claude is no longer reported as "running in another
  terminal".
- Restore brings conversations back in the order they happened.
- What's new opens wider.

## 2.1.0 — 2026-10-14

- **The Inbox count on the taskbar.** In the desktop app, the taskbar icon
  (the Dock icon on macOS) shows how many sessions want you, and the taskbar
  button flashes when a session starts waiting on your answer, unless the
  window is already in front. The flash can be turned off in the version
  menu.
- **Since branch is right for a new branch.** A branch just made from `dev`,
  with nothing committed yet, showed every commit `dev` has that `main`
  doesn't. It now shows nothing until you commit, then only your commits. New
  worktrees remember the branch they were made from, and the diff measures
  from the freshest copy of it (yours or `origin`'s), so changes you merged
  in from it aren't counted as the branch's own.
- **Only new.** When Claude changes files while you read a diff, the "New
  changes" chip in the Diff tab now has **Only new** beside Show and Reload:
  just what changed since the diff on screen, from Claude's last turn before
  it.
- **Review comments in the diff.** A resolved comment you opened folds back
  with **Hide**, top right, where its Show was. Reply, Resolve and Delete
  are proper buttons; Delete asks once more (and says how many replies go
  with it). A reply you're writing on a resolved thread stays open. The
  comment list on the left puts resolved comments last, under their own
  heading.
- The restart card and the version menu name the sessions still running an
  old Claude Code; click one to open it.

Update the desktop app for the taskbar count (its Restart, or the next
start).

## 2.0.13 — 2026-10-13

- **Restart Claude sessions after Claude Code updates.** A running Claude
  keeps the version it started with. When Claude Code has updated, the
  version button gets a dot and a card says how many sessions still run the
  old version; **Restart them** restarts each one, picking up its
  conversation, with its terminal staying open. A session that is working or
  waiting on you restarts when its turn ends, never in the middle of it.
  From a terminal: `work restart`, `work restart <target> <branch>`,
  `work restart --outdated` or `--all`.
- **Your looks.** The Diff tab's **Changes** picker keeps what "Since you
  looked" showed you each time: **Last look** gets back the diff you
  reviewed most recently, and **Your looks** lists earlier ones (the last 20
  per session).
- Right-click a folder or a file in a diff's file tree to mark every file
  under it as viewed, or not viewed (the app's Diff tab and `wd`'s page).
- Moving to another session (the list on the left, `n`, a row of the
  Sessions table, a notification) opens it on its **Terminal** tab, whatever
  tab you were on. j/k still keep the tab, so you can walk the sessions'
  diffs from the keyboard.
- With a session open both in the app and in a terminal (`work tree`,
  `work attach`), the one you type in sets the terminal's size: opening it
  in the app no longer leaves the other terminal drawn at the app's size.
- Dragging a session in the list: letting go between two rows moves it
  where the blue bar shows, instead of doing nothing.

After updating, run `work pty-host --restart` once (it restarts your Claudes,
each picking up its conversation): restarting in place and the terminal size
fix live in the PTY host, which keeps running across updates.

## 2.0.12 — 2026-10-12

- The session's **Diff** tab has the arrows between hunks that `wd`'s own
  page has: more lines around a change, read at the version shown (the
  working tree, a commit, or one of Claude's turns).
- Comments are the same in the app and in the browser: the session's Diff
  tab lists those made on its diff page in the browser, and that page lists
  the Diff tab's. Resolving, answering or deleting one works from either.
- A Restore that can't go through says why where you clicked it — for
  example that Visual Studio still has a file open in what's left of the
  session's folder — instead of only in the button's tooltip.

## 2.0.11 — 2026-10-09

- The desktop app says when its window shows a work web of another version
  (a checkout's, an npm install's, one left from before an update): a yellow
  ⚠ in the version pill, and in its menu which versions and how to put them
  together (quit and reopen the app).

## 2.0.10 — 2026-10-09

- A **Time** tab (`g h`): each workday's hours per Jira ticket, suggested from
  what you did — Claude's working time in each session (its Jira key, or the
  key in its branch), your commits, the issues you moved — and kept current
  as you go (after each turn, every half hour, and the last two weeks' days
  you weren't running work). The timesheet tool's rules, as settings
  (`time` in config.json): a 7.5 h day, Claude time ×5 capped at 7 h, quarter
  hours, at least half an hour a ticket, the rest to a gap ticket
  (`time.gapTicket`), days off to `time.timeOffTicket`, `time.holidays`.
  Unlike the tool, a day never goes over its hours. Edit a day's rows, mark
  it off, or gather it again; your edits survive a rebuild.
- **Post to Tempo**, per day, only on your click. work reads Tempo's day
  first: what it posted before and you still want stays, what you took out
  goes, worklogs you made by hand are never touched (and one that already
  covers a row isn't posted again). Set `TEMPO_API_TOKEN` for work web and
  `time.tempo.accountId`. A day then reads "in Tempo", or "changed since
  posted".
- **Outlook meetings and Teams chats** (Connect in the Time tab: a code to
  enter at microsoft.com, with the timesheet tool's app registration in
  `time.graph`). What no ticket could be read from — a session without a
  key, a commit naming none, a meeting, a chat — is placed by the AI step
  (no tools; only on the day's candidate tickets; marked "AI"). A meeting
  on a ticket counts 1:1; the rest keep their room in the gap ticket.
- **Ask about this day** opens the Ctrl+K assistant on the day on screen,
  and `work timesheet show | set | reset | off | gather | post` does it
  all from a terminal.
- What the timesheet tool had, in `time`: **hints** (its TICKET_HINTS:
  words that mean a ticket, for worktrees and meetings that don't name it;
  `placeholder` for a ticket still to create in Jira, said on its row),
  **effort** (Claude minutes 1:1, its `build --effort`), **vacation** days,
  and **catchUpDays** (how far back, up to 92). A ticket Jira has as done
  says "resolved" on its row. Jira counts what you updated (a comment, an
  edit), not only what you moved; a meeting whose subject names a ticket,
  or a chat where someone named one, is on it without the AI step.
- The session's **Diff** tab: **Open in browser** (the diff on the page `wd`
  opens, in your browser, beside the app) and **Full screen** (the diff fills
  the window; Esc leaves).
- The **Jira** tab shows every open issue of yours: a service desk sets a
  resolution on issues still waiting for feedback, which hid them.

## 2.0.9 — 2026-10-08

- Who opened a pull request on GitHub: "by @dana" on each PR's section in a
  session's PR tab, and on Start's rows for PRs that aren't yours.
- Start's pull requests have the repo as a column of its own, and a quick
  filter above them: a chip per repo (with how many), several at once, over
  both lists — remembered in this browser.

## 2.0.8 — 2026-10-08

- Restore of a session whose worktree git removed only in part brings it
  back. `git worktree remove` stops at a file in use (Visual Studio's), after
  dropping the folder's git link: archiving read that as "kept" and dropped
  its save of the uncommitted files, and Restore, seeing the folder, only
  un-archived it — a folder with no git, shown as "a detached HEAD". Now the
  archive counts it removed and keeps the save, and Restore (or `work tree`)
  sets what's left aside, makes the worktree again on its branch, puts the
  save back and copies the files that were left over it. The dashboard says
  "not a git checkout any more" for such a folder.
- A terminal whose Claude was stopped from outside — `work stop`, Archive,
  Delete — no longer freezes in an open tab, taking no input: the tab is
  told it ended and offers Enter to start it again. ⋯ → **Reconnect
  terminal** (⇧R) reconnects whenever a tab seems stuck. (The fix is in
  the PTY host: `work pty-host --restart` once after updating.)
- A reply to a PR review thread is never posted when the last word in it is
  already yours (a PR author's Claude once answered his own comment as if
  it were a reviewer's), or when the thread was resolved since: work reads
  the thread on GitHub right before posting. And when gh can't say who you
  are, no review feedback is handed to Claude at all.
- Restore brings a session back as it was before Archive. Besides the
  branch, the worktree and the uncommitted files, it now keeps the
  worktree's git-ignored files that aren't build output — local settings
  like `appsettings.Development.json` or `.env.local`, and the editor's
  state (`.vs`) — and the Diff tab's turns (archiving deleted them). A
  Restore that can't make the worktree says why.

## 2.0.7 — 2026-10-08

- Work on someone else's pull request, on their branch: what you push lands
  in their PR. New worktree → **Start from a pull request…** (paste its link,
  or its number in the project picked), **Work on it** beside Review on
  Start's "Waiting for your review", or `work tree --pr <link>` (`--pr 12
  <repo>`). The repo and branch come from the PR, and its Claude is told
  whose branch it is, to get up to speed and wait for what you want, and to
  post nothing on GitHub (with `--prompt`, what to do after reading up). A
  PR from a fork is refused: its branch isn't on origin, so nothing could be
  pushed to it; a fork's **Review** now opens on a branch of its own and
  checks the PR out there (it used to open an empty branch of that name).
- A session on someone else's PR — working on it or reviewing it — is no
  longer handed that PR's review threads (they're its author's) or asked to
  fix its failing checks: the PR watch tells your PRs from others' by author.

## 2.0.6 — 2026-10-07

- Creating a worktree is faster, and leaves your main checkout alone: a
  branch that already exists (a group's, made first in each repo) is brought
  up to its upstream by moving its ref, where work used to check it out in
  your main checkout, pull, and check the old branch out again (~10 s a repo
  on a big one). The main checkout is pulled only when the new branch starts
  from it. Git writes the worktree's files in parallel (`checkout.workers`:
  6-8.6 s became 2 s for 5,000 files on Windows), and a group's repos fetch
  at the same time. A two-repo group that took 46 s should take about 10.

## 2.0.5 — 2026-10-07

- Context on Opus 5 reads against its 1M window: the header said 96% where
  Claude Code's own line said 19%.
- A group's merged PR keeps its pill (purple, as on GitHub) beside the one
  still open, in the rail and the header: you see it had one, and merged it.
- A session's pull requests have their own tab, **PR** (key 3; Timeline is 4):
  one section per PR — a group's repos, and a second PR from the same branch —
  with its stage, checks (Ask Claude to fix), Ship…, and its review threads
  and drafts. One "Ask Claude about all" on top for every thread with no
  reply. The header keeps one "Needs you" line that opens the tab, so the
  terminal keeps its height however many threads there are.

## 2.0.4 — 2026-10-06

- `brew install moberghr/work-tree/work` builds its native modules again:
  npm skipped their install scripts, so better-sqlite3 was never compiled
  (every `work hook` failed) and node-pty couldn't start terminals. The
  release now writes the tap's formula from the one in the repo, so changes
  to it reach the tap.
- The desktop app's updates apply again on Windows. The app started work web
  from its own install folder, which Windows then wouldn't let Velopack move,
  so Restart came back on the old version (2.0.2 → 2.0.3 did, every time).
  The app and the servers work starts in the background now run from the
  home folder. Updating from 2.0.3 still needs work web stopped once: quit the
  app, `work web --stop`, start the app.

## 2.0.3 — 2026-10-06

- Terminals start in the macOS desktop app again: node-pty's `spawn-helper`
  shipped without its executable bit ("posix_spawnp failed"). The app's
  build sets it and opens a terminal before it ships, and work fixes the bit
  itself before the first terminal, on any install (brew and npm too).
- The Diff tab, like the standalone review page: one toolbar over the
  diff, and **Changes ▾** — the branch's commits and Claude's turns in one
  list, newest first. Click one to see just it, Shift+click for a span
  across commits and turns, in either scope. Last turn and Since you looked
  are its shortcuts. Loading keeps the diff on screen with a thin bar under
  the toolbar; a group opens on the repo that has changes; no comments is
  one line, not half the sidebar.
- A session's turns survive its commits: each commit used to wipe them
  back to "Initial", so a session where Claude committed as it went had
  no turns to pick.

- The desktop app shows an update's download as it happens: a progress bar
  with the percentage, on the card and in the version menu, then Restart, then
  "Installing…" until the app is back. The app tells its own window directly,
  so what it shows is always the app's own version and update.
- For working on work: `work web --dev`, a second server with a checkout's
  build next to the real one, on your real sessions (no hooks, notifications
  or background jobs; it refuses a build that would migrate the database), and
  the dev app — `npm run app:dev` / `npm run app:demo`, "work dev" with DEV on
  its icon — side by side with the installed app.
- PR review comments: Claude now plans and changes nothing. Per comment it
  says what it would change (or why not) and drafts the reply; it edits,
  commits, pushes and posts only once you say yes, since a reviewer can be
  wrong. CI failures are still fixed and pushed straight away.
- A long review round no longer reaches Claude cut off before the
  instructions (it then drafted its replies in the chat, where the dashboard
  can't see them). Several threads with no reply fold under one heading, with
  one "Ask Claude about all".
- A group session is no longer archived while one of its PRs is still open
  when GitHub or git didn't answer (right after the computer woke): a repo
  that couldn't be read was taken for one with nothing in it.
- `work web --dev --stop` works on Linux: a server that has exited is no
  longer taken for a running one.

## 2.0.2

- The desktop app installs an update in seconds, not a minute and a half: it
  carries the CLI as one archive (and half the files it had), unpacked once
  under `~/.work/runtime`. Restart says it's installing until the app is back.
- The app runs its own work web: one of another version that is already
  running (a dev checkout's, the one from before an update) is replaced, so
  its version and updates are the app's. Your Claudes keep running.
- Comments and work's notes to a session's Claude are resolved once its turn
  ends, and the Diff tab's badge counts only open ones: no more resolving or
  deleting them by hand.
- The version comes from the release tag: `package.json` keeps `0.0.0-dev`,
  and a local build says what it is (`2.0.2-dev.3+aeed538`).

## 2.0.1 — 2026-10-05

- A review reply posted from a session (`work pr post`, or Post in the
  dashboard) no longer leaves the session saying a thread waits on you: the
  thread leaves the Needs you line, the review count and the Inbox at once.
- `work pr post` resolves each thread it answers; `--no-resolve` leaves one
  open, for a question a person should answer.

## 2.0.0 — 2026-10-05

### Upgrading
- Node 22.13 or newer.
- `work dash` is gone: use `work web` (the dashboard) and `work attach` (a
  real terminal on any session, the same Claude the dashboard shows).
- Session state moves to SQLite (`~/.work/state.db`), imported from the old
  files on first start; `work state --export <dir>` writes it back as files.
- Sessions' Claudes now run in the PTY host, a background process that starts
  by itself: closing a terminal or restarting `work web` no longer stops them.

### Dashboard (`work web`)
- The Inbox: only what wants you, with Allow / Deny for permission prompts,
  snooze, "blocked by" a session or PR, and a Review queue over finished
  sessions.
- In review: a session whose PR waits on others leaves the Inbox, and comes
  back when the PR wants you (ready to merge, a conflict, failing checks). PR
  pills on every rail row and in the session header, each linked.
- A quieter layout: Inbox, Sessions, Start and Jira; a two-line rail row per
  session; the session page with one button, a ⋯ menu and a "Needs you" line.
- Sessions table with bulk actions; pins, sections and drag order in the rail;
  Ctrl+P to jump, Alt+1…9, j/k; a right-click menu per session; keyboard
  shortcuts for every session action, and `?` to list them.
- Per session: Since you looked and Last turn diffs, a Timeline, Catch me up,
  Notes, time worked (with Jira worklogs), context usage, "same files as"
  overlap warnings, behind-main with Update from main.
- Stacked sessions: a session made from another's branch follows it, and moves
  onto main when it merges. Fork a session from where it is.
- The PR watch: CI failures and review feedback go to the session's agent,
  which drafts replies; you post them. Merged work archives itself (never a
  repo's own checkout).
- Archive keeps everything — the conversation, uncommitted work, drafts and
  notes — and Restore brings it back. Conversations are kept and searchable
  beyond the agent's own retention.
- Start: New worktree from a prompt, your PRs and reviews; the Repos page
  (scan folders, add or ignore repos, manage groups); a Welcome page on a
  fresh computer.
- Activity panel (what runs in the background, and why), Today digest, the
  Ctrl+K assistant, the Jira watch, desktop notifications that follow where
  you're looking.
- Updates: the version on the top bar opens Help — Check for updates, What's
  new (the release notes), keyboard shortcuts — and the app says when there's
  a new version.

### CLI
- Talk to sessions from anywhere: `work read`, `screen`, `send`, `wait`,
  `start`, `stop`, `answer`.
- Session actions: `work update`, `catchup`, `snooze`, `pin`, `section`,
  `note`, `block`, `time`, `fork`, `cleanup`, `search`, `digest`, `sessions`,
  `overlaps`, `state`.
- `work move export` / `import`: take your sessions and conversations to
  another computer. `work init` finds the repos in your repos folder.
- Sessions run in the PTY host by default: they survive restarts and reboots,
  and the dashboard shows the same terminal.

### Platform
- The desktop app (Windows, macOS arm64, Linux) ships through Velopack with the
  CLI inside, and updates itself.
- Agents behind an adapter interface: Claude Code today, others ready to plug
  in.
- Faster: each `work` command loads only itself, hooks start leaner, archived
  sessions load only when shown, a smaller dashboard; one GitHub search for
  every PR list.
- The terminal gets its GPU renderer back after a GPU reset.

### Engineering
- `src/core` split by feature, the HTTP front-end in `src/server`.
- Tests are typechecked; ESLint; coverage report; Prettier; an audit gate on
  shipped dependencies; only what the CLI imports is shipped; a lockfile
  (`npm-shrinkwrap.json`) for global installs.
