// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2113 (Design): above the clarification footer the Topic Quality card clipped its Show Details button at a phone width. The
// header was a nowrap flex row: with the nav rail the card is 278 px at a 390 px viewport, and title + two scores + delta +
// button need more, so the button was pushed past the card edge and cut off by the pane ('Sho / Deta'). The header now wraps.
// jsdom has no layout, so the rules are pinned as source text here; the real widths (320/360/390/412 with the rail, light and
// dark, and 1280 unchanged) were measured in the dev web build (t/2113 comments).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, 'TopicCritiqueCard.css'), 'utf-8');

/** The declarations of the first rule for `selector` outside any @media block. */
function rule(selector: string): string {
  const outside = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const m = outside.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}

describe('Topic Quality card header at a narrow width (t/2113)', () => {
  it('the header wraps instead of clipping, with a row gap for the second row', () => {
    const header = rule('.critique-card-header');
    expect(header).toMatch(/display:\s*flex/);
    expect(header).toMatch(/flex-wrap:\s*wrap/);
    expect(header).toMatch(/gap:\s*8px 10px/);
  });

  it('the title and the toggle never wrap their own text (they move to the next row whole)', () => {
    expect(rule('.critique-card-title')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.critique-card-toggle-btn')).toMatch(/white-space:\s*nowrap/);
  });

  it('the toggle still sits at the right edge of its row', () => {
    expect(rule('.critique-card-toggle-btn')).toMatch(/margin-left:\s*auto/);
  });

  it('the toggle is a 44 px touch target at a phone width (the 639 px breakpoint) and only there', () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*639px\)\s*\{\s*\.critique-card-toggle-btn\s*\{[^}]*min-height:\s*44px/);
    expect(rule('.critique-card-toggle-btn')).not.toMatch(/min-height/);
  });

  it('no overflow:hidden on the card or its header (a clip would hide the button again)', () => {
    expect(rule('.topic-critique-card')).not.toMatch(/overflow:\s*hidden/);
    expect(rule('.critique-card-header')).not.toMatch(/overflow:\s*hidden/);
  });
});
