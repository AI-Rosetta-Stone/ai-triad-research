// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2728: the palette's orange, blue and purple are literal copies of the AI perspectives' own tokens (a var() would be a cycle once the bind points --color-acc at
// --camp-orange). This pins the copies to the originals in each of the four themes, so a later edit of one cannot drift from the other and change the AI topic's colours.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAMP_SLOTS } from './campColors';

const here = __dirname;
const lf = (text: string): string => text.split('\r\n').join('\n');
const styles = lf(readFileSync(join(here, '..', 'styles.css'), 'utf8'));
const palette = lf(readFileSync(join(here, 'campPalette.css'), 'utf8'));

/** The text of a theme's blocks in `css`: from its selector line to the next top-level selector. */
function themeBlock(css: string, theme: 'light' | 'dark' | 'bkc' | 'harvard'): string {
  const start = css.search(new RegExp(String.raw`^\[data-theme="${theme}"\]\s*\{`, 'm'));
  expect(start, `the ${theme} block exists`).toBeGreaterThanOrEqual(0);
  const rest = css.slice(start);
  const end = rest.indexOf('\n}\n');
  return rest.slice(0, end < 0 ? rest.length : end);
}
const value = (block: string, name: string): string | undefined => block.match(new RegExp(String.raw`${name}:\s*(#[0-9a-fA-F]{3,8})`))?.[1]?.toLowerCase();

describe('campPalette.css (t/2728)', () => {
  for (const theme of ['light', 'dark', 'bkc', 'harvard'] as const) {
    it(`${theme}: orange, blue and purple (and their tints) equal --color-acc, --color-saf and --color-skp`, () => {
      const s = themeBlock(styles, theme);
      const p = themeBlock(palette, theme);
      for (const [slot, token] of [['orange', 'acc'], ['blue', 'saf'], ['purple', 'skp']] as const) {
        expect(value(p, `--camp-${slot}`), `--camp-${slot}`).toBeDefined();
        expect(value(p, `--camp-${slot}`), `--camp-${slot} vs --color-${token}`).toBe(value(s, `--color-${token}`));
        expect(value(p, `--camp-${slot}-bg`), `--camp-${slot}-bg vs --color-${token}-bg`).toBe(value(s, `--color-${token}-bg`));
      }
    });
  }

  // The check that every slot campColors.ts can emit has its tokens: it iterates the imported CAMP_SLOTS, so a slot added there without CSS fails here (the token scan cannot see the
  // emitted names, which are built from parts).
  it('every theme defines both tokens of every slot in CAMP_SLOTS', () => {
    for (const theme of ['light', 'dark', 'bkc', 'harvard'] as const) {
      const p = themeBlock(palette, theme);
      for (const slot of CAMP_SLOTS) {
        expect(p, `${theme} --camp-${slot}`).toContain(`--camp-${slot}:`);
        expect(p, `${theme} --camp-${slot}-bg`).toContain(`--camp-${slot}-bg:`);
      }
    }
  });
});
