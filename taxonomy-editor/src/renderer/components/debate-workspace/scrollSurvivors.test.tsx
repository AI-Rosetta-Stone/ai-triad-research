// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1667 (Quality survivors on #6404): deleting the scroll in scrollToTurn (turn links) or revealClaimCard passed every test, because they proved only
// that the native scrollIntoView is not used. These drive the REAL scrollWithin through a stubbed scroller and assert the scroller moved.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { revealClaimCard } from './claimJump';

const store = vi.hoisted(() => ({ state: { activeDebate: { transcript: [{ id: 'e1' }, { id: 'e2' }] } as { transcript: { id: string }[] } | null } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: Object.assign(() => undefined, { getState: () => store.state }) }));
import { scrollToTurn } from './glossary/GlossaryTermView';

const box = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

/** A 300px pane over 3000px with one target element at `top`. */
function pane(target: HTMLElement, top: number) {
  const p = document.createElement('div'); p.className = 'debate-scroll-content';
  p.append(target); document.body.append(p);
  Object.defineProperty(p, 'clientHeight', { value: 300, configurable: true });
  Object.defineProperty(p, 'scrollHeight', { value: 3000, configurable: true });
  p.getBoundingClientRect = box(0, 300); target.getBoundingClientRect = box(top, 10);
  const scrollTo = vi.fn(); p.scrollTo = scrollTo as never;
  const intoView = vi.fn(); target.scrollIntoView = intoView;
  return { scrollTo, intoView };
}

beforeEach(() => { window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never; });
afterEach(() => { document.body.innerHTML = ''; });

describe('scroll survivors (real helper)', () => {
  it('scrollToTurn scrolls the pane to the statement at that stored index, to the top', () => {
    const el = document.createElement('div'); el.id = 'debate-entry-e2';
    const { scrollTo, intoView } = pane(el, 1200);
    scrollToTurn(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    expect(intoView).not.toHaveBeenCalled();
  });
  it('scrollToTurn does nothing for an index with no statement', () => {
    const el = document.createElement('div'); el.id = 'debate-entry-e2';
    const { scrollTo } = pane(el, 1200);
    scrollToTurn(7);
    store.state.activeDebate = null;
    scrollToTurn(1);
    store.state.activeDebate = { transcript: [{ id: 'e1' }, { id: 'e2' }] };
    expect(scrollTo).not.toHaveBeenCalled();
  });
  it('revealClaimCard centres the card in the pane, then focuses and flashes it', () => {
    const el = document.createElement('div'); el.tabIndex = -1;
    const { scrollTo, intoView } = pane(el, 1000);
    revealClaimCard(el);
    expect(scrollTo).toHaveBeenCalledWith({ top: 855, behavior: 'smooth' }); // 1000 - (300 - 10) / 2
    expect(document.activeElement).toBe(el);
    expect(intoView).not.toHaveBeenCalled();
  });
});
