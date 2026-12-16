# Keyboard, commands and settings

The lookup page. For what things do, see [features.md](features.md).

**On this page:** [Keyboard](#keyboard) · [The command line](#the-command-line) · [Settings](#settings) · [Where things are kept](#where-things-are-kept)

---

## Keyboard

`Ctrl+/` shows these in the app. They all work from inside a terminal too. On a Mac, read `Ctrl` as `⌘` and `Alt` as `⌥`. Letters are the letter they type on your keyboard; other keys are the physical key, so `Alt+]` is `Alt+Đ` on a Croatian keyboard.

Every key can be changed in **Settings → Keyboard** (Record, remove, Reset), or by hand in `config.json`'s `keys`.

### Anywhere

| Key | |
|:---|:---|
| `Alt+N` (`Ctrl+N` in the desktop app) | New worktree |
| `Alt+I` / `Alt+Shift+I` | Next / previous session that wants you, round the Inbox's order, each opened where it waits |
| `Alt+O` | Back to the last session (again: and back) |
| `Alt+J` / `Alt+K` | Next / previous session in the list |
| `Alt+1…9` | The first nine sessions in the list |
| `Ctrl+P` | Switch to a session by name |
| `Ctrl+Shift+P`, or `>` in `Ctrl+P` | Every command that applies now (Archive, Snooze, Ship, Go to Settings…), each with its key |
| `Ctrl+K` | Ask (the assistant) |
| `Ctrl+/` | The shortcuts |

### On a session

| Key | | Key | |
|:---|:---|:---|:---|
| `Ctrl+1` | Terminal | `Ctrl+5` | Review |
| `Ctrl+2` | Diff | `Ctrl+6` | Plan (its plan, to review and approve) |
| `Ctrl+3` | PR | `Ctrl+7` | Branches (when it worked on more than one) |
| `Ctrl+4` | Code | `Alt+S` | Ship (push, PR, merge) |
| `Ctrl+T` | Search its code (in the app; in a browser, the Code tab's button) | `F2` | Rename |
| `⌘'` / `Ctrl+'` | Dictate into its terminal | `Alt+↑` / `↓` | Move it up / down the list |
| `Alt+H` | Focus mode: only this session (no top bar, no list) | | |

In a browser, where `Ctrl+1…7` belongs to the browser's own tabs, the session's tabs are `Alt+Shift+1…7`. The key of a tab that isn't shown (PR without a PR) does nothing.

### In a diff, and in a review

| Key | |
|:---|:---|
| `Alt+]` / `Alt+[` | Next / previous comment (diff); next / previous story or note (review) |
| `Alt+Shift+O` | The review's overview |
| `Alt+Shift+S` | The stories, one at a time |
| `Alt+Shift+M` | Walk through the comments |
| `Alt+Shift+F` | Every file in one scroll |

### With a leader: one letter each

Set a leader in Settings → Keyboard (`Ctrl+Space`, say). Press it, then a plain letter; a strip shows what can follow, and Esc cancels.

| After the leader | | After the leader | |
|:---|:---|:---|:---|
| `c` | New worktree | `e` | Archive (Restore when archived) |
| `/` | Switch to a session | `z` | Snooze |
| `?` | The shortcuts | `b` | Blocked by |
| `1`…`7` | The session's tabs | `k` | Keep after its PR merges |
| `s` | Ship | `p` | Send a prompt |
| `r` | Catch me up | `n` | Notes |
| `l` | Timeline | `f` | Fork |
| `.` | Its ⋯ menu | `a` | Add a repo |
| `o` | Open in editor | `d` | Start / stop the dev server |
| `t` | Open in a terminal | `y` | Copy branch name |
| `]` / `[` | Next / previous comment or story | `Del` | Delete |

Then `g` and a letter goes to a page: `g i` Inbox, `g s` Sessions, `g d` Today, `g w` Start, `g j` Issues, `g h` Time, `g v` Reviews, `g r` Repos & groups, `g a` Claude accounts, `g ,` Settings, `g c` Clean up, `g t` Tasks.

---

## The command line

Everything the app does is also a command. `dirigent --help` and `dirigent <command> --help` list every flag; most commands take `--json`. A command that acts on a session takes `<repo> <branch>`, or nothing for the session of the folder you are in.

### Sessions

```bash
dirigent tree api feat/login --prompt "Add rate limiting to login"   # a new worktree and agent, your terminal attached
dirigent tree api                         # the repo's own checkout: pull, continue the last conversation
dirigent attach                           # this terminal on the session for this folder (Ctrl+] detaches)
dirigent sessions [--changes] [--all]     # every session and its status, as the app shows it
dirigent fork feat/login-v2               # a new branch and agent from where this session is
dirigent add-repo docs [--base main]      # check another repo out into this session's folder
dirigent update                           # bring the branch up to date from main (or the session it is stacked on)
dirigent update --pull                    # only fetch and fast-forward the branch itself
dirigent start | stop | restart           # its agent (start resumes; an archived session is restored first)
dirigent archive [--off]                  # archive, or restore
dirigent title --set "…"                  # rename
dirigent web [--demo]                     # the dashboard
```

### Knowing what happened

```bash
dirigent digest --since yesterday         # what each session did, as a Markdown standup note
dirigent search "rate limit"              # every conversation, live and archived
dirigent catchup                          # where a session stands, in a few sentences
dirigent overlaps                         # live sessions changing the same files
dirigent usage                            # plan limits and tokens
dirigent processes                        # what a session still runs
dirigent ci                               # its pull requests' checks
```

### Organising

```bash
dirigent snooze --for 2h | --until fri | --off
dirigent pin | color --set blue | note | block --pr <url>
dirigent section --to "This week" | rail --view state | order --before api:feat/x
dirigent todo                             # the Tasks list
```

### Reviews and pull requests

```bash
dirigent review session [prepare|send]    # the review of this session's changes; send its notes to the agent
dirigent review list | show <repo> <n>    # pull requests prepared as reviews
dirigent review submit <repo> <n>         # prints what would be posted; posts only with --yes <token>
dirigent plan submit <file>               # for the agent: hand in a plan (JSON) for you to review in the Plan tab
dirigent plan status | reply | schema     # the agent reads your comments, answers a thread, prints the format
dirigent plan export [--format md|json]   # the plan with a Mermaid diagram of its data model, for the PR description
dirigent plan mode <off|always|data-model|default>   # yours: this session's plan mode
dirigent plan approve | request-changes   # yours, through dirigent web: refused from an agent's shell
dirigent pr comments | reply | post       # a PR's conversation; draft replies; post them
dirigent ci fix                           # hand the failing checks to the session's agent
dirigent ship                             # what Ship would do; --push, --open-pr, --merge do it
dirigent revert <repo> <file> [--lines a-b]
```

### Sessions talking to sessions

```bash
dirigent read api feat/login              # what its agent and you said lately
dirigent screen api feat/login            # its terminal right now
dirigent send api feat/login -m "…" --wait   # message it and wait for the reply
dirigent wait api feat/login --timeout 15m   # until it finishes or asks something
dirigent answer api feat/login            # the prompt it waits on (--allow, --deny, --choose answer it)
dirigent coordinate --on                  # let this session start sessions of its own
dirigent child spawn api fix/a -m "…"     # start one; also: child list | send | finish
dirigent report -m "…"                    # a child, to the session that started it
dirigent show plan.md                     # put a file beside this session's terminal (--diff, --review, --code file:line)
```

### Housekeeping

```bash
dirigent cleanup [--apply <id>… --action archive|delete|forget]   # what can go, and why
dirigent run --all npm test               # a command in every worktree
dirigent broadcast --all "rebase onto main"   # a prompt to every live session
dirigent dev start | stop                 # a session's dev server
dirigent script [--log|--run|--stop]      # a session's setup script: state, output, run again, stop
dirigent account list | add | default | switch | login   # Claude logins
dirigent time | timesheet show | month | post            # work time; the Time tab's days
dirigent move export <dir> | import <dir>                # to another computer
dirigent config add | remove | list | group | repo …     # repos, groups, a repo's settings
dirigent settings --set key=value         # the Settings page
dirigent setup                            # first-run setup, scriptable
dirigent updates [--check | --restart]
dirigent completion                       # shell tab completion
dg [-c] [--static]                    # the diff page for this folder (-c: review with comments)
```

---

## Settings

Most are on the **Settings** page, where every setting shows its default, and `dirigent settings --set key=value` sets the same ones. Repos, groups and a repo's own settings (which checks count, its dev command, its reviews, its colour) are on **Repos & groups**. All of it is kept in `~/.work/config.json`, and a few keys are only there (marked *file only* below):

```json
{
  "worktreesRoot": "~/source/worktrees",
  "repos": { "api": "~/source/repos/api", "web": "~/source/repos/web" },
  "groups": { "shop": ["api", "web"] },
  "copyFiles": ["*.Development.json", ".env.local", ".claude/settings.local.json"],
  "editor": "code",
  "theme": "tokyo-night",
  "devCommands": { "web": "npm run dev -- --port $PORT" },
  "setupScripts": { "web": "npm ci" },
  "archiveScripts": { "web": "docker compose down" },
  "statusHooks": [{ "on": "needs_input", "command": "afplay /System/Library/Sounds/Glass.aiff" }]
}
```

| Key | Purpose |
|:---|:---|
| `worktreesRoot` | Where worktrees go. |
| `repos`, `groups` | Your repos by alias, and groups of them. |
| `copyFiles` | Git-ignored files copied into each new worktree. |
| `editor` | What **Open in editor** runs (`code`, `cursor`, `idea`, `subl`…; default `code`). |
| `theme`, `terminal` | The app's theme (`system`, `light`, `dark`, `midnight`, `dracula`, `tokyo-night`, `kanagawa`); the terminal's theme, font, size and line height. |
| `devCommands` | Each repo's dev-server command; `$PORT` is the worktree's own port. |
| `setupScripts`, `archiveScripts` | Each repo's setup command, run in every new worktree after `copyFiles` (the agent starts when it ends; each repo's script stopped after 15 minutes), and its archive command, run before Dirigent removes a worktree (each repo's script is stopped after 2 minutes, once per removal and only when the worktree is removed; a failure, timeout or error is a warning and the archive goes on). Only your config can set them. A script gets `WORK_ROOT` (the repo's own checkout), `WORK_WORKTREE`, `WORK_SESSION_ID`, `WORK_BRANCH`, `WORK_REPO`, `PORT` and `WORK_PORT` in its environment. |
| `statusHooks` | *File only.* Your command on `needs_input` / `idle`, with `WORK_SESSION` and `WORK_STATUS` set. |
| `notifications` | `true` for a desktop notification when no dashboard can notify you. |
| `prompts` | *File only.* Your own saved prompts for **Send a prompt** (replacing the defaults; each can be limited to some repos). |
| `prWatch` | Pull requests: `trustedBots` (whose review comments reach the agent), `wakeClaude` (start a stopped agent for a PR note), `fixConflicts: false` (don't ask the agent to resolve merge conflicts). |
| `reviews` | Reviews: which pull requests are listed or prepared by themselves, how many a day, and `focus` (what reviews pay attention to). |
| `plan` | Plan before building: `mode` (`off`, `data-model` or `always`; default `off`), `critic` (a second agent reads each plan first; default on), and per repo `modes` and `paths` (extra globs for what counts as the data model). Settings → Plans and a repo's Settings panel; `dirigent config repo <alias> --set planMode=always`. |
| `sleepIdleAfterMinutes` | When an idle agent with nobody at its terminal is stopped to free memory (default 10, at least 5; 0 = never). Never one that is working, waiting on you, or has a background command, sub-agent or dev server running. |
| `time` | The Time tab: hours a day, tickets for gaps and days off, Tempo and Outlook settings. |
| `aiCommand`, `aiCommandFlags` | The agent new sessions run (default Claude Code); its flags are *file only*. |
| `claudePlugins` | The Claude Code plugins installed along with Dirigent's own (default `["mtk"]`; `[]` for only Dirigent's own). |
| `sessionFolders` | Experimental, off by default: every new session is a folder of repos (a single repo too), so **Add a repo…** works on all of them. |

---

## Where things are kept

| | |
|:---|:---|
| `~/.work/config.json` | Your settings, repos and groups. |
| `~/.work/state.db` | Sessions, their status, turns, comments and notes (SQLite). |
| `~/.work/conversations/` | Copies of the sessions' conversations, for search and for keeping them past Claude Code's 30 days. |
| `~/.work/archive/` | What archived sessions left: transcripts, uncommitted work, local settings. Their branches are kept as refs in the repo. |
| `~/.work/debug.log` | The first place to look when something misbehaves. |
| Your worktrees folder | One folder per session, under `worktreesRoot`. |

A Tempo token, if you connect Tempo, is kept there too. Nothing is sent to a server of ours.
