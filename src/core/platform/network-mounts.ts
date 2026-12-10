import fs from 'node:fs';
import path from 'node:path';
import spawn from './spawn.js';

/**
 * The folders that are network volumes on this computer, so a path printed in a terminal is never looked at there
 * (reported: macOS kept asking `"work" would like to access files on a network volume` — the terminal's path links
 * asked whether `/home/runner/work/…` from a CI log existed, and `/home` is an automount on macOS; an OrbStack or
 * other NFS share inside your home folder does the same). Asking whether a path exists on one is what prompts, and
 * can hang on a share that is away.
 *
 * Read from the mount table (`mount` on macOS — which reads the kernel's list and touches no volume — and
 * `/proc/mounts` on Linux), kept for a minute; plus macOS's automount points (`/home`, `/net`, `/Network`), which
 * a path names before anything is mounted there. Windows: none here (another machine's `\\host` path is refused by
 * `refusedPath` already).
 */
const NETWORK_TYPES = /^(?:nfs\d?|smbfs|afpfs|webdav|cifs|smb3?|autofs|sshfs|fuse\.sshfs|9p|davfs)$/i;
/** macOS's automount points, by the path you'd write (`/home` is a link to `/System/Volumes/Data/home`). */
const DARWIN_AUTOMOUNTS = ['/home', '/net', '/Network'];
const KEEP_MS = 60_000;

/** The network mounts in a mount table's text. Pure. */
export function parseNetworkMounts(text: string, platform: NodeJS.Platform): string[] {
  const roots: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (platform === 'darwin') {
      // `OrbStack:/OrbStack on /Users/me/OrbStack (nfs, nodev, …)`
      const m = / on (\/.*?) \(([^,)]+)/.exec(line);
      if (m && NETWORK_TYPES.test(m[2].trim())) roots.push(m[1]);
    } else {
      // `server:/x /mnt/x nfs4 rw,… 0 0` (spaces in a path are `\040`)
      const [, where, type] = line.split(' ');
      if (where && type && NETWORK_TYPES.test(type)) roots.push(where.replace(/\\040/g, ' '));
    }
  }
  return roots;
}

function readMountTable(platform: NodeJS.Platform): string {
  if (platform === 'linux') return fs.readFileSync('/proc/mounts', 'utf-8');
  if (platform !== 'darwin') return '';
  const r = spawn.sync('/sbin/mount', [], { encoding: 'utf-8', timeout: 2000, windowsHide: true });
  return typeof r.stdout === 'string' ? r.stdout : '';
}

let cached: { at: number; roots: string[] } | null = null;

/** This computer's network volumes now (kept for a minute). A table that can't be read gives only the automount points. */
export function networkMountRoots(platform: NodeJS.Platform = process.platform, now: number = Date.now()): string[] {
  if (cached && now - cached.at < KEEP_MS) return cached.roots;
  let mounts: string[] = [];
  try {
    mounts = parseNetworkMounts(readMountTable(platform), platform);
  } catch {
    // Unreadable: the automount points still count.
  }
  const roots = [...(platform === 'darwin' ? DARWIN_AUTOMOUNTS : []), ...mounts];
  cached = { at: now, roots };
  return roots;
}

/** Whether an absolute path is on one of these network volumes (case-insensitive on macOS and Windows). Pure. */
export function onNetworkVolume(p: string, roots: readonly string[], platform: NodeJS.Platform = process.platform): boolean {
  const win = platform === 'win32';
  const norm = (s: string) => {
    const n = win ? path.win32.normalize(s).replace(/\\/g, '/') : path.posix.normalize(s);
    return win || platform === 'darwin' ? n.toLowerCase() : n;
  };
  const at = norm(p);
  return roots.some((root) => {
    const r = norm(root).replace(/\/+$/, '');
    return r !== '' && (at === r || at.startsWith(r + '/'));
  });
}
