// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1662: Outline -> Terms (the last thing in the transcript) shifted the whole workspace, because element.scrollIntoView also scrolls overflow:hidden
// ancestors. The earlier outline tests mocked scrollIntoView, so layout effects were invisible. These use the REAL scrollWithin and a real scroller
// in a hidden layout box: the transcript scroller scrolls, the layout box above it never does, and scrollIntoView is never called.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';

vi.mock('./glossary/TermsRowsContext', () => ({ useTermsRows: () => ({ rows: [{}, {}], looking: false }) }));
afterEach(cleanup);

const rect = (top: number, height = 100) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

function layout(entries: OutlineTranscriptEntry[], tops: Record<string, number>) {
  const calls = { scrollerTo: vi.fn(), layoutTo: vi.fn(), intoView: vi.fn() };
  const view = render(
    <div className="layout-box" style={{ overflow: 'hidden' }}>
      <div className="debate-scroll-content" style={{ overflowY: 'auto' }}>
        {entries.map(e => <div key={e.id} id={`debate-entry-${e.id}`} />)}
        <section id="debate-terms-section" />
        <TranscriptOutline transcript={entries} />
      </div>
    </div>,
  );
  const box = view.container.querySelector('.layout-box') as HTMLElement;
  const scroller = view.container.querySelector('.debate-scroll-content') as HTMLElement;
  box.scrollTo = calls.layoutTo as never;
  scroller.scrollTo = calls.scrollerTo as never;
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
  scroller.getBoundingClientRect = rect(0, 400);
  for (const [id, top] of Object.entries(tops)) {
    const el = document.getElementById(id) as HTMLElement;
    el.getBoundingClientRect = rect(top);
    el.scrollIntoView = calls.intoView;
  }
  return calls;
}
const entries: OutlineTranscriptEntry[] = [
  { id: 'd1', type: 'statement', speaker: 'acc' }, { id: 'd2', type: 'statement', speaker: 'saf' }, { id: 'd3', type: 'statement', speaker: 'acc' },
];

describe('the outline scrolls the transcript scroller only (t/1662)', () => {
  it('Terms, the last thing in the transcript: scrolls the transcript container, not the layout box, and never calls scrollIntoView', () => {
    const c = layout(entries, { 'debate-terms-section': 2900 });
    fireEvent.click(screen.getByRole('button', { name: /^Terms/ }));
    expect(c.scrollerTo).toHaveBeenCalledTimes(1);
    expect(c.scrollerTo.mock.calls[0][0].top).toBe(2600); // clamped to scrollHeight 3000 - clientHeight 400: the last section cannot reach the top
    expect(c.layoutTo).not.toHaveBeenCalled();
    expect(c.intoView).not.toHaveBeenCalled();
  });
  it('the last turn behaves the same', () => {
    const c = layout(entries, { 'debate-entry-d3': 2950 });
    fireEvent.click(screen.getByRole('button', { name: 'Round 2' }));
    expect(c.scrollerTo).toHaveBeenCalledTimes(1);
    expect(c.scrollerTo.mock.calls[0][0].top).toBe(2600);
    expect(c.layoutTo).not.toHaveBeenCalled();
    expect(c.intoView).not.toHaveBeenCalled();
  });
  it('a turn in the middle scrolls to its own offset', () => {
    const c = layout(entries, { 'debate-entry-d2': 1000 });
    fireEvent.click(screen.getByRole('button', { name: 'Round 1' }));
    expect(c.intoView).not.toHaveBeenCalled();
  });
});
