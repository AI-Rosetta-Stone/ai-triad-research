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
    expect(current()).toEqual(['Opening Statements']);
    expect(groups()).toEqual([]);
  });

  it('in the middle of a Cross-examination the Round is current and its group heading is marked, quieter', () => {
    mount();
    scrollTo(at(-1600, -700, 300, 900, 2400));
    expect(current()).toEqual(['Round 1']);
    expect(groups()).toEqual(['Cross-Examination']);
    scrollTo(at(-2800, -1900, -900, 150, 1600));
    expect(current()).toEqual(['Round 2']);
  });

  it('a fact check is current where it sits on the page, with Fact Check as its group', () => {
    mount();
    scrollTo(at(-1800, -900, -40, 600, 2000));
    expect(current()).toEqual(['Fact Check 1']);
    expect(groups()).toEqual(['Fact Check']);
  });

  it('at the very bottom Terms is current even though its heading never reached the reading line', () => {
    mount();
    scrollTo(at(-3000, -2100, -1500, -900, 500), 3200); // 3200 + 800 = scrollHeight
    expect(current()).toEqual(['Terms (2)']);
  });

  it('a click makes the item current at once and the spy waits for the jump to settle, without flickering through sections', () => {
    vi.useFakeTimers();
    mount();
    fireEvent.click(screen.getByRole('button', { name: /^Terms/ }));
    expect(current()).toEqual(['Terms (2)']);
    scrollTo(at(-1600, -700, 300, 900, 2400)); // mid-jump, passing Round 1
    expect(current()).toEqual(['Terms (2)']);
    act(() => { vi.advanceTimersByTime(JUMP_SETTLE_MS - 10); });
    scrollTo(at(-2800, -1900, -900, 150, 1600)); // still scrolling, now passing Round 2: the wait restarts
    act(() => { vi.advanceTimersByTime(JUMP_SETTLE_MS - 10); }); // past the click's own 150 ms: a wait that did not restart would show Round 2 here
    expect(current()).toEqual(['Terms (2)']);
    tops = at(-3000, -2100, -1500, -900, 500); scrollTop = 3200; // the jump arrives (its last scroll event was the one above)
    act(() => { vi.advanceTimersByTime(20); }); // settled: measures, and lands on Terms
    expect(current()).toEqual(['Terms (2)']);
    scrollTo(at(-1600, -700, 300, 900, 2400));
    act(() => { vi.advanceTimersByTime(20); }); // one frame (fake timers also fake requestAnimationFrame)
    expect(current()).toEqual(['Round 1']); // following again
  });

  it('ignores scroll events that are not the transcript scroller (the outline list, the page)', () => {
    mount();
    tops = at(-1600, -700, 300, 900, 2400);
    act(() => { document.querySelector('.transcript-outline')!.dispatchEvent(new Event('scroll')); });
    act(() => { document.dispatchEvent(new Event('scroll')); });
    expect(current()).toEqual(['Opening Statements']);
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
    expect(current()).toEqual(['Opening Statements']);
  });
});

describe('at 390 (t/1700 §4)', () => {
  it("the Outline button names the current section after the word, and only one item is ever current", () => {
    const mq = vi.fn().mockImplementation((q: string) => ({ matches: q.includes('767'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal('matchMedia', mq);
    mount();
    scrollTo(at(-2800, -1900, -900, 150, 1600));
    const toggle = screen.getByRole('button', { name: /^Outline/ });
    expect(toggle.textContent).toBe('Outline · Round 2');
    fireEvent.click(toggle);
    expect(current()).toEqual(['Round 2']);
  });
});
