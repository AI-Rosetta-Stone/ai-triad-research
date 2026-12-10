// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1774 (t/1440): a process-wide POSITIVE cache for the hosted claims pointer (`claims/v2/<doc>/current.json`).
 * That read is the one uncached GitHub call per evidence request, so a burst of anonymous reads would spend the shared
 * GitHub App quota. Rules:
 *   - only a non-null load result is cached: an absent pointer (null) and a failed load (a throw) are never stored;
 *   - an entry is fresh for `ttlMs` (default 30 s), so a new run takes effect within that window;
 *   - `getOrLoad` is single-flight per key: concurrent misses share one load, and a failed load is shared by those
 *     waiters but leaves nothing behind, so the next call loads again;
 *   - bounded: past `max` entries (default 500) the oldest-inserted entry goes first.
 * `clear()` drops everything, including in-flight bookkeeping, for tests.
 */

export interface PointerCache {
  /** True when a fresh (unexpired) entry exists. Does not load and does not refresh anything. */
  has(key: string): boolean;
  /** The cached text, else one shared `load()`. A null result or a throw is returned or thrown but never cached. */
  getOrLoad(key: string, load: () => Promise<string | null>): Promise<string | null>;
  clear(): void;
}

export interface PointerCacheOptions {
  ttlMs?: number;
  max?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

export function createPointerCache(opts: PointerCacheOptions = {}): PointerCache {
  const ttlMs = opts.ttlMs ?? 30_000;
  const max = opts.max ?? 500;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { text: string; at: number }>(); // Map keeps insertion order: the first key is the oldest
  const inflight = new Map<string, Promise<string | null>>();

  function fresh(key: string): string | null {
    const e = entries.get(key);
    if (e === undefined) return null;
    if (now() - e.at >= ttlMs) { entries.delete(key); return null; }
    return e.text;
  }

  function store(key: string, text: string): void {
    entries.delete(key); // a re-store moves the key to the newest position
    entries.set(key, { text, at: now() });
    while (entries.size > max) {
      const oldest = entries.keys().next().value as string;
      entries.delete(oldest);
    }
  }

  return {
    has: key => fresh(key) !== null,
    getOrLoad(key, load) {
      const hit = fresh(key);
      if (hit !== null) return Promise.resolve(hit);
      const pending = inflight.get(key);
      if (pending) return pending;
      let p!: Promise<string | null>;
      p = (async () => {
        try {
          const text = await Promise.resolve().then(load); // deferred, so a synchronous throw in load still reaches `finally` after `p` exists
          if (text !== null) store(key, text);
          return text;
        } finally {
          if (inflight.get(key) === p) inflight.delete(key);
        }
      })();
      inflight.set(key, p);
      return p;
    },
    clear() { entries.clear(); inflight.clear(); },
  };
}

/** The one cache the hosted reader uses unless a caller passes its own: process-wide on purpose (the reader is built per request). */
export const sharedPointerCache: PointerCache = createPointerCache();
