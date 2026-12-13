# Keyboard shortcuts, rethought — spec

Date: 2026-12-02 · Branch: `feat/rethink-keyboard-shortcuts` · Scope: behavior change (breaking for muscle memory) · Rigor: HIGH

## Behavior delta

**Before.** ~45 keys, most of them bare letters (`e`, `z`, `n`, `j`/`k`, `g i`…, `1`–`6`, `⇧N`…). Bare letters never fire in the terminal — where the user spends most of the time — so from there only Ctrl+K, Ctrl+P, Ctrl+T, Alt+1…9 work. Shift is a hidden second layer (`k` previous session / `⇧K` Keep). Keys are hard-coded (`state/shortcuts.ts`), matched by the *character* (`e.key`), so `[ ] / ?` need AltGr on a Croatian layout. Ctrl+P finds sessions only.

**After.**
1. **One command list.** Every action the keys, menus and buttons run is a *command* (id, title, where it applies, default keys) in one pure module, `core/settings/keymap.ts`, shared with the SPA.
2. **Command palette.** Ctrl+P opens it on sessions as today; typing `>` first (or Ctrl+Shift+P) lists the commands that apply now (the open session's only when one is open; an archived session's only the ones runSessionKey allows), each with its key. Enter runs it through the same function its button runs.
3. **Default keys are all modifier keys** and fire from anywhere, the terminal included (capture phase), never over a dialog or menu (`modalOpen`), never while typing in a field (a terminal is not a field). No bare-letter defaults. Mixed: Ctrl (⌘ on macOS) for the well-known ones, Alt for the rest.
4. **Physical keys.** A binding names `KeyboardEvent.code` (`Alt+KeyJ`, `Alt+BracketRight`), so it is the same key on US and Croatian layouts (`]` there is `đ`). The label shown is the layout's (`navigator.keyboard.getLayoutMap()`, Chromium); where that is missing (WebKit in the desktop app on Linux/macOS), the setting *Key labels* (`auto` · `US` · `Croatian`) chooses.
5. **Every key is configurable** in Settings → Keyboard (each command: its keys, Record, Reset, Remove; conflicts shown) and by hand in `config.json` → `keys`.
6. **Optional leader** (tmux style), off by default. Settings → Keyboard → Leader: pick a chord (suggested Ctrl+Space; Ctrl+; on macOS, where Ctrl+Space switches input source). With it on, leader then a bare key runs a command; its defaults are today's letters (`e` Archive, `z` Snooze, `1`–`6` tabs, `g` then `i` Inbox…), so an old hand gets them back behind one chord. A strip shows the keys that can follow while it waits (no time limit; Esc cancels).
7. **`?` overlay and menu hints** read the resolved keymap: what you rebound is what they show.

### Default keys

