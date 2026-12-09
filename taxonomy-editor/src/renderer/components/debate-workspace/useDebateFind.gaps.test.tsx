// t/1322 test gaps from Quality's mutation run on #6057 (p/413#5): the settle wait before the scroll, the synthesis
// entry counted once, fact-check cards not switched, and the 2-character minimum applied to the debounced query.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('@bridge', () => ({ isElectronMode: () => false }));
const panel = vi.hoisted(() => ({ total: 0 }));
vi.mock('./SynthesisTop', () => ({ panelFindOffsets: () => ({ total: panel.total }) }));

import { useDebateFind, FIND_DEBOUNCE_MS } from './useDebateFind';
import { scrollWithin } from '../../utils/scrollWithin';

// t/1662: the find scrolls the match through scrollWithin.
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));

const debate = (entries: { id: string; content: string; display_tier?: string; type?: string }[]) =>
  ({ id: 'd1', transcript: entries.map(e => ({ type: 'statement', speaker: 'safetyist', ...e })) }) as never;

let rafQueue: FrameRequestCallback[] = [];
const flushFrames = () => { const q = rafQueue; rafQueue = []; q.forEach(cb => cb(0)); };

function setup(d: never, opts: { defaultTier?: string; synthTop?: unknown } = {}) {
  const setEntryDisplayTier = vi.fn();
  const hook = renderHook(() => useDebateFind(d, (opts.synthTop ?? null) as never,
    { defaultTier: (opts.defaultTier ?? 'detailed') as never, setEntryDisplayTier: setEntryDisplayTier as never }));
  act(() => hook.result.current.openFind());
  return { hook, setEntryDisplayTier };
}
const search = (hook: ReturnType<typeof setup>['hook'], q: string) => {
  act(() => hook.result.current.setFindInput(q));
  act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS); });
};

describe('useDebateFind gaps (t/1322, Quality p/413#5)', () => {
  let scrolled: Element[];
  beforeEach(() => {
    vi.useFakeTimers();
    rafQueue = [];
    scrolled = [];
    panel.total = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.mocked(scrollWithin).mockImplementation((el) => { scrolled.push(el as Element); return null; });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

  const markMatch = (i: number) => {
    const m = document.createElement('mark');
    m.setAttribute('data-find-index', String(i));
    document.body.appendChild(m);
    return m;
  };

  it('scrolls at once when no card is switched, but waits ~450 ms for a switched card to settle', () => {
    const { hook } = setup(debate([
      { id: 'e1', content: 'alpha', display_tier: 'detailed' },
      { id: 'e2', content: 'alpha', display_tier: 'reasoning' },
    ]));
    const m0 = markMatch(0);
    search(hook, 'alpha');
    act(() => { vi.advanceTimersByTime(0); });
    flushFrames();
    expect(scrolled).toContain(m0);

    const m1 = markMatch(1);
    scrolled = [];
    act(() => hook.result.current.findNext());
    act(() => { vi.advanceTimersByTime(440); });
    flushFrames();
    expect(scrolled).not.toContain(m1);
    act(() => { vi.advanceTimersByTime(20); });
    flushFrames();
    expect(scrolled).toContain(m1);
  });

  it('counts the synthesis entry once: its transcript pointer is skipped', () => {
    panel.total = 2;
    const synth = { entry: { id: 'syn' } };
    const { hook } = setup(debate([{ id: 'syn', content: 'alpha alpha alpha' }, { id: 'e1', content: 'alpha' }]), { synthTop: synth });
    search(hook, 'alpha');
    expect(hook.result.current.findTotal).toBe(3);
    expect(hook.result.current.findOffsets.has('syn')).toBe(false);
    expect(hook.result.current.findOffsets.get('e1')).toBe(2);
  });

  it('does not switch a fact-check card (its matches show in its own open details)', () => {
    const { hook, setEntryDisplayTier } = setup(debate([{ id: 'f1', content: 'alpha', type: 'fact-check', display_tier: 'brief' }]), { defaultTier: 'brief' });
    search(hook, 'alpha');
    expect(hook.result.current.findTotal).toBe(1);
    expect(setEntryDisplayTier).not.toHaveBeenCalled();
  });

  it('a 1-character input never reaches the query, even after the debounce', () => {
    const { hook } = setup(debate([{ id: 'e1', content: 'a a a' }]));
    search(hook, 'a');
    act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS * 5); });
    expect(hook.result.current.findQuery).toBe('');
    expect(hook.result.current.findTotal).toBe(0);
  });
});
