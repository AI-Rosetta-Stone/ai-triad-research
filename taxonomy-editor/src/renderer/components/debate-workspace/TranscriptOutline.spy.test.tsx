// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1700 (spec docs/ux/debate-outline-scroll-spy.md): the outline marks the section on screen as the reader scrolls. Layout is stubbed: each
// anchor's top is set per test and a scroll event on the transcript scroller re-measures.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';
import { JUMP_SETTLE_MS } from './outlineSpy';

vi.mock('./glossary/TermsRowsContext', () => ({ useTermsRows: () => ({ rows: [{}, {}], looking: false }) }));

const rect = (top: number, height = 100) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

// Opening (o1), Cross-examination + Round 1 (d1), Round 2 (d3), Fact Check + Fact Check 1 (f1, between the rounds on the page), Terms.
const entries: OutlineTranscriptEntry[] = [
  { id: 'o1', type: 'opening', speaker: 'acc' },
  { id: 'd1', type: 'statement', speaker: 'acc' }, { id: 'd2', type: 'statement', speaker: 'saf' },
  { id: 'f1', type: 'fact-check' },
  { id: 'd3', type: 'statement', speaker: 'acc' },
];

let tops: Record<string, number>;
let scroller: HTMLElement;
let scrollTop = 0;

function mount() {
  const view = render(
    <div className="layout">
      <TranscriptOutline transcript={entries} synthesisFirst={false} />
      <div className="debate-scroll-content" style={{ overflowY: 'auto' }}>
        {entries.map(e => <div key={e.id} id={`debate-entry-${e.id}`} />)}
        <section id="debate-terms-section" />
      </div>
    </div>,
  );
  scroller = view.container.querySelector('.debate-scroll-content') as HTMLElement;
  Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 4000, configurable: true });
  Object.defineProperty(scroller, 'scrollTop', { get: () => scrollTop, set: v => { scrollTop = v; }, configurable: true });
  scroller.getBoundingClientRect = () => rect(0, 800);
  scroller.scrollTo = vi.fn() as never;
  for (const id of [...entries.map(e => `debate-entry-${e.id}`), 'debate-terms-section']) {
    const el = document.getElementById(id) as HTMLElement;
    el.getBoundingClientRect = () => rect(tops[id] ?? 99999);
  }
  // The mount-time measure ran before the layout was stubbed (jsdom has none); measure once more on the stubbed layout, as a browser would.
  act(() => { scroller.dispatchEvent(new Event('scroll')); });
  return view;
}

/** Move every anchor and fire a scroll on the transcript scroller (reading line = 200 px). */
function scrollTo(next: Record<string, number>, top = 1000) {
  tops = next;
  scrollTop = top;
  act(() => { scroller.dispatchEvent(new Event('scroll')); });
}

const current = () => screen.getAllByRole('button').filter(b => b.getAttribute('aria-current') === 'location').map(b => b.textContent);
const groups = () => [...document.querySelectorAll('.transcript-outline-link--group')].map(b => b.textContent);

const at = (o: number, d1: number, f1: number, d3: number, terms: number) =>
  ({ 'debate-entry-o1': o, 'debate-entry-d1': d1, 'debate-entry-f1': f1, 'debate-entry-d3': d3, 'debate-terms-section': terms });

