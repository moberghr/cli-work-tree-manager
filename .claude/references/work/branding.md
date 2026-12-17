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
- **What agents are told** says `dirigent` too: the session intro (`work-intro.ts`) and the dirigent-sessions skill, which
  is the intro's bulk. Claude Code shows only a preview of hook output over 10,000 characters
  (`work-intro.test.ts` keeps the note under 9,500), so the skill was cut from 9,482 to 7,130 characters when it was
  renamed: per-flag detail went (`dirigent <command> --help` has it); every rule about asking the user first stayed.
- **The Claude Code plugin** is `dirigent` (`plugins/dirigent`, installed as `dirigent@moberg-plugins`), its skills
  `dirigent-plan`, `dirigent-sessions` and `dg-review` — they were `work-tree`, `work-plan`, `work-sessions` and
  `wd-review` (reported: "the plan skill is still called work-tree:work-plan"). The moberg-plugins marketplace
  (another repo) must list `dirigent` with the path `plugins/dirigent`; until it does the install fails and says
  so, and an account keeps the old plugin. One that has the old plugin is moved over by the install
  (`agents/claude/skills.ts`, `OLD_PLUGIN_SPEC`).
- **The npm package** is `@moberg_hr/dirigent` (it was `@moberg_hr/work-tree`; `packageRoot` still knows a copy under
  the old name as ours). A release publishes under the new name, so before one the package's Trusted Publisher must
  be set on npmjs.com (`release.yml`'s header). The old package gets no more versions: deprecate it there, pointing
  to the new one. Someone moving over uninstalls the old one first — both install `work` and `wd`.
- **Homebrew**: the tap is `moberghr/dirigent` (repo `homebrew-dirigent`), the formula `dirigent-cli`, the cask
  `dirigent`. Through 3.0.0 they were `moberghr/work-tree`, `work` and `work-desktop`; the tap's
  `formula_renames.json` and `cask_renames.json` move an installed one over (`packaging/homebrew/`).
- **What still says `work`, on purpose**:
  - What recognises an older build's hooks in a settings file (`MANAGED_HOOK_COMMANDS`: they were written as
    `work hook …`).
  - `~/.work`, the `WORK_*` environment
    variables, and the desktop app's identity (`PACK_ID`, `PACK_TITLE`, the bundle
    identifier, `work-desktop` executables; what the app itself shows says Dirigent: `desktop-app.md`). The desktop identity is permanent: changing it orphans every installed
    copy (`desktop/scripts/velopack.mjs`).
  - `.claude/rules/` and the dated documents under `docs/specs`, `docs/plans`, `docs/adr`.
