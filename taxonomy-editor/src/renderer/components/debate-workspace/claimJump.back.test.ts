// t/1315 Back (on t/1338's navHistory.pushAnchor): each claim jump adds an in-place Back step; Back onto a
// claim step shows that claim card again, and Back onto the step from before the first jump shows the
// card the reader jumped from.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./turnCollapse', () => ({ setTurnCollapsed: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
const nav = vi.hoisted(() => ({
  current: { placeKey: 'debate:d1', anchor: undefined as string | undefined } as { placeKey: string; anchor?: string } | null,
  pushes: [] as { placeKey: string; anchor: string }[],
  handler: null as ((a: string | null) => void) | null,
}));
vi.mock('../../navigation', () => ({
  navHistory: { current: () => nav.current },
  pushCurrentAnchor: (placeKey: string, anchor: string) => { nav.pushes.push({ placeKey, anchor }); if (nav.current) nav.current = { ...nav.current, anchor }; },
  onNavAnchor: (h: (a: string | null) => void) => { nav.handler = h; return () => { if (nav.handler === h) nav.handler = null; }; },
}));

import { goToClaim, claimAnchor, parseClaimAnchor, resetClaimJumpForTests, CLAIM_FOCUSED_CLASS } from './claimJump';
import { setTurnCollapsed } from './turnCollapse';

let rafQueue: FrameRequestCallback[] = [];
const frame = () => { const q = rafQueue; rafQueue = []; q.forEach(cb => cb(0)); };

/** A claim row: the claim card (target of links) and, optionally, a link inside the row. */
function row(nodeId: string, withLink = false): HTMLButtonElement | null {
  const li = document.createElement('li');
  li.className = 'claim-map-row';
  const card = document.createElement('div');
  card.className = 'claim-map-claim-card';
  card.id = `sh-claim-${nodeId}`;
  card.tabIndex = -1;
  li.appendChild(card);
  let link: HTMLButtonElement | null = null;
  if (withLink) { link = document.createElement('button'); li.appendChild(link); }
  document.body.appendChild(li);
  return link;
}

describe('claim jump Back (t/1315, t/1338)', () => {
  beforeEach(() => {
    rafQueue = [];
    nav.current = { placeKey: 'debate:d1' };
    nav.pushes = [];
    nav.handler = null;
    vi.mocked(setTurnCollapsed).mockClear();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return 0; });
    Element.prototype.scrollIntoView = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
  });
  afterEach(() => { resetClaimJumpForTests(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

  it('anchors round-trip, and other views\' anchors are not claims', () => {
    expect(parseClaimAnchor(claimAnchor('AN-31', 'e9'))).toEqual({ nodeId: 'AN-31', entryId: 'e9' });
    expect(parseClaimAnchor('other:thing')).toBeNull();
    expect(parseClaimAnchor('claim:@e1')).toBeNull();
  });

  it('a jump adds one Back step for the target claim, in the current place', () => {
    const link = row('AN-1', true)!;
    row('AN-31');
    link.focus();
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e9', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    expect(nav.pushes).toEqual([{ placeKey: 'debate:d1', anchor: 'claim:AN-31@e10' }]);
    expect(nav.handler).toBeTypeOf('function');
  });

  it('Back to the step before the first jump returns to the card the reader came from', () => {
    const link = row('AN-1', true)!;
    row('AN-31');
    link.focus();
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e9', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    frame();
    expect(document.activeElement?.id).toBe('sh-claim-AN-31');
    nav.handler!(null);
    frame();
    expect(document.activeElement?.id).toBe('sh-claim-AN-1');
  });

  it('the returned-to card keeps its focus outline after the flash, until it loses focus (Design p/409#18)', () => {
    vi.useFakeTimers();
    const link = row('AN-1', true)!;
    row('AN-31');
    link.focus();
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e9', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    frame();
    nav.handler!(null);
    frame();
    const origin = document.getElementById('sh-claim-AN-1')!;
    vi.advanceTimersByTime(5000);
    expect(origin.classList.contains('sh-claim-flash')).toBe(false);
    expect(origin.classList.contains(CLAIM_FOCUSED_CLASS)).toBe(true);
    origin.blur();
    expect(origin.classList.contains(CLAIM_FOCUSED_CLASS)).toBe(false);
    vi.useRealTimers();
  });

  it('Back through a chain of jumps shows each earlier target, then the first origin', () => {
    const link1 = row('AN-1', true)!;
    const link2 = row('AN-31', true)!;
    row('AN-40');
    link1.focus();
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e9', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    frame();
    link2.focus();
    goToClaim({ nodeId: 'AN-40', entryId: 'e11', fromEntryId: 'e10', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    frame();
    expect(nav.pushes.map(p => p.anchor)).toEqual(['claim:AN-31@e10', 'claim:AN-40@e11']);
    nav.handler!('claim:AN-31@e10');
    frame();
    expect(document.activeElement?.id).toBe('sh-claim-AN-31');
    nav.handler!(null);
    frame();
    expect(document.activeElement?.id).toBe('sh-claim-AN-1'); // the chain's first origin, not AN-31
  });

  it('Back to a claim whose card is no longer shown reopens its statement on Plan first', () => {
    const setTier = vi.fn();
    const link = row('AN-1', true)!;
    link.focus();
    goToClaim({ nodeId: 'AN-1', entryId: 'e9', fromEntryId: 'e9', debateId: 'd1', setEntryDisplayTier: setTier as never });
    nav.handler!('claim:AN-77@e12');
    expect(setTurnCollapsed).toHaveBeenCalledWith('d1', 'e12', false);
    expect(setTier).toHaveBeenCalledWith('e12', 'reasoning');
  });

  it('ignores anchors from other views, and Back with no recorded origin does nothing', () => {
    const setTier = vi.fn();
    row('AN-31');
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e10', debateId: 'd1', setEntryDisplayTier: setTier as never });
    frame();
    (document.activeElement as HTMLElement).blur();
    nav.handler!('other:x');
    nav.handler!(null); // the jump was made with no focused link, so no origin was recorded
    frame();
    expect(setTier).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('with no history entry (no place yet) the jump still works and adds no Back step', () => {
    nav.current = null;
    row('AN-31');
    goToClaim({ nodeId: 'AN-31', entryId: 'e10', fromEntryId: 'e10', debateId: 'd1', setEntryDisplayTier: vi.fn() as never });
    frame();
    expect(nav.pushes).toEqual([]);
    expect(document.activeElement?.id).toBe('sh-claim-AN-31');
  });
});
