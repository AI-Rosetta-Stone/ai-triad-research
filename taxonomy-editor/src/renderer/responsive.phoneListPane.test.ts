// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2519 (found while capturing the Aligned tab; Design: one pane at a time at phone width): while a node's detail is open on a phone the taxonomy list is a closed 280px overlay; its toolbar
// used to spill out of that overlay across the top of the app. jsdom has no layout, so this pins the rules: the closed overlay is hidden and clipped, the open one is visible, and the list
// toolbar wraps inside its panel in both the list view and the overlay. The real check is a 390px capture (attached to the PR).
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const css = fs.readFileSync(path.join(__dirname, 'responsive.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
/** The body of the first rule whose selector line is exactly `selector {` (indented). */
function rule(selector: string): string {
  const start = css.indexOf(`  ${selector} {`);
  if (start < 0) throw new Error(`${selector} not found`);
  const open = css.indexOf('{', start);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('the phone list overlay (t/2519)', () => {
  it('closed, it is clipped and hidden, so nothing of its toolbar shows over the app', () => {
    const closed = rule('.two-column.phone-mode.has-selection .list-panel,\n  .two-column.phone-mode.has-selection .pane-collapsed-list');
    expect(closed).toContain('overflow: hidden');
    expect(closed).toContain('visibility: hidden');
    expect(closed).toContain('translateX(-100%)');
  });

  it('open, it is visible', () => {
    const open = rule('.two-column.phone-mode.has-selection.phone-list-open .list-panel,\n  .two-column.phone-mode.has-selection.phone-list-open .pane-collapsed-list');
    expect(open).toContain('visibility: visible');
    expect(open).toContain('translateX(0)');
  });

  it('the closed overlay hides after it has slid out, and the open one shows at once (visibility transition, t/2519)', () => {
    const closed = rule('.two-column.phone-mode.has-selection .list-panel,\n  .two-column.phone-mode.has-selection .pane-collapsed-list');
    const open = rule('.two-column.phone-mode.has-selection.phone-list-open .list-panel,\n  .two-column.phone-mode.has-selection.phone-list-open .pane-collapsed-list');
    expect(closed).toContain('transition: transform 0.25s ease, visibility 0s linear 0.25s');
    expect(open).toContain('transition: transform 0.25s ease, visibility 0s;');
  });

  it('the Sort select stays inside its panel (max-width: 100%, min-width: 0)', () => {
    const sort = rule('.two-column.phone-mode .list-panel .sort-select');
    expect(sort).toContain('max-width: 100%');
    expect(sort).toContain('min-width: 0');
  });

  it('the list toolbar wraps inside its panel instead of running past the edge', () => {
    const actions = rule('.two-column.phone-mode .list-panel .list-panel-header-actions');
    expect(actions).toContain('flex-wrap: wrap');
    expect(actions).toContain('flex-shrink: 1');
    expect(actions).toContain('max-width: 100%');
  });
});
