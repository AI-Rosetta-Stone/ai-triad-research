// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/3026 (TL t/3026#2): anonymous data with no usable date is dated when a sweep first finds it and expires from then; what cannot be read is kept and reported. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const U1 = vi.hoisted(() => '11111111-1111-4111-8111-111111111111');
const U2 = vi.hoisted(() => '22222222-2222-4222-8222-222222222222');
const h = vi.hoisted(() => ({ warn: vi.fn(), files: new Map<string, string>() }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), log: { server: { info: vi.fn(), debug: vi.fn(), warn: h.warn, error: vi.fn() } } }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    listDirectory: async () => [U1, U2],
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/').split('anon-oped/')[1]!) ?? null,
    writeFile: async (p: string, text: string) => { h.files.set(p.replace(/\\/g, '/').split('anon-oped/')[1]!, text); },
    deleteFile: async (p: string) => { h.files.delete(p.replace(/\\/g, '/').split('anon-oped/')[1]!); },
  }),
}));

import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import { sweepExpiredAnonOpedSets, resetAnonOpedSweepCursorForTests, getAnonOpEdRetentionMs } from '../storage/opedStore.js';

const warned = (text: string) => h.warn.mock.calls.filter((c) => String(c[1]).includes(text));
const START = new Date('2026-12-23T12:00:00Z').getTime();

/** The store starts a sweep of its own when it is built (t/1025). A test that then seeds the directory waits for that sweep first, or it can date the
 *  seeded session itself and report it after the test has looked (t/3585). */
async function storeAfterBootSweep(opts: ConstructorParameters<typeof AnonymousSessionStore>[0]): Promise<AnonymousSessionStore> {
  const sweep = vi.spyOn(AnonymousSessionStore.prototype, 'cleanup');
  const store = new AnonymousSessionStore(opts);
  await sweep.mock.results[0]!.value;
  sweep.mockRestore();
  return store;
}

describe('anonymous sessions with no usable date (t/3026)', () => {
  const TTL = 10_000;
  let baseDir: string;
  let store: AnonymousSessionStore;
  const dir = (name: string) => path.join(baseDir, name);
  const add = (name: string) => { fs.mkdirSync(dir(name)); fs.writeFileSync(path.join(dir(name), '.last-access'), 'garbage'); };
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    h.warn.mockClear();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-age-'));
    store = await storeAfterBootSweep({ baseDir, maxSessions: 10, sessionTtlMs: TTL, maxSessionSizeBytes: 1024, cleanupIntervalMs: 3_600_000 });
  });
  afterEach(() => { vi.useRealTimers(); fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  it('survives the first sweep, is deleted after the retention period, and leaves the marker alone', async () => {
    add('s1');
    await store.cleanup();
    expect(fs.readFileSync(path.join(dir('s1'), '.first-seen'), 'utf8')).toBe(String(START));
    expect(fs.readFileSync(path.join(dir('s1'), '.last-access'), 'utf8')).toBe('garbage');
    expect(warned('no usable date')[0]![0]).toEqual({ newlyDated: 1 });
    vi.setSystemTime(START + TTL);
    await store.cleanup();
    expect(fs.existsSync(dir('s1'))).toBe(true);
    vi.setSystemTime(START + TTL + 1);
    await store.cleanup();
    expect(fs.existsSync(dir('s1'))).toBe(false);
  });

  it('is kept when its owner uses it in between, which gives it a real date', async () => {
    add('s2');
    await store.cleanup();
    vi.setSystemTime(START + TTL - 1);
    await store.saveDebateComments('s2', 'd1', { a: 1 });
    expect(fs.existsSync(path.join(dir('s2'), '.first-seen'))).toBe(false);
    vi.setSystemTime(START + TTL + 5);
    await store.cleanup();
    expect(fs.existsSync(dir('s2'))).toBe(true);
  });
});

