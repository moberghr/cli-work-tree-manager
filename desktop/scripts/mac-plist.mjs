// The macOS app bundle's Info.plist, for the shipped app (velopack.mjs) and the dev app's bundle (dev-app.mjs --app).
//
// Why ours and not Velopack's: macOS kills an app that asks for the microphone or speech recognition when its
// bundle's Info.plist doesn't say why (TCC). Tauri embeds desktop/src-tauri/Info.plist in the binary, but a bundle
// is judged by its own Contents/Info.plist, which `vpk pack` writes — and vpk's can't take extra keys. `--plist`
// replaces it whole (copied verbatim, nothing read from it or checked: vpk 1.2.161's OsxBundleCommandRunner), so
// this writes every key vpk's PlistWriter writes, with the values vpk gives them, plus the usage keys.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The keys Tauri merges into the binary; the bundle's plist carries the same ones. */
export const TAURI_PLIST = path.join(DESKTOP, 'src-tauri', 'Info.plist');

/** The keys macOS asks for before the microphone or speech recognition: the app must say why. */
export const USAGE_KEYS = ['NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription'];

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeXml = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/**
 * The string keys of a plist's top dict (`<key>K</key><string>V</string>` pairs; other value types are skipped).
 * Enough for desktop/src-tauri/Info.plist, which holds only strings.
 *
 * @param {string} xml
 * @returns {Record<string, string>}
 */
export function plistStrings(xml) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of xml.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
}

/**
 * The usage descriptions, from desktop/src-tauri/Info.plist: one place says why, for the binary and the bundle.
 *
 * @returns {Record<string, string>}
 */
export function usageDescriptions(file = TAURI_PLIST) {
  const all = plistStrings(fs.readFileSync(file, 'utf8'));
  const missing = USAGE_KEYS.filter((k) => !all[k]);
  if (missing.length) throw new Error(`${file} has no ${missing.join(', ')}: macOS would kill the app when a page asks for it`);
  return Object.fromEntries(USAGE_KEYS.map((k) => [k, all[k]]));
}

/** vpk's CFBundleShortVersionString: the version's numbers, without a prerelease or build part. */
export const shortVersion = (version) => version.split(/[-+]/)[0];

/**
 * The bundle's Info.plist. The keys vpk 1.2.161 writes (PlistWriter, in its order) — CFBundleName, CFBundleIdentifier,
 * CFBundleVersion, CFBundlePackageType, CFBundleSignature, CFBundleExecutable, CFBundleIconFile,
 * CFBundleShortVersionString, NSPrincipalClass, NSHighResolutionCapable — then, with `fileName`, the three keys that
 * let the bundle be shown under another name than its file's (`localizedNameStrings`), then `extra` (the usage
 * descriptions).
 *
 * @param {{ name: string, bundleId: string, version: string, exe: string, iconFile: string, fileName?: string, extra?: Record<string, string> }} o
 */
export function macInfoPlist({ name, bundleId, version, exe, iconFile, fileName, extra = {} }) {
  const strings = [
    ['CFBundleName', name],
    ['CFBundleIdentifier', bundleId],
    ['CFBundleVersion', version],
    ['CFBundlePackageType', 'APPL'],
    ['CFBundleSignature', '????'],
    ['CFBundleExecutable', exe],
    ['CFBundleIconFile', iconFile],
    ['CFBundleShortVersionString', shortVersion(version)],
    ['NSPrincipalClass', 'NSApplication'],
  ];
  const entry = (k, v) => `\t<key>${escapeXml(k)}</key>\n\t<string>${escapeXml(v)}</string>\n`;
  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    strings.map(([k, v]) => entry(k, v)).join('') +
    '\t<key>NSHighResolutionCapable</key>\n\t<true/>\n' +
    (fileName
      ? entry('CFBundleDisplayName', fileName) +
        entry('CFBundleDevelopmentRegion', NAME_LANGUAGE) +
        '\t<key>LSHasLocalizedDisplayName</key>\n\t<true/>\n'
      : '') +
    Object.entries(extra)
      .map(([k, v]) => entry(k, v))
      .join('') +
    '</dict>\n</plist>\n'
  );
}

