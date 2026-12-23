// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2498 (PI; Design t/2498#2): the 'You' chip is a soft slate token with the icon set's User glyph, not a dark pill with a purple emoji. Each theme defines --color-user and its on-colour
// at >= 4.5:1; the chip uses them; the emoji and the old dark-pill background are gone.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const styles = read('../../styles.css');
const dialogCss = read('NewDebateDialog.css');
const dialogTsx = read('NewDebateDialog.tsx');

function luminance(hex: string): number {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** The text of one theme's block in styles.css. */
function themeBlock(selector: string): string {
  const start = styles.indexOf(`${selector} {`);
  if (start < 0) throw new Error(selector);
  return styles.slice(start, styles.indexOf('\n}', start));
}
const token = (block: string, name: string) => block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];

describe("the 'You' chip (t/2498)", () => {
  it.each([['light', '[data-theme="light"]', '#5B6B80'], ['dark', '[data-theme="dark"]', '#9AA6B8'], ['bkc', '[data-theme="bkc"]', '#98A3B5'], ['harvard', '[data-theme="harvard"]', '#6B645B']])(
    '%s defines --color-user (%s) with an on-colour at 4.5:1 or better', (_name, selector, expected) => {
      const block = themeBlock(selector);
      const bg = token(block, '--color-user');
      const fg = token(block, '--color-on-user');
      expect(bg?.toLowerCase()).toBe(expected.toLowerCase());
      expect(fg).toBeTruthy();
      expect(contrast(bg!, fg!)).toBeGreaterThanOrEqual(4.5);
    });

  it('the chip takes both tokens and the old dark pill is gone', () => {
    const start = dialogCss.indexOf('.ndd-debater-chip--user {');
    const rule = dialogCss.slice(start, dialogCss.indexOf('}', start));
    expect(rule).toContain('background: var(--color-user)');
    expect(rule).toContain('color: var(--color-on-user)');
    expect(rule).not.toContain('--text-secondary');
  });

  it("the User glyph in both 'You' chips is hidden from assistive tech, so a screen reader says 'You' once (t/2519 pin)", () => {
    expect(dialogTsx.match(/ndd-debater-chip--user[^\n]*<span className="ndd-debater-chip-icon" aria-hidden="true"><User size=\{12\} \/><\/span>You/g)).toHaveLength(2);
  });

  it("both 'You' chips use the User glyph, not the emoji", () => {
    expect(dialogTsx).not.toContain('\u{1F464}');
    expect(dialogTsx.match(/ndd-debater-chip--user[^\n]*<User size=\{12\} \/>/g)).toHaveLength(2);
  });
});

describe('camp debater chips (t/2983)', () => {
  it('draw --bg-primary text on the camp fill, the pair campPalette.contrast.test.ts measures for every slot and theme', () => {
    expect(/\n\.ndd-debater-chip \{([^}]*)\}/.exec(dialogCss)?.[1]).toMatch(/\scolor: var\(--bg-primary\);/);
    expect(dialogCss).toContain('.ndd-debater-chip[data-camp] { background: var(--camp-color); }');
    expect(dialogCss).not.toContain('ndd-debater-badge');
  });
});
