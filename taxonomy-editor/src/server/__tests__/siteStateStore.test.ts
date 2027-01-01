// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2426: the site-state module. Phase read/write order, adjacent phases together, repair, the no-fallback flag, the operator-written rule, conflicts. In-memory port; no Azure. */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RestError } from '@azure/storage-blob';
import {
  SiteState, SiteStateStore, parsePhases, SITE_STATE_STORES, STATE_UNREADABLE, STATE_PHASE_INVALID, STATE_OPERATOR_WRITTEN, STATE_BLOB_WRITE_FAILED, SHADOW_COMPARE_LIMIT_MS,
  type FileSide, type Phase, type StoreSpec,
} from '../storage/siteStateStore.js';
import { azureStatePort, MAX_STATE_BYTES, StateConflictError, type StateBlobPort } from '../storage/siteStatePort.js';
import { log } from '../logger.js';

class FakePort implements StateBlobPort {
  blobs = new Map<string, { text: string; etag: string }>();
  calls: string[] = [];
  downloads = 0;
  failRead = false;
  failWrite = false;
  private n = 0;
  async read(name: string) { this.calls.push('read'); if (this.failRead) throw new Error('blob down'); this.downloads++; const b = this.blobs.get(name); return b ? { ...b } : null; }
  async readIfChanged(name: string, etag: string) {
    this.calls.push('readIfChanged'); if (this.failRead) throw new Error('blob down');
    const b = this.blobs.get(name); if (!b) return null;
    if (b.etag === etag) return { notModified: true as const };
    this.downloads++; return { notModified: false as const, text: b.text, etag: b.etag };
  }
  async write(name: string, text: string, expected: string | null) {
    this.calls.push('write'); if (this.failWrite) throw new Error('blob write down');
    const cur = this.blobs.get(name);
    if ((expected === null && cur) || (expected !== null && cur?.etag !== expected)) throw new StateConflictError(name);
    const etag = `e${++this.n}`; this.blobs.set(name, { text, etag }); return { etag };
  }
}

class FakeFile implements FileSide {
  text: string | null;
  writes: string[] = [];
  failWrite = false;
  constructor(text: string | null = null, private readonly order?: string[]) { this.text = text; }
  async read() { this.order?.push('file.read'); return this.text; }
  async write(t: string) { this.order?.push('file.write'); if (this.failWrite) throw new Error('file down'); this.text = t; this.writes.push(t); }
}

const SERVER: StoreSpec = { name: 'feature-flags', writer: 'server' };
const SERVER_NOFB: StoreSpec = { name: 'admin-allowlist', writer: 'server', noFallback: true };
const OPERATOR: StoreSpec = { name: 'proxy-tiers', writer: 'operator' };
const OPERATOR_NOFB: StoreSpec = { name: 'authorized-users', writer: 'operator', noFallback: true };
const NAME = (s: StoreSpec) => `site-state/${s.name}/current.json`;
const mk = (spec: StoreSpec, phase: Phase, port: FakePort | null) => new SiteStateStore(spec, phase, port);
const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => { try { await p; return undefined; } catch (e) { return (e as { code?: string }).code; } };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined as never); });

describe('SITE_STATE_PHASES parsing: unknown, duplicate or out-of-range fails the start', () => {
  it('reads a valid list; absent means no entries (phase 0)', () => {
    expect([...parsePhases('feature-flags=2, runtime-config=0', SITE_STATE_STORES)]).toEqual([['feature-flags', 2], ['runtime-config', 0]]);
    expect(parsePhases(undefined, SITE_STATE_STORES).size).toBe(0);
    expect(parsePhases('', SITE_STATE_STORES).size).toBe(0);
  });
  it.each(['nope=1', 'feature-flags=6', 'feature-flags=x', 'feature-flags', 'feature-flags=1,feature-flags=2', '=1', 'Feature-Flags=1', 'feature-flags=10'])('refuses %s', (raw) => {
    expect(() => parsePhases(raw, SITE_STATE_STORES)).toThrow(/SITE_STATE_PHASES/);
    try { parsePhases(raw, SITE_STATE_STORES); } catch (e) { expect((e as { code?: string }).code).toBe(STATE_PHASE_INVALID); }
  });
  it('the module refuses an unknown store name at construction and at lookup, and a phase above 0 with no blob storage', () => {
    expect(() => new SiteState({ port: new FakePort(), phases: 'typo=1' })).toThrow(/unknown store/);
    expect(() => new SiteState({ port: null, phases: 'feature-flags=2' })).toThrow(/no blob storage/);
    expect(() => new SiteState({ port: new FakePort() }).store('typo')).toThrow(/no site-state store/);
    expect(new SiteState({ port: null, phases: 'feature-flags=0' }).store('feature-flags').phase).toBe(0);
  });
});

