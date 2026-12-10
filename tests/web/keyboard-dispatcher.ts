import { afterEach, beforeEach } from 'vitest';
import { dispatchKey } from '../../src/web/src/state/keyboard.js';

/**
 * For a component test that presses keys: the dashboard's key dispatcher on the window (DashboardApp mounts it in
 * the app), as for the test's whole file. Components register their commands with it as they mount.
 */
export function withKeyDispatcher(): void {
  beforeEach(() => window.addEventListener('keydown', dispatchKey, true));
  afterEach(() => window.removeEventListener('keydown', dispatchKey, true));
}
