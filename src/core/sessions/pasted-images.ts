import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from '../platform/config-dir.js';

/**
 * Images pasted into the New worktree dialog's prompt (asked for: paste several, as in Claude Code, and the clipboard
 * is yours again at once). Claude Code takes an image only from the clipboard or as an image file's path pasted into
 * its prompt, so each one waits here as a file until the session's agent starts: the PTY host pastes the paths
 * (`pasteImagesThenType`, pty-session.ts), the agent reads them in as `[Image #N]`, and they are removed
 * (`removePastedImages`). Left behind — a dialog closed, a start that failed — they go with the next sweep.
 *
 * `~/.work/pasted-images/<id>.<ext>`, the folder and the files yours alone (0700 / 0600). An id is a random UUID;
 * a file is only ever named by one, so a path from outside never reaches `fs`.
 */

/** The most one image may be: a large screenshot is a few MB. */
export const MAX_PASTED_IMAGE_BYTES = 10 * 1024 * 1024;
/** The most images one prompt takes. */
export const MAX_PASTED_IMAGES = 10;
/** Older than this, a pasted image no session took is swept. */
export const PASTED_IMAGE_TTL_MS = 24 * 60 * 60 * 1000;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|gif|webp)$/;

/** The kinds Claude Code reads as an image, by their first bytes (never the browser's say-so). Pure. */
export function imageExtension(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  const at = (i: number, ...b: number[]) => b.every((v, k) => bytes[i + k] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  return null;
}

export function pastedImagesDir(): string {
  return path.join(getConfigDir(), 'pasted-images');
}

function ensureDir(): string {
  const dir = pastedImagesDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export type SaveResult = { ok: true; id: string } | { ok: false; error: string };

/** Keep one pasted image; its id, or why it was refused (not an image we know, too large). */
export function savePastedImage(bytes: Uint8Array): SaveResult {
  if (bytes.length === 0) return { ok: false, error: 'empty image' };
  if (bytes.length > MAX_PASTED_IMAGE_BYTES) return { ok: false, error: `image is over ${MAX_PASTED_IMAGE_BYTES / 1024 / 1024} MB` };
  const ext = imageExtension(bytes);
  if (!ext) return { ok: false, error: 'not a PNG, JPEG, GIF or WebP image' };
  const id = crypto.randomUUID();
  // `wx`: a new file, never one already there.
  fs.writeFileSync(path.join(ensureDir(), `${id}.${ext}`), bytes, { mode: 0o600, flag: 'wx' });
  return { ok: true, id };
}

/** The file of a kept image, or null: not an id, or gone. */
export function pastedImagePath(id: string): string | null {
  if (!ID.test(id)) return null;
  const dir = pastedImagesDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const name = names.find((n) => FILE.exec(n)?.[1] === id);
  return name ? path.join(dir, name) : null;
}

/** Whether `file` is one of ours: a kept image's name, directly in the folder. Pure but for the folder's path. */
export function isPastedImageFile(file: string): boolean {
  return path.dirname(path.resolve(file)) === pastedImagesDir() && FILE.test(path.basename(file));
}

/** Remove kept images, by id or by their file; anything else is left alone. Best effort: one gone already is fine. */
export function removePastedImages(idsOrFiles: readonly string[]): void {
  for (const x of idsOrFiles) {
    const file = ID.test(x) ? pastedImagePath(x) : isPastedImageFile(x) ? path.resolve(x) : null;
    if (!file) continue;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* gone, or not ours to remove: the sweep tries again */
    }
  }
}

/** Remove kept images older than `maxAgeMs` (no session took them). The number removed. */
export function sweepPastedImages(now = Date.now(), maxAgeMs = PASTED_IMAGE_TTL_MS): number {
  const dir = pastedImagesDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const n of names) {
    if (!FILE.test(n)) continue;
    const file = path.join(dir, n);
    try {
      if (now - fs.statSync(file).mtimeMs < maxAgeMs) continue;
      fs.rmSync(file, { force: true });
      removed++;
    } catch {
      /* gone meanwhile */
    }
  }
  return removed;
}
