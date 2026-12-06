// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1338: pushAnchor adds an in-place Back step; Back/Forward onto it reach the registered handler.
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
    const un = installNavSubscriber(stores, h, restore);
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
