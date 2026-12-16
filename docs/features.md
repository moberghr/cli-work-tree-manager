# Every feature, by area

What Dirigent does, and what each thing does for you. The [README](../README.md) is the short version; [reference.md](reference.md) has the keyboard, the commands and the settings.

**On this page:** [Knowing who needs you](#knowing-who-needs-you) · [All sessions in one place](#all-sessions-in-one-place) · [A terminal for every agent](#a-terminal-for-every-agent) · [Reviewing what the agent did](#reviewing-what-the-agent-did) · [AI reviews](#ai-reviews) · [Plan before building](#plan-before-building) · [Reading the code](#reading-the-code) · [Pull requests](#pull-requests) · [Starting work](#starting-work) · [Sessions that work together](#sessions-that-work-together) · [Keeping branches healthy](#keeping-branches-healthy) · [Finishing and cleaning up](#finishing-and-cleaning-up) · [Usage and accounts](#usage-and-accounts) · [Time](#time) · [The app itself](#the-app-itself)

Where this page says Claude, it means the session's agent. Claude Code gets everything here; [another agent](../README.md#what-it-works-with) gets the parts that don't read its conversation.

---

## Knowing who needs you

<img src="assets/screens/inbox.png" alt="The Inbox" width="900">

| Feature | What it does for you |
|:---|:---|
| **Inbox** | One list of the sessions that want you, most urgent first: *needs your input* (a permission prompt or a question), *done* (finished, not looked at), *needs you* (a pull request ready to merge, in conflict or failing; unanswered review threads; a review that is ready). Everything else is summed up in one line. |
| **Allow / Deny from the Inbox** | Answer a permission prompt (`Bash npm test`) without opening the terminal. Dirigent types the answer only after checking the screen still shows that exact request. |
| **Questions** | When the agent asks you to pick from options, the session shows as needing your input, with the question. |
| **Follow up** | A finished session's row shows the agent's last reply and takes your answer, without opening the session. |
| **Notifications** | A notification when a session needs you or finishes, but not for the one you're looking at. Your own command can run too (a sound, a Slack ping). |
| **Dock / taskbar badge** | The desktop app shows the Inbox count on its icon and flashes when a session starts waiting on you. |
| **`Alt+I`: next that wants you** | One key takes you to the next session that needs attention, round and round, opened where the thing that waits is (its terminal, diff, plan or PR). `Alt+Shift+I` goes back. |
| **Review all** | Walks the finished sessions one by one, each opened on its last turn's diff. |
| **Snooze** | "Not now": 2 hours, until tomorrow, until a time you pick, or until something changes. |
| **Blocked by** | Mark a session as waiting on another session or a pull request. It stays out of the Inbox until that is done, then you're told. |
| **Status at a glance** | Every session shows where it stands: working, in background (it left a command or sub-agent running), needs you, done, asleep, idle, stale, with its pull request's stage beside it. A turn that ended on an API error or a rate limit says so. |
| **What it left running** | A background command still running half an hour after the prompt is flagged, with **Stop…**. **Processes…** shows what a session holds in memory. |

## All sessions in one place

<img src="assets/screens/sessions.png" alt="The Sessions table, with the list on the left grouped by project" width="900">

| Feature | What it does for you |
|:---|:---|
| **The session list** | Every session on the left, on every page, with its status, project and pull requests. Three views: **Mine** (your order: pin, drag, your own sections), **State** (needs you, working, idle, snoozed, older) and **Project** (a card per project). Older sessions fold away. |
| **Colours** | Give a session, or every session of a repo, one of six colours. |
| **Sessions table** | Status, summary, changes and last activity for every session, with filters and grouping. **Live · Archived · All**, with **Restore** on archived rows. |
| **Select several** | Archive, restore, snooze, prompt or delete many sessions at once. |
| **Today** | What each session did today, yesterday or this week: your prompts, its finished turns, its pull requests. **Copy as Markdown** gives you a standup note. |
| **Quick switcher (`Ctrl+P`)** | Type a few letters of any session, archived ones included. Works from inside a terminal too. |
| **Command palette (`Ctrl+Shift+P`)** | Every command that applies now (Archive, Snooze, Ship, Go to Settings…), each with its key. Or type `>` in the quick switcher. |
| **`Alt+1…9`, `Alt+J` / `Alt+K`** | Jump to the first nine sessions, or walk the list. |
| **`Alt+O`: back to the last session** | Between two sessions and back, each on the tab you left it on. |
| **Focus mode (`Alt+H`)** | Only the session on the screen: no top bar, no list. The same key, or its corner button, brings them back. |
| **Search past conversations** | "What did we do about X?": every word in any session's conversation, live or archived, kept beyond Claude Code's own 30 days. |
| **Overlap warning** | "Same files as chore/deps-update": two live sessions changing the same files will conflict when the second one merges. |
| **Context fill** | "84% full" when a conversation is getting long, so you start fresh before the agent loses the thread. |
| **Notes** | Your own scratchpad per session (what you decided, what to tell the reviewer), with **Send to Claude** when you want it to know. |
| **Catch me up** | A few sentences on where a session stands, for one you haven't touched in days. |
| **Timeline** | How a session got where it is: prompts, turns, commits, pull request events, and how long the agent worked each day. |
| **Tasks** | A small to-do list in the top bar, shared with `dirigent todo`. |

## A terminal for every agent

<img src="assets/screens/hero.png" alt="A session's terminal with its diff beside it" width="900">

| Feature | What it does for you |
|:---|:---|
| **Terminal tab** | The agent itself, live, in the app. Type to it as in any terminal. |
| **Beside the terminal** | The Diff, the Code or the Review in a pane next to the terminal, so you read while it works. |
| **Clickable paths** | Click a file path the agent printed: Markdown, images and HTML open beside the terminal, anything else in your editor. Right-click to reveal it or copy the path. |
| **Pages the agent shows you** | An agent can put a file beside its terminal itself (`dirigent show`): a plan in Markdown, an image, an HTML page it built, rendered and sandboxed, following its edits. |
| **Dictation** | 🎤 **Dictate** (`⌘'` / `Ctrl+'`) opens a box over the terminal that fills as you speak; fix a word, Enter sends it. It uses the browser's own speech recognition (so the audio goes to that browser's speech service, and the box says so); where there is none, the box takes what your system's dictation types. It never sends by itself. |
| **Sessions survive restarts** | Agents run in a background host, not in the app: closing the window, restarting or updating the app doesn't end them. After a reboot Claude Code sessions come back with their conversation. |
| **`dirigent attach`** | The same session in your own terminal (Windows Terminal, iTerm, …), at the same time as the app. `Ctrl+]` detaches. |
| **Open in editor / terminal** | One key opens the session's folder in your editor or the session in your terminal app. |
| **Idle sleep** | An agent nobody is using, with nothing running, is stopped after a while to free memory. Opening the session resumes it where it was. |
| **Kept up to date** | Dirigent updates Claude Code for you, tells you which sessions still run the old version and restarts them in place, each when its turn ends. |
| **Send a prompt** | Saved instructions ("Review your changes", "Add tests", "Open a pull request") sent to a session from its ⋯ menu, or to many at once. Your own prompts, per repo if you like. |
| **Ask (`Ctrl+K`)** | An assistant that knows what's on your screen: "which of these is safe to archive?", "what's blocking this one?". It looks things up by itself; anything that changes something goes through a permission prompt. |
| **Setup script** | Set a command per repo (Repos page, or `dirigent config repo`) and Dirigent runs it in each new worktree, after the copied files. The session shows it running, done or failed, with its log, **Run again** and **Stop**. The agent starts when it ends; if it failed, the agent is told what and where the log is. |
| **Dev server and preview** | Each worktree gets its own port; start its dev server from the session and open the preview. |