beforeEach(() => {
  scrollTop = 0;
  tops = at(0, 900, 1500, 2100, 3600);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the outline follows the reader (t/1700)', () => {
  it('at the top, the first item is current, with aria-current="location" and no group mark', () => {
    mount();
    expect(current()).toEqual(['Opening statement']);
    expect(groups()).toEqual([]);
  });

  it('in the middle of a Cross-examination the Round is current and its group heading is marked, quieter', () => {
    mount();
    scrollTo(at(-1600, -700, 300, 900, 2400));
    expect(current()).toEqual(['Round 1']);
    expect(groups()).toEqual(['Cross examination']);
    scrollTo(at(-2800, -1900, -900, 150, 1600));
    expect(current()).toEqual(['Round 2']);
  });

  it('a fact check is current where it sits on the page, with Fact Check as its group', () => {
    mount();
    scrollTo(at(-1800, -900, -40, 600, 2000));
    expect(current()).toEqual(['Fact check 1']);
    expect(groups()).toEqual(['Fact check']);
  });

  it('at the very bottom the last item is current even though its heading never reached the reading line', () => {
    mount();
    scrollTo(at(-3000, -2100, -1500, -900, 500), 3200); // 3200 + 800 = scrollHeight
    expect(current()).toEqual(['Round 2']);
  });

  it('a click makes the item current at once and the spy waits for the jump to settle, without flickering through sections', () => {
    vi.useFakeTimers();
    mount();
    fireEvent.click(screen.getByRole('button', { name: /^Round 2/ }));
    expect(current()).toEqual(['Round 2']);
    scrollTo(at(-1600, -700, 300, 900, 2400)); // mid-jump, passing Round 1
    expect(current()).toEqual(['Round 2']);
    act(() => { vi.advanceTimersByTime(JUMP_SETTLE_MS - 10); });
    scrollTo(at(-2800, -1900, -900, 150, 1600)); // still scrolling, now passing Round 2: the wait restarts
    act(() => { vi.advanceTimersByTime(JUMP_SETTLE_MS - 10); }); // past the click's own 150 ms: a wait that did not restart would show Round 2 here
    expect(current()).toEqual(['Round 2']);
    tops = at(-3000, -2100, -1500, -900, 500); scrollTop = 3200; // the jump arrives (its last scroll event was the one above)
    act(() => { vi.advanceTimersByTime(20); }); // settled: measures, and lands on Round 2
    expect(current()).toEqual(['Round 2']);
    scrollTo(at(-1600, -700, 300, 900, 2400));
    act(() => { vi.advanceTimersByTime(20); }); // one frame (fake timers also fake requestAnimationFrame)
    expect(current()).toEqual(['Round 1']); // following again
  });

  it('ignores scroll events that are not the transcript scroller (the outline list, the page)', () => {
    mount();
    tops = at(-1600, -700, 300, 900, 2400);
    act(() => { document.querySelector('.transcript-outline')!.dispatchEvent(new Event('scroll')); });
    act(() => { document.dispatchEvent(new Event('scroll')); });
    expect(current()).toEqual(['Opening statement']);
  });

  it('never moves keyboard focus', () => {
    mount();
    const before = document.activeElement;
    scrollTo(at(-1600, -700, 300, 900, 2400));
    expect(document.activeElement).toBe(before);
  });
});

describe('a debate that fits without scrolling', () => {
  it('keeps its first item current, never the last', () => {
    mount();
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, configurable: true });
    scrollTo(at(0, 150, 300, 450, 600), 0);
    expect(current()).toEqual(['Opening statement']);
  });
});