| Command | Default | Why this key |
|---|---|---|
| Command palette (sessions) | Ctrl+P | today's |
| Command palette (commands) | Ctrl+Shift+P | VS Code's |
| Ask (assistant) | Ctrl+K | today's |
| Search the code (session) | Ctrl+T | today's (desktop app only, as today) |
| Shortcuts (`?` overlay) | Ctrl+/ | Slack / Gmail / Jira convention |
| Next / previous session in the rail | Alt+J / Alt+K | today's j/k, one modifier up |
| Next session that wants you (next in the review queue) | Alt+I | Inbox; `n` is taken by New |
| New worktree | Ctrl+N (desktop app only: a browser keeps it) and Alt+N | user, 2026-12-03 |
| Open the rail's 1st…9th session | Alt+1…9 | today's |
| Session tabs Terminal…Review | Ctrl+1…6 (app), Alt+Shift+1…6 | today's 1–6, one layer up |
| Next / previous diff comment | Alt+] / Alt+[ | physical keys: Alt+đ / Alt+š on HR |
| Review: prev/next, overview, stories, comments, files | Alt+[ / Alt+], Alt+O, Alt+S, Alt+M, Alt+Shift+F | no terminal there, but no bare keys |
| Rename | F2 | today's |
| Move session up/down (on its row) | Alt+↑ / Alt+↓ | today's |
| Everything else (Archive, Snooze, Ship, Notes, Fork, Go to Inbox/Sessions/…, Delete…) | none — palette, menus, leader | |

Alt defaults avoid the keys readline and Claude Code take in a terminal (B, F, D, P, T, U, Y, L, C, `.`) and those Chrome/Firefox keep on Windows/Linux (Alt+F, Alt+E, Alt+D, Alt+Home).

### Config shape (`config.json`)

```json
"keys": {
  "leader": "Ctrl+Space",          // absent/null: no leader
  "labels": "auto",                 // auto | us | hr
  "bind": {                         // only what differs from the defaults
    "session.archive": ["Alt+KeyA"],          // replaces the default keys
    "nav.newWorktree": [],                    // removes them
    "session.ship": ["Leader KeyS", "Alt+KeyS"]
  }
}
```

A binding is `[Mod+][Alt+][Shift+]<code>` (Mod = Ctrl, ⌘ on macOS) or `Leader <code>` / `Leader [Shift+]<code> [Shift+]<code>` (at most two keys after the leader — for `g i`). Anything else is dropped with a reason (`checkKeys`); an unknown command id is kept but ignored (forward compatible). Conflicts within a scope (global, session, diff, review) are reported in Settings, and the later one in the command list does not fire.

## Decisions (user, 2026-12-02)

- decision:: every command in the palette.
- decision:: every key configurable; defaults for everything common.
- decision:: leader optional, off by default.
- decision:: single-stroke modifier keys for common actions, Mixed Ctrl/Alt.
- decision:: bare-letter defaults dropped (leader brings them back).
- decision:: Settings page editor + `config.json` `keys`.
- decision:: New worktree is Ctrl+N in the desktop app plus Alt+N everywhere (2026-12-03).
- decision:: physical keys (`e.code`), layout labels with a US/HR fallback setting.

## Out of scope

- `wd`'s own keys (the standalone diff viewer) and the review page outside work web — they keep theirs.
- Keys inside dialogs, menus, the palette, the Code tab's tree (arrows, Enter, Esc): unchanged, not configurable.
- Terminal keys PtyView handles (Shift+Enter, Ctrl+C copy, ⌘ line keys, paste).
- Session header main button / ⋯ menu grouping / side-pane icon, and terminal font-size keys: a follow-up PR (tasks/todo.md).
- Changing what j/k vs `n` do with the tab (walkTo / hopTo) — kept.

## Risks

- **Muscle memory breaks** for every bare-letter user. Mitigation: What's new entry naming the leader as the way back; the `?` overlay lists the new keys.
- **Alt in browsers.** Some Alt combos may be the browser's before the page sees them (Windows Alt+Space, Firefox menu mnemonics). Defaults avoid known ones; anything that turns out unreachable is rebindable. To check by hand in Chrome, Firefox and the desktop app.
- **macOS Option** types characters (`Option+J` = `∆`): matched by `code` and `preventDefault` in the capture phase, so it acts and types nothing.
- **Ctrl+/ in a terminal** is `^_` (readline undo): caught, as Ctrl+P is today.
- **Config writes**: `keys` goes through repo-admin's `editConfig` (lock + atomic) like other settings; no new state store.

## Change manifest

See `2026-12-02-keyboard-shortcuts.json`.

## Tests

- `tests/core/settings/keymap.test.ts` (new): parse/format chords; `checkKeys` keeps valid, drops invalid with reasons; resolve = defaults + user (replace, remove, unknown id kept); conflicts per scope; `chordOf(event)` by `code` with Mod = Ctrl or ⌘ per platform; leader sequences; every default unique per scope; no default is a bare key; no Alt default in the reserved list.
- `tests/web/shortcuts.test.ts` (rewritten): dispatcher — a key in the terminal (xterm textarea) fires a global command; nothing fires in an input or over a modal; leader waits, then runs; leader timeout and Esc; runSessionKey limits on an archived session (kept).
- `tests/web/quick-switcher.test.ts`: `>` lists commands, filters by words, shows keys, Enter runs; the session-only ones absent with no session open.
- `tests/web/keyboard-settings.test.ts` (new): the Keyboard section lists commands, Record takes the next chord, Reset/Remove, conflict shown.
- `tests/server/settings-routes.test.ts` / `tests/core/settings/settings-admin.test.ts`: `PUT /api/settings/keys` checks and writes; GET returns `keys`; demo the same.
- `tests/web/comment-jump.test.ts`, `session-review-tab.test.ts`: the new keys.