describe('no blob storage configured: a pass-through to the file, nothing logged', () => {
  it('reads and writes the file only, phase 0, and logs nothing', async () => {
    const s = new SiteState({ port: null }).store('feature-flags');
    const f = new FakeFile('a');
    const r = await s.read(f);
    expect(r).toEqual({ text: 'a', source: 'file', tag: undefined });
    await s.write('b', r, f);
    expect(f.text).toBe('b');
    expect(warn).not.toHaveBeenCalled();
    expect(s.counters).toMatchObject({ phase: 0, mismatches: 0, fallbacks: 0, blobErrors: 0 });
  });
});

describe('phases 0 and 1: the file only', () => {
  it.each([0, 1] as Phase[])('phase %i never touches the blob', async (phase) => {
    const port = new FakePort(); const f = new FakeFile('x');
    const s = mk(SERVER, phase, port);
    const r = await s.read(f); await s.write('y', r, f);
    expect(f.text).toBe('y'); expect(port.calls).toEqual([]);
  });
});

describe('phase 2: write the file then the blob; read the file with a shadow compare and a repair', () => {
  it('a write is file first, then the blob', async () => {
    const order: string[] = []; const port = new FakePort(); const f = new FakeFile('old', order);
    const s = mk(SERVER, 2, port);
    const r = await s.read(f); order.length = 0; port.calls.length = 0;
    await s.write('new', r, f);
    expect(order).toEqual(['file.write']);
    expect(port.blobs.get(NAME(SERVER))?.text).toBe('new');
  });
  it('a mismatch is counted and the blob is repaired FROM THE FILE (a server-written store)', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'stale', etag: 'z' });
    const s = mk(SERVER, 2, port);
    const r = await s.read(new FakeFile('current'));
    expect(r).toMatchObject({ text: 'current', source: 'file' });
    expect(port.blobs.get(NAME(SERVER))?.text).toBe('current');
    expect(s.counters).toMatchObject({ mismatches: 1, repairs: 1 });
  });
  it('an absent blob with a file is a mismatch and is created; an absent file never overwrites a blob', async () => {
    const port = new FakePort(); const s = mk(SERVER, 2, port);
    await s.read(new FakeFile('data')); expect(port.blobs.get(NAME(SERVER))?.text).toBe('data');
    const port2 = new FakePort(); port2.blobs.set(NAME(SERVER), { text: 'only-in-blob', etag: 'q' });
    const s2 = mk(SERVER, 2, port2); await s2.read(new FakeFile(null));
    expect(port2.blobs.get(NAME(SERVER))?.text).toBe('only-in-blob'); expect(s2.counters).toMatchObject({ mismatches: 1, repairs: 0 });
  });
  it('an OPERATOR-written store is only COUNTED: the stricter blob is never overwritten by an older file (Security t/2428#3)', async () => {
    const port = new FakePort(); port.blobs.set(NAME(OPERATOR_NOFB), { text: 'stricter-blob', etag: 'z' });
    const s = mk(OPERATOR_NOFB, 2, port);
    const r = await s.read(new FakeFile('older-file'));
    expect(r).toMatchObject({ text: 'older-file', source: 'file' });
    expect(port.blobs.get(NAME(OPERATOR_NOFB))).toEqual({ text: 'stricter-blob', etag: 'z' });
    expect(port.calls).not.toContain('write');
    expect(s.counters).toMatchObject({ mismatches: 1, repairs: 0 });
  });
  it('a blob failure never fails a phase 2 read or write: it is counted', async () => {
    const port = new FakePort(); port.failRead = true; port.failWrite = true;
    const s = mk(SERVER, 2, port); const f = new FakeFile('a');
    const r = await s.read(f); expect(r.text).toBe('a');
    await s.write('b', r, f); expect(f.text).toBe('b');
    expect(s.counters.blobErrors).toBeGreaterThanOrEqual(2);
  });
});

