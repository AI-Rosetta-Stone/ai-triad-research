// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1667 (Quality survivors on #6404): deleting the scroll in scrollToTurn (turn links) or revealClaimCard passed every test, because they proved only
// that the native scrollIntoView is not used. These drive the REAL scrollWithin through a stubbed scroller and assert the scroller moved.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { revealClaimCard } from './claimJump';
import { isTurnCollapsed, resetTurnCollapse } from './turnCollapse';
import { LANDED_CLASS } from './landOnStatement';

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

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0; }); // the landing runs after a frame
  resetTurnCollapse();
});
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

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
  it('landing on a statement: scrolls it to the top, outlines it, focuses its header; the outline stays until the header blurs', () => {
    const card = (id: string, top: number) => {
      const wrap = document.createElement('div'); wrap.id = `debate-entry-${id}`;
      const header = document.createElement('div'); header.className = 'debate-statement-header'; wrap.append(header);
      return { wrap, header, top };
    };
    const a = card('e1', 700); const b = card('e2', 1500);
    const { scrollTo } = pane(a.wrap, a.top); b.wrap.getBoundingClientRect = box(b.top, 10);
    document.querySelector('.debate-scroll-content')?.append(b.wrap);
    scrollToTurn(0);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });
    expect(a.wrap.classList.contains(LANDED_CLASS)).toBe(true);
    expect(a.header.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(a.header);
    scrollToTurn(1); // another jump: one landed card at a time
    expect(a.wrap.classList.contains(LANDED_CLASS)).toBe(false);
    expect(b.wrap.classList.contains(LANDED_CLASS)).toBe(true);
    expect(document.activeElement).toBe(b.header);
    b.header.blur(); // no timer: it ends when focus leaves the header
    expect(b.wrap.classList.contains(LANDED_CLASS)).toBe(false);
    // A jump to a card with no header moves no focus, so no blur ends the old outline: the new landing clears it itself.
    scrollToTurn(1);
    const bare = document.createElement('div'); bare.id = 'debate-entry-e3'; document.querySelector('.debate-scroll-content')?.append(bare); bare.getBoundingClientRect = box(2000, 10);
    store.state.activeDebate = { transcript: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }] };
    b.header.focus();
    scrollToTurn(2);
    expect(bare.classList.contains(LANDED_CLASS)).toBe(true);
    expect(b.wrap.classList.contains(LANDED_CLASS)).toBe(false);
    store.state.activeDebate = { transcript: [{ id: 'e1' }, { id: 'e2' }] };
  });
  it('landing on a collapsed statement opens it first', () => {
    store.state.activeDebate = { id: 'd1', transcript: Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, type: 'statement' })) } as never;
    const turns = (store.state.activeDebate as unknown as { transcript: { id: string; type: string }[] }).transcript;
    expect(isTurnCollapsed('d1', turns, 'e0')).toBe(true);
    const el = document.createElement('div'); el.id = 'debate-entry-e0';
    pane(el, 400);
    scrollToTurn(0);
    expect(isTurnCollapsed('d1', turns, 'e0')).toBe(false);
    store.state.activeDebate = { transcript: [{ id: 'e1' }, { id: 'e2' }] };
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