describe('an old first-seen time cannot expire an active session or set (t/3026)', () => {
  const TTL = 10_000;
  let baseDir: string;
  let store: AnonymousSessionStore;
  const at = (file: string) => path.join(baseDir, 's3', file);
  beforeEach(async () => {
    h.files.clear();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-stale-'));
    store = await storeAfterBootSweep({ baseDir, maxSessions: 10, sessionTtlMs: TTL, maxSessionSizeBytes: 1024, cleanupIntervalMs: 3_600_000 });
    fs.mkdirSync(path.join(baseDir, 's3'));
    fs.writeFileSync(at('.first-seen'), String(Date.now() - TTL * 5));
  });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  it('the sweep removes it from a session with a valid marker, so a later torn marker starts again', async () => {
    fs.writeFileSync(at('.last-access'), String(Date.now()));
    await store.cleanup();
    expect(fs.existsSync(at('.first-seen'))).toBe(false);
    fs.writeFileSync(at('.last-access'), '');
    await store.cleanup();
    expect(fs.existsSync(path.join(baseDir, 's3'))).toBe(true);
  });

  it('the owner\'s access removes it even when the marker write fails', async () => {
    const real = fs.promises.writeFile.bind(fs.promises);
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (p, data, opts) => {
      if (String(p).endsWith('.last-access')) throw new Error('disk');
      return real(p, data, opts);
    });
    await store.saveDebateComments('s3', 'd1', { a: 1 });
    expect(fs.existsSync(at('.first-seen'))).toBe(false);
  });

  it('the sweep removes it from a dated op-ed set', async () => {
    resetAnonOpedSweepCursorForTests();
    h.files.set(`${U1}/_index.json`, JSON.stringify([{ set_id: 'a' }]));
    h.files.set(`${U1}/oped-set-a.json`, JSON.stringify({ set_id: 'a', created_at: new Date().toISOString() }));
    h.files.set(`${U1}/oped-set-a.json.first-seen`, '2020-01-01T00:00:00.000Z');
    await expect(sweepExpiredAnonOpedSets()).resolves.toMatchObject({ setsDeleted: 0 });
    expect(h.files.has(`${U1}/oped-set-a.json.first-seen`)).toBe(false);
  });
});

describe('anonymous op-ed sets with no usable date (t/3026)', () => {
  const set = (u: string, id: string) => `${u}/oped-set-${id}.json`;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    h.warn.mockClear(); h.files.clear(); resetAnonOpedSweepCursorForTests();
    h.files.set(`${U1}/_index.json`, JSON.stringify([{ set_id: 'a' }]));
    h.files.set(set(U1, 'a'), JSON.stringify({ set_id: 'a' }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it('survives the first sweep, is deleted after the retention period, and the set is never rewritten', async () => {
    await expect(sweepExpiredAnonOpedSets()).resolves.toMatchObject({ setsDeleted: 0 });
    expect(h.files.get(`${set(U1, 'a')}.first-seen`)).toBe(new Date(START).toISOString());
    expect(h.files.get(set(U1, 'a'))).toBe(JSON.stringify({ set_id: 'a' }));
    vi.setSystemTime(START + getAnonOpEdRetentionMs() + 1);
    resetAnonOpedSweepCursorForTests();
    await expect(sweepExpiredAnonOpedSets()).resolves.toMatchObject({ setsDeleted: 1 });
    expect([...h.files.keys()]).toEqual([]);
  });

  it('a real date on the set outranks the first-seen time', async () => {
    await sweepExpiredAnonOpedSets();
    vi.setSystemTime(START + getAnonOpEdRetentionMs() + 1);
    h.files.set(set(U1, 'a'), JSON.stringify({ set_id: 'a', last_accessed_at: new Date().toISOString() }));
    await expect(sweepExpiredAnonOpedSets()).resolves.toMatchObject({ setsDeleted: 0 });
    expect(h.files.has(set(U1, 'a'))).toBe(true);
  });

  it('a set or an index that cannot be read is kept and counted', async () => {
    h.files.set(set(U1, 'a'), '{not json');
    h.files.set(`${U2}/_index.json`, '{not json');
    await sweepExpiredAnonOpedSets();
    vi.setSystemTime(START + getAnonOpEdRetentionMs() * 10);
    await expect(sweepExpiredAnonOpedSets()).resolves.toMatchObject({ setsDeleted: 0 });
    expect(h.files.has(set(U1, 'a'))).toBe(true);
    expect(warned('cannot read')[0]![0]).toEqual({ dirsScanned: 2, unreadableSets: 1, corruptIndexes: 1 });
  });

  it('says nothing when every entry is dated', async () => {
    h.files.set(`${U1}/_index.json`, JSON.stringify([{ set_id: 'a', created_at: new Date().toISOString() }]));
    await sweepExpiredAnonOpedSets();
    expect(h.warn).not.toHaveBeenCalled();
  });
});
