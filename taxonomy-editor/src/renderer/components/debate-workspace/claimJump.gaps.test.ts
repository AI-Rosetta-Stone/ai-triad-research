// t/1315 test gaps from Quality's mutation run on #6057 (p/413#5): reduced motion, the fallback WARN and its
// flight-recorder entry, and the 30-frame limit before falling back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./turnCollapse', () => ({ setTurnCollapsed: vi.fn() }));
const recorder = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => recorder }));

import { goToClaim, revealClaimCard } from './claimJump';

let rafQueue: FrameRequestCallback[] = [];
const frame = () => { const q = rafQueue; rafQueue = []; q.forEach(cb => cb(0)); };

describe('claimJump gaps (t/1315, Quality p/413#5)', () => {
  let calls: ScrollIntoViewOptions[];
  beforeEach(() => {
    vi.useFakeTimers();
    rafQueue = [];
    calls = [];
    recorder.record.mockClear();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return 0; });
    Element.prototype.scrollIntoView = function (o?: ScrollIntoViewOptions | boolean) { calls.push(o as ScrollIntoViewOptions); } as never;
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

  const setMotion = (reduce: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: reduce }) as never;
  };

  it('scrolls instantly under reduced motion and smoothly otherwise', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    setMotion(true);
    revealClaimCard(el);
    setMotion(false);
    revealClaimCard(el);
    expect(calls.map(c => c.behavior)).toEqual(['auto', 'smooth']);
    expect(calls.every(c => c.block === 'center')).toBe(true);
  });

  it('keeps looking for the card for 30 frames, then falls back to the statement with a WARN and a recorder entry', () => {
    setMotion(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stmt = document.createElement('div');
    stmt.id = 'debate-entry-e1';
    document.body.appendChild(stmt);
    goToClaim({ nodeId: 'AN-99', entryId: 'e1', fromEntryId: 'e2', debateId: null, setEntryDisplayTier: vi.fn() as never });
    for (let i = 0; i < 29; i++) frame();
    expect(warn).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    frame();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/WARN fallback: no claim card for AN-99 after 30 frames/);
    expect(recorder.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'claimJump', level: 'warn' }));
    expect(calls).toHaveLength(1);
    expect(document.activeElement === stmt || stmt.classList.contains('sh-claim-flash')).toBe(true);
  });

  it('a card that appears within the frame limit is revealed with no WARN', () => {
    setMotion(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    goToClaim({ nodeId: 'AN-5', entryId: 'e1', fromEntryId: 'e2', debateId: null, setEntryDisplayTier: vi.fn() as never });
    for (let i = 0; i < 20; i++) frame();
    const card = document.createElement('div');
    card.id = 'sh-claim-AN-5';
    card.tabIndex = -1;
    document.body.appendChild(card);
    frame();
    expect(document.activeElement).toBe(card);
    expect(warn).not.toHaveBeenCalled();
    expect(recorder.record).not.toHaveBeenCalled();
  });
});
