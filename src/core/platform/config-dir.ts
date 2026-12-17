import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** The folder's name before the rename to Dirigent, and since. */
const OLD_NAME = '.work';
const NEW_NAME = '.dirigent';

/**
 * Dirigent's folder, never made: for what only reads (an install must write nothing there).
 *
 * `~/.dirigent` when it is there; else `~/.work` when that is there — whoever used work keeps the folder they
 * have, with nothing moved; else `~/.dirigent`, which is what a first install makes. The new name wins when both
 * exist, so a `~/.work` that something old makes later (an older `work` from npm) never takes a new install's
 * place. The desktop app decides the same way (`home_folder`, desktop/src-tauri/src/main.rs): the two must agree,
 * or the app and the CLI would keep their state in two places.
 */
export function configDirPath(): string {
  const home = os.homedir();
  const now = path.join(home, NEW_NAME);
  if (fs.existsSync(now)) return now;
  const old = path.join(home, OLD_NAME);
  return fs.existsSync(old) ? old : now;
}

/** Dirigent's folder (`configDirPath`), made when missing. Its own module (config.ts re-exports it) so the logger can find it without importing config, which reports through the logger. */
export function getConfigDir(): string {
  const dir = configDirPath();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** The folder as a message names it: `~/.work` or `~/.dirigent`, whichever this computer has. */
export function configDirShown(): string {
  return `~/${path.basename(configDirPath())}`;
}
