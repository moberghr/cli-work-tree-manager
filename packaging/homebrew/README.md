# Distribution

Three install channels. `dirigent.rb` and `dirigent-desktop.rb` here are the **canonical source** of the
Homebrew formula and cask — the tap repo holds copies.

Through 3.0.0 the tap was `moberghr/work-tree`, the formula `work` and the cask `work-desktop`.
The tap repo was renamed (GitHub redirects the old address, so a tapped copy keeps updating),
and `formula_renames.json` / `cask_renames.json` here, copied to the tap's root by the release
workflow, move an installed `work` or `work-desktop` to the new name on `brew upgrade`.

## 1. npm (baseline)

```bash
npm install -g @moberg_hr/dirigent     # installs `dirigent` and `dg` (and `work`, `wd`)
```

Publishing:

```bash
npm publish                  # prepublishOnly runs the build automatically
```

`files: ["dist"]` in package.json means only `dist/` (both bundled binaries +
the web SPA), `README.md`, and `LICENSE` ship — verify with
`npm pack --dry-run` before publishing.

> `node-pty` is a native addon. `npm install -g` compiles it on the user's
> machine unless a prebuilt binary matches their platform/arch/Node version.
> Users without a C/C++ toolchain (Xcode Command Line Tools / build-essential /
> VS Build Tools) may see an install failure here.

## 2. Homebrew tap (macOS / Linux)

End users:

```bash
brew install moberghr/dirigent/dirigent    # provides `dirigent` and `dg` (and `work`, `wd`)
```

### One-time: create the tap repo

The tap must be a GitHub repo named `homebrew-dirigent` under the `moberghr`
org (the `homebrew-` prefix is required; `brew` strips it).

```bash
gh repo create moberghr/homebrew-dirigent --public
git clone https://github.com/moberghr/homebrew-dirigent
mkdir -p homebrew-dirigent/Formula
cp packaging/homebrew/dirigent.rb homebrew-dirigent/Formula/dirigent.rb
```

### Each release: publish to npm, then update the formula

The formula installs the **published npm tarball**, so publish first, then point
the formula at the new version and its sha256:

```bash
# 1. publish (see channel 1 above)
npm publish

# 2. compute the sha256 of the published tarball
VERSION=$(node -p "require('./package.json').version")
URL="https://registry.npmjs.org/@moberg_hr/dirigent/-/dirigent-${VERSION}.tgz"
SHA=$(curl -sL "$URL" | shasum -a 256 | cut -d' ' -f1)
echo "url $URL"
echo "sha256 $SHA"

# 3. edit Formula/dirigent.rb in the tap with the new url + sha256, commit, push.
# 4. verify:
brew install --build-from-source moberghr/dirigent/dirigent
brew test dirigent
brew audit --strict --online dirigent
```

Because the formula `depends_on "node"` and `npm install` compiles `node-pty`,
Homebrew builds the native addon at install time — Xcode CLT (macOS) or a build
toolchain (Linux) is required, same caveat as the npm channel.

## 3. Homebrew cask: the desktop app (macOS, Apple silicon)

End users:

```bash
brew install --cask moberghr/dirigent/dirigent-desktop    # /Applications/work.app
```

`dirigent-desktop.rb` here is the canonical cask. It installs the release's
`WorkDesktop-osx-Portable.zip` (Velopack's `work.app`, with the CLI inside it).
The release workflow's desktop job, on macOS, fills in the version and the
sha256 of the zip it just uploaded and writes the result to the tap as
`Casks/dirigent-desktop.rb` (created on the first release; the same
`HOMEBREW_TAP_TOKEN`). Nothing to edit by hand per release.

- `auto_updates true`: Velopack updates the app itself, so `brew upgrade`
  leaves it alone (`brew upgrade --greedy` reinstalls the latest).
- The app is ad-hoc signed, not notarized, so the cask's `postflight_steps`
  removes the quarantine Homebrew puts on it; otherwise Gatekeeper refuses to
  open it. Drop that step once `SIGN_APP_IDENTITY` / `NOTARY_PROFILE` are set
  for `desktop/scripts/velopack.mjs`.
- `brew uninstall --zap` removes only what the app writes (`~/.work/runtime`,
  `~/.work/bin`, its `desktop-*` files, its `~/Library` folders), never the
  state the CLI shares (`state.db`, `config.json`, conversations).

Check a change locally from a throwaway tap:

```bash
brew tap-new --no-git you/test
T="$(brew --repository)/Library/Taps/you/homebrew-test"; mkdir -p "$T/Casks"
# a copy with a published version + the sha256 of its WorkDesktop-osx-Portable.zip
sed -E -e 's#^( *version )".*"#\1"2.0.0"#' -e 's#^( *sha256 )".*"#\1"<sha>"#' \
  packaging/homebrew/dirigent-desktop.rb > "$T/Casks/dirigent-desktop.rb"
brew style --cask you/test/dirigent-desktop
brew install --cask you/test/dirigent-desktop
brew uninstall --cask you/test/dirigent-desktop && brew untap you/test
```
