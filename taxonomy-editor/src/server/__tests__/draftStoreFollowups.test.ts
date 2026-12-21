// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/507: follow-ups from TL's review of a0c17e208 (t/185#44): claim-marker sweep, corrupt-record handling,
// and innerError on the raw rethrows.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { StorageBackend } from '../storage/storageBackend.js';

const forceBadId = vi.hoisted(() => ({ on: false }));
// t/950: lets one test make the next draft id start with "bad" (3 hex digits), the collision that flaked once.
vi.mock('crypto', async (orig) => {
  const actual = await orig<typeof import('crypto')>();
  const randomBytes = (n: number) => (forceBadId.on ? Buffer.from(`bad${'0'.repeat(n * 2 - 3)}`.padEnd(n * 2, '0'), 'hex') : actual.randomBytes(n));
  return { ...actual, default: { ...actual, randomBytes }, randomBytes };
});

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');

const listDirectoryImpl = async (dir: string) => {
  const prefix = `${normalize(dir)}/`;
  return [...new Set([...files.keys()].filter(k => k.startsWith(prefix) && k !== prefix).map(k => k.slice(prefix.length).split('/')[0]))];
};

const mockBackend: StorageBackend = {
  readFile: vi.fn(async (p: string) => files.get(normalize(p)) ?? null),
  writeFile: vi.fn(async (p: string, content: string) => { files.set(normalize(p), content); }),
  deleteFile: vi.fn(async (p: string) => { files.delete(normalize(p)); }),
  listDirectory: vi.fn(listDirectoryImpl),
  exists: vi.fn(async (p: string) => files.has(normalize(p))),
};

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => mockBackend,
  writeFileIfAbsentStrict: vi.fn(async (backend: any, path: string, content: string) => {
    const npath = normalize(path);
    if (files.has(npath)) return 'exists';
    files.set(npath, content);
    return 'created';
  }),
}));
vi.mock('../security/userContext.js', () => ({ isAnonymousUser: () => false }));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ community: { maxPendingPerUser: 50, globalPendingCap: 1000 } }) }));
vi.mock('../logger.js', () => ({
  log: { server: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } },
}));
vi.mock('../security/contentSanitizer.js', () => ({
  sanitizeUserText: (text: string) => text.trim().slice(0, 2000),
  withSanitizeBudget: (fn: () => any) => fn(),
}));

