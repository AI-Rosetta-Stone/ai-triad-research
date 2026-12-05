// @vitest-environment node
// t/1198: the library listed the same debate id twice (prod: 959fab38). The debate index is a read-modify-write file, so two concurrent
// first saves of a new id could each append it. The listing must show one row per id, and concurrent saves must not duplicate.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { _store, mockBackend } = vi.hoisted(() => {
  const _store = new Map<string, string>();
  const mockBackend = {
    backendName: 'test-mock',
    // a tick of latency so concurrent read-modify-write cycles genuinely interleave
    readFile: vi.fn(async (p: string) => { await new Promise(r => setTimeout(r, 2)); return _store.get(p) ?? null; }),
    writeFile: vi.fn(async (p: string, c: string) => { await new Promise(r => setTimeout(r, 2)); _store.set(p, c); }),
    deleteFile: vi.fn(async (p: string) => { _store.delete(p); }),
    listDirectory: vi.fn(async () => [..._store.keys()].map(k => k.split(/[\\/]/).pop()!)),
    fileExists: vi.fn(async (p: string) => _store.has(p)),
    readBinaryFile: vi.fn(), writeBinaryFile: vi.fn(),
  };
  return { _store, mockBackend };
});

vi.mock('../config.js', () => ({ resolveDataPath: (rel: string) => `/data/${rel}`, getDataRoot: () => '/data' }));
vi.mock('../logger.js', () => ({ log: { server: { info: vi.fn(), warn: vi.fn() } } }));
vi.mock('../security/userContext.js', () => ({
  getStorageUserId: vi.fn(() => 'user-1'),
  isAnonymousUser: vi.fn(() => false),
  getCurrentUserId: vi.fn(() => 'user-1'),
}));
vi.mock('../security/quotas.js', () => ({ checkQuota: vi.fn(() => ({ allowed: true, resource: 'debates', current: 0, limit: 100 })) }));
vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => mockBackend,
  assertSafeId: (v: string) => { if (!v || !/^[a-zA-Z0-9_-]+$/.test(v)) throw new Error('bad id'); },
  getAnonStore: vi.fn(() => null),
}));

import path from 'path';
import { dedupeDebateEntries, listDebateSessionsMeta, saveDebateSession } from '../storage/debateStore.js';

const DIR = path.join('/data', 'users/user-1/debates');
const INDEX = path.join(DIR, '_index.json');
const row = (id: string, updated_at: string, extra: Record<string, unknown> = {}) =>
  ({ id, title: `t-${id}`, created_at: '2026-11-01T00:00:00Z', updated_at, phase: 'closed', turn_count: 3, ...extra });

beforeEach(() => { _store.clear(); vi.clearAllMocks(); });

describe('dedupeDebateEntries (t/1198)', () => {
  it('keeps one row per id, the latest updated_at, at the first occurrence position', () => {
    const out = dedupeDebateEntries([row('a', '2026-11-01'), row('b', '2026-11-02'), row('a', '2026-11-05', { turn_count: 9 })]);
    expect(out.map(e => e.id)).toEqual(['a', 'b']);
    expect(out[0]).toMatchObject({ id: 'a', updated_at: '2026-11-05', turn_count: 9 });
  });
  it('on equal updated_at the later row wins; a missing updated_at loses to a present one', () => {
    expect(dedupeDebateEntries([row('a', '2026-11-01', { turn_count: 1 }), row('a', '2026-11-01', { turn_count: 2 })])[0].turn_count).toBe(2);
    expect(dedupeDebateEntries([{ id: 'a' }, row('a', '2026-11-01')])[0]).toMatchObject({ updated_at: '2026-11-01' });
  });
  it('rows with different ids that share a title and created time are different records and are both kept', () => {
    const a = row('bdee8b62', '2026-11-03', { title: 'Same title' });
    const b = row('01a5b764', '2026-11-03', { title: 'Same title' });
    expect(dedupeDebateEntries([a, b]).map(e => e.id)).toEqual(['bdee8b62', '01a5b764']);
  });
});

describe('the listing never shows an id twice (t/1198)', () => {
  it('an index file that already holds the same id twice lists it once', async () => {
    _store.set(INDEX, JSON.stringify([row('959fab38', '2026-11-04'), row('other', '2026-11-03'), row('959fab38', '2026-11-04')]));
    _store.set(path.join(DIR, 'debate-959fab38.json'), '{}');
    _store.set(path.join(DIR, 'debate-other.json'), '{}');
    const list = await listDebateSessionsMeta() as { id: string }[];
    expect(list.map(e => e.id).sort()).toEqual(['959fab38', 'other']);
  });

  it('prod shape: a full rebuild finds the debate file AND an index inquiry row for the same id: one row, the inquiry fields kept', async () => {
    const raw = { id: 'abc123', title: 'Ask', created_at: '2026-11-09T00:00:00Z', updated_at: '2026-11-09T01:00:00Z', phase: 'closed', transcript: [] };
    _store.set(path.join(DIR, 'debate-abc123.json'), JSON.stringify(raw));
    // a schema-stale index (no turn_count) forces the synchronous rebuild path
    _store.set(INDEX, JSON.stringify([{ id: 'abc123', title: 'Ask', created_at: raw.created_at, updated_at: raw.updated_at, phase: 'closed', origin_mode: 'inquiry', inquiry_id: 'job-1' }]));
    const list = await listDebateSessionsMeta() as { id: string; origin_mode?: string; inquiry_id?: string }[];
    expect(list.filter(e => e.id === 'abc123')).toHaveLength(1);
    expect(list.find(e => e.id === 'abc123')).toMatchObject({ origin_mode: 'inquiry', inquiry_id: 'job-1' });
    const written = JSON.parse(_store.get(INDEX) ?? '[]') as { id: string }[];
    expect(written.filter(e => e.id === 'abc123')).toHaveLength(1); // the rebuilt index is clean too
  });

  it('concurrent first saves of one new id leave one index row', async () => {
    const session = (n: number) => ({ id: 'newdebate', title: 'Concurrent', created_at: '2026-12-01T00:00:00Z', updated_at: `2026-12-01T00:00:0${n}Z`, phase: 'closed', transcript: [] });
    await Promise.all([1, 2, 3, 4].map(n => saveDebateSession(session(n) as never)));
    await new Promise(r => setTimeout(r, 100)); // the index upsert is fire-and-forget after the save
    const index = JSON.parse(_store.get(INDEX) ?? '[]') as { id: string }[];
    expect(index.filter(e => e.id === 'newdebate')).toHaveLength(1);
  });
});