describe('phase 3: blob first; the file only as a counted fallback', () => {
  it('reads the blob, and writes the blob then the file', async () => {
    const order: string[] = []; const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'b1', etag: 'e0' });
    const f = new FakeFile('b1', order); const s = mk(SERVER, 3, port);
    const r = await s.read(f);
    expect(r).toEqual({ text: 'b1', source: 'blob', tag: 'e0' });
    const realWrite = port.write.bind(port); port.write = async (...a: Parameters<typeof realWrite>) => { order.push('blob.write'); return realWrite(...a); };
    order.length = 0;
    await s.write('b2', r, f);
    expect(order).toEqual(['blob.write', 'file.write']); // blob first, then the file
    expect(port.blobs.get(NAME(SERVER))?.text).toBe('b2'); expect(f.text).toBe('b2');
  });
  it('a blob read error falls back to the file with a count and a WARN (a store that may fall back)', async () => {
    const port = new FakePort(); port.failRead = true; const f = new FakeFile('from-file'); const s = mk(SERVER, 3, port);
    const r = await s.read(f);
    expect(r).toMatchObject({ text: 'from-file', source: 'file' });
    expect(s.counters).toMatchObject({ fallbacks: 1, blobErrors: 1 });
    expect(warn).toHaveBeenCalled();
    const calls = warn.mock.calls.map(c => c[0] as Record<string, unknown>);
    expect(calls.some(c => c.store === 'feature-flags' && c.event === 'fallbacks' && c.count === 1)).toBe(true);
  });
  it('an absent blob with file data is a fallback (counted); nothing anywhere is just empty', async () => {
    const port = new FakePort(); const s = mk(SERVER, 3, port);
    expect(await s.read(new FakeFile('data'))).toMatchObject({ text: 'data', source: 'file' }); expect(s.counters.fallbacks).toBe(1);
    expect(await s.read(new FakeFile(null))).toMatchObject({ text: null, source: 'blob', tag: null });
  });
  it('a NO-FALLBACK store never reads the file for data: an unreadable blob is its unreadable case', async () => {
    const port = new FakePort(); port.failRead = true; const f = new FakeFile('older-file-with-revoked-access');
    const s = mk(SERVER_NOFB, 3, port);
    expect(await codeOf(s.read(f))).toBe(STATE_UNREADABLE);
    expect(s.counters.fallbacks).toBe(0);
  });
  it('a NO-FALLBACK store in phase 3 is blob-authoritative: a revocation-order read (blob stricter than the file) serves the blob, counted not thrown', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER_NOFB), { text: 'revoked', etag: 'e1' });
    const s = mk(SERVER_NOFB, 3, port);
    expect(await s.read(new FakeFile('still-has-access'))).toEqual({ text: 'revoked', source: 'blob', tag: 'e1' });
    expect(s.counters.mismatches).toBe(1); expect(s.counters.fallbacks).toBe(0);
    expect(await s.read(new FakeFile('revoked'))).toEqual({ text: 'revoked', source: 'blob', tag: 'e1' });
    expect(s.counters.mismatches).toBe(1);
  });
  it('t/2429#125: phase 3 and 4 log one compareEqual line when the two copies match, none when they differ', async () => {
    const info = vi.spyOn(log.server, 'info').mockImplementation(() => undefined as never);
    const lines = () => info.mock.calls.filter(c => (c[0] as { event?: string }).event === 'compareEqual').length;
    for (const phase of [3, 4] as Phase[]) {
      info.mockClear();
      const port = new FakePort(); port.blobs.set(NAME(SERVER_NOFB), { text: 'a', etag: 'e1' });
      const s = mk(SERVER_NOFB, phase, port);
      await s.read(new FakeFile('other'));
      expect(lines(), `phase ${phase} differing`).toBe(0);
      await s.read(new FakeFile('a')); await s.read(new FakeFile('a'));
      expect(lines(), `phase ${phase} equal`).toBe(1);
    }
    info.mockRestore();
  });
  it('a NO-FALLBACK store in phase 3 after a failed file write keeps serving the blob; an unreadable file is only counted; an absent blob with file data still throws', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER_NOFB), { text: 'a', etag: 'e1' });
    const s = mk(SERVER_NOFB, 3, port); const f = new FakeFile('a');
    const r = await s.read(f); f.failWrite = true;
    await s.write('b', r, f);
    expect(port.blobs.get(NAME(SERVER_NOFB))?.text).toBe('b'); expect(s.counters.fileWriteErrors).toBe(1);
    expect(await s.read(f)).toMatchObject({ text: 'b', source: 'blob' }); expect(s.counters.mismatches).toBe(1);
    const unreadable = new FakeFile('b'); unreadable.read = async () => { throw new Error('share down'); };
    expect(await s.read(unreadable)).toMatchObject({ text: 'b', source: 'blob' });
    expect(await codeOf(mk(SERVER_NOFB, 3, new FakePort()).read(new FakeFile('data')))).toBe(STATE_UNREADABLE);
  });
  it('phase 3 has NO write fallback: a blob write failure throws STATE_BLOB_WRITE_FAILED and the file is unchanged, for every store', async () => {
    for (const spec of [SERVER, SERVER_NOFB]) {
      const port = new FakePort(); port.blobs.set(NAME(spec), { text: 'a', etag: 'e1' }); const f = new FakeFile('a'); const s = mk(spec, 3, port);
      const r = await s.read(f); port.failWrite = true;
      expect(await codeOf(s.write('b', r, f)), spec.name).toBe(STATE_BLOB_WRITE_FAILED);
      expect(f.text).toBe('a'); expect(f.writes).toEqual([]); expect(s.counters.fallbacks).toBe(0);
    }
  });
  it('phase 3 and 4 serve a readable blob for EVERY store whatever the file holds, counting the advisory compare; an unreadable file is only counted', async () => {
    for (const phase of [3, 4] as Phase[]) {
      const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'blob', etag: 'e1' }); const s = mk(SERVER, phase, port);
      expect(await s.read(new FakeFile('other'))).toEqual({ text: 'blob', source: 'blob', tag: 'e1' });
      expect(s.counters).toMatchObject({ mismatches: 1, compares: 1 });
      const down = new FakeFile('x'); down.read = async () => { throw new Error('share down'); };
      expect(await s.read(down)).toMatchObject({ text: 'blob' }); expect(s.counters.mismatches).toBe(1);
    }
  });
});