## Reviewing what the agent did

<img src="assets/screens/diff.png" alt="The Diff tab, with the list of turns and commits" width="900">

| Feature | What it does for you |
|:---|:---|
| **Diff tab** | Uncommitted changes, or everything on the branch since it left its base, side by side or unified, with syntax highlighting. It is never empty while the session changed something: it falls back to the branch or the last turn and says so. |
| **Turns and commits** | Every turn of the agent is recorded. **Changes ▾** lists them with the branch's commits: show one, or Shift+click for a span. **Last turn** is one click. |
| **Since you looked** | The diff opens on what changed since you last reviewed this session, not everything again. |
| **Comments to the agent** | Comment on a line, a file or the whole change; the agent gets the comments on its next turn, and they're marked resolved once it has addressed them. |
| **Revert file** | Undo an uncommitted file back to its last commit, and tell the agent not to bring it back. (`dirigent revert --lines` does part of a file.) |
| **Viewed** | Tick files as you review them. A file the agent changes again is unticked. |
| **Several repos** | In a session that spans repos, a switch at the top picks the repo, with each one's file count. |
| **Branches** | When a session worked on more than one branch, a tab lists them with what each holds. |
| **Full screen, Open in browser** | The diff over the whole window, or on its own page in your browser. |
| **`dg`** | The same diff page for any folder, from the command line, with or without a session. |

