import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_PASTED_IMAGE_BYTES,
  imageExtension,
  isPastedImageFile,
  pastedImagePath,
  pastedImagesDir,
  removePastedImages,
  savePastedImage,
  sweepPastedImages,
} from '../../../src/core/sessions/pasted-images.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-pasted-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const saved = (bytes: Uint8Array = PNG) => {
  const r = savePastedImage(bytes);
  if (!r.ok) throw new Error(r.error);
  return r.id;
};

describe('pasted images: kept until a session takes them', () => {
  it('knows an image by its bytes, never by what it is called', () => {
    expect(imageExtension(PNG)).toBe('png');
    expect(imageExtension(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
    expect(imageExtension(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('gif');
    expect(imageExtension(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('webp');
    expect(imageExtension(new TextEncoder().encode('<svg onload=x>'))).toBeNull();
  });

  it('keeps one as <id>.<ext>, yours alone, and finds it by id', () => {
    const id = saved();
    const file = pastedImagePath(id)!;
    expect(path.basename(file)).toBe(`${id}.png`);
    expect(path.dirname(file)).toBe(pastedImagesDir());
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file)).toEqual(Buffer.from(PNG));
  });

  it('refuses what is not an image, empty, or too large', () => {
    expect(savePastedImage(new TextEncoder().encode('hello')).ok).toBe(false);
    expect(savePastedImage(new Uint8Array()).ok).toBe(false);
    const big = new Uint8Array(MAX_PASTED_IMAGE_BYTES + 1);
    big.set(PNG);
    expect(savePastedImage(big).ok).toBe(false);
  });

  it('an id that is not one of ours never reaches the disk', () => {
    expect(pastedImagePath('../../etc/passwd')).toBeNull();
    expect(isPastedImageFile('/etc/passwd')).toBe(false);
    expect(isPastedImageFile(path.join(pastedImagesDir(), '..', 'config.json'))).toBe(false);
  });

  it('removes by id or file, and nothing that is not ours', () => {
    const [a, b] = [saved(), saved()];
    const other = path.join(home, 'keep.png');
    fs.writeFileSync(other, PNG);
    removePastedImages([a, pastedImagePath(b)!, other, 'nonsense']);
    expect(pastedImagePath(a)).toBeNull();
    expect(pastedImagePath(b)).toBeNull();
    expect(fs.existsSync(other)).toBe(true);
  });

  it('the sweep takes only the old ones', () => {
    const [old, fresh] = [saved(), saved()];
    const day = 24 * 60 * 60 * 1000;
    const then = new Date(Date.now() - 2 * day);
    fs.utimesSync(pastedImagePath(old)!, then, then);
    expect(sweepPastedImages()).toBe(1);
    expect(pastedImagePath(old)).toBeNull();
    expect(pastedImagePath(fresh)).not.toBeNull();
  });
});