describe('counters: the exit rule is readable (t/2426#9)', () => {
  it('three phase 2 writes then three reads give writes=3, compares>=3, repairs=0, dualWrites=3, no WARN', async () => {
    const info = vi.spyOn(log.server, 'info').mockImplementation(() => undefined as never);
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'v0', etag: 'e0' }); const f = new FakeFile('v0'); const s = mk(SERVER, 2, port);
    let r = await s.read(f);
    for (const v of ['v1', 'v2', 'v3']) { await s.write(v, r, f); r = await s.read(f); }
    await s.read(f); await s.read(f);
    expect(s.counters).toMatchObject({ writes: 3, dualWrites: 3, repairs: 0, mismatches: 0 });
    expect(s.counters.compares).toBeGreaterThanOrEqual(3);
    expect(info.mock.calls.filter(c => (c[0] as { event?: string }).event === 'dualWrites')).toHaveLength(3);
    expect(warn.mock.calls.filter(c => String(c[1]).includes('repair') || String(c[1]).includes('dual'))).toEqual([]);
  });
  it('a read that finds drift is a repair (WARNed); a phase 3 write counts as a write only', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'stale', etag: 'z' }); const s = mk(SERVER, 2, port);
    await s.read(new FakeFile('current'));
    expect(s.counters).toMatchObject({ repairs: 1, dualWrites: 0, writes: 0 });
    const s3 = mk(SERVER, 3, port); const f = new FakeFile('current'); await s3.write('n', await s3.read(f), f);
    expect(s3.counters).toMatchObject({ writes: 1, dualWrites: 0, repairs: 0 });
  });
  it('a store at a phase above 0 with no blob port is refused by the class itself', () => {
    expect(() => mk(SERVER, 2, null)).toThrow(/no blob storage/);
  });
});

describe('phases 4 and 5', () => {
  it('phase 4: a blob failure is an error, never the file; a write is blob then file; a failed file write is counted, not thrown', async () => {
    const port = new FakePort(); port.failRead = true; const f = new FakeFile('x');
    expect(await codeOf(mk(SERVER, 4, port).read(f))).toBe(STATE_UNREADABLE);
    const port2 = new FakePort(); port2.blobs.set(NAME(SERVER), { text: 'x', etag: 'e1' }); const s = mk(SERVER, 4, port2);
    const f2 = new FakeFile('x'); const r = await s.read(f2); f2.failWrite = true;
    await s.write('y', r, f2); expect(port2.blobs.get(NAME(SERVER))?.text).toBe('y'); expect(s.counters.fileWriteErrors).toBe(1);
    port2.failWrite = true; expect(await codeOf(s.write('z', await s.read(f2), f2))).toBe(STATE_BLOB_WRITE_FAILED);
  });
  it('phase 4: an absent blob while the file has data is unreadable (the seed did not happen)', async () => {
    expect(await codeOf(mk(SERVER, 4, new FakePort()).read(new FakeFile('data')))).toBe(STATE_UNREADABLE);
  });
  it('phase 5: the blob only. The file is neither read nor written', async () => {
    const order: string[] = []; const port = new FakePort(); const f = new FakeFile('file', order); const s = mk(SERVER, 5, port);
    const r = await s.read(f); expect(r).toEqual({ text: null, source: 'blob', tag: null });
    await s.write('v1', r, f); expect(port.blobs.get(NAME(SERVER))?.text).toBe('v1'); expect(order).toEqual([]);
  });
});

