// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1803 (PI t/1801): the outline reads as a tree, view > section > round. jsdom has no layout, so this reads the stylesheet: each level steps in by the same
// --outline-indent from the view row's text start, and the rounds sit one step deeper than the sections (the 390 sheet uses the same classes).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'src/renderer/components/debate-workspace/TranscriptOutline.css'), 'utf8');
const rule = (selector: string): string => {
  const i = css.indexOf(selector);
  expect(i, selector).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf('}', i));
};

describe('outline indent per level (Design docs/ux/debate-round2-breadcrumb-outline.md section 3)', () => {
  it('defines one 16px step on the outline', () => {
    expect(css).toMatch(/\.transcript-outline \{ --outline-indent: 16px; \}/);
  });
  it('a section label is two steps from the rail edge, a round or fact check three (less the 3px bar slot)', () => {
    expect(rule('.transcript-outline-section .transcript-outline-link {')).toMatch(/padding-left: calc\(2 \* var\(--outline-indent\) - 3px\)/);
    expect(rule('.transcript-outline-round .transcript-outline-link,')).toMatch(/padding-left: calc\(3 \* var\(--outline-indent\) - 3px\)/);
  });
  it('level 2 is sentence case at 500 and level 3 is 400, so Opening statement and Cross examination fit the rail', () => {
    const section = rule('.transcript-outline-section .transcript-outline-link {');
    expect(section).toMatch(/text-transform: none/);
    expect(section).toMatch(/font-weight: 500/);
    expect(rule('.transcript-outline-round .transcript-outline-link,')).toMatch(/font-weight: 400/);
  });
  it('1px --border-color guide lines at 8px for the sections of a view and 24px for rounds and fact checks; the narrow sheet has 44px rows', () => {
    expect(rule('.transcript-outline-viewrow > .transcript-outline-list::before')).toMatch(/left: calc\(var\(--outline-indent\) \/ 2\);[\s\S]*width: 1px;[\s\S]*var\(--border-color\)/);
    expect(rule('.transcript-outline-round::before, .transcript-outline-factcheck::before')).toMatch(/left: calc\(1\.5 \* var\(--outline-indent\)\);[\s\S]*width: 1px;[\s\S]*var\(--border-color\)/);
    expect(rule('.transcript-outline-narrow .transcript-outline-link')).toMatch(/min-height: 44px/);
  });
});