/** The one language the shown name is written in; as the bundle's development region it serves every other too. */
export const NAME_LANGUAGE = 'en';

/**
 * `Contents/Resources/en.lproj/InfoPlist.strings`: the name the Dock, Finder and Launchpad show for a bundle whose
 * file is named otherwise (reported: the Dock said "work" under the Dirigent icon — the file is `work.app`, which an
 * update doesn't rename). § macOS shows it only while the file's name is the plist's own `CFBundleDisplayName` (so a
 * bundle you renamed yourself shows your name) and `LSHasLocalizedDisplayName` is set: `macInfoPlist`'s `fileName`
 * must be the bundle's file name without `.app`. Measured on macOS 27 (`NSFileManager displayNameAtPath`): `work.app`
 * with these reads "Dirigent" once Launch Services has seen it, with `CFBundleDisplayName` "Dirigent" it reads
 * "work"; one language is enough (a bundle with only `de.lproj`, its development region, read "Dirigent" for a user
 * with English and Croatian).
 *
 * @param {string} shown
 */
export function localizedNameStrings(shown) {
  const q = JSON.stringify(shown);
  return `"CFBundleDisplayName" = ${q};\n"CFBundleName" = ${q};\n`;
}

/**
 * The shipped app's bundle, made here and handed to `vpk pack` whole (`--packDir <name>.app`): vpk makes a bundle
 * from a plain folder itself, but puts every file under `Contents/MacOS` and takes no other resource than the icon,
 * and the shown name is a file under `Contents/Resources`. Given a bundle, vpk 1.2.161 keeps its Info.plist and
 * Resources and adds its own files (`UpdateMac`, `sq.version`): measured, the package's files are the same as from
 * a folder plus the strings file.
 *
 * @param {{ appDir: string, packDir: string, icon: string, plist: string, shown: string }} o `packDir`: what goes
 *   beside the executable (it and the CLI's archive); `shown`: the name to show.
 * @returns {string} the bundle's folder
 */
export function writeShippedBundle({ appDir, packDir, icon, plist, shown }) {
  const contents = path.join(appDir, 'Contents');
  const lproj = path.join(contents, 'Resources', `${NAME_LANGUAGE}.lproj`);
  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(lproj, { recursive: true });
  fs.cpSync(packDir, path.join(contents, 'MacOS'), { recursive: true });
  fs.copyFileSync(icon, path.join(contents, 'Resources', path.basename(icon)));
  fs.writeFileSync(path.join(lproj, 'InfoPlist.strings'), localizedNameStrings(shown));
  fs.writeFileSync(path.join(contents, 'Info.plist'), plist);
  return appDir;
}

/**
 * The dev app as a bundle of its own (dev-app.mjs --app, macOS): `tauri dev` runs the bare binary as a child of your
 * terminal, and macOS judges a child's privacy asks by its responsible app — the terminal, whose Info.plist doesn't
 * say why it wants speech recognition, so the dev app was killed when dictation started. Opened with `open`, the
 * bundle is its own app with its own plist. The binary is copied (a rebuild doesn't change a bundle that runs).
 *
 * @param {{ binary: string, appDir: string, icon: string, version: string }} o
 * @returns {string} the bundle's folder
 */
export function writeDevAppBundle({ binary, appDir, icon, version }) {
  const contents = path.join(appDir, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  const exe = path.basename(binary);
  fs.copyFileSync(binary, path.join(contents, 'MacOS', exe));
  fs.chmodSync(path.join(contents, 'MacOS', exe), 0o755);
  fs.copyFileSync(icon, path.join(contents, 'Resources', path.basename(icon)));
  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    macInfoPlist({
      name: 'Dirigent dev',
      // = tauri.dev.conf.json's identifier: its own WebView profile and privacy settings, beside the installed app.
      bundleId: 'hr.moberg.work-desktop.dev',
      version,
      exe,
      iconFile: path.basename(icon),
      extra: usageDescriptions(),
    }),
  );
  return appDir;
}
