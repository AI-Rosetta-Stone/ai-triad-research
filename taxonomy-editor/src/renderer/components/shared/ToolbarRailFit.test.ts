// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/971 (Design p/25#363): once Inter actually renders, the rail label 'Taxonomy' (61px at 11px) overflowed its 56px
// button and silently clipped; one label size (10px, Design's floor). t/2452 (PI, Design p/25#1213) then replaced the fixed
// 60px button in a 64px rail: the rail and the buttons are sized in rem and grow with the longest label, so no label can
// run under the active bar at any root size. jsdom has no layout, so this pins the rules the fit rests on; the real
// measurement (every label inside its button at root 16/18/20px) is taken in a browser and attached to the PR.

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

describe('rail label fit (t/971, t/2452)', () => {
  it('every label is one size, 10px (0.625rem), the floor', () => {
    expect(rule(toolbarCss, '.toolbar-nav-label')).toContain('font-size: 0.625rem');
    // one font-size only: no per-mode override of a label rule that would make labels differ
    const sizes = toolbarCss.split('.toolbar-nav-label {').slice(1).filter(b => b.slice(0, b.indexOf('}')).includes('font-size'));
    expect(sizes.length).toBe(1);
  });

  it('the rail and its nav buttons are sized in rem and grow with the labels, never a fixed px width', () => {
    const rail = rule(stylesCss, '.toolbar');
    expect(rail).toContain('width: min-content');
    expect(rail).toContain('min-width: 4rem');
    const btn = rule(toolbarCss, '.toolbar-nav');
    expect(btn).toContain('width: auto');
    expect(btn).toContain('min-width: 3.75rem');
    expect(btn).toContain('padding: 0 0.5rem'); // wider than the 2px active bar: the label starts clear of it by construction
  });

  it('the short-window rules keep heights only: no reduced width, and no label hidden or shrunk', () => {
    const shortWindow = toolbarCss.slice(toolbarCss.indexOf('@media (max-height: 700px)'));
    expect(shortWindow).not.toMatch(/\.electron \.toolbar-nav \{[^}]*\bwidth:/); // the button rules there set min-height only (the svg size rules are separate selectors)
    expect(shortWindow).not.toMatch(/\.toolbar-nav-label\s*\{[^}]*display:\s*none/);
  });

  it('the icon-only foot buttons stay centred in the rail (the rail stretches its children, so they centre themselves)', () => {
    expect(toolbarCss).toMatch(/\.toolbar-bottom > :not\(\.toolbar-icon-labelled\) \{\s*align-self: center/);
  });

  it("the labelled foot buttons (Advanced / Help) fill the rail too: the 36px of .toolbar-icon clipped 'Advanced'", () => {
    expect(toolbarCss).toMatch(/\.toolbar \.toolbar-icon\.toolbar-icon-labelled\s*\{[^}]*width:\s*auto[^}]*min-width:\s*3\.75rem/);
  });
});
