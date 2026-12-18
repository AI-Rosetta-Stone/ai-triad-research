// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2616 (Design t/2616#2): under 640px the camp tabs of Strongest arguments and Why share the row, each whole and at least 44px tall; under 360px the strip scrolls with an edge cue.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = (f: string) => readFileSync(resolve(__dirname, f), 'utf8');
const block = (s: string, q: string) => { const i = s.indexOf(q); return s.slice(i, s.indexOf('\n}', i)); };

describe('camp tab strips at narrow widths', () => {
  const syn = css('SynthesisPanel.css');
  it('under 640px the tabs are equal width, wrap their label and are 44px tall, without scrolling or clipping', () => {
    const b = block(syn, '@media (max-width: 639px) {\n  .syn-arg-tabs {');
    expect(/\.syn-arg-tabs \{[^}]*flex-wrap: nowrap/.test(b)).toBe(true);
    expect(/\.syn-arg-tab \{[^}]*flex: 1 1 0[^}]*min-width: 0[^}]*white-space: normal[^}]*min-height: 44px/.test(b)).toBe(true);
    expect(/overflow-x/.test(b)).toBe(false);
  });
  it('under 360px the strip scrolls and shows an edge shadow; tabs keep one line', () => {
    const b = block(syn, '@media (max-width: 359px) {');
    expect(/overflow-x: auto/.test(b)).toBe(true);
    expect(/radial-gradient/.test(b)).toBe(true);
    expect(/\.syn-arg-tab \{[^}]*white-space: nowrap/.test(b)).toBe(true);
  });
  it('the Why strip follows the same rules', () => {
    const why = css('WhyTab.css');
    expect(/@media \(max-width: 639px\) \{\s*\.debate-mode-group\.why-camp-tabs \{ overflow-x: visible; \}\s*\.why-camp-tab \{ white-space: normal; flex: 1 1 0; \}/.test(why)).toBe(true);
    expect(/@media \(max-width: 359px\) \{\s*\.debate-mode-group\.why-camp-tabs \{ overflow-x: auto; \}/.test(why)).toBe(true);
  });
});
