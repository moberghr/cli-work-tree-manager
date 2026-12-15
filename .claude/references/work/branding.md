# Branding: the product is Dirigent

The product is called **Dirigent** (a conductor: many agents play, you give the cue). It was called work until the
rebrand; the rename is done in layers, and only the first is in.

- **What is renamed now (the brand)**: the README, the website (`docs/index.html`), `docs/features.md`,
  `docs/reference.md`, the web UI's page title, favicon and top-bar brand, the desktop window's title and loading
  page, and the desktop icons.
- **What is NOT renamed, on purpose**: the commands (`work`, `wd`), the npm package (`@moberg_hr/work-tree`),
  `~/.work`, the `WORK_*` environment variables, and the desktop app's identity (`PACK_ID`, `PACK_TITLE`, the bundle
  identifier, `work-desktop` executables, the Homebrew formula and cask). The desktop identity is permanent: changing
  it orphans every installed copy (`desktop/scripts/velopack.mjs`). Text inside the app and the CLI still says work
  wherever it names a command; that goes with the command rename.
- **The mark**: a lowercase d drawn as a half note, its stem a tapered baton, the cue a coral point at its tip.
  One geometry, in a 120-unit box, in four places — keep them the same: `docs/assets/dirigent-mark.svg` (and
  `-white`, `dirigent-icon.svg` on the tile), `TopNav.tsx` (inline, `currentColor`), and
  `desktop/scripts/make-icon.mjs` (drawn pixel by pixel, no image dependency). `favicon.svg` (the site's and
  `src/web/public/`) is a bolder cut that holds at 16 px.
- **Colours**: Moberg Blue `#430cda` (the tile), white (the mark), coral `#ff7a5c` (the cue, and only the cue).
- **The wordmark** is lowercase `dirigent`, in Jost 600 on the website (a Futura relative, like Moberg's own); in
  the app it is the app's own font. In prose the name is capitalised: Dirigent.
- **The desktop icons** (`desktop/src-tauri/icons`, `icons-dev`): `node scripts/make-icon.mjs [--dev]` draws
  `source.png`; `npm run icon` (`tauri icon`) makes the sizes from it. The current sizes were resized from the
  source with Pillow, since the Tauri CLI was not installed; run `npm run icon` to regenerate them the usual way.
