# Keyboard shortcuts, rethought — plan

Spec: `docs/specs/2026-12-02-keyboard-shortcuts.md` (+ `.json`). Rigor HIGH (4 batches, 37 manifest entries).

## Batch 1 — Core keymap + settings plumbing
- `core/settings/keymap.ts` (pure, import-free, SPA_SHARED): `COMMANDS` (id, title, scope `global|session|diff|review`, `keys` defaults, `leader` defaults), `parseChord`/`formatChord`, `checkKeys(raw) → {keys, dropped[]}`, `resolveKeymap(keysConfig) → {bindings by command, conflicts}`, `chordOf(KeyLike, platform)`.
- `SettingsWire.keys`; `readSettings` returns it; `writeKeys` through `editConfig`; `PUT /api/settings/keys`; demo; `saveKeys` client.
- Accept: keymap tests (unique defaults per scope, no bare default, no reserved Alt), route test (400 on bad, write + broadcast on good). Checkpoint: `npm run typecheck && npx vitest run tests/core/settings tests/server/routes/settings-routes.test.ts tests/architecture`.

## Batch 2 — Dispatcher, every handler moved onto it
- `state/keyboard.ts`: one `keydown` capture listener on window; guards (field but not xterm textarea; `modalOpen`; palette open except its own toggle); leader wait (1.5 s, Esc); `useKeyCommand(id, handler, enabled)` registration; resolved keymap store fed by the settings (`useAppearanceUpdates`'s read, or its own on `settings-changed`); labels via `getLayoutMap` with `labels` fallback.
- DashboardApp: bare-key effect and Ctrl+K effect replaced by registrations; SessionRail Alt+1…9 / F2 / Alt+↑↓; SessionDetail Ctrl+T; comment jump; ReviewsTab; ShortcutsHelp from keymap; LeaderStrip.
- `shortcuts.ts`: keeps `SessionAction`, `runSessionKey`, `sessionKey` (now from the resolved keymap), drops the hard-coded tables.
- Accept: a default key in the xterm textarea fires; bare `e` does nothing; leader runs `e` when set. Checkpoint: typecheck + `npx vitest run tests/web`.

## Batch 3 — Command palette
- `state/palette-commands.ts` (pure): applicable commands (session open? archived?), word match, key labels.
- QuickSwitcher: `>` switches mode; Ctrl+Shift+P opens with `>`; Enter runs the command's registered handler.
- Checkpoint: typecheck + palette/quick-switcher tests.

## Batch 4 — Settings → Keyboard, docs
- KeyboardSettings: table by scope, Record (next chord, Esc cancels, never caught by the dispatcher while recording), Reset, Remove, conflicts; Leader chord + on/off; Key labels.
- Docs: session-navigation.md keyboard paragraph + §, settings.md, CHANGELOG Unreleased.
- Checkpoint: full `npm run typecheck && npm run lint && npm test && npm run format:check`.

## Then
Spec-drift, review lanes (compliance, test, context-miner), manual check in Chrome + Firefox + the desktop app for Alt reachability.
