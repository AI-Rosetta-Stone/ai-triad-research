// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1774: the process-wide positive pointer cache. A fake clock drives the TTL; no timers, no I/O. */

import { describe, it, expect, vi } from 'vitest';
import { createPointerCache } from '../storage/pointerCache.js';

const tick = () => new Promise<void>(res => setImmediate(res));

function setup(opts: { ttlMs?: number; max?: number } = {}) {
  let t = 1_000;
  const cache = createPointerCache({ ...opts, now: () => t });
  return { cache, advance: (ms: number) => { t += ms; } };
}

describe('createPointerCache (t/1774)', () => {
  it('a miss loads, a hit does not; has() reflects a fresh entry', async () => {
    const { cache } = setup();
    const load = vi.fn(async () => 'A');
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrLoad('k', load)).toBe('A');
    expect(cache.has('k')).toBe(true);
    expect(await cache.getOrLoad('k', load)).toBe('A');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('an entry expires after ttlMs (30 s by default) and is loaded again', async () => {
    const { cache, advance } = setup();
    const load = vi.fn().mockResolvedValueOnce('A').mockResolvedValueOnce('B');
    await cache.getOrLoad('k', load);
    advance(29_999);
    expect(cache.has('k')).toBe(true);
    expect(await cache.getOrLoad('k', load)).toBe('A');
    advance(1);
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrLoad('k', load)).toBe('B');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('is bounded by max: the oldest entry goes first', async () => {
    const { cache } = setup({ max: 3 });
    for (const k of ['a', 'b', 'c', 'd']) await cache.getOrLoad(k, async () => k.toUpperCase());
    expect(cache.has('a')).toBe(false);
    expect(['b', 'c', 'd'].map(k => cache.has(k))).toEqual([true, true, true]);
  });

  it('defaults to max 500', async () => {
    const { cache } = setup();
    for (let i = 0; i < 501; i++) await cache.getOrLoad(`k${i}`, async () => 'x');
    expect(cache.has('k0')).toBe(false);
    expect(cache.has('k1')).toBe(true);
    expect(cache.has('k500')).toBe(true);
  });

  it('single flight: N concurrent misses for one key share one load', async () => {
    const { cache } = setup();
    let release!: (v: string) => void;
    const load = vi.fn(() => new Promise<string>(res => { release = res; }));
    const calls = Array.from({ length: 10 }, () => cache.getOrLoad('k', load));
    await tick();
    release('A');
    expect(await Promise.all(calls)).toEqual(Array(10).fill('A'));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('different keys load independently', async () => {
    const { cache } = setup();
    const load = vi.fn(async () => 'v');
    await Promise.all([cache.getOrLoad('a', load), cache.getOrLoad('b', load)]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a null result is not cached (the next call loads again), nor shared past the flight', async () => {
    const { cache } = setup();
    const load = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('A');
    expect(await cache.getOrLoad('k', load)).toBeNull();
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrLoad('k', load)).toBe('A');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a failed load (async or synchronous throw) is not cached and does not wedge the key', async () => {
    const { cache } = setup();
    await expect(cache.getOrLoad('k', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(cache.getOrLoad('k', () => { throw new Error('sync'); })).rejects.toThrow('sync');
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrLoad('k', async () => 'A')).toBe('A');
  });

  it('concurrent callers of a failing load all see the failure; the next call retries', async () => {
    const { cache } = setup();
    let fail!: (e: Error) => void;
    const load = vi.fn(() => new Promise<string>((_, rej) => { fail = rej; }));
    const calls = [cache.getOrLoad('k', load), cache.getOrLoad('k', load)].map(p => p.catch(e => (e as Error).message));
    await tick();
    fail(new Error('down'));
    expect(await Promise.all(calls)).toEqual(['down', 'down']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await cache.getOrLoad('k', async () => 'A')).toBe('A');
  });

  it('clear() drops entries', async () => {
    const { cache } = setup();
    const load = vi.fn(async () => 'A');
    await cache.getOrLoad('k', load);
    cache.clear();
    expect(cache.has('k')).toBe(false);
    await cache.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