describe('at 390 (t/1700 §4)', () => {
  it("the Outline button names the current section after the word, and only one item is ever current", () => {
    const mq = vi.fn().mockImplementation((q: string) => ({ matches: q.includes('767'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal('matchMedia', mq);
    mount();
    scrollTo(at(-2800, -1900, -900, 150, 1600));
    const toggle = screen.getByRole('button', { name: /^Outline: Brief/ });
    expect(toggle.textContent).toBe('Brief · Round 2');
    fireEvent.click(toggle);
    expect(current()).toEqual(['Round 2']);
  });
});

// Quality survivors on #6441 (p/57#616).

/** Make the outline's own box scrollable (200 px tall, 600 px of items) and place the last item's button 400 px down it. */
function scrollableOutline() {
  const nav = document.querySelector('.transcript-outline') as HTMLElement;
  let navTop = 0;
  Object.defineProperty(nav, 'clientHeight', { value: 200, configurable: true });
  Object.defineProperty(nav, 'scrollHeight', { value: 600, configurable: true });
  Object.defineProperty(nav, 'scrollTop', { get: () => navTop, set: v => { navTop = v; }, configurable: true });
  nav.getBoundingClientRect = () => rect(0, 200);
  nav.scrollTo = vi.fn() as never;
  const terms = screen.getByRole('button', { name: /^Round 2/ });
  terms.getBoundingClientRect = () => rect(400, 24);
  return nav;
}
const BOTTOM = at(-3000, -2100, -1500, -900, 500);

describe('(A) the outline list follows the reader (spec §3)', () => {
  it('scrolls only its own box to bring the current item into view (nearest), never the transcript or the page, and never moves focus', () => {
    mount();
    const nav = scrollableOutline();
    const focused = document.activeElement;
    scrollTo(BOTTOM, 3200);
    expect(current()).toEqual(['Round 2']);
    expect(nav.scrollTo).toHaveBeenCalledTimes(1);
    expect(vi.mocked(nav.scrollTo).mock.calls[0][0]).toEqual({ top: 224, behavior: 'smooth' }); // 400 + 24 - 200: just into view
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focused);
  });
  it('is instant under reduced motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    mount();
    const nav = scrollableOutline();
    scrollTo(BOTTOM, 3200);
    expect(vi.mocked(nav.scrollTo).mock.calls[0][0]).toEqual({ top: 224, behavior: 'auto' });
  });
  it('does nothing when the current item is already visible in the outline', () => {
    mount();
    const nav = scrollableOutline();
    scrollTo(at(-1600, -700, 300, 900, 2400)); // Round 1: its button is at the jsdom default top 0, inside the box
    expect(current()).toEqual(['Round 1']);
    expect(nav.scrollTo).not.toHaveBeenCalled();
  });
});

describe('(B) unmount cleans up', () => {
  it('removes the capture scroll listener', () => {
    const view = mount();
    const remove = vi.spyOn(document, 'removeEventListener');
    view.unmount();
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function), { capture: true });
    remove.mockRestore();
  });
  it('cancels a pending frame and the settle timer, leaving no timer behind', () => {
    vi.useFakeTimers(); // also fakes requestAnimationFrame, so frames stay pending until the clock moves
    const view = mount(); // its scroll leaves one frame pending
    fireEvent.click(screen.getByRole('button', { name: /^Round 2/ })); // starts the settle timer
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(cancel).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('(C) timing', () => {
  it('the click pause lasts exactly 150 ms without scrolling, then measures', () => {
    vi.useFakeTimers();
    mount();
    act(() => { vi.advanceTimersByTime(20); }); // flush the mount frame
    fireEvent.click(screen.getByRole('button', { name: /^Round 2/ }));
    tops = at(-1600, -700, 300, 900, 2400); // the page moved under it (no scroll event)
    act(() => { vi.advanceTimersByTime(JUMP_SETTLE_MS - 1); });
    expect(current()).toEqual(['Round 2']);
    act(() => { vi.advanceTimersByTime(1); });
    expect(current()).toEqual(['Round 1']);
  });
  it('measures at most once per frame, however many scroll events arrive', () => {
    vi.useFakeTimers();
    mount();
    act(() => { vi.advanceTimersByTime(20); });
    const measures = vi.fn(() => rect(0, 800));
    scroller.getBoundingClientRect = measures;
    tops = at(-1600, -700, 300, 900, 2400);
    act(() => { for (let i = 0; i < 3; i++) scroller.dispatchEvent(new Event('scroll')); });
    expect(measures).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(20); });
    expect(measures).toHaveBeenCalledTimes(1);
    expect(current()).toEqual(['Round 1']);
  });
  it('a window resize re-measures, but not while a click jump is settling', () => {
    vi.useFakeTimers();
    mount();
    act(() => { vi.advanceTimersByTime(20); });
    tops = at(-2800, -1900, -900, 150, 1600);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(current()).toEqual(['Round 2']);
    fireEvent.click(screen.getByRole('button', { name: /^Round 2/ }));
    tops = at(-1600, -700, 300, 900, 2400);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(current()).toEqual(['Round 2']);
  });
});

describe('the transcript pane is replaced with the same items (Quality p/57#622)', () => {
  it('re-finds the new scroller and keeps following', () => {
    mount();
    const old = scroller;
    // Swap the pane for a fresh node with the same anchors (a remount); the outline's items do not change.
    const fresh = old.cloneNode(true) as HTMLElement;
    old.replaceWith(fresh);
    scroller = fresh;
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 4000, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { get: () => scrollTop, set: v => { scrollTop = v; }, configurable: true });
    scroller.getBoundingClientRect = () => rect(0, 800);
    for (const id of [...entries.map(e => `debate-entry-${e.id}`), 'debate-terms-section']) {
      (document.getElementById(id) as HTMLElement).getBoundingClientRect = () => rect(tops[id] ?? 99999);
    }
    scrollTo(at(-2800, -1900, -900, 150, 1600));
    expect(current()).toEqual(['Round 2']);
  });
});

describe('following in the outline: guards', () => {
  it('does not scroll an outline that has nothing to scroll', () => {
    mount();
    const nav = document.querySelector('.transcript-outline') as HTMLElement;
    Object.defineProperty(nav, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(nav, 'scrollHeight', { value: 600, configurable: true });
    nav.scrollTo = vi.fn() as never;
    scrollTo(BOTTOM, 3200);
    expect(current()).toEqual(['Round 2']);
    expect(nav.scrollTo).not.toHaveBeenCalled();
  });
  it('does not scroll while the list is hidden (the closed Outline button at 390)', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('767'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    mount();
    const nav = document.querySelector('.transcript-outline') as HTMLElement;
    Object.defineProperty(nav, 'clientHeight', { value: 40, configurable: true });
    Object.defineProperty(nav, 'scrollHeight', { value: 600, configurable: true });
    nav.scrollTo = vi.fn() as never;
    scrollTo(BOTTOM, 3200);
    expect(screen.getByRole('button', { name: /^Outline: Brief/ }).textContent).toBe('Brief · Round 2');
    expect(nav.scrollTo).not.toHaveBeenCalled();
  });
});