describe('adjacent phases run together (two revisions during a deploy); two apart do not', () => {
  const pair = async (writer: Phase, reader: Phase) => {
    const port = new FakePort(); const f = new FakeFile('v0');
    // the data exists in both copies from the seed on, as in production
    port.blobs.set(NAME(SERVER), { text: 'v0', etag: 'e0' });
    const w = mk(SERVER, writer, port); const rd = mk(SERVER, reader, port);
    const wr = await w.read(f); await w.write('v1', wr, f);
    return (await rd.read(f)).text;
  };
  for (let p = 0; p < 5; p++) {
    it(`phases ${p} and ${p + 1} agree in both orders: what one writes the other reads`, async () => {
      expect(await pair(p as Phase, (p + 1) as Phase)).toBe('v1');
      expect(await pair((p + 1) as Phase, p as Phase)).toBe('v1');
    });
  }
  it('phases two apart do NOT: a phase 1 writer is invisible to a phase 3 reader, which is why one step per release is the rule', async () => {
    expect(await pair(1, 3)).toBe('v0'); // the stale blob
  });
});

describe('conditional writes: a write is against the version that was read', () => {
  it('the second of two writers from the same read is refused (StateConflictError) and counted; a retry from a fresh read succeeds', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'a', etag: 'e0' });
    const f = new FakeFile('a'); const s = mk(SERVER, 4, port);
    const r1 = await s.read(f); const r2 = await s.read(f);
    await s.write('first', r1, f);
    await expect(s.write('second', r2, f)).rejects.toBeInstanceOf(StateConflictError);
    expect(s.counters.conflicts).toBe(1); expect(port.blobs.get(NAME(SERVER))?.text).toBe('first');
    await s.write('second', await s.read(f), f); expect(port.blobs.get(NAME(SERVER))?.text).toBe('second');
  });
  it('a blob that did not exist is created only if it still does not (tag null)', async () => {
    const port = new FakePort(); const f = new FakeFile(null); const s = mk(SERVER, 4, port);
    const r1 = await s.read(f); const r2 = await s.read(f); expect(r1.tag).toBeNull();
    await s.write('one', r1, f);
    await expect(s.write('two', r2, f)).rejects.toBeInstanceOf(StateConflictError);
  });
  it('after a file fallback the version is unknown (undefined): the write learns it from a fresh read', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'a', etag: 'e0' });
    const f = new FakeFile('a'); const s = mk(SERVER, 3, port);
    await s.write('b', { text: 'a', source: 'file', tag: undefined }, f);
    expect(port.blobs.get(NAME(SERVER))?.text).toBe('b');
  });
});

describe('refresh: an unchanged blob is not downloaded again', () => {
  it('returns the same read while the ETag matches, and the new content when it changed', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'a', etag: 'e1' });
    const f = new FakeFile('a'); const s = mk(SERVER, 4, port);
    const r1 = await s.read(f); const before = port.downloads;
    expect(await s.refresh(r1, f)).toBe(r1); expect(port.downloads).toBe(before);
    port.blobs.set(NAME(SERVER), { text: 'b', etag: 'e2' });
    expect(await s.refresh(r1, f)).toEqual({ text: 'b', source: 'blob', tag: 'e2' });
  });
  it('below phase 3 a refresh is an ordinary read; a failed refresh meets the store\'s rule on the full read', async () => {
    const port = new FakePort(); const f = new FakeFile('a');
    expect(await mk(SERVER, 1, port).refresh({ text: 'a', source: 'file', tag: undefined }, f)).toMatchObject({ text: 'a' });
    port.blobs.set(NAME(SERVER_NOFB), { text: 'a', etag: 'e1' }); const s = mk(SERVER_NOFB, 3, port);
    const r = await s.read(f); port.failRead = true;
    expect(await codeOf(s.refresh(r, f))).toBe(STATE_UNREADABLE);
  });
});

describe('operator-written stores: the server never writes, repairs or seeds them (Security t/2428#3)', () => {
  it.each([0, 1, 2, 3, 4, 5] as Phase[])('phase %i: write and seed are refused with STATE_OPERATOR_WRITTEN, before any blob or file access', async (phase) => {
    const port = new FakePort(); const f = new FakeFile('x'); const s = mk(OPERATOR, phase, port);
    expect(await codeOf(s.write('y', { text: 'x', source: 'file', tag: undefined }, f))).toBe(STATE_OPERATOR_WRITTEN);
    expect(await codeOf(s.seed(f))).toBe(STATE_OPERATOR_WRITTEN);
    expect(f.writes).toEqual([]); expect(port.calls).toEqual([]);
  });
  it('the registry marks exactly authorized-users, role-records and proxy-tiers as operator-written, and the three authorization stores as no-fallback', () => {
    expect(SITE_STATE_STORES.filter(s => s.writer === 'operator').map(s => s.name).sort()).toEqual(['authorized-users', 'proxy-tiers', 'role-records']);
    expect(SITE_STATE_STORES.filter(s => s.noFallback).map(s => s.name).sort()).toEqual(['admin-allowlist', 'authorized-users', 'role-records']);
  });
});