## AI reviews

<img src="assets/screens/reviews.png" alt="The Reviews page with a pull request prepared as a review" width="900">

| Feature | What it does for you |
|:---|:---|
| **A session's Review tab** | Before any pull request: one click reads everything the branch changed, across all its repos, and gives you a summary, the flows it adds, changes and removes, stories ranked by risk with the tests each has and what no test touches, and notes sorted into bug, check and minor. |
| **A recommendation, and your decision** | The review ends with *ready*, *fix first* or *discuss*, and why. Write what you want done and the session's agent gets it, or send it the notes as they are. Nothing is posted anywhere. |
| **Reviews page** | The open pull requests that wait on you, each prepared as a review in the background, with the files grouped by kind of change (generated and mechanical ones out of your way) rather than by name. |
| **Reads the discussion first** | A review knows what reviewers and the author already wrote on the PR, so it doesn't raise what was settled. |
| **Draft comments, submitted by you** | Comments are drafted on the lines that deserve one. Edit or drop them, then submit as **Comment**, **Approve** or **Request changes**, in your own name. |
| **Fix it myself** | Starts a session on the pull request's branch with the review's notes, for when fixing is quicker than explaining. |
| **You choose what is reviewed** | Per repo: every PR, only the ones that ask for you, or none. Your own PRs and drafts are hidden unless you ask for them to be listed or reviewed by themselves. An optional daily cap, and big PRs wait for a click. |
| **Tell reviews what matters** | "Reviews pay attention to": your own list, for everything or for one repo. |
| **Read-only by construction** | Preparing a pull request's review only reads a temporary checkout of it. Nothing from the PR is run, installed or built. |

## Plan before building

| Feature | What it does for you |
|:---|:---|
| **Plan mode** | Ask a session's agent to write a plan and get it approved before it builds. Off, *when the data model is touched* (migrations, SQL, schema, entities) or *always*: for one session, for a repo, or for everything (Settings → Plans). |
| **The Plan tab** | The plan, in the order you need it: the data model first as an entity diagram (new, changed and the existing neighbours), each field before and after, the migration steps with what is destructive, what needs a backfill, how long it locks and how to roll it back; then the code by behaviour; then the decisions only you can make. It opens as a short list of headings with counts. |
| **Comment on anything** | Every entity, field, relation, migration step, call and decision takes comments. **Request changes** sends them to the agent in one message; it answers in threads and submits a new revision, and the tab shows what changed since the last. |
| **Decisions block approval** | **Approve** is disabled until every decision has an answer; the agent is told which answers differ from its own default. |
| **Edits are held until you approve** | While a plan waits, the agent's file edits are refused (Claude Code's Edit, Write and NotebookEdit; in the data-model mode only the data-model files). A shell command that writes a file is not stopped, and neither is an agent other than Claude Code. A new revision after approval holds them again. |
| **A second agent reads it first** | A read-only agent checks the plan against the code and leaves its doubts as comments you can resolve or pass on. Turn it off in Settings → Plans. |
| **In the Inbox** | A session whose plan waits for you is in *needs you* until you approve or send it back, with a notification. |
| **Plan against result** | Once it is built: which planned files were touched, which changed files the plan didn't name (data-model ones marked), and which planned entities and fields show up in the changes. |
| **For the pull request** | `dirigent plan export --format md` prints the plan with a diagram of the data model, to paste into the PR description. |

## Reading the code

<img src="assets/screens/code-search.png" alt="Code search: files by name and lines with the text" width="900">

| Feature | What it does for you |
|:---|:---|
| **Code tab** | The session's files as they are now, read only: a tree, a filter, highlighting. Files changed on the branch are marked and link to their diff; **Changed** shows only those. |
| **Search the code (`Ctrl+T`)** | As in Visual Studio: types and members by name (`GPJ` finds `GetPendingJobs`), files by path, and lines containing the text, across all of a session's repos. Enter opens the place at its line. |
| **Open in editor** | The open file in your editor at the line you're reading, in the worktree's window (VS Code, Cursor, JetBrains IDEs, Sublime). |

## Pull requests

<img src="assets/screens/pr.png" alt="The PR tab" width="900">

