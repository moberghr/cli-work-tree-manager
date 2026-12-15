# Branding: the product is Dirigent

The product is called **Dirigent** (a conductor: many agents play, you give the cue). It was called work until the
rebrand; the rename is done in layers.

- **The brand**: the README, the website (`docs/index.html`), `docs/features.md`, `docs/reference.md`, the web UI's
  page title, favicon and top-bar brand, the desktop window's title and loading page, and the desktop icons.
- **The commands**: `dirigent` and `dg`. `work` and `wd` are kept and run the same two scripts, everywhere a name is
  set up — keep the four together: `package.json`'s `bin`, the desktop app's launchers (`runtime.rs`
  `write_launchers`), the scripts put first on every agent's PATH (`own-work-path.ts`, `CLI_NAMES` / `DIFF_NAMES`),
  shell completions (`completion.ts`), and what an agent may run without asking (`SESSION_ALLOW`,
  `ASSISTANT_ALLOW`: each rule under both names, nothing more). Help, messages and the docs say `dirigent`.
- **What agents are told** says `dirigent` too: the session intro (`work-intro.ts`) and the work-sessions skill, which
  is the intro's bulk. Claude Code shows only a preview of hook output over 10,000 characters
  (`work-intro.test.ts` keeps the note under 9,500), so the skill was cut from 9,482 to 7,130 characters when it was
  renamed: per-flag detail went (`dirigent <command> --help` has it); every rule about asking the user first stayed.
- **The npm package** is `@moberg_hr/dirigent` (it was `@moberg_hr/work-tree`; `packageRoot` still knows a copy under
  the old name as ours). A release publishes under the new name, so before one the package's Trusted Publisher must
  be set on npmjs.com (`release.yml`'s header). The old package gets no more versions: deprecate it there, pointing
  to the new one. Someone moving over uninstalls the old one first — both install `work` and `wd`.
- **What still says `work`, on purpose**:
  - What recognises an older build's hooks in a settings file (`MANAGED_HOOK_COMMANDS`: they were written as
    `work hook …`).
  - The Homebrew tap, formula and cask, `~/.work`, the `WORK_*` environment
    variables, the plugin and skill names, and the desktop app's identity (`PACK_ID`, `PACK_TITLE`, the bundle
    identifier, `work-desktop` executables). The desktop identity is permanent: changing it orphans every installed
    copy (`desktop/scripts/velopack.mjs`).
  - `.claude/rules/` and the dated documents under `docs/specs`, `docs/plans`, `docs/adr`.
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
