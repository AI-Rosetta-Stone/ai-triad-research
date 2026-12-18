// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2492 (Design p/485#37): the opt-in one-line title clamp is one line on the wide list and two on a phone (<=767px), where the row has two lines for its title.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const css = fs.readFileSync(path.join(__dirname, 'LibraryListPage.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const RULE = '.lib-title-text.lib-title-text-one-line {';
const clampOf = (from: number): string | undefined => /-webkit-line-clamp:\s*(\d+)/.exec(css.slice(from, css.indexOf('}', from)))?.[1];

describe('title one-line clamp (t/2492)', () => {
  const wide = css.indexOf(RULE);
  const phoneBlock = css.indexOf('@media (max-width: 767px) {');
  const phone = css.indexOf(RULE, wide + 1);

  it('is one line in the base (wide) rule', () => {
    expect(wide).toBeGreaterThan(-1);
    expect(clampOf(wide)).toBe('1');
  });

  it('is two lines inside the phone block, after the base rule', () => {
    expect(phone).toBeGreaterThan(phoneBlock);
    expect(phoneBlock).toBeGreaterThan(wide);
    expect(clampOf(phone)).toBe('2');
  });
});
