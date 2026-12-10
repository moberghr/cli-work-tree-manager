import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerTour, parseTourRow, readTour } from '../../../src/core/setup/tour.js';
import { closeDb, withDb } from '../../../src/core/platform/db.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tour-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(() => {
  closeDb();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('the guided tour, remembered for the user (state.db)', () => {
  it('is offered until something is said, then never again', () => {
    expect(readTour()).toEqual({ offer: true });
    answerTour('later', new Date('2026-12-07T10:00:00Z'));
    expect(readTour()).toEqual({ offer: false, answer: 'later', at: '2026-12-07T10:00:00.000Z' });
    // Kept in the database, not in a page: a new connection (another process, the app) reads the same.
    closeDb();
    expect(readTour().offer).toBe(false);
  });

  it('taking it after finishing it keeps "done"; later answers replace earlier ones otherwise', () => {
    answerTour('taken');
    expect(readTour().answer).toBe('taken');
    answerTour('done', new Date('2026-12-07T11:00:00Z'));
    answerTour('taken');
    expect(readTour()).toMatchObject({ answer: 'done', at: '2026-12-07T11:00:00.000Z' });
  });

  it('a stored row that is not ours reads as nothing said', () => {
    expect(parseTourRow(undefined)).toBeNull();
    expect(parseTourRow('not json')).toBeNull();
    expect(parseTourRow('{"answer":"maybe","at":"x"}')).toBeNull();
    expect(parseTourRow('{"answer":"done"}')).toBeNull();
    withDb((d) => d.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('tour', '[1]')").run());
    expect(readTour()).toEqual({ offer: true });
  });
});
