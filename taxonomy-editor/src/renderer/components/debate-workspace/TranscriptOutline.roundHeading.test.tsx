// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2336 (Design docs/ux/debate-round-headings.md §4): for a round that has a body heading the outline jumps to the heading, not to the card below it
// (which would hide the heading under the top edge); a round without one keeps the first entry as the target.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';

vi.mock('./glossary/TermsRowsContext', () => ({ useTermsRows: () => ({ rows: [{}, {}], looking: false }) }));
afterEach(cleanup);

const rect = (top: number, height = 100) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const entries: OutlineTranscriptEntry[] = [
  { id: 'd1', type: 'statement', speaker: 'acc' }, { id: 'd2', type: 'statement', speaker: 'saf' }, { id: 'd3', type: 'statement', speaker: 'acc' },
];

/** Click "Round 2" (first entry d3, card at 1040) and answer where the transcript scroller was told to go. */
function scrollTopAfterClick(headingTop: number | null): number {
  cleanup();
  const scrollerTo = vi.fn();
  const view = render(
    <div className="debate-scroll-content" style={{ overflowY: 'auto' }}>
      {entries.map(e => <div key={e.id} id={`debate-entry-${e.id}`} />)}
      {headingTop !== null && <h3 data-round-heading-for="d3">Round 2: Who bears the cost</h3>}
      <section id="debate-terms-section" />
      <TranscriptOutline transcript={entries} />
    </div>,
  );
  const scroller = view.container.querySelector('.debate-scroll-content') as HTMLElement;
  scroller.scrollTo = scrollerTo as never;
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
  scroller.getBoundingClientRect = rect(0, 400);
  (document.getElementById('debate-entry-d3') as HTMLElement).getBoundingClientRect = rect(1040);
  const heading = view.container.querySelector('[data-round-heading-for]') as HTMLElement | null;
  if (heading && headingTop !== null) heading.getBoundingClientRect = rect(headingTop, 20);
  fireEvent.click(screen.getByRole('button', { name: 'Round 2' }));
  expect(scrollerTo).toHaveBeenCalledTimes(1);
  return scrollerTo.mock.calls[0][0].top as number;
}

describe('the outline target of a round with a heading (t/2336)', () => {
  it('lands on the heading, which sits above the first card', () => {
    const toCard = scrollTopAfterClick(null);
    const toHeading = scrollTopAfterClick(1000);
    expect(toCard - toHeading).toBe(40);
  });
});
