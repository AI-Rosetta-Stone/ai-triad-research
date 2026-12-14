// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design p/14#612): the Why / How summary line reads as the line under the claim: the same left edge at every width. jsdom has no layout, so the
// two rules that give the line the claim's indent (desktop) and its full-width, no-indent row (phone) are pinned in the source.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const css = readFileSync(join(__dirname, 'StatementBrief.css'), 'utf-8');
const ruleOf = (selectorPart: string): string => {
  const at = css.indexOf(selectorPart);
  return at < 0 ? '' : css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
};

describe('the summary line shares the claim\'s left edge (t/2157)', () => {
  it('desktop: the row after a glyph-indented claim gets the same indent formula', () => {
    expect(css).toContain('.debate-statement-collapsed-claim.has-glyph + .debate-collapsed-mode-row');
    expect(ruleOf('.debate-statement-collapsed-claim.has-glyph + .debate-collapsed-mode-row {')).toContain('padding-left: calc(2.5em');
  });
  it('phone: the row is full width with no indent, like the claim (t/902)', () => {
    const phone = css.slice(css.indexOf('t/902 (Design p/14#219)'));
    const rule = phone.slice(phone.indexOf('.debate-collapsed-mode-row'), phone.indexOf('}', phone.indexOf('.debate-collapsed-mode-row')));
    expect(rule).toContain('flex: 1 1 100%');
    expect(rule).toContain('padding-left: 0');
  });
});
