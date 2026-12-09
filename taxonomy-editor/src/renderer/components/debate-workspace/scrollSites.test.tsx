// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1663 (Quality follow-up on #6397): the call sites that moved from element.scrollIntoView to scrollWithin, each driven through the REAL helper and a
// real scroller (`.debate-scroll-content`) with stubbed geometry: the scroller scrolls to the target, and scrollIntoView is never called.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { SynthesisTop, SynthesisPointerRow, type SynthesisTopData } from './SynthesisTop';
import { FactCheckTargetLink } from './FactCheckParts';

const mockStore: Record<string, unknown> = { activeDebate: null, debateGenerating: null, debateError: null, requestSynthesis: vi.fn() };
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((selector: (s: unknown) => unknown) => selector(mockStore), { getState: () => mockStore }),
}));
vi.mock('./anonReadOnly', () => ({ useAnonReadOnly: () => false, ANON_READ_ONLY_LINE: 'Sign in to continue.' }));

const rectAt = (top: number, height = 10) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const intoView = vi.fn();

/** Renders `ui` inside a 300px-high scroller over 3000px of content, runs `place` to put elements on the page, and returns the scrollTo spy. */
function inScroller(ui: ReactNode, place: Record<string, number>) {
  const { container } = render(<div className="debate-scroll-content">{ui}</div>);
  const scroller = container.querySelector('.debate-scroll-content') as HTMLElement;
  const scrollTo = vi.fn(); scroller.scrollTo = scrollTo as never;
  Object.defineProperty(scroller, 'clientHeight', { value: 300, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
  scroller.getBoundingClientRect = rectAt(0, 300);
  for (const [sel, top] of Object.entries(place)) {
    const el = (document.querySelector(sel) as HTMLElement | null);
    if (!el) throw new Error(`no element for ${sel}`);
    el.getBoundingClientRect = rectAt(top);
  }
  return scrollTo;
}

const e = (id: string, type: string) => ({ id, type, speaker: 'x', content: '' }) as never;
const view = buildSynthesisView({
  synthesis: { topic_resolution: { restated_question: 'Q', where_it_landed: 'L', what_would_resolve_it: 'R' }, argument_map: [], areas_of_agreement: [{ point: 'a', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: ['Who?'] },
  debaters: ['skeptic'],
});
const top: SynthesisTopData = { entry: e('s', 'concluding'), view };
const staleDebate = { id: 'd1', transcript: [e('a', 'opening'), e('s', 'concluding'), e('f0', 'fact-check'), e('f1', 'fact-check')] } as never;

beforeEach(() => {
  localStorage.clear();
  intoView.mockReset();
  HTMLElement.prototype.scrollIntoView = intoView;
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
  Object.assign(mockStore, { activeDebate: null, debateGenerating: null, debateError: null });
});
afterEach(cleanup);

describe('scrollWithin call sites (real helper, real scroller)', () => {
  it('the pointer row\'s Back to top scrolls the pane to the synthesis panel', () => {
    const scrollTo = inScroller(<><div id="synthesis-v2-top" tabIndex={-1} /><SynthesisPointerRow /></>, { '#synthesis-v2-top': 200 });
    fireEvent.click(screen.getByRole('link', { name: 'Back to top' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 200, behavior: 'auto' });
    expect(intoView).not.toHaveBeenCalled();
  });

  it('Skip to transcript scrolls to the Transcript heading and focuses it', () => {
    const scrollTo = inScroller(<><SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} /><h2 id="debate-transcript-heading">Transcript</h2></>, { '#debate-transcript-heading': 900 });
    fireEvent.click(screen.getByRole('link', { name: 'Skip to transcript' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 900, behavior: 'auto' });
    expect(document.activeElement?.id).toBe('debate-transcript-heading');
    expect(intoView).not.toHaveBeenCalled();
  });

  it('Go to fact checks scrolls to the first fact check after the synthesis and focuses it', () => {
    const scrollTo = inScroller(<><SynthesisTop top={top} debateId="d1" findQuery="" findCurrentIndex={0} debate={staleDebate} /><div id="debate-entry-f0" /></>, { '#debate-entry-f0': 1200 });
    fireEvent.click(screen.getByRole('button', { name: 'Go to fact checks' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'auto' });
    expect(document.activeElement?.id).toBe('debate-entry-f0');
    expect(intoView).not.toHaveBeenCalled();
  });

  it('a fact check\'s "of Speaker" link centres the checked statement in the pane and flashes it', () => {
    const scrollTo = inScroller(<><FactCheckTargetLink target={{ entryId: 'e7', speaker: 'Ada', kind: 'claim' }} asLink /><div data-entry-id="e7" /></>, { '[data-entry-id="e7"]': 1000 });
    fireEvent.click(screen.getByRole('button', { name: /of Ada/ }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 855, behavior: 'smooth' }); // 1000 - (300 - 10) / 2
    expect(document.querySelector('[data-entry-id="e7"]')?.classList.contains('debate-fact-check-target-flash')).toBe(true);
    expect(intoView).not.toHaveBeenCalled();
  });
});