import { createDraftStore, startDraftSweeper, DRAFT_TTL_MS } from '../community/draftStore.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import type { InquiryPayload } from '../../../../lib/inquiry/index.js';
import { makeValidResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';
import { aiTopic } from './communityTopics.js';

function communityResult(): Record<string, unknown> {
  const r = makeValidResult() as Record<string, unknown> & { questionDrift?: Record<string, unknown> };
  if (r.questionDrift) delete r.questionDrift.warning;
  return r;
}
const FIXTURE_NODES = new Map<string, { label: string; camp?: 'acc' | 'saf' | 'skp' | 'cc' }>([
  ['skp-beliefs-029', { label: 'Precaution under uncertainty', camp: 'skp' }],
  ['acc-beliefs-004', { label: 'Regulatory process', camp: 'acc' }],
]);
const basePayload = { result: communityResult(), note: '' } as unknown as InquiryPayload;

const AGE = 11 * 60 * 1000; // past the store's corrupt-record minimum age (t/756)
const warnedWith = (text: string) => vi.mocked(log.server.warn).mock.calls.some(c => String(c[0]).includes(text));

describe('DraftStore follow-ups (t/507)', () => {
  beforeEach(() => {
    files.clear();
    vi.clearAllMocks();
    (mockBackend.listDirectory as any).mockImplementation(listDirectoryImpl);
    (mockBackend.readFile as any).mockImplementation(async (p: string) => files.get(normalize(p)) ?? null);
  });

  it('item 1: the sweep removes an expired claim marker and keeps a live one', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(normalize('community/_drafts/claims/drf_old.json'), JSON.stringify({ draftId: 'drf_old', expiresAt: new Date(t + 1000).toISOString() }));
    files.set(normalize('community/_drafts/claims/drf_live.json'), JSON.stringify({ draftId: 'drf_live', expiresAt: new Date(t + DRAFT_TTL_MS * 2).toISOString() }));
    t += 5000;
    const { deleted } = await store.sweepExpiredDrafts();
    expect(deleted).toBe(1);
    expect(files.has(normalize('community/_drafts/claims/drf_old.json'))).toBe(false);
    expect(files.has(normalize('community/_drafts/claims/drf_live.json'))).toBe(true);
  });

  it('item 1: a failed claims listing is logged and does not fail the sweep', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    (mockBackend.listDirectory as any).mockImplementation(async (dir: string) => {
      if (normalize(dir).endsWith('_drafts/claims')) throw new Error('claims list boom');
      return listDirectoryImpl(dir);
    });
    await expect(store.sweepExpiredDrafts()).resolves.toEqual({ deleted: 0 });
    expect(warnedWith('could not list claim markers')).toBe(true);
  });

  it('item 3: one corrupt draft record does not block creating a draft, and is logged', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(normalize('community/_drafts/drf_corrupt.json'), '{not json');
    const result = await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'client-corrupt' });
    expect(result.ok).toBe(true);
    // First sighting: kept (minimum age). It is deleted by a later create once it has aged.
    expect([...files.keys()].some(k => k.includes('drf_corrupt'))).toBe(true);
    t += AGE;
    expect((await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'client-corrupt' })).ok).toBe(true);
    expect([...files.keys()].some(k => k.includes('drf_corrupt'))).toBe(false);
  });

  it('item 3: corrupt draft records are swept before counting, so they do not hold cap slots', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    // Exact planted names: a substring match on 'drf_bad' also matches a NEW draft whose random hex id starts with
    // 'bad' (3 hex digits: about 1 run in 2000 creates two drafts), which flaked once in a full run (t/950).
    const planted = Array.from({ length: 50 }, (_, i) => normalize(`community/_drafts/drf_bad${i}.json`));
    for (const k of planted) files.set(k, '{bad');
    await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-b' }); // first sighting of the 50
    t += AGE;
    // The pre-count sweep removes the aged corrupt records, so the cap is not exhausted by them.
    expect((await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-b' })).ok).toBe(true);
    expect(planted.filter(k => files.has(k))).toEqual([]);
  });

  it('t/950: a new draft whose random id starts with "bad" is not mistaken for a planted corrupt record', async () => {
    forceBadId.on = true;
    try {
      const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
      const r = await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-id' });
      expect(r.ok).toBe(true);
      // The id begins with "bad": the old substring check would have reported it as an unswept corrupt record.
      expect([...files.keys()].some(k => k.includes('drf_bad'))).toBe(true);
    } finally { forceBadId.on = false; }
  });

  it('SO follow-up: a corrupt draft record is deleted by the sweep and logged', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(normalize('community/_drafts/drf_corrupt.json'), '{bad');
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    t += AGE;
    const { deleted } = await store.sweepExpiredDrafts();
    expect(deleted).toBe(1);
    expect(files.has(normalize('community/_drafts/drf_corrupt.json'))).toBe(false);
  });

  it('SO follow-up: a claim marker with a bad expiresAt is deleted by the sweep', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(normalize('community/_drafts/claims/drf_badexp.json'), JSON.stringify({ draftId: 'drf_badexp', expiresAt: 'not-a-date' }));
    await store.sweepExpiredDrafts();
    t += AGE;
    const { deleted } = await store.sweepExpiredDrafts();
    expect(deleted).toBe(1);
    expect(files.has(normalize('community/_drafts/claims/drf_badexp.json'))).toBe(false);
  });

  const warned = (text: string) => vi.mocked(log.server.warn).mock.calls.some(c => String(c[0]).includes(text));
  const DRAFT = normalize('community/_drafts/drf_x.json');
  const CLAIM = normalize('community/_drafts/claims/drf_x.json');

  it.each([['', 'empty'], ['  \n', 'whitespace-only']])('t/738: a draft that reads as %j (%s) is kept, with a WARN', async (content) => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    files.set(DRAFT, content);
    files.set(CLAIM, content);
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    expect(files.has(DRAFT)).toBe(true);
    expect(files.has(CLAIM)).toBe(true);
    expect(warned('draft community/_drafts/drf_x.json read as empty (kept')).toBe(true);
    expect(warned('claim marker community/_drafts/claims/drf_x.json read as empty (kept')).toBe(true);
  });

  it('t/738: a truncated read of a live draft does not delete it (the second read differs)', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    const live = JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(9_000_000).toISOString() });
    files.set(DRAFT, live);
    let reads = 0;
    (mockBackend.readFile as any).mockImplementation(async (p: string) => {
      const full = files.get(normalize(p)) ?? null;
      return normalize(p) === DRAFT && reads++ === 0 && full ? full.slice(0, 20) : full; // first read is torn
    });
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    expect(files.get(DRAFT)).toBe(live);
    expect(warned('read as corrupt, but a second read differed (kept')).toBe(true);
    expect(mockBackend.deleteFile).not.toHaveBeenCalled();
  });

  it('t/738: a record that vanishes between the two reads is not deleted', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    files.set(CLAIM, '{bad');
    let reads = 0;
    (mockBackend.readFile as any).mockImplementation(async (p: string) =>
      (normalize(p) === CLAIM && reads++ > 0 ? null : files.get(normalize(p)) ?? null));
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    expect(mockBackend.deleteFile).not.toHaveBeenCalled();
  });

  it('t/738: a corrupt draft is deleted only after two identical reads, and the delete is logged with path and reason', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(DRAFT, '{bad');
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0); // first sighting
    t += AGE;
    expect((await store.sweepExpiredDrafts()).deleted).toBe(1);
    expect(files.has(DRAFT)).toBe(false);
    expect(warned('deleting draft community/_drafts/drf_x.json on sight, reason corrupt')).toBe(true);
  });

  it('t/738: a claim marker with a bad expiresAt is deleted after two identical reads, logged with path and reason', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(CLAIM, JSON.stringify({ draftId: 'drf_x', expiresAt: 'not-a-date' }));
    await store.sweepExpiredDrafts();
    t += AGE;
    expect((await store.sweepExpiredDrafts()).deleted).toBe(1);
    expect(warned('deleting claim marker community/_drafts/claims/drf_x.json on sight, reason bad_expiry')).toBe(true);
  });

  it('t/738: an expired record is deleted on one read with no delete-on-sight WARN, and a live one is kept', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 5_000_000 });
    files.set(DRAFT, JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(1_000_000).toISOString() }));
    files.set(CLAIM, JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(9_000_000).toISOString() }));
    expect((await store.sweepExpiredDrafts()).deleted).toBe(1);
    expect(files.has(DRAFT)).toBe(false);
    expect(files.has(CLAIM)).toBe(true);
    expect(warned('on sight')).toBe(false);
  });

  it('t/738: the record content is never written to the log', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    files.set(DRAFT, '{"secret-payload-marker": ');
    await store.sweepExpiredDrafts();
    expect(warned('secret-payload-marker')).toBe(false);
  });

  // ── t/756 ──
  const FULL = 'drf_0123456789abcdef0123456789abcdef';
  const FULL_PATH = normalize(`community/_drafts/${FULL}.json`);
  const allLogged = () => [log.server.warn, log.server.error, log.server.info]
    .flatMap(f => vi.mocked(f).mock.calls.map(c => c.map(String).join(' '))).join('\n');

  it('t/756: no sweep log line carries the full draft id, and the corrupt text is never logged', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(FULL_PATH, '{"secret-payload-marker": ');
    await store.sweepExpiredDrafts(); // first sighting
    t += 60_000;
    await store.sweepExpiredDrafts(); // below the minimum age
    files.set(FULL_PATH, '');
    await store.sweepExpiredDrafts(); // empty
    files.set(normalize(`community/_drafts/claims/${FULL}.json`), '{"a":1,"expiresAt":"x"}');
    t += AGE;
    await store.sweepExpiredDrafts();
    const logged = allLogged();
    expect(logged).toContain('drf_0123'); // the short form is present
    expect(logged).not.toContain(FULL);
    expect(logged).not.toContain('0123456789abcdef0123456789abcdef');
    expect(logged).not.toContain('secret-payload-marker');
  });

  it('t/756 (Security): a backend error naming a full draft id never puts it in a log line', async () => {
    const hex = 'fedcba9876543210fedcba9876543210';
    const named = (op: string) => new Error(`EACCES: ${op} 'community/_drafts/drf_${hex}.json'`);
    const expired = JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(1_000).toISOString() });
    const store = createDraftStore({ backend: mockBackend, now: () => 5_000_000 });
    files.set(FULL_PATH, expired);
    // sweep: the delete fails ('could not sweep'), then the listing fails, then claim listing fails
    (mockBackend.deleteFile as any).mockImplementationOnce(async () => { throw named('unlink'); });
    await store.sweepExpiredDrafts();
    (mockBackend.listDirectory as any).mockImplementationOnce(async () => { throw named('scandir'); });
    await expect(store.sweepExpiredDrafts()).rejects.toBeTruthy();
    (mockBackend.listDirectory as any).mockImplementation(async (dir: string) => {
      if (normalize(dir).endsWith('_drafts/claims')) throw named('scandir');
      return listDirectoryImpl(dir);
    });
    await store.sweepExpiredDrafts();
    // count paths: a read of a listed record fails
    (mockBackend.listDirectory as any).mockImplementation(listDirectoryImpl);
    (mockBackend.readFile as any).mockImplementation(async () => { throw named('open'); });
    await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-err' }).catch(() => undefined);
    const logged = allLogged();
    expect(logged).toContain('drf_fedc'); // the error text is still useful: the short id is there
    expect(logged).not.toContain(hex);
    expect(logged).not.toContain(`drf_${hex}`);
  });

  it('t/756: the count paths log a fixed kind for a corrupt record: no full id, no parse message', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    files.set(FULL_PATH, '{"secret-payload-marker": ');
    await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-count' });
    expect(warnedWith('countPendingDrafts: unparseable draft record')).toBe(true);
    expect(warnedWith('countClientPendingDrafts: unparseable draft record')).toBe(true);
    const logged = allLogged();
    expect(logged).not.toContain(FULL);
    expect(logged).not.toContain('secret-payload-marker');
    expect(logged).not.toMatch(/Unexpected|JSON at position|Expected property/);
  });

  it('t/756: a corrupt record is kept below the minimum age, even across repeated sweeps', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(DRAFT, '{bad');
    for (let i = 0; i < 5; i++) { t += 60_000; expect((await store.sweepExpiredDrafts()).deleted).toBe(0); }
    expect(files.has(DRAFT)).toBe(true);
    t += AGE;
    expect((await store.sweepExpiredDrafts()).deleted).toBe(1);
  });

  it('t/756: a corrupt record whose content changes restarts its age', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(DRAFT, '{bad');
    await store.sweepExpiredDrafts();
    t += AGE;
    files.set(DRAFT, '{still bad');
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    expect(files.has(DRAFT)).toBe(true);
  });

  it.each([['null', null], ['true', true], ['a small number', 5], ['an object', {}]])(
    't/756: expiresAt %s is a corrupt expiry, not an expired record: kept on one read, with a WARN',
    async (_label, bad) => {
      const store = createDraftStore({ backend: mockBackend, now: () => 5_000_000 });
      files.set(DRAFT, JSON.stringify({ draftId: 'drf_x', expiresAt: bad }));
      expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
      expect(files.has(DRAFT)).toBe(true);
      expect(warned('on sight')).toBe(false);
      expect(warned('read as bad_expiry (kept; first sighting')).toBe(true);
    });

  // ── t/930: the sweeper's tick is visible in the logs (Security's gate on t/447#9) ──
  describe('startDraftSweeper tick logging (t/930)', () => {
    const infoLines = () => vi.mocked(log.server.info).mock.calls.map(c => String(c[0]));
    const expired = () => JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(1_000).toISOString() });
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('logs one INFO line with the deleted count on a tick that deletes records', async () => {
      files.set(normalize('community/_drafts/drf_a.json'), expired());
      files.set(normalize('community/_drafts/claims/drf_a.json'), expired());
      const stop = startDraftSweeper(1_000); // the real singleton store over the mock backend
      await vi.advanceTimersByTimeAsync(1_000);
      stop();
      expect(infoLines().filter(l => l.startsWith('Draft sweep tick:'))).toEqual(['Draft sweep tick: deleted=2']);
      expect(files.size).toBe(0);
    });

    it('logs deleted=0 on a tick that finds nothing, once per tick, and nothing after stop()', async () => {
      const stop = startDraftSweeper(1_000);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(infoLines().filter(l => l === 'Draft sweep tick: deleted=0')).toHaveLength(3);
      stop();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(infoLines().filter(l => l.startsWith('Draft sweep tick:'))).toHaveLength(3);
    });

    it('logs a WARN, with no full draft id, when the sweep throws, and no INFO tick line', async () => {
      (mockBackend.listDirectory as any).mockImplementation(async () => { throw new Error("EIO: scandir 'community/_drafts/drf_0123456789abcdef0123456789abcdef.json'"); });
      const stop = startDraftSweeper(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      stop();
      expect(warnedWith('Draft sweep tick failed:')).toBe(true);
      expect(infoLines().some(l => l.startsWith('Draft sweep tick:'))).toBe(false);
      expect(allLogged()).not.toContain('0123456789abcdef0123456789abcdef');
    });
  });

  it('item 4: a failed draft read carries the original error as innerError', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    const created = await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-read' });
    const draftId = (created as { draftId: string }).draftId;
    const boom = new Error('read boom');
    (mockBackend.readFile as any).mockImplementation(async (p: string) => {
      if (normalize(p).endsWith(`_drafts/${draftId}.json`)) throw boom;
      return files.get(normalize(p)) ?? null;
    });
    let caught: unknown;
    try { await store.getDraft(draftId); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(ActionableError);
    expect((caught as ActionableError).innerError).toBe(boom);
  });
});