On GitHub, GitHub Enterprise and Azure DevOps.

| Feature | What it does for you |
|:---|:---|
| **PR tab** | Every pull request of the session with its stage (waiting for review, approved, ready to merge, conflict, checks failing), its checks and its review threads. |
| **Ask Claude to fix** | Failing checks are sent to the session's agent, once per pushed commit, with which checks and why. |
| **Review comments to the agent** | New review comments from people with write access (and the review bots you trust) go to the session's agent. It plans what to change and drafts a reply to each thread. |
| **Replies only on your yes** | Drafts show under each comment, editable. **Post & resolve** sends them, or tell the agent "yes" in the conversation. Nothing is posted without you. |
| **Conflicts** | When the PR gets a merge conflict, its agent merges the base branch in and resolves it, and asks you when a conflict takes a decision. |
| **Ship…** | Push, open the PR (ready or draft), and merge, checking first that the PR still has the commits you reviewed. A session with several repos ships repo by repo. |
| **Merged → archived** | When every PR of a session has merged, it archives itself. **Keep** holds on to one you're not done with. |
| **PR pills** | Each session's PRs on its row, numbered and coloured by stage; a click opens it on the host. |
| **Each of these is a switch** | Auto-archive, fixing checks, fixing conflicts, handing over review comments and waking a sleeping agent for them are settings you can turn off. |

## Starting work

<img src="assets/screens/start.png" alt="Start: your pull requests and the ones waiting for your review" width="900">

| Feature | What it does for you |
|:---|:---|
| **New worktree (`Alt+N`)** | A project and what the agent should do. The branch is named from your words (`PAY-31 …` → `feat/PAY-31`, a stack trace → `fix/…`, a question → `tmp/…`), checked against the branches that exist. Paste images into the prompt. |
| **Start from a PR** | Paste a PR link or number to work on that branch, someone else's included. |
| **Start** | Your pull requests and the ones waiting for your review, each one click from a session. |
| **Issues** | Your assigned Jira issues, each with **Start**. With a rule (`jira:PAY -> api (auto)`) newly assigned issues of a Jira project start by themselves in the right repo; without one, Dirigent only suggests the project. |
| **Fork** | A new branch and worktree from where a session is, with a new agent that gets a summary of the conversation so far. |
| **Stacked sessions** | A session made from another session's branch follows it: it takes in the parent's new commits when clean, and moves onto main when the parent merges. |
| **Groups (several repos)** | One session folder spanning several repos (backend and frontend), one agent seeing all of them, with a combined `CLAUDE.md` written for the group. |
| **Add a repo…** | Halfway through, the work needs the docs repo too: ⋯ → **Add a repo…** checks it out into the session's folder on the session's branch. The agent is told and sees it at once; nothing restarts. |
| **Local settings copied** | Git-ignored files you need to run the app (`appsettings.Development.json`, `.env.local`) are copied into every new worktree. |
| **Repos & groups page** | Every git repo in your folders, to add with one click, and groups to make from them. Each repo's own settings (its checks, dev command, reviews, colour) are here. |

## Sessions that work together

| Feature | What it does for you |
|:---|:---|
| **Coordinate** | Tick **Coordinate** when you start a session (or grant it later) and its agent may start sessions of its own for parts of the job, each on its own branch, message them, and collect their reports. They sit under it in the list. |
| **Reports go to the coordinator** | A child's "done, here is what is left" reaches the session that started it, not your Inbox. You see what each reported and what the coordinator decided. |
| **Your prompts stay yours** | A child's permission prompts and questions are yours to answer unless you turn on "A coordinator answers for its sessions". |
| **Sessions can talk** | Any session can read another's conversation or screen, message it and wait for the answer (`dirigent read`, `dirigent send --wait`). Approving another session's tool call is never allowed in advance. |
| **Every session knows where it is** | Each agent is told on start that it runs in Dirigent and which commands it has, so "check what the api session decided" just works. |

## Keeping branches healthy

| Feature | What it does for you |
|:---|:---|
| **Behind main** | "↓ 34 behind origin/main" and whether merging would conflict, with **Update from main** (a rebase or a merge, aborted cleanly on a conflict, and then **Ask Claude to resolve**). |
| **Pull on return** | Going back into a worktree pulls its branch and continues the last conversation. |
| **Stacks kept current** | Stacked sessions are brought up to date from their parent by themselves, if you want. |

## Finishing and cleaning up

