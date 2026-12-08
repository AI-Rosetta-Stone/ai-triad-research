// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1644: .settings-link-btn used --focus-ring, which is 3.46:1 on bkc's panel (AA needs 4.5) and about 2.5:1 on
// light. It now uses --link-text. This reads styles.css and checks the token against the backgrounds the link
// sits on, in every theme, and that the rule uses the token.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(path.resolve(__dirname, 'styles.css'), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('\n}', start));
}

function token(blockText: string, name: string): string {
  const m = blockText.match(new RegExp(`^\\s*${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`, 'm'));
  expect(m, `${name} in block`).not.toBeNull();
  return m![1];
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('settings link colour meets AA in every theme (t/1644)', () => {
  for (const [theme, selector] of [['light', ':root'], ['dark', '[data-theme="dark"]'], ['bkc', '[data-theme="bkc"]']] as const) {
    it(`${theme}: --link-text is at least 4.5:1 on both panel backgrounds`, () => {
      const b = block(selector);
      const link = token(b, '--link-text');
      expect(contrast(link, token(b, '--bg-primary'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(link, token(b, '--bg-secondary'))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('.settings-link-btn uses --link-text, not --focus-ring', () => {
    const rule = block('.settings-link-btn');
    expect(rule).toContain('color: var(--link-text);');
    expect(rule).not.toContain('--focus-ring');
  });
});
