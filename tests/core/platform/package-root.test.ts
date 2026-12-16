import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_NAMES, packageRoot } from '../../../src/core/platform/package-root.js';

describe('packageRoot', () => {
  it('finds work’s own package.json by walking up, wherever the module sits', () => {
    const root = packageRoot();
    expect(root).toBe(path.resolve(__dirname, '../../..'));
    expect(JSON.parse(fs.readFileSync(path.join(root!, 'package.json'), 'utf8')).name).toBe('@moberg_hr/dirigent');
    expect(packageRoot()).toBe(root); // cached
  });

  it('still takes the name before the rename (a checkout or copy made then), and no other package', () => {
    expect(PACKAGE_NAMES).toEqual(['@moberg_hr/dirigent', '@moberg_hr/work-tree']);
    expect(PACKAGE_NAMES.includes('dirigent')).toBe(false);
  });
});
