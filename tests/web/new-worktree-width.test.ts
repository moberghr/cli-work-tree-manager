import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { allStylesheets } from './stylesheets.js';

/** The New worktree dialog kept growing as you typed (shrink-to-fit: the branch note, "Create and start"). */
const css = allStylesheets();
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};

describe('the New worktree dialog, by width', () => {
  it('has a set width, so what you type never resizes it', () => {
    expect(rule('.wd-modal.wd-new-worktree')).toMatch(/\n\s*width: min\(460px, calc\(100vw - 24px\)\);/);
    const tsx = fs.readFileSync(path.join(__dirname, '../../src/web/src/components/Sidebar/NewWorktreeModal.tsx'), 'utf8');
    expect(tsx).toContain('className="wd-modal wd-new-worktree"');
  });
});