describe('counters and WARNs', () => {
  it('one WARN on the 1st, 2nd, 4th, 8th occurrence naming the store and the count; the counter keeps counting', async () => {
    const port = new FakePort(); port.failRead = true; const s = mk(SERVER, 3, port); const f = new FakeFile('x');
    for (let i = 0; i < 5; i++) await s.read(f);
    expect(s.counters.fallbacks).toBe(5);
    const counts = warn.mock.calls.map(c => c[0] as Record<string, unknown>).filter(c => c.event === 'fallbacks').map(c => c.count);
    expect(counts).toEqual([1, 2, 4]);
  });
  it('the module reports every store\'s phase and counters for the admin view', () => {
    const m = new SiteState({ port: new FakePort(), phases: 'feature-flags=2' });
    const all = m.counters(); expect(all.length).toBe(SITE_STATE_STORES.length);
    expect(all.find(c => c.store === 'feature-flags')?.phase).toBe(2); expect(all.find(c => c.store === 'runtime-config')?.phase).toBe(0);
  });
});

describe('seed (phase 1, an operator copy of a server-written store)', () => {
  it('copies, then reports already / differs / missing-file; never overwrites', async () => {
    const port = new FakePort(); const s = mk(SERVER, 1, port);
    expect(await s.seed(new FakeFile(null))).toBe('missing-file');
    expect(await s.seed(new FakeFile('data'))).toBe('copied'); expect(port.blobs.get(NAME(SERVER))?.text).toBe('data');
    expect(await s.seed(new FakeFile('data'))).toBe('already');
    expect(await s.seed(new FakeFile('other'))).toBe('differs'); expect(port.blobs.get(NAME(SERVER))?.text).toBe('data');
  });
  it('a read-back that does not match is an error', async () => {
    const port = new FakePort(); const orig = port.read.bind(port); let n = 0;
    port.read = async (name: string) => { n++; return n === 1 ? null : (await orig(name) ? { text: 'corrupted', etag: 'x' } : null); };
    expect(await codeOf(mk(SERVER, 1, port).seed(new FakeFile('data')))).toBe(STATE_UNREADABLE);
  });
});

describe('blob names and the Azure port', () => {
  it('a name is site-state/<store>/<key>; a key that is not a plain name (or is over 128 characters) is refused', async () => {
    const port = new FakePort(); const s = mk(SERVER, 4, port);
    await s.write('v', { text: null, source: 'blob', tag: null }, new FakeFile(null));
    expect([...port.blobs.keys()]).toEqual(['site-state/feature-flags/current.json']);
    for (const bad of ['../x', 'a/b', '', 'a\\b', '.hidden', 'k'.repeat(129)]) expect(await codeOf(s.read(new FakeFile(null), bad)), bad).toBe(STATE_PHASE_INVALID);
  });
  const fakeContainer = (behaviour: { uploadErr?: number; downloadErr?: number; code?: string; contentLength?: number; bigBody?: boolean }) => ({
    getBlockBlobClient: () => ({
      upload: async () => { if (behaviour.uploadErr) throw new RestError('x', { statusCode: behaviour.uploadErr, code: behaviour.code }); return { etag: '"new"' }; },
      download: async () => { if (behaviour.downloadErr) throw new RestError('x', { statusCode: behaviour.downloadErr, code: behaviour.code }); return { etag: '"e"', contentLength: behaviour.contentLength, readableStreamBody: (async function* () { yield behaviour.bigBody ? Buffer.alloc(MAX_STATE_BYTES + 1) : Buffer.from('hello'); })() }; },
    }),
  });
  it('the Azure port maps 412 and 409 on a write to StateConflictError, 404 to absent, 304 to notModified, and rethrows anything else', async () => {
    await expect(azureStatePort(fakeContainer({ uploadErr: 412 }) as never).write('n', 't', '"e"')).rejects.toBeInstanceOf(StateConflictError);
    await expect(azureStatePort(fakeContainer({ uploadErr: 409, code: 'BlobAlreadyExists' }) as never).write('n', 't', null)).rejects.toBeInstanceOf(StateConflictError);
    await expect(azureStatePort(fakeContainer({ uploadErr: 500 }) as never).write('n', 't', null)).rejects.toBeInstanceOf(RestError);
    expect(await azureStatePort(fakeContainer({ downloadErr: 404, code: 'BlobNotFound' }) as never).read('n')).toBeNull();
    // a missing CONTAINER (or any other 404) is a failure, never an absent blob
    await expect(azureStatePort(fakeContainer({ downloadErr: 404, code: 'ContainerNotFound' }) as never).read('n')).rejects.toBeInstanceOf(RestError);
    await expect(azureStatePort(fakeContainer({ downloadErr: 404 }) as never).read('n')).rejects.toBeInstanceOf(RestError);
    // a 409 that is not BlobAlreadyExists (a lease, an immutability policy) is not a retryable conflict
    await expect(azureStatePort(fakeContainer({ uploadErr: 409, code: 'LeaseIdMissing' }) as never).write('n', 't', null)).rejects.toBeInstanceOf(RestError);
    // a blob over the cap is refused, by its declared length and by what actually streams
    await expect(azureStatePort(fakeContainer({ contentLength: MAX_STATE_BYTES + 1 }) as never).read('n')).rejects.toBeInstanceOf(RangeError);
    await expect(azureStatePort(fakeContainer({ bigBody: true }) as never).read('n')).rejects.toBeInstanceOf(RangeError);
    expect(await azureStatePort(fakeContainer({ downloadErr: 304 }) as never).readIfChanged('n', '"e"')).toEqual({ notModified: true });
    await expect(azureStatePort(fakeContainer({ downloadErr: 503 }) as never).read('n')).rejects.toBeInstanceOf(RestError);
    expect(await azureStatePort(fakeContainer({}) as never).read('n')).toEqual({ text: 'hello', etag: '"e"' });
    expect(await azureStatePort(fakeContainer({}) as never).write('n', 't', null)).toEqual({ etag: '"new"' });
  });
});

