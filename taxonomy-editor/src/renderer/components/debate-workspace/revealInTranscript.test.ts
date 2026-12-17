// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2523 (Design t/2523#2): what a reveal does: marks the matching passage, outlines the card, says when it found nothing, clears on Esc, a click, a long scroll,
// the next reveal or the card leaving the page, and has no timer.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./turnCollapse', () => ({ setTurnCollapsed: vi.fn() }));
vi.mock('./viewSwitcher', () => ({ whenEntryMounted: (id: string, then: (el: HTMLElement) => void) => { const el = document.getElementById(`debate-entry-${id}`); if (el) then(el); } }));

import { setTurnCollapsed } from './turnCollapse';
import { revealInTranscript, revealScrollTop, LAND_AIR_PX, LAND_MIN_PX, clearReveal, HIGHLIGHT_NAME, NOT_FOUND, NOT_FOUND_IN_VIEW, SCROLL_DISMISS_PX } from './revealInTranscript';

const TEXT = 'Mandatory red-teaming is a trap that creates a false sense of security. Strict liability and market-driven verification outperform centralized check-the-box compliance. The regulatory cycle is far slower than model development.';
const ITEM = 'Strict liability and market verification beat check-the-box compliance';

let set: ReturnType<typeof vi.fn>;
let del: ReturnType<typeof vi.fn>;
let ranges: Range[];
function card(extra = ''): HTMLElement {
  const scroller = document.createElement('div');
  scroller.className = 'debate-scroll-content';
  scroller.innerHTML = `<div id="debate-entry-e1" class="debate-entry-wrapper"><div class="debate-statement"><div class="debate-statement-header"><span class="stmt-label"><span class="stmt-label-sr">Statement </span>S12</span></div><div class="debate-statement-content"><p>${TEXT}</p></div>${extra}</div></div>`;
  document.body.appendChild(scroller);
  return scroller.querySelector('#debate-entry-e1') as HTMLElement;
}
const reveal = (passage?: string) => { revealInTranscript({ entryId: 'e1', passage, debateId: 'd1' }); vi.runAllTimers(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0; });
  set = vi.fn(); del = vi.fn(); ranges = [];
  (globalThis as unknown as { CSS: unknown }).CSS = { highlights: { set, delete: del } };
  (window as unknown as { Highlight: unknown }).Highlight = class { constructor(...r: Range[]) { ranges.push(...r); } };
});
afterEach(() => {
  clearReveal();
  document.body.innerHTML = '';
  delete (globalThis as unknown as { CSS?: unknown }).CSS;
  delete (window as unknown as { Highlight?: unknown }).Highlight;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('revealScrollTop', () => {
  it('lands the target stickyBottom + 16px below the scroller top, and never closer than 96px', () => {
    // A tall phone stack (120px): 120 + 16 wins.
    expect(revealScrollTop({ targetTop: 1000, scrollerTop: 300, scrollTop: 1000, stickyBottom: 120, maxScroll: 9999 })).toBe(1000 + 700 - (120 + LAND_AIR_PX));
    // A short or no stack: the 96px floor wins.
    expect(revealScrollTop({ targetTop: 1000, scrollerTop: 300, scrollTop: 1000, stickyBottom: 40, maxScroll: 9999 })).toBe(1000 + 700 - LAND_MIN_PX);
    expect(revealScrollTop({ targetTop: 1000, scrollerTop: 300, scrollTop: 1000, stickyBottom: 0, maxScroll: 9999 })).toBe(1000 + 700 - LAND_MIN_PX);
  });
  it('clamps to the scroll range', () => {
    expect(revealScrollTop({ targetTop: 100, scrollerTop: 300, scrollTop: 0, stickyBottom: 96, maxScroll: 500 })).toBe(0);
    expect(revealScrollTop({ targetTop: 5000, scrollerTop: 0, scrollTop: 0, stickyBottom: 0, maxScroll: 500 })).toBe(500);
  });
});

describe('revealInTranscript', () => {
  it('opens the card, marks the matching passage, outlines the card, scrolls the passage and moves focus to the header', () => {
    const el = card();
    reveal(ITEM);
    expect(setTurnCollapsed).toHaveBeenCalledWith('d1', 'e1', false);
    expect(set).toHaveBeenCalledWith(HIGHLIGHT_NAME, expect.anything());
    expect(ranges[0].toString()).toBe('Strict liability and market-driven verification outperform centralized check-the-box compliance.');
    expect(el.classList.contains('stmt-landed')).toBe(true);
    expect(document.activeElement).toBe(el.querySelector('.debate-statement-header'));
    expect(document.getElementById('debate-reveal-live')).not.toBeNull();
    vi.runAllTimers();
    expect(document.getElementById('debate-reveal-live')?.textContent).toBe('Showing the passage in statement S12');
    expect(el.querySelector('.debate-reveal-note')).toBeNull();
  });
  it('with no match it outlines the whole card and says so, and announces that', () => {
    const el = card();
    reveal('Open weights accelerate vulnerability disclosure across developers');
    expect(set).not.toHaveBeenCalled();
    expect(el.classList.contains('stmt-landed')).toBe(true);
    expect(el.querySelector('.debate-reveal-note')?.textContent).toBe(NOT_FOUND);
    expect(document.getElementById('debate-reveal-live')?.textContent).toBe('Showing statement S12. The exact passage was not found.');
  });
  it('a summary view says "in this view"', () => {
    const el = card('<div class="debate-read-more"><button aria-expanded="false">Read full statement</button></div>');
    reveal('Open weights accelerate vulnerability disclosure across developers');
    expect(el.querySelector('.debate-reveal-note')?.textContent).toBe(NOT_FOUND_IN_VIEW);
  });
  it('without a passage it shows the card, no note', () => {
    const el = card();
    reveal(undefined);
    expect(el.classList.contains('stmt-landed')).toBe(true);
    expect(el.querySelector('.debate-reveal-note')).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });
  it('without the Custom Highlight API the card outline shows and nothing breaks', () => {
    delete (globalThis as unknown as { CSS?: unknown }).CSS;
    const el = card();
    expect(() => reveal(ITEM)).not.toThrow();
    expect(el.classList.contains('stmt-landed')).toBe(true);
  });
  it('has no timer: the mark is still there long after', () => {
    const el = card();
    reveal(ITEM);
    vi.advanceTimersByTime(10 * 60_000);
    expect(el.classList.contains('stmt-landed')).toBe(true);
    expect(del).not.toHaveBeenCalled();
  });
  it('Escape clears the mark, the outline and the note', () => {
    const el = card();
    reveal('Open weights accelerate vulnerability disclosure across developers');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(el.classList.contains('stmt-landed')).toBe(false);
    expect(el.querySelector('.debate-reveal-note')).toBeNull();
    expect(del).toHaveBeenCalledWith(HIGHLIGHT_NAME);
  });
  it('a click clears it, but not the click that started the reveal', () => {
    const el = card();
    revealInTranscript({ entryId: 'e1', passage: ITEM });
    document.dispatchEvent(new Event('pointerdown', { bubbles: true })); // same tick: the starting click
    expect(el.classList.contains('stmt-landed')).toBe(true);
    vi.runAllTimers();
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(el.classList.contains('stmt-landed')).toBe(false);
  });
  it('the landing scroll and any scroll the app makes do not clear it; only the reader own scroll of more than 400px does', () => {
    const el = card();
    const scroller = el.closest('.debate-scroll-content') as HTMLElement;
    reveal(ITEM);
    scroller.scrollTop = 900; scroller.dispatchEvent(new Event('scroll')); // the landing scroll, and a later layout scroll
    scroller.scrollTop = 2400; scroller.dispatchEvent(new Event('scroll'));
    expect(el.classList.contains('stmt-landed')).toBe(true);
    scroller.dispatchEvent(new Event('wheel')); // the reader starts to scroll, from 2400
    scroller.scrollTop = 2400 + SCROLL_DISMISS_PX - 10; scroller.dispatchEvent(new Event('scroll'));
    expect(el.classList.contains('stmt-landed')).toBe(true);
    scroller.scrollTop = 2400 + SCROLL_DISMISS_PX + 10; scroller.dispatchEvent(new Event('scroll'));
    expect(el.classList.contains('stmt-landed')).toBe(false);
  });
  it('the next reveal replaces the last', () => {
    const el = card();
    reveal(ITEM);
    reveal(ITEM);
    expect(del).toHaveBeenCalled();
    expect(el.classList.contains('stmt-landed')).toBe(true);
    expect(set).toHaveBeenCalledTimes(2);
  });
  it('clears when the card leaves the page', async () => {
    const el = card();
    reveal(ITEM);
    el.closest('.debate-scroll-content')?.remove();
    await Promise.resolve(); await Promise.resolve();
    expect(del).toHaveBeenCalledWith(HIGHLIGHT_NAME);
  });
});