| Feature | What it does for you |
|:---|:---|
| **Archive** | Stops the session's agent and whatever still runs from its folder, keeps the conversation, a written summary, uncommitted files and local settings, and removes the worktree when nothing would be lost. A branch that was squash-merged through its PR is removed too. |
| **Archive script** | Set a command per repo and Dirigent runs it in the worktree folder just before it removes the worktree (Archive, `dirigent remove`, Cleanup, Delete worktree), once per removal. Nothing runs when the worktree stays. Each repo's script has two minutes; if it fails, times out or cannot run, the archive goes on and tells you. |
| **Restore** | Brings an archived session back as if it had never left: branch, worktree, uncommitted files, local settings, its turns and its conversation. |
| **Clean up** | What can go and why: merged worktrees, build output in worktrees idle for a week (`node_modules`, `bin/obj`, `.next`…), and local branches already in main. Nothing with unpushed work. |
| **Folder gone** | A session whose folder was deleted outside Dirigent says so and offers **Forget**, instead of failing to start. |
| **Move to another computer** | `dirigent move export` / `import` takes your sessions, conversations and settings to a new machine; worktrees come back from origin. |

## Usage and accounts

<img src="assets/screens/usage.png" alt="The usage panel: plan limits per Claude account, tokens per model, and the sessions that used the most" width="900">

| Feature | What it does for you |
|:---|:---|
| **Usage meter** | The nearest plan limit in the top bar ("Claude 5h 42%"), amber from 70% and red from 90%. The panel has the 5-hour, weekly and model-specific windows of every account, tokens today and this week per model, and the sessions that spent the most. |
| **Several Claude accounts** | Add logins, choose the default, and move one session, or all of them, to another login when one runs out. An interrupted turn carries on. |
| **Which account, and who it is** | With more than one account, a session's header and its row's tooltip say which one it runs on. The Accounts page shows each as a card: logged in or not, its sessions, its last usage reading, and the email and organisation it is logged in as; two accounts that are one login say so, since switching between them changes nothing about limits. |
| **Copy setup** | Take MCP servers, plugins, `CLAUDE.md`, agents, commands and permissions from one account to another. |

## Time

<img src="assets/screens/time.png" alt="The Time tab's month: hours per ticket per day" width="900">

For teams that log hours per Jira ticket.

| Feature | What it does for you |
|:---|:---|
| **Time tab** | Each workday's hours per ticket, suggested from what you did: the agents' working time per session, your commits, the issues you moved, and (if you connect Outlook and Teams) your meetings and chats. Each row says where its hours come from. Change what you like. |
| **Month** | The whole month in one grid: edit cells, see what is posted, post the days that are ready. |
| **Post to Tempo** | One click writes the day or the month to Tempo, and never touches worklogs you made by hand. Tempo and Outlook are connected from the app. |

## The app itself

<img src="assets/screens/theme-tokyo-night.png" alt="The app in the Tokyo Night theme" width="900">

| Feature | What it does for you |
|:---|:---|
| **Desktop app** | Windows, macOS and Linux. It updates itself (Restart when it's downloaded) and tells you what's new; your agents keep running through the update. |
| **Settings page** | Everything in one place, each setting with its default: General, Agents & terminals, Theme, Pull requests, Reviews, Issues, Time, Archive & usage. |
| **Themes** | Follow the system, Light, Dark, Midnight, Dracula, Tokyo Night or Kanagawa. The terminal can match the app or have its own theme, font, size and line height. |
| **Activity** | What Dirigent does in the background (checking PRs, preparing reviews, cleaning up, archiving) and why, in one panel. Its dot turns amber when something needs you. |
| **Welcome** | First start: where your repos are, which to add, and whether your tools are there. |
| **Keyboard** | Every shortcut works from inside a terminal. Change any of them in Settings → Keyboard, or set a leader key and get one plain letter each (`e` archives, `z` snoozes, `g i` goes to the Inbox). See [reference.md](reference.md#keyboard). |
| **Demo** | `dirigent web --demo`: the real app on a simulated world, for trying it out or showing it to someone. |
| **Guided tour** | Two minutes on that demo world, one stop at a time: the list, the Inbox, an agent asking for permission, dictation, the Diff, the PR and Ship, Ask, Settings. Offered on Welcome, always in the version menu and in the shortcuts list (`Ctrl+/`); `dirigent web --demo --tour` starts in it. Nothing of yours is read or written. |
| **The command line** | Every action is also a `dirigent` command: see [reference.md](reference.md#the-command-line). |
