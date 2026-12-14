// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1338: pushAnchor adds an in-place Back step; Back/Forward onto it reach the registered handler.
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryHistory } from '../navHistory';
import { installNavSubscriber, onNavAnchor } from '../subscriber';

const debateStore = () => {
  const state = { activeTab: 'debate' } as never;
  return { subscribe: () => () => {}, getState: () => state };
};

describe('MemoryHistory.pushAnchor (t/1338)', () => {
  let h: MemoryHistory;
  beforeEach(() => {
    h = new MemoryHistory();
    h.push({ path: '/debate/d1', placeKey: 'debate:d1', label: 'D1' });
  });

  it('adds a Back step with the same path, place and label, carrying the anchor', () => {
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'claim-7' });
    expect(h.entries()).toHaveLength(2);
    expect(h.current()).toMatchObject({ path: '/debate/d1', placeKey: 'debate:d1', label: 'D1', anchor: 'claim-7' });
    expect(h.peekBack()?.anchor).toBeUndefined();
  });

  it('does not notify listeners (the caller made the move)', () => {
    const l = vi.fn();
    h.subscribe(l);
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'claim-7' });
    expect(l).not.toHaveBeenCalled();
  });

  it('ignores a different place and a repeat of the same anchor', () => {
    h.pushAnchor({ placeKey: 'debate:other', anchor: 'x' });
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'a' });
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'a' });
    expect(h.entries()).toHaveLength(2);
  });

  it('drops Forward entries like push does', () => {
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'a' });
    h.back();
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'b' });
    expect(h.entries().map(e => e.anchor)).toEqual([undefined, 'b']);
  });

  it('a same-place replace keeps the anchor (a title arriving is not a move)', () => {
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'claim-7' });
    h.replace({ path: '/debate/d1', placeKey: 'debate:d1', label: 'D1 renamed' });
    expect(h.current()).toMatchObject({ label: 'D1 renamed', anchor: 'claim-7' });
  });

  it('a replace into another place drops the anchor', () => {
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'claim-7' });
    h.replace({ path: '/debate/d2', placeKey: 'debate:d2', label: 'D2' });
    expect(h.current()?.anchor).toBeUndefined();
  });
});

describe('subscriber anchor handler (t/1338)', () => {
  it('Back onto the anchor-less entry calls the handler with null; Forward with the anchor; no restore', () => {
    const h = new MemoryHistory();
    const restore = vi.fn();
    // placeOf of this fake state is the library; the first entry is the boot replace.
    const stores = { taxonomy: debateStore() } as never;
    const un = installNavSubscriber(BUILTIN_AI_CONTEXT, stores, h, restore);
    const here = h.current()!;
    h.pushAnchor({ placeKey: here.placeKey, anchor: 'claim-7' });
    const handler = vi.fn();
    const off = onNavAnchor(handler);
    h.back();
    expect(handler).toHaveBeenLastCalledWith(null);
    h.forward();
    expect(handler).toHaveBeenLastCalledWith('claim-7');
    expect(restore).not.toHaveBeenCalled();
    off();
    h.back();
    expect(handler).toHaveBeenCalledTimes(2);
    un();
  });
});

describe('WebHistory.pushAnchor (t/1338)', () => {
  it('pushes a browser entry with the same URL and carries the anchor in current(); replace keeps it', async () => {
    sessionStorage.clear();
    const { WebHistory } = await import('../navHistory');
    const h = new WebHistory();
    h.push({ path: '/debate/d1', placeKey: 'debate:d1', label: 'D1' });
    const before = window.history.length;
    h.pushAnchor({ placeKey: 'debate:d1', anchor: 'claim-7' });
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe('/debate/d1');
    expect(h.current()?.anchor).toBe('claim-7');
    h.replace({ path: '/debate/d1', placeKey: 'debate:d1', label: 'renamed' });
    expect(h.current()?.anchor).toBe('claim-7');
    h.pushAnchor({ placeKey: 'debate:other', anchor: 'x' });
    expect(window.history.length).toBe(before + 1);
  });
});

// t/1345 (Quality survivors on #6068, p/57#363).
describe('pushAnchor survivors (t/1345)', () => {
  it('WebHistory.pushAnchor drops forward entries like push does', async () => {
    sessionStorage.clear();
    const { WebHistory } = await import('../navHistory');
    const h = new WebHistory();
    h.push({ path: '/debate/f1', placeKey: 'debate:f1', label: 'F1' });
    h.pushAnchor({ placeKey: 'debate:f1', anchor: 'a' });
    // Simulate having stepped back (index 1 -> the entry before the anchor), then a new anchor from there.
    sessionStorage.setItem('nav_index', String(h.index() - 1));
    window.history.replaceState({ v: 1, idx: h.index(), placeKey: 'debate:f1', label: 'F1' }, '', '/debate/f1');
    const before = h.entries().length;
    h.pushAnchor({ placeKey: 'debate:f1', anchor: 'b' });
    expect(h.entries().length).toBe(before); // the 'a' entry was cut, 'b' took its place
    expect(h.entries().map(e => e.anchor).slice(-2)).toEqual([undefined, 'b']);
  });

  it('WebHistory.push keeps an entry anchor in the browser state (current() reads it back)', async () => {
    sessionStorage.clear();
    const { WebHistory } = await import('../navHistory');
    const h = new WebHistory();
    h.push({ path: '/debate/p1', placeKey: 'debate:p1', label: 'P1', anchor: 'claim-3' });
    expect(h.current()?.anchor).toBe('claim-3');
  });

  it('WebHistory.replace into another place drops the anchor', async () => {
    sessionStorage.clear();
    const { WebHistory } = await import('../navHistory');
    const h = new WebHistory();
    h.push({ path: '/debate/r1', placeKey: 'debate:r1', label: 'R1' });
    h.pushAnchor({ placeKey: 'debate:r1', anchor: 'claim-7' });
    h.replace({ path: '/debate/r2', placeKey: 'debate:r2', label: 'R2' });
    expect(h.current()?.anchor).toBeUndefined();
  });

  it('an old onNavAnchor unsubscribe does not clear a newer handler', () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = onNavAnchor(first);
    const offSecond = onNavAnchor(second);
    offFirst();
    const h = new MemoryHistory();
    const un = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: debateStore() } as never, h, vi.fn());
    const here = h.current()!;
    h.pushAnchor({ placeKey: here.placeKey, anchor: 'x' });
    h.back();
    expect(second).toHaveBeenCalledWith(null);
    expect(first).not.toHaveBeenCalled();
    offSecond();
    un();
  });

  it('pushCurrentAnchor pushes an anchor entry on the singleton history', async () => {
    const nav = await import('../index');
    const here = nav.navHistory.current();
    nav.navHistory.push({ path: '/debate/idx', placeKey: 'debate:idx', label: 'Idx' });
    const n = nav.navHistory.entries().length;
    nav.pushCurrentAnchor('debate:idx', 'claim-9');
    expect(nav.navHistory.entries().length).toBe(n + 1);
    expect(nav.navHistory.current()?.anchor).toBe('claim-9');
    void here;
  });
});
