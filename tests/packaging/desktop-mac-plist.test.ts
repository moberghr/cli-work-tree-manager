import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  USAGE_KEYS,
  macInfoPlist,
  plistStrings,
  shortVersion,
  usageDescriptions,
  writeDevAppBundle,
} from '../../desktop/scripts/mac-plist.mjs';
import { osxInfoPlist, target } from '../../desktop/scripts/velopack.mjs';

const ROOT = path.resolve(__dirname, '..', '..');
const osx = target('darwin', 'arm64');
let tmp: string | null = null;
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});

/** Every key of the plist's top dict, in order (the `<true/>` one too). */
const keys = (xml: string) => [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);

describe('desktop: the macOS bundle’s Info.plist', () => {
  it('the Tauri plist says why the app wants the microphone and speech recognition (else macOS kills it)', () => {
    const d = usageDescriptions();
    for (const k of USAGE_KEYS) expect(d[k]).toMatch(/dictation/);
  });

  it('the shipped one has every key vpk 1.2.161 writes, with vpk’s values, plus both usage keys', () => {
    const xml = osxInfoPlist(osx, '2.26.0');
    expect(keys(xml)).toEqual([
      'CFBundleName',
      'CFBundleIdentifier',
      'CFBundleVersion',
      'CFBundlePackageType',
      'CFBundleSignature',
      'CFBundleExecutable',
      'CFBundleIconFile',
      'CFBundleShortVersionString',
      'NSPrincipalClass',
      'NSHighResolutionCapable',
      ...USAGE_KEYS,
    ]);
    const s = plistStrings(xml);
    expect(s).toMatchObject({
      CFBundleName: 'Dirigent',
      // Permanent: a new id orphans every installed copy (and the privacy settings the user gave it).
      CFBundleIdentifier: 'hr.moberg.work-desktop',
      CFBundleVersion: '2.26.0',
      CFBundlePackageType: 'APPL',
      CFBundleExecutable: 'work-desktop',
      // vpk copies the icon into Resources under its own name.
      CFBundleIconFile: 'icon.icns',
      CFBundleShortVersionString: '2.26.0',
      NSPrincipalClass: 'NSApplication',
    });
    expect(xml).toMatch(/<key>NSHighResolutionCapable<\/key>\s*<true\/>/);
    expect(s.NSMicrophoneUsageDescription).toBe(usageDescriptions().NSMicrophoneUsageDescription);
    // The bundle id is the Tauri config's (velopack.mjs no longer passes --bundleId: exclusive with --plist).
    const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
    expect(s.CFBundleIdentifier).toBe(conf.identifier);
    // One name in the menu bar and in the menu's own items (Tauri's default menu takes productName).
    expect(s.CFBundleName).toBe(conf.productName);
  });

  it('the short version is the numbers only, as vpk writes it', () => {
    expect(shortVersion('2.26.0')).toBe('2.26.0');
    expect(shortVersion('2.26.1-dev.3+abc123')).toBe('2.26.1');
  });

  it('values are escaped', () => {
    const xml = macInfoPlist({ name: 'a & <b>', bundleId: 'x', version: '1.0.0', exe: 'e', iconFile: 'i.icns' });
    expect(xml).toContain('<string>a &amp; &lt;b&gt;</string>');
    expect(plistStrings(xml).CFBundleName).toBe('a & <b>');
  });

  it('a Tauri plist without a usage key is refused, not shipped', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-plist-'));
    const f = path.join(tmp, 'Info.plist');
    fs.writeFileSync(f, '<plist><dict><key>NSMicrophoneUsageDescription</key><string>mic</string></dict></plist>');
    expect(() => usageDescriptions(f)).toThrow(/NSSpeechRecognitionUsageDescription/);
  });

  it('the dev app’s bundle: its binary, icon and a plist with the dev identity and both usage keys', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-devapp-'));
    const bin = path.join(tmp, 'work-desktop');
    fs.writeFileSync(bin, 'binary');
    const icon = path.join(ROOT, 'desktop', 'src-tauri', 'icons-dev', 'icon.icns');
    const app = writeDevAppBundle({ binary: bin, appDir: path.join(tmp, 'dirigent dev.app'), icon, version: '0.0.0' });
    expect(fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'work-desktop'), 'utf8')).toBe('binary');
    expect(fs.existsSync(path.join(app, 'Contents', 'Resources', 'icon.icns'))).toBe(true);
    const s = plistStrings(fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'));
    const dev = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'tauri.dev.conf.json'), 'utf8'));
    expect(s.CFBundleIdentifier).toBe(dev.identifier);
    expect(s.CFBundleExecutable).toBe('work-desktop');
    for (const k of USAGE_KEYS) expect(s[k]).toBeTruthy();
  });
});
