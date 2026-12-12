// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020 (Azure cost, t/1981): the Grounding, diagnostics and progression views re-fetched all four 4 to 6 MB taxonomy files on every section
// switch. A read-only load is now shared (in-flight de-duplication) and reused for 5 minutes; fresh loads, editor loads and saves go to the network.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { createTaxonomyVersions, deepFreeze, READ_CACHE_TTL_MS } = await import('../taxonomyVersions');

const POVS = ['accelerationist', 'safetyist', 'skeptic', 'situations'];

interface Fake { gets: string[]; puts: number; ifMatch: (string | null)[]; body: Record<string, unknown>; failNext: number; gate?: Promise<void>; putGate?: Promise<void>; fetchFn: (path: string, init: RequestInit) => Promise<Response> }
function fake(): Fake {
  const f: Fake = {
    gets: [], puts: 0, ifMatch: [], failNext: 0, body: { nodes: [{ id: 'n1', label: 'one' }] },
    fetchFn: async (path, init) => {
      if ((init.method ?? 'GET') === 'GET') {
        f.gets.push(path);
        if (f.gate) await f.gate;
        if (f.failNext > 0) { f.failNext -= 1; return new Response('boom', { status: 500 }); }
        return new Response(JSON.stringify(f.body), { status: 200, headers: { 'content-type': 'application/json', ETag: `"v${f.gets.length}"` } });
      }
      f.puts += 1;
      f.ifMatch.push(new Headers(init.headers).get('If-Match'));
      if (f.putGate) await f.putGate;
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json', ETag: '"vput"' } });
    },
  };
  return f;
}
const clock = () => { let t = 1_000_000; return { now: () => t, advance: (ms: number) => { t += ms; } }; };
const countFor = (f: Fake, pov: string) => f.gets.filter(p => p.endsWith(`/${pov}`)).length;

describe('read-only loads share one request per file (t/2020)', () => {
  it('two section switches (all four files, twice) make ONE GET per file', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    for (let sw = 0; sw < 2; sw++) await Promise.all(POVS.map(p => v.load(p)));
    expect(f.gets).toHaveLength(4);
    for (const p of POVS) expect(countFor(f, p)).toBe(1);
  });

  it('concurrent callers of one file share the in-flight request and the same parsed object', async () => {
    const f = fake(); let release!: () => void; f.gate = new Promise<void>(r => { release = r; });
    const v = createTaxonomyVersions(f.fetchFn);
    const a = v.load('safetyist'); const b = v.load('safetyist'); const c = v.load('safetyist');
    release();
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(f.gets).toHaveLength(1);
    expect(rb).toBe(ra); expect(rc).toBe(ra);
  });

  it('each POV has its own entry', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.load('safetyist'); await v.load('skeptic'); await v.load('safetyist');
    expect(countFor(f, 'safetyist')).toBe(1); expect(countFor(f, 'skeptic')).toBe(1);
  });
});

describe('how long a read is reused', () => {
  it('the TTL is 5 minutes', () => { expect(READ_CACHE_TTL_MS).toBe(5 * 60_000); });

  it('reused up to 5 minutes after it finished, fetched again after that', async () => {
    const f = fake(); const c = clock(); const v = createTaxonomyVersions(f.fetchFn, { now: c.now });
    await v.load('safetyist');
    c.advance(READ_CACHE_TTL_MS - 1); await v.load('safetyist');
    expect(f.gets).toHaveLength(1);
    c.advance(1); await v.load('safetyist');
    expect(f.gets).toHaveLength(2);
  });

  it('an in-flight request that outlasts the TTL is still shared (the age counts from when it finished)', async () => {
    const f = fake(); const c = clock(); let release!: () => void; f.gate = new Promise<void>(r => { release = r; });
    const v = createTaxonomyVersions(f.fetchFn, { now: c.now });
    const first = v.load('safetyist');
    c.advance(READ_CACHE_TTL_MS * 3);
    const second = v.load('safetyist');
    release(); await Promise.all([first, second]);
    expect(f.gets).toHaveLength(1);
  });

  it('a ttlMs option changes it', async () => {
    const f = fake(); const c = clock(); const v = createTaxonomyVersions(f.fetchFn, { now: c.now, ttlMs: 1_000 });
    await v.load('safetyist'); c.advance(1_001); await v.load('safetyist');
    expect(f.gets).toHaveLength(2);
  });
});

