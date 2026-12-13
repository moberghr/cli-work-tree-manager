# Keyboard, commands and settings

The lookup page. For what things do, see [features.md](features.md).

**On this page:** [Keyboard](#keyboard) · [The command line](#the-command-line) · [Settings](#settings) · [Where things are kept](#where-things-are-kept)

---

## Keyboard

`?` shows these in the app. Keys don't fire while you type in a field, a terminal or a dialog; `Ctrl+K`, `Ctrl+P` and `Alt+1…9` work from inside a terminal too.

### Anywhere

| Key | |
|:---|:---|
| `c` | New worktree |
| `n` | Next session that wants you |
| `j` / `k` | Next / previous session in the list |
| `Alt+1…9` | The first nine sessions in the list |
| `Ctrl+P` or `/` | Switch to a session by name |
| `Ctrl+K` | Ask (the assistant) |
| `?` | The shortcuts |

### Go to

| Key | | Key | |
|:---|:---|:---|:---|
| `g i` | Inbox | `g v` | Reviews |
| `g s` | Sessions | `g r` | Repos & groups |
| `g d` | Today | `g a` | Claude accounts |
| `g w` | Start | `g ,` | Settings |
| `g j` | Issues | `g c` | Clean up |
| `g h` | Time | `g t` | Tasks |

### On a session

| Key | | Key | |
|:---|:---|:---|:---|
| `1` | Terminal | `e` | Archive (Restore when archived) |
| `2` | Diff | `⇧K` | Keep after its PR merges |
| `3` | PR | `z` | Snooze |
| `4` | Code | `b` | Blocked by |
| `5` | Branches (when it worked on more than one) | `p` | Send a prompt |
| `6` | Review | `r` | Catch me up |
| `l` | Timeline | `⇧N` | Notes |
| `.` | Its ⋯ menu | `⇧S` | Ship (push, PR, merge) |
| `o` | Open in editor | `f` | Fork |
| `⇧T` | Open in a terminal | `⇧A` | Add a repo |
| `⇧R` | Reconnect its terminal | `⇧C` | Claude account (move it to another login) |
| `y` | Copy branch name | `⇧D` | Start / stop the dev server |
| `⇧Y` | Copy the agent's last reply | `⇧Del` | Delete |
| `F2` | Rename | `Alt+↑` / `↓` | Move it up / down the list |
| `⌘'` / `Ctrl+'` | Dictate into its terminal | `Ctrl+T` | Search its code (in the app; in a browser, the Code tab's button) |
| `7` | Plan (its plan, to review and approve) | | |

### In a diff, and in a review

| Key | |
|:---|:---|
| `]` / `[` | Next / previous comment (diff); next / previous story or comment (review) |
| `o` | The review's overview |
| `s` | The stories, one at a time |
| `m` | Walk through the comments |
| `f` | Every file in one scroll |

---

## The command line

Everything the app does is also a command. `work --help` and `work <command> --help` list every flag; most commands take `--json`. A command that acts on a session takes `<repo> <branch>`, or nothing for the session of the folder you are in.

### Sessions

```bash
work tree api feat/login --prompt "Add rate limiting to login"   # a new worktree and agent, your terminal attached
work tree api                         # the repo's own checkout: pull, continue the last conversation
work attach                           # this terminal on the session for this folder (Ctrl+] detaches)
work sessions [--changes] [--all]     # every session and its status, as the app shows it
work fork feat/login-v2               # a new branch and agent from where this session is
work add-repo docs [--base main]      # check another repo out into this session's folder
work update                           # bring the branch up to date from main (or the session it is stacked on)
work update --pull                    # only fetch and fast-forward the branch itself
work start | stop | restart           # its agent (start resumes; an archived session is restored first)
work archive [--off]                  # archive, or restore
work title --set "…"                  # rename
work web [--demo]                     # the dashboard
```

### Knowing what happened

```bash
work digest --since yesterday         # what each session did, as a Markdown standup note
work search "rate limit"              # every conversation, live and archived
work catchup                          # where a session stands, in a few sentences
work overlaps                         # live sessions changing the same files
work usage                            # plan limits and tokens
work processes                        # what a session still runs
work ci                               # its pull requests' checks
```

### Organising

```bash
work snooze --for 2h | --until fri | --off
work pin | color --set blue | note | block --pr <url>
work section --to "This week" | rail --view state | order --before api:feat/x
work todo                             # the Tasks list
```

### Reviews and pull requests

```bash
work review session [prepare|send]    # the review of this session's changes; send its notes to the agent
work review list | show <repo> <n>    # pull requests prepared as reviews
work review submit <repo> <n>         # prints what would be posted; posts only with --yes <token>
work plan submit <file>               # for the agent: hand in a plan (JSON) for you to review in the Plan tab
work plan status | reply | schema     # the agent reads your comments, answers a thread, prints the format
work plan export [--format md|json]   # the plan with a Mermaid diagram of its data model, for the PR description
work plan mode <off|always|data-model|default>   # yours: this session's plan mode
work plan approve | request-changes   # yours, through work web: refused from an agent's shell
work pr comments | reply | post       # a PR's conversation; draft replies; post them
work ci fix                           # hand the failing checks to the session's agent
work ship                             # what Ship would do; --push, --open-pr, --merge do it
work revert <repo> <file> [--lines a-b]
```

### Sessions talking to sessions

```bash
work read api feat/login              # what its agent and you said lately
work screen api feat/login            # its terminal right now
work send api feat/login -m "…" --wait   # message it and wait for the reply
work wait api feat/login --timeout 15m   # until it finishes or asks something
work answer api feat/login            # the prompt it waits on (--allow, --deny, --choose answer it)
work coordinate --on                  # let this session start sessions of its own
work child spawn api fix/a -m "…"     # start one; also: child list | send | finish
work report -m "…"                    # a child, to the session that started it
work show plan.md                     # put a file beside this session's terminal (--diff, --review, --code file:line)
```

### Housekeeping

```bash
work cleanup [--apply <id>… --action archive|delete|forget]   # what can go, and why
work run --all npm test               # a command in every worktree
work broadcast --all "rebase onto main"   # a prompt to every live session
work dev start | stop                 # a session's dev server
work script [--log|--run|--stop]      # a session's setup script: state, output, run again, stop
work account list | add | default | switch | login   # Claude logins
work time | timesheet show | month | post            # work time; the Time tab's days
work move export <dir> | import <dir>                # to another computer
work config add | remove | list | group | repo …     # repos, groups, a repo's settings
work settings --set key=value         # the Settings page
work setup                            # first-run setup, scriptable
work updates [--check | --restart]
work completion                       # shell tab completion
wd [-c] [--static]                    # the diff page for this folder (-c: review with comments)
```

---

## Settings

Most are on the **Settings** page (`g ,`), where every setting shows its default, and `work settings --set key=value` sets the same ones. Repos, groups and a repo's own settings (which checks count, its dev command, its reviews, its colour) are on **Repos & groups**. All of it is kept in `~/.work/config.json`, and a few keys are only there (marked *file only* below):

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
| `setupScripts`, `archiveScripts` | Each repo's setup command, run in every new worktree after `copyFiles` (the agent starts when it ends; each repo's script stopped after 15 minutes), and its archive command, run before work removes a worktree (each repo's script is stopped after 2 minutes, once per removal and only when the worktree is removed; a failure, timeout or error is a warning and the archive goes on). Only your config can set them. A script gets `WORK_ROOT` (the repo's own checkout), `WORK_WORKTREE`, `WORK_SESSION_ID`, `WORK_BRANCH`, `WORK_REPO`, `PORT` and `WORK_PORT` in its environment. |
| `statusHooks` | *File only.* Your command on `needs_input` / `idle`, with `WORK_SESSION` and `WORK_STATUS` set. |
| `notifications` | `true` for a desktop notification when no dashboard can notify you. |
| `prompts` | *File only.* Your own saved prompts for **Send a prompt** (replacing the defaults; each can be limited to some repos). |
| `prWatch` | Pull requests: `trustedBots` (whose review comments reach the agent), `wakeClaude` (start a stopped agent for a PR note), `fixConflicts: false` (don't ask the agent to resolve merge conflicts). |
| `reviews` | Reviews: which pull requests are listed or prepared by themselves, how many a day, and `focus` (what reviews pay attention to). |
| `plan` | Plan before building: `mode` (`off`, `data-model` or `always`; default `off`), `critic` (a second agent reads each plan first; default on), and per repo `modes` and `paths` (extra globs for what counts as the data model). Settings → Plans and a repo's Settings panel; `work config repo <alias> --set planMode=always`. |
| `sleepIdleAfterMinutes` | When an idle agent with nobody at its terminal is stopped to free memory (default 10, at least 5; 0 = never). Never one that is working, waiting on you, or has a background command, sub-agent or dev server running. |
| `time` | The Time tab: hours a day, tickets for gaps and days off, Tempo and Outlook settings. |
| `aiCommand`, `aiCommandFlags` | The agent new sessions run (default Claude Code); its flags are *file only*. |
| `claudePlugins` | The Claude Code plugins installed along with work's own (default `["mtk"]`; `[]` for only work's own). |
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
