import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configDirPath, configDirShown, getConfigDir } from '../../../src/core/platform/config-dir.js';

describe("Dirigent's folder", () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dirigent-home-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('is ~/.dirigent on a first install, and asking where it is makes nothing', () => {
    expect(configDirPath()).toBe(path.join(home, '.dirigent'));
    expect(configDirShown()).toBe('~/.dirigent');
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('is made under the new name', () => {
    expect(getConfigDir()).toBe(path.join(home, '.dirigent'));
    expect(fs.readdirSync(home)).toEqual(['.dirigent']);
  });

  it('stays ~/.work for whoever used work: nothing is moved, no second folder is made', () => {
    fs.mkdirSync(path.join(home, '.work'));
    fs.writeFileSync(path.join(home, '.work', 'config.json'), '{}');
    expect(configDirPath()).toBe(path.join(home, '.work'));
    expect(getConfigDir()).toBe(path.join(home, '.work'));
    expect(configDirShown()).toBe('~/.work');
    expect(fs.readdirSync(home)).toEqual(['.work']);
    expect(fs.readFileSync(path.join(home, '.work', 'config.json'), 'utf8')).toBe('{}');
  });

  it('the new name wins once it is there, whatever makes a ~/.work later', () => {
    getConfigDir();
    fs.mkdirSync(path.join(home, '.work'));
    expect(configDirPath()).toBe(path.join(home, '.dirigent'));
  });
});