describe('what bypasses or clears the cache', () => {
  it('{ fresh: true } always goes to the network, and later loads reuse that fresher copy', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.load('safetyist');
    f.body = { nodes: [{ id: 'n2', label: 'two' }] };
    expect(await v.load('safetyist', { fresh: true })).toEqual(f.body);
    expect(f.gets).toHaveLength(2);
    expect(await v.load('safetyist')).toEqual(f.body);
    expect(f.gets).toHaveLength(2);
  });

  it('a save clears the entry: the next read-only load is a new GET, both right after and once the save landed', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.load('safetyist');
    await v.loadForEdit('safetyist'); // gives the save its version
    await v.save('safetyist', { nodes: [] });
    await v.load('safetyist');
    expect(f.puts).toBe(1);
    expect(countFor(f, 'safetyist')).toBe(3); // read-only, editor, then read-only after the save
  });

  it('a save drops the entry the moment it is called, before its PUT is sent', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.loadForEdit('safetyist');
    await v.load('safetyist');                       // cached: 2 GETs so far
    let release!: () => void; f.putGate = new Promise<void>(r => { release = r; });
    const saving = v.save('safetyist', { nodes: [] });
    await v.load('safetyist');                       // the PUT is still pending: this must not be the pre-save copy
    expect(countFor(f, 'safetyist')).toBe(3);
    release(); await saving;
  });

  it('a load that raced the PUT does not outlive it: once the save has landed the next load asks again', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.loadForEdit('safetyist');
    let release!: () => void; f.putGate = new Promise<void>(r => { release = r; });
    const saving = v.save('safetyist', { nodes: [] });
    await v.load('safetyist');                       // read while the PUT is pending: it may hold the pre-write file
    expect(countFor(f, 'safetyist')).toBe(2);
    release(); await saving; await Promise.resolve();
    await v.load('safetyist');
    expect(countFor(f, 'safetyist')).toBe(3);
  });

  it('a save of one POV leaves the others cached', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.load('skeptic'); await v.loadForEdit('safetyist'); await v.save('safetyist', { nodes: [] });
    await v.load('skeptic');
    expect(countFor(f, 'skeptic')).toBe(1);
  });

  it('loadForEdit is never served from the cache, never stored, and drops the cached copy', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.load('safetyist');
    const edit = await v.loadForEdit('safetyist');
    expect(f.gets).toHaveLength(2);
    (edit as { nodes: unknown[] }).nodes.push('edited in place'); // the editor mutates what it loaded
    const readOnly = await v.load('safetyist');
    expect(f.gets).toHaveLength(3);
    expect((readOnly as { nodes: unknown[] }).nodes).toHaveLength(1);
  });

  it('loadManyForEdit drops every named POV and no other', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await Promise.all(POVS.map(p => v.load(p)));
    await v.loadManyForEdit(['safetyist', 'skeptic']);
    await Promise.all(POVS.map(p => v.load(p)));
    expect(countFor(f, 'accelerationist')).toBe(1); expect(countFor(f, 'situations')).toBe(1);
    expect(countFor(f, 'safetyist')).toBe(3); expect(countFor(f, 'skeptic')).toBe(3);
  });
});

describe('the shared object is frozen outside production (Quality, p/418#20)', () => {
  it('a cached read is deeply frozen, so a mutating caller fails loudly', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    const data = await v.load('safetyist') as { nodes: Array<{ label: string }> };
    expect(Object.isFrozen(data)).toBe(true);
    expect(Object.isFrozen(data.nodes)).toBe(true);
    expect(Object.isFrozen(data.nodes[0])).toBe(true);
    expect(() => { data.nodes[0].label = 'changed'; }).toThrow(TypeError);
    expect(() => { data.nodes.push({ label: 'x' }); }).toThrow(TypeError);
  });

  it('every sharing caller gets the same frozen object, and an editor load is NOT frozen', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    const a = await v.load('safetyist'); const b = await v.load('safetyist');
    expect(b).toBe(a);
    const edit = await v.loadForEdit('safetyist') as { nodes: unknown[] };
    expect(Object.isFrozen(edit)).toBe(false);
    edit.nodes.push('fine');
  });

  it('in a production build (PROD true) the default is NOT to freeze; the option can still turn it on', async () => {
    vi.stubEnv('PROD', true);
    try {
      const f = fake();
      expect(Object.isFrozen(await createTaxonomyVersions(f.fetchFn).load('safetyist'))).toBe(false);
      expect(Object.isFrozen(await createTaxonomyVersions(fake().fetchFn, { freeze: true }).load('safetyist'))).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });

  it('outside production (PROD false) the default IS to freeze; the option can still turn it off', async () => {
    vi.stubEnv('PROD', false);
    try {
      expect(Object.isFrozen(await createTaxonomyVersions(fake().fetchFn).load('safetyist'))).toBe(true);
      expect(Object.isFrozen(await createTaxonomyVersions(fake().fetchFn, { freeze: false }).load('safetyist'))).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('freeze: false leaves the object alone (the production default)', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn, { freeze: false });
    expect(Object.isFrozen(await v.load('safetyist'))).toBe(false);
  });

  it('deepFreeze walks a deep, wide value without recursion and leaves primitives and null alone', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 20_000; i++) deep = { child: deep };
    const wide = { list: Array.from({ length: 5_000 }, (_, i) => ({ i })), nothing: null, text: 'x' };
    expect(() => deepFreeze(deep)).not.toThrow();
    deepFreeze(wide);
    expect(Object.isFrozen(wide.list[4_999])).toBe(true);
    expect(deepFreeze(5)).toBe(5);
    expect(deepFreeze(null)).toBeNull();
  });
});

