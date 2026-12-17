<div align="center">

<img src="docs/assets/dirigent-icon.svg" alt="" width="88" height="88">

# Dirigent

### Run ten Claude Code sessions at once, and always know which one needs you.

Dirigent is a desktop app, and a command line, for working with AI coding agents on many branches at the same time.<br>
Every task gets its own git worktree and its own agent. One window shows all of them: who is waiting for your answer,<br>
what each one planned and changed, what a review of it says, and where its pull request stands.

[**Download**](#install) · [Tour](#a-tour) · [All features](docs/features.md) · [Keyboard, CLI and settings](docs/reference.md) · [Website](https://moberghr.github.io/dirigent/) · [Changelog](CHANGELOG.md)

[![Release](https://img.shields.io/github/v/release/moberghr/dirigent?label=release)](https://github.com/moberghr/dirigent/releases/latest)
[![npm](https://img.shields.io/npm/v/@moberg_hr/dirigent?color=cb3837&logo=npm&label=npm)](https://www.npmjs.com/package/@moberg_hr/dirigent)
[![Platforms](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-555.svg)](#install)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<img src="docs/assets/screens/hero.png" alt="Dirigent: every session on the left, grouped by project; one session's Claude Code terminal in the middle, asking for permission; its diff beside it" width="920">

</div>

> **Dirigent is the new name of work.** The commands are now `dirigent` and `dg`; `work` and `wd` still run them. The npm package is now `@moberg_hr/dirigent`, and your settings are where they were. The installed app is still listed as **work**.

> **New this month:** [plan before building](#agree-on-the-plan-before-it-builds) · keys that work from inside a terminal, a command palette · [setup and archive scripts per repo](#and-the-rest) · which Claude account a session runs on · a [two-minute guided tour](#install) · dictation. The [changelog](CHANGELOG.md) has every release.

---

## What you get

- **An inbox, not a wall of terminals.** The sessions that want you, most urgent first: a permission prompt (Allow or Deny right there), a question, finished work you haven't looked at, a pull request that is ready or failing.
- **One step from a sentence to a working agent.** Say what should be done. Dirigent names the branch, makes the worktree, copies your local settings in and starts the agent on it. Or start from a Jira issue or a pull request.
- **A plan you approve before anything is built.** Ask an agent to hand in a plan first. You get the data model as a diagram, the migration steps with what is destructive, and the decisions that are yours. Its file edits are held until you approve.
- **Review by turn, not by wall of diff.** Every turn of the agent is recorded. See what the last instruction changed, or everything since you last looked, and leave comments it reads on its next turn.
- **A second opinion before you open a PR.** One click reads the branch and tells you what it adds, where the risk is, what no test covers and whether it would merge it. The same for the pull requests waiting on your review.
- **Pull requests that look after themselves.** Failing checks, review comments and merge conflicts go to the session's agent. It fixes and drafts replies; nothing is posted or merged without your yes.
- **Agents that outlive the window.** They run in a background host: closing or updating the app doesn't stop them, a reboot doesn't lose the conversation, and `dirigent attach` opens the same session in your own terminal.

Dirigent runs on your machine, with the agent and the logins you already have. There is no account to make and nothing is sent to us ([details](#your-code-and-your-data)).

---

## Install

**The desktop app** has the dashboard in its own window and the `dirigent` and `dg` commands. It updates itself.

| | |
|:---|:---|
| **Windows** | [WorkDesktop-win-Setup.exe](https://github.com/moberghr/dirigent/releases/latest/download/WorkDesktop-win-Setup.exe) |
| **macOS** (Apple silicon) | [WorkDesktop-osx-Setup.pkg](https://github.com/moberghr/dirigent/releases/latest/download/WorkDesktop-osx-Setup.pkg), or `brew install --cask moberghr/dirigent/dirigent` |
| **Linux** | [WorkDesktop.AppImage](https://github.com/moberghr/dirigent/releases/latest/download/WorkDesktop.AppImage) |

**Or the command line**, with the same dashboard in your browser (Node 22.13 or newer):

```bash
npm install -g @moberg_hr/dirigent     # or: brew install moberghr/dirigent/dirigent-cli
dirigent web
```

**Just looking?** `dirigent web --demo` opens the real app on a made-up world of repos, agents, pull requests and issues. It touches nothing of yours. Every screenshot here is from it. **Take the tour** (offered on the Welcome page, and always in the version menu) walks you through it in two minutes: an agent asks you something, you review its change and ship it. `dirigent web --demo --tour` opens the demo with the tour running.

On first start, **Welcome** asks where your repos are, lists the ones it finds, and checks your tools:

| Tool | | For |
|:---|:---|:---|
| Git | needed | Worktrees |
| [Claude Code](https://claude.com/claude-code) | needed | The agent in each session (or [another agent](#what-it-works-with)) |
| [GitHub CLI](https://cli.github.com/) `gh` | optional | Pull requests on GitHub |
| [Azure CLI](https://learn.microsoft.com/cli/azure/) `az` | optional | Pull requests on Azure DevOps |
| [Atlassian CLI](https://developer.atlassian.com/cloud/acli/) `acli` | optional | Jira issues, and the Time tab |

---

## A tour

### See who needs you

<img src="docs/assets/screens/inbox.png" alt="The Inbox: one session waiting on a permission prompt with Allow and Deny, one finished, two pull requests that want you" width="920">

The Inbox is the list of sessions that want something from you. Answer a permission prompt without opening the terminal, follow up on a finished one, or press `Alt+I` to go to the next. The count is on the app's Dock or taskbar icon, and you get a notification unless you're already looking at that session. Everything else, the ones working, sleeping or in review, stays out of your way in the list on the left, which you can order yourself, group by state, or group by project.

### Start with a sentence

<img src="docs/assets/screens/new-worktree.png" alt="New worktree: a project, what Claude should do, and the branch" width="920">

Press `Alt+N`, pick the project and say what should be done. `PAY-31 Export invoices as PDF` becomes the branch `feat/PAY-31`, a worktree with your git-ignored local settings copied in, and an agent already working on it. Paste a screenshot into the prompt if that explains it better. **Start** lists your pull requests and the ones waiting for your review; **Issues** lists your Jira issues, each with a Start button.

### Agree on the plan before it builds

<img src="docs/assets/screens/plan.png" alt="The Plan tab: a plan in review at revision 2, with the data model as an entity diagram (one entity new, one changed), a comment thread the agent answered, and Approve waiting on two decisions" width="920">

Turn on **Plan before building** for one session, a repo or everything, either always or only when the data model is touched. The agent then writes a plan and hands it in, and the session shows up in the Inbox. The **Plan** tab (`Ctrl+6`) shows it in the order you need it: the data model as a diagram with what is new and changed, every field before and after, each migration step with what is destructive, what needs a backfill, how long it locks and how to roll it back, then the code by behaviour, then the decisions only you can make.

Comment on any entity, field, step or call. **Request changes** sends your comments in one message; the agent answers in threads and hands in a new revision, and the tab shows what changed since the last. A second agent reads every plan before you do and leaves its doubts as comments. **Approve** waits until every decision has your answer.

Until you approve, the agent's file edits are refused (Claude Code's own edit tools; a shell command that writes a file is not stopped, and neither is another agent). Once it is built, the plan is compared with what actually changed, and `dirigent plan export --format md` gives it to you for the PR description.

<img src="docs/assets/screens/plan-migration.png" alt="The same plan further down: three migration steps, each with its backfill, lock and rollback and the SQL, the third marked destructive with a doubt from the second agent" width="920">

### Watch, and read along

Each session has the agent's real terminal, a **Diff**, the **Code** as it is now, a **Review**, and its pull requests. Open any of them beside the terminal, as in the picture at the top. Click a file path the agent printed and it opens there too; Markdown, images and HTML pages the agent made are shown rendered.

<img src="docs/assets/screens/diff.png" alt="The Diff tab with the list of the agent's turns and the branch's commits to pick from" width="920">

The Diff opens on what changed since you last looked. Pick one turn, one commit, or any span of them. Comment on a line and the agent gets it on its next turn; revert a file and it is told not to bring it back.

### Get a review before anyone else has to

<img src="docs/assets/screens/review-session.png" alt="A session's Review tab: a summary, a recommendation to fix first, and the flows the change adds and changes" width="920">

A session's **Review** tab reads everything the branch changed and groups it into stories ranked by risk: what each one does, the tests it has, and what no test touches. It ends with a recommendation, and you decide: write what you want done and the session's agent gets the notes. Nothing is posted anywhere.

The **Reviews** page does the same for the pull requests that wait on you. It reads the discussion already on the PR, drafts comments on the lines that deserve one, and you edit them and submit as Comment, Approve or Request changes, in your own name. Or pick **Fix it myself** and a session starts on that branch.

<img src="docs/assets/screens/reviews.png" alt="The Reviews page: a pull request prepared as a review, with a recommendation, its flows and the discussion already on GitHub" width="920">

### Let pull requests look after themselves

<img src="docs/assets/screens/pr.png" alt="The PR tab: failing checks with Ask Claude to fix, and a drafted reply to a review comment with Post and resolve" width="920">

**Ship…** pushes, opens the pull request and merges it, after checking it still holds the commits you reviewed. While it is open, failing checks, new review comments and merge conflicts are handed to the session's agent, which fixes them and drafts a reply to each thread for you to post. When the PR merges, the session archives itself, and **Restore** brings it back exactly as it was.

### Hand one agent a team

Tell a session to split a job and it starts sessions of its own, each on its own branch, sends them their part and gets their reports back. You see the children under their coordinator and can open any of them. Sessions can also read, message and wait for each other through the `dirigent` command line, which every session is told about when it starts.

### And the rest

- **Usage and accounts.** The nearest plan limit sits in the top bar, with the 5-hour and weekly windows of every Claude account, and which sessions spent the most. Several Claude logins can be used side by side, and a session moved from one to another. Each session says which account it runs on, and the Accounts page says who each account is logged in as.
- **Setup and archive scripts.** Give a repo a setup command (`npm ci`, say) and Dirigent runs it in every new worktree before the agent starts, with a log, **Stop** and **Run again** on the session. An archive command (`docker compose down`) runs just before a worktree is removed. Both come only from your own settings, never from a file in the repo.
- **Time.** If you log hours per ticket, the Time tab suggests each day's from what was done: the agents' working time, your commits, the issues you moved, your meetings. Change what you like and post the day, or the month, to Tempo.
- **Search and catch up.** Every word of every conversation, live or archived, is searchable. **Catch me up** gives a few sentences on a session you left days ago, and **Today** turns the day into a standup note.
- **Your hands on the keys.** Nearly everything has a key, and they work from inside a terminal; `Ctrl+/` shows them. `Alt+J` and `Alt+K` walk the sessions, `Alt+O` goes back to the last one, `Alt+H` hides everything but the session, `Ctrl+P` switches to one by name and `Ctrl+Shift+P` lists every command that applies now. Change any key in Settings → Keyboard, or set a leader to get one-letter keys back. `Ctrl+K` asks an assistant that sees what's on your screen, `Ctrl+T` searches the code by type, member, file or text.
- **Or your voice.** `⌘'` (`Ctrl+'`) or 🎤 Dictate opens a box over the terminal that types what you say; Enter sends it to the agent, which is told it was dictated.
- **Make it yours.** Light, dark and four named themes for the app and the terminal, your own font, saved prompts, colours and sections for sessions.

<img src="docs/assets/screens/theme-tokyo-night.png" alt="The same session in the Tokyo Night theme" width="920">

**[Every feature, by area →](docs/features.md)**

---

## What it works with

| | Supported | Notes |
|:---|:---|:---|
| **Agents** | [Claude Code](https://claude.com/claude-code) | Everything on this page. Dirigent keeps it up to date and restarts sessions onto the new version when their turn ends. |
| | Any other CLI agent (opencode has a preset) | Starts in the session's terminal, with a working / idle status read from its output. What reads or resumes the agent's conversation (its questions in the Inbox, turns, catch-up, coming back after a reboot) needs Claude Code. |
| **Pull requests** | GitHub, GitHub Enterprise, Azure DevOps | Through your own `gh` and `az` logins. A session that spans several repos can mix them. |
| **Issues** | Jira | Through `acli`. |
| **Time** | Tempo, Outlook and Teams | Optional, set up in the app. |
| **Editors** | VS Code, Cursor, JetBrains IDEs, Sublime | **Open in editor** goes to the file and line you're reading. |
| **Platforms** | Windows (x64), macOS (Apple silicon), Linux (x64) | The desktop app. The command line installs through npm. |

---

## Your code and your data

- **Nothing goes to us.** No account, no server of ours, no telemetry. What Dirigent keeps, it keeps in `~/.dirigent/` on your machine (`~/.work/` if you used work before the rename): a database, your settings, copies of conversations, what archived sessions left, a log.
- **It uses your own logins.** It reaches GitHub, Azure DevOps and Jira through the CLIs you are already signed in to, and Tempo or Outlook only if you connect them. It checks GitHub for its own updates and keeps Claude Code up to date (a setting).
- **Your agent, your plan.** Sessions run the Claude Code you installed, on your login. AI features inside Dirigent (reviews, summaries, the assistant) run through it too, so your code goes where your agent already sends it and nowhere else, and it counts against the same plan; the usage meter shows it. Dictation, if you use it, goes through your browser's speech service.
- **Agents keep their permission prompts.** Dirigent never starts an agent with its permission checks off. An agent's review or reply is posted, and a PR is merged, only when you say so.
- **What it adds to Claude Code.** A plugin that tells each session about the `dirigent` command and, by default, Moberg's `mtk` toolkit from Moberg's plugin marketplace (Settings → Agents & terminals turns that one off). Its hooks apply to the sessions it starts and are not written into your own Claude Code settings.

[SECURITY.md](SECURITY.md) says how to report a problem.

---

## The command line

Everything the app does is also a command: for scripts, for your own terminal, and for the agents themselves.

```bash
dirigent tree api feat/login --prompt "Add rate limiting to login"   # a worktree and an agent on it
dirigent sessions                             # every session and where it stands
dirigent attach                               # this folder's session in this terminal (Ctrl+] detaches)
dirigent digest --since yesterday             # what each session did, as a standup note
dirigent search "rate limit"                  # every conversation, live and archived
dirigent send api feat/login -m "…" --wait    # message another session and wait for its reply
dirigent review session                       # the review of this branch's changes
dirigent plan export --format md              # this session's plan, with its diagram, for the PR description
dirigent script --log                         # what this session's setup script printed
dirigent ship                                 # what pushing, opening the PR and merging would do
dirigent cleanup                              # what can go, and why
dg                                            # the diff page for any folder
```

[All commands, keys and settings →](docs/reference.md)

---

## Questions

<details>
<summary><b>Why worktrees?</b></summary>

Each branch gets its own folder: its own `node_modules`, build output, dev server and agent. Several agents work at once without stepping on each other, and you never stash to switch. Dirigent warns you when two live sessions change the same files.
</details>

<details>
<summary><b>Does closing the app stop my agents?</b></summary>

No. They run in a background host. Closing, restarting or updating the app doesn't end them, and after a reboot Claude Code sessions come back with their conversation. An agent nobody has used for a while is put to sleep to free memory and resumes where it was when you open it.
</details>

<details>
<summary><b>Can it post or merge without me?</b></summary>

No. The agent drafts replies to review comments and they are posted when you click **Post** or tell it yes. A review is submitted when you submit it. A pull request is merged when you click Merge in **Ship…**.
</details>

<details>
<summary><b>Can I stop an agent from building before I've seen its plan?</b></summary>

Yes. With **Plan before building** on, Claude Code's file edits in the session's folders are refused until you approve its plan in the Plan tab, and again after every new revision. It is a guard, not a sandbox: a shell command that writes a file is not stopped, and it applies to Claude Code only.
</details>

<details>
<summary><b>What does Archive delete?</b></summary>

Only what can be made again. The worktree folder is removed once everything in it is pushed or saved; uncommitted files and local settings are saved first, and **Restore** puts back the branch, the folder, the files and the conversation. A worktree with commits that are not in main yet is kept.
</details>

<details>
<summary><b>What does it cost?</b></summary>

Dirigent is free and MIT licensed. You pay for your agent as you already do.
</details>

<details>
<summary><b>Does it work with several repos at once?</b></summary>

Yes. A group is one session folder across several repos (a backend and its frontend, say) with one agent that sees all of them, and you can add a repo to a session halfway through. Diffs, reviews and Ship work repo by repo.
</details>

---

## More

- [docs/features.md](docs/features.md): every feature, by area. [docs/reference.md](docs/reference.md): keyboard, commands, settings.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is put together, and [docs/adr/](docs/adr/README.md) for the decisions behind it.
- [CONTRIBUTING.md](CONTRIBUTING.md): building, testing, releasing. [CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md).
- Something misbehaving? `~/.dirigent/debug.log` (or `~/.work/debug.log`) is the first place to look, then [an issue](https://github.com/moberghr/dirigent/issues).

MIT licensed · built by [Moberg](https://www.moberg.hr)
