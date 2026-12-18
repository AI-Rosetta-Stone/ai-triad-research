// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2518 (PI; Design t/2455): the library list highlights the WHOLE row as one rounded band. jsdom has no layout, so this pins the rules the band rests on; the real check
// (hover and focus in light, dark, harvard and bkc) is a browser capture attached to the PR.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const css = fs.readFileSync(path.join(__dirname, 'LibraryListPage.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
/** The body of the top-level rule that starts a line with exactly `selector {`. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`${selector} not found`);
  const open = css.indexOf('{', start);
  return css.slice(open + 1, css.indexOf('}', open));
}

describe('the library list row band (t/2518)', () => {
  it('a body row is a real box spanning every column: a subgrid, not display: contents', () => {
    const r = rule('.lib-body-row');
    expect(r).toContain('display: grid');
    expect(r).toContain('grid-column: 1 / -1');
    expect(r).toContain('grid-template-columns: subgrid');
    expect(r).toContain('border-radius: 6px');
    expect(r).not.toContain('display: contents');
  });

  it('the divider is the row\'s own top border; a cell has no border and no background', () => {
    expect(rule('.lib-body-row')).toContain('border-top: 1px solid var(--lib-border-row)');
    expect(rule('.lib-cell')).not.toMatch(/border-top|background/);
  });

  it('hover and keyboard focus paint the row, never the cells; the focus ring stays on the row', () => {
    expect(rule('.lib-body-row:hover,\n.lib-body-row:focus-visible')).toContain('background: var(--lib-row-hover)');
    expect(css).not.toMatch(/\.lib-body-row:(hover|focus-visible) \.lib-cell/);
    expect(css).toMatch(/^\.lib-body-row:focus-visible \{\s*outline: 2px solid var\(--focus-ring\);\s*outline-offset: -2px;/m);
  });

  it('the header is a subgrid row too: one continuous divider on the row, the same 8px inset as the body rows (Design p/25#1254)', () => {
    const r = rule('.lib-row.lib-header-row');
    expect(r).toContain('grid-template-columns: subgrid');
    expect(r).toContain('border-bottom: 1px solid var(--lib-border-header)');
    expect(rule('.lib-header-cell')).not.toContain('border-bottom');
    expect(css).toMatch(/\.lib-row.lib-header-row \.lib-header-cell:first-child \{ padding-left: 8px; \}/);
    expect(css).toMatch(/\.lib-row.lib-header-row \.lib-header-cell:last-child \{ padding-right: 8px; \}/);
  });

  it('the title on a hovered or focused row uses --accent-text, which clears the contrast check on the row band (CI contrast-check)', () => {
    const start = css.indexOf('.lib-body-row:hover .lib-title-text,');
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    expect(body).toContain('color: var(--accent-text)');
    expect(body).not.toContain('--lib-accent');
  });

  it('the header row keeps its grid and divider: its rule is two classes, so the later `.lib-row { display: contents }` cannot win (TL, #7837)', () => {
    const r = rule('.lib-row.lib-header-row');
    expect(r).toContain('display: grid');
    expect(r).toContain('border-bottom: 1px solid var(--lib-border-header)');
    // A lone `.lib-header-row {` rule has the same specificity as `.lib-row` and comes before it, so it would lose.
    expect(css).not.toContain('\n.lib-header-row {');
  });

  it('the first and last cell are inset 8px from the band\'s edge', () => {
    expect(css).toMatch(/\.lib-body-row \.lib-cell:first-child \{ padding-left: 8px; \}/);
    expect(css).toMatch(/\.lib-body-row \.lib-cell:last-child \{ padding-right: 8px; \}/);
  });
});