describe('a failure only evicts its OWN entry (Quality, p/418#25)', () => {
  it('an OLD load that fails after a fresh load replaced its entry does not evict the newer entry', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    let failOld!: () => void; const oldGate = new Promise<void>(r => { failOld = r; });
    let first = true;
    const wrapped = async (path: string, init: RequestInit) => {
      if ((init.method ?? 'GET') === 'GET' && first) { first = false; f.gets.push(path); await oldGate; return new Response('boom', { status: 500 }); }
      return f.fetchFn(path, init);
    };
    const w = createTaxonomyVersions(wrapped);
    const oldLoad = w.load('safetyist').catch((e: unknown) => e);   // A: pending, will fail
    await w.load('safetyist', { fresh: true });                      // B: replaces A's entry and succeeds
    failOld(); await oldLoad;                                         // A fails now
    const gets = f.gets.length;
    await w.load('safetyist');                                        // B must still be cached
    expect(f.gets.length).toBe(gets);
    void v;
  });

  it('a pending entry is shared by a second caller even long after the TTL clock has passed (pending is not "done")', async () => {
    const f = fake(); const c = clock(); let release!: () => void; f.gate = new Promise<void>(r => { release = r; });
    const v = createTaxonomyVersions(f.fetchFn, { now: c.now });
    const first = v.load('skeptic');
    c.advance(READ_CACHE_TTL_MS + 1);                                // past the TTL measured from when the request STARTED
    const second = v.load('skeptic');
    release(); const [a, b] = await Promise.all([first, second]);
    expect(f.gets).toHaveLength(1);
    expect(b).toBe(a);
  });
});

describe('failures are never cached', () => {
  it('a failed load rejects every concurrent caller, and the next load asks again', async () => {
    const f = fake(); f.failNext = 1; const v = createTaxonomyVersions(f.fetchFn);
    const results = await Promise.allSettled([v.load('safetyist'), v.load('safetyist')]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(f.gets).toHaveLength(1);
    await expect(v.load('safetyist')).resolves.toEqual(f.body);
    expect(f.gets).toHaveLength(2);
  });

  it('an HTML login page is not cached either', async () => {
    const f = fake();
    const html = vi.fn(async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const v = createTaxonomyVersions(html);
    await expect(v.load('safetyist')).rejects.toBeTruthy();
    await expect(v.load('safetyist')).rejects.toBeTruthy();
    expect(html).toHaveBeenCalledTimes(2);
    void f;
  });
});

describe('clearReadCache (t/2097)', () => {
  it('drops every shared entry, so the next load goes to the network again', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await Promise.all(POVS.map(p => v.load(p)));
    expect(f.gets).toHaveLength(4);
    v.clearReadCache();
    await Promise.all(POVS.map(p => v.load(p)));
    expect(f.gets).toHaveLength(8);
  });

  it('does not touch the version cell an editor load set', async () => {
    const f = fake(); const v = createTaxonomyVersions(f.fetchFn);
    await v.loadForEdit('safetyist');
    v.clearReadCache();
    await v.save('safetyist', {});
    expect(f.puts).toBe(1);
    expect(f.ifMatch).toEqual(['"v1"']); // the editor load's ETag still rides the save
  });
});
