// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1552: the card's "Open in Taxonomy" link is 14 px text on --bg-primary. --focus-ring measures 3.51:1 there in bkc (AA fail);
// --link-color measures 5.17-7.06 in all four themes. No behaviour test notices a revert, so this pins the source.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

describe('WhyNodePopover.css link colour', () => {
  const css = readFileSync(join(__dirname, 'WhyNodePopover.css'), 'utf-8');
  const rule = css.match(/\.why-node-card-link\s*\{([^}]*)\}/)?.[1] ?? '';

  it('has a .why-node-card-link rule', () => {
    expect(rule).not.toBe('');
  });
  it('is not satisfied by a background-color of --link-color', () => {
    const anchored = /(^|[\s;])color:\s*var\(--link-color\)/;
    expect(anchored.test('background-color: var(--link-color);')).toBe(false);
    expect(anchored.test('  color: var(--link-color);')).toBe(true);
  });
  it('colours the link with --link-color, not --focus-ring', () => {
    // Anchored to the `color` property: `background-color: var(--link-color)` must not satisfy it (Quality, #6244 review).
    expect(rule).toMatch(/(^|[\s;])color:\s*var\(--link-color\)/);
    expect(rule).not.toMatch(/(^|[\s;])color:\s*var\(--focus-ring\)/);
  });
});