- **The mark**: a lowercase d drawn as a half note, its stem a tapered baton, the cue a coral point at its tip.
  One geometry, in a 120-unit box (head stroke 14, cue radius 9.5), in three places — keep them the same:
  `docs/assets/dirigent-mark.svg` (and `-white`, `dirigent-icon.svg` on the tile), `docs/brand.html` (its
  `#mark` symbol), and `desktop/scripts/make-icon.mjs` (drawn pixel by pixel, no image dependency). Two heavier
  cuts for small sizes, on purpose: `favicon.svg` (the site's and `src/web/public/`), which holds at 16 px, and
  the app's `Mark` (`components/Dashboard/Mark.tsx`: stroke 16, cue radius 12, `currentColor`), the top bar's
  brand at 18 px and, `quiet` (the cue an empty ring), the Inbox's empty state at 40. The tab's icon with a count
  on it (`state/favicon-badge.ts`) draws `favicon.svg`'s markup from a copy (`FAVICON_MARK`) a test holds equal.
- **Colours**: Moberg Blue `#430cda` (the tile), white (the mark), coral `#ff7a5c` (the cue, and only the cue).
- **In the app coral is the cue: what waits for you**, and nothing else. It is the colour of a session that needs
  your input (its icon, its label, the rail's time, the Sessions table, Today, Ctrl+P, the legend) and of the
  count of what waits (the top bar's Inbox badge, the tab icon's badge). The tokens are `--cue`, `--cue-fg`,
  `--cue-bg`, `--cue-on` (web-ui.md); a light theme's are a deeper coral of the same hue, since the brand's own is
  2.6:1 on white. A failure, a deletion or an error stays red (`--del-fg`, `danger`): coral there would say "your
  turn" about something that broke.
- **The wordmark** is lowercase `dirigent`, in Jost 600 on the website (a Futura relative, like Moberg's own); in
  the app it is the app's own font. In prose the name is capitalised: Dirigent.
- **The desktop icons** (`desktop/src-tauri/icons`, `icons-dev`): `node scripts/make-icon.mjs [--dev]` draws
  `source.png`; `npm run icon` (`tauri icon`) makes the sizes from it. The current sizes were resized from the
  source with Pillow, since the Tauri CLI was not installed; run `npm run icon` to regenerate them the usual way.
- **The brand page** (`docs/brand.html`, linked from the website's footer) is the stylebook for everyone else:
  the mark and how it is drawn, the lockup, the icon, colours, type, the words (the line "Ten agents. You give
  the cue.", and the three stage words for a session's state: waits for your cue, playing, resting — for pages
  and talks only; the app keeps its plain labels), the don'ts and the files. It is a single file with its own
  styles. WHEN the mark, a colour or the line changes, change it there too.
- **On the website** the brand shows in four places besides the lockup: one coral node among the hero's branches
  (`.branches.cue-node`, drawn in the same viewBox as the branches so it sits on a node), the three states under
  the why section's lead (`.states`), the closing section (the white mark and the line in Jost 500), and the
  share card `docs/assets/og.png` (1200 by 630, the page's `og:image`; rendered from an HTML card with a browser,
  not generated by a script in the repo).
- **What moves on the website** (`docs/index.html`, CSS and the page's own script, no library) is five things and
  nothing else: the hero's session list (`#live`, a scripted loop of the app's list — a session asks, Allow is
  clicked, another finishes — with a Pause button, held while off screen or in a hidden tab); the viewer going to
  its next view by itself (`#view-bar` is its clock; hovering or scrolling away holds it, and the first click or
  arrow key on a tab ends it for good); the tour's line (`.steps-line`, as tall as the scroll has reached, a step
  arriving when the line reaches it, step 01 typing its sentence); one beat of the mark's baton with the cue
  ringing once (`svg.mark.beat`: on load in the header, on arrival in the closing section — the mark is inline
  SVG there, in `currentColor`, because an `<img>` can't be animated in parts); and a card rising a little under
  the pointer. All of it sits behind `prefers-reduced-motion: no-preference` (CSS) and `calm` (script): with
  reduced motion the page is complete and still — every step shown, the sentence written, the list with one
  session asking. WHEN adding motion there, keep both gates, and give any loop a way to stop it.
- **On a Mac the website puts Homebrew first** (the page's script, `os === 'mac'`): the command beside the two
  Download buttons is the cask's, the Homebrew line sits above the downloads, and the command-line block leads
  with the formula and names npm second. The page's HTML keeps npm first, so that is what everyone else and a
  visitor without scripts sees. The viewer's caption is given the height of its longest text (`room()`), so
  changing view never moves the page.
- **In messages the product is Dirigent** ("Dirigent can't read…", "in Dirigent's Plan tab", "a Dirigent session"),
  capitalised as in prose; a command is `dirigent …`. Left as they are on purpose: the marker the desktop app
  writes into shell profiles (`# added by the work app`, `path_setup.rs`: it is matched to find the line again),
  the log's start line (`--- work started`, `bin.ts`), `~/.work`, and "work" where it is the English word.
  `.claude/rules` and `CLAUDE.md` name the commands `dirigent` and `dg`; security §1.7a says a rule about a
  command holds for both of its names.