describe('phase 2: a slow blob does not hold up a read (t/3633)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** A port whose blob reads wait until the test releases them. */
  function slowPort(): { port: FakePort; release: () => Promise<void> } {
    const port = new FakePort();
    const real = port.read.bind(port);
    const waiting: (() => void)[] = [];
    port.read = async (name: string) => { await new Promise<void>((r) => waiting.push(r)); return real(name); };
    return { port, release: async () => { port.read = real; waiting.splice(0).forEach((r) => r()); await vi.advanceTimersByTimeAsync(0); } };
  }
  const answeredBy = async <T>(p: Promise<T>, ms: number): Promise<T | 'still waiting'> => {
    let got: T | 'still waiting' = 'still waiting';
    void p.then((v) => { got = v; });
    await vi.advanceTimersByTimeAsync(ms);
    return got;
  };

  it('a blob read that never answers: the file comes back at the limit, and the delay is counted', async () => {
    const { port } = slowPort(); const s = mk(SERVER, 2, port);
    const read = s.read(new FakeFile('list'));
    expect(await answeredBy(read, SHADOW_COMPARE_LIMIT_MS - 1)).toBe('still waiting');
    expect(await answeredBy(read, 1)).toMatchObject({ text: 'list', source: 'file' });
    expect(s.counters).toMatchObject({ blobErrors: 1, compares: 0, mismatches: 0 });
  });

  it('an answer that arrives late is dropped: no compare, no repair over a newer copy', async () => {
    const { port, release } = slowPort(); const s = mk(SERVER, 2, port);
    port.blobs.set(NAME(SERVER), { text: 'newer', etag: 'z' });
    const read = s.read(new FakeFile('older'));
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS);
    await read; await release();
    expect(port.blobs.get(NAME(SERVER))!.text).toBe('newer');
    expect(s.counters).toMatchObject({ blobErrors: 1, compares: 0, mismatches: 0, repairs: 0 });
  });

  it('a repair still in flight at the limit is not retried when another write has gone in', async () => {
    const port = new FakePort(); const s = mk(SERVER, 2, port);
    port.blobs.set(NAME(SERVER), { text: 'stale', etag: 'z' });
    const real = port.write.bind(port);
    let release!: () => void;
    let writes = 0;
    port.write = async (name: string, text: string, expected: string | null) => {
      if (++writes === 1) { await new Promise<void>((r) => { release = r; }); port.blobs.set(name, { text: 'newer', etag: 'n' }); }
      return real(name, text, expected);
    };
    const read = s.read(new FakeFile('older'));
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS);
    expect((await read).text).toBe('older');
    release(); await vi.advanceTimersByTimeAsync(0);
    expect(writes).toBe(1);
    expect(port.blobs.get(NAME(SERVER))!.text).toBe('newer');
    expect(s.counters).toMatchObject({ mismatches: 1, conflicts: 1, repairs: 0 });
  });
});

