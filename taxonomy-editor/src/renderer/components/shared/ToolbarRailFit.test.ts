// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/971 (Design p/25#363): once Inter actually renders, the rail label 'Taxonomy' (61px at 11px) overflowed its 56px
// button and silently clipped. jsdom has no layout, so this pins the two numbers the fit rests on: one label size
// (10px, Design's floor) and a 60px button inside the 64px rail. The real scrollWidth <= clientWidth measurement
// (harvard, 1280 and 390, every label) is taken in a browser and attached to the PR.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const toolbarCss = fs.readFileSync(path.join(__dirname, 'Toolbar.css'), 'utf8');
const stylesCss = fs.readFileSync(path.join(__dirname, '../../styles.css'), 'utf8');

/** The body of the top-level rule that starts a line with exactly `selector {`. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`${selector} not found`);
  const open = css.indexOf('{', start);
  return css.slice(open + 1, css.indexOf('}', open));
}

function px(decl: string, prop: string): number {
  const at = decl.indexOf(`${prop}:`);
  return at < 0 ? NaN : parseFloat(decl.slice(at + prop.length + 1));
}

describe('rail label fit (t/971)', () => {
  it('every label is one size, 10px (0.625rem), the floor', () => {
    expect(rule(toolbarCss, '.toolbar-nav-label')).toContain('font-size: 0.625rem');
    // one font-size only: no per-mode override of a label rule that would make labels differ
    const sizes = toolbarCss.split('.toolbar-nav-label {').slice(1).filter(b => b.slice(0, b.indexOf('}')).includes('font-size'));
    expect(sizes.length).toBe(1);
  });

  it('the nav button is at least 60px wide and fits inside the 64px rail', () => {
    const btn = px(rule(toolbarCss, '.toolbar-nav'), 'width');
    const rail = px(rule(stylesCss, '.toolbar'), 'width');
    expect(btn).toBeGreaterThanOrEqual(60);
    expect(rail).toBe(64);
    expect(btn).toBeLessThanOrEqual(rail);
  });
});
