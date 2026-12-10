// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767: pushView records a view change that earns a Back step. Same entry shape as replaceView (place and label kept, `path` carries the query), but a PUSH.
import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryHistory } from './navHistory';
import { pushView, replaceView } from './subscriber';

let h: MemoryHistory;
beforeEach(() => {
  h = new MemoryHistory();
  h.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
  h.push({ path: '/debate/d1', placeKey: 'debate:d1', label: 'Debate: Climate' });
});

describe('pushView (t/1767)', () => {
  it('pushes a new entry with the same place and label and the new path (the ?view= query)', () => {
    pushView(h, '/debate/d1?view=report', 'debate:d1');
    expect(h.entries().map(e => e.path)).toEqual(['/', '/debate/d1', '/debate/d1?view=report']);
    expect(h.index()).toBe(2);
    expect(h.current()).toMatchObject({ placeKey: 'debate:d1', label: 'Debate: Climate', path: '/debate/d1?view=report' });
  });

  it('adds a Back step: back() returns to the previous view entry', () => {
    pushView(h, '/debate/d1?view=transcript', 'debate:d1');
    h.back();
    expect(h.current()?.path).toBe('/debate/d1');
  });

  it('where replaceView does not: replaceView keeps the entry count, pushView grows it', () => {
    replaceView(h, '/debate/d1?view=brief', 'debate:d1');
    expect(h.entries()).toHaveLength(2);
    pushView(h, '/debate/d1?view=report', 'debate:d1');
    expect(h.entries()).toHaveLength(3);
  });

  it('applies only while placeKey is current: a late call cannot write another place', () => {
    pushView(h, '/debate/d1?view=report', 'debate:other');
    expect(h.entries()).toHaveLength(2);
    expect(h.current()?.path).toBe('/debate/d1');
  });

  it('is a no-op when the path is already current, and with no entry', () => {
    pushView(h, '/debate/d1', 'debate:d1');
    expect(h.entries()).toHaveLength(2);
    pushView(new MemoryHistory(), '/x', 'x');
  });

  it('drops the Forward entries like any push', () => {
    h.back();
    pushView(h, '/x?view=report', 'rosetta-stone');
    expect(h.canGoForward()).toBe(false);
  });
});