describe('phase 3: a hung file share does not hold up a blob read (t/2429)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('a file read that never answers: the blob comes back at the limit, counted; a late answer changes nothing', async () => {
    for (const spec of [SERVER, SERVER_NOFB, OPERATOR, OPERATOR_NOFB]) {
      const port = new FakePort(); port.blobs.set(NAME(spec), { text: 'blob', etag: 'e1' }); const s = mk(spec, 3, port);
      const file = new FakeFile(); let answer: (text: string) => void = () => {};
      file.read = () => new Promise<string>((resolve) => { answer = resolve; });
      let got: unknown = 'still waiting';
      void s.read(file).then((v) => { got = v; });
      await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS - 1);
      expect(got, spec.name).toBe('still waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(got, spec.name).toEqual({ text: 'blob', source: 'blob', tag: 'e1' });
      answer('something else');
      await vi.advanceTimersByTimeAsync(0);
      expect(s.counters).toMatchObject({ fileWriteErrors: 1, compares: 0, mismatches: 0 });
    }
  });

  it('a file answer in time counts no timeout, even once the limit has passed', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'blob', etag: 'e1' }); const s = mk(SERVER, 3, port);
    await s.read(new FakeFile('blob'));
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS * 2);
    expect(s.counters).toMatchObject({ fileWriteErrors: 0, compares: 1 });
  });

  it('a file read that fails after the limit is counted once, not twice', async () => {
    const port = new FakePort(); port.blobs.set(NAME(SERVER), { text: 'blob', etag: 'e1' }); const s = mk(SERVER, 3, port);
    const file = new FakeFile(); let fail: (err: Error) => void = () => {};
    file.read = () => new Promise<string>((_, reject) => { fail = reject; });
    const read = s.read(file);
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS);
    await read;
    fail(new Error('share down'));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.counters.fileWriteErrors).toBe(1);
  });
});

describe('phase 3+: a hung file share behind an absent blob (t/3852)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const hung = () => { const file = new FakeFile(); file.read = () => new Promise<string>(() => {}); return file; };
  const settled = (p: Promise<unknown>) => { const got: { value: unknown } = { value: 'still waiting' }; void p.then((v) => { got.value = v; }, (e: unknown) => { got.value = e; }); return got; };

  it('a no-fallback store refuses the read at the limit, marked as a known-absent blob', async () => {
    for (const phase of [3, 4] as Phase[]) {
      for (const spec of [SERVER_NOFB, OPERATOR_NOFB]) {
        const s = mk(spec, phase, new FakePort()); const got = settled(s.read(hung()));
        await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS - 1);
        expect(got.value, spec.name).toBe('still waiting');
        await vi.advanceTimersByTimeAsync(1);
        expect(got.value, spec.name).toMatchObject({ code: STATE_UNREADABLE, blobAbsent: true });
        expect(s.counters).toMatchObject({ fileWriteErrors: 1, fallbacks: 0 });
      }
    }
  });

  it('a file that answers in time is unchanged: nothing anywhere is empty, and no timeout is counted', async () => {
    const s = mk(SERVER_NOFB, 3, new FakePort());
    expect(await s.read(new FakeFile(null))).toEqual({ text: null, source: 'blob', tag: null });
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS * 2);
    expect(s.counters.fileWriteErrors).toBe(0);
  });

  it('from phase 4 a store that may fall back is refused at the limit too (t/3943)', async () => {
    for (const spec of [SERVER, OPERATOR]) {
      const s = mk(spec, 4, new FakePort()); const got = settled(s.read(hung()));
      await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS - 1);
      expect(got.value, spec.name).toBe('still waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(got.value, spec.name).toMatchObject({ code: STATE_UNREADABLE, blobAbsent: true });
      expect(s.counters).toMatchObject({ fileWriteErrors: 1, fallbacks: 0 });
    }
  });

  it('a store that may fall back still waits for the file at phase 3, which is what it serves', async () => {
    const s = mk(SERVER, 3, new FakePort()); const file = new FakeFile(); let answer: (text: string) => void = () => {};
    file.read = () => new Promise<string>((resolve) => { answer = resolve; });
    const got = settled(s.read(file));
    await vi.advanceTimersByTimeAsync(SHADOW_COMPARE_LIMIT_MS * 3);
    expect(got.value).toBe('still waiting');
    answer('list'); await vi.advanceTimersByTimeAsync(0);
    expect(got.value).toMatchObject({ text: 'list', source: 'file' });
  });
});
