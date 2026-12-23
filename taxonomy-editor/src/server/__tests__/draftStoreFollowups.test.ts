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

const AGE = 11 * 60 * 1000; // past the time an unreadable record counts as pending (t/3013)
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

  it('t/3013: a corrupt and an undated draft survive create, finalize and repeated sweeps; an expired one is removed', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    const corrupt = normalize('community/_drafts/drf_corrupt.json');
    const undated = normalize('community/_drafts/drf_undated.json');
    const expired = normalize('community/_drafts/drf_expired.json');
    files.set(corrupt, '{not json');
    files.set(undated, JSON.stringify({ draftId: 'drf_undated' }));
    files.set(expired, JSON.stringify({ draftId: 'drf_expired', expiresAt: new Date(1_000).toISOString() }));
    const created = await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-k' });
    expect(created.ok).toBe(true);
    expect(files.has(expired)).toBe(false);
    t += AGE;
    await store.sweepExpiredDrafts();
    await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-k' });
    if (created.ok) await store.finalizeDraft(created.draftId, { storageUserId: 'user-1', displayName: 'Ann' } as never);
    t += AGE;
    await store.sweepExpiredDrafts();
    expect(files.get(corrupt)).toBe('{not json');
    expect(files.has(undated)).toBe(true);
    expect(warnedWith('kept 2 unreadable or undated record(s)')).toBe(true);
  });

  it('t/3013: a draft file holding just null is kept, does not count, and does not stop a create', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    const nul = normalize('community/_drafts/drf_null.json');
    files.set(nul, 'null');
    for (let i = 0; i < 2; i++) {
      expect((await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-null' })).ok).toBe(true);
      t += AGE;
    }
    expect(files.get(nul)).toBe('null');
  });

  it('t/3013: unreadable drafts count as pending only for a while, so kept files never hold the cap for good', async () => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    const planted = Array.from({ length: 50 }, (_, i) => normalize(`community/_drafts/drf_bad${i}.json`));
    for (const k of planted) files.set(k, '{bad');
    expect(await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-b' })).toEqual({ ok: false, reason: 'cap_reached' });
    t += AGE;
    expect((await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-b' })).ok).toBe(true);
    expect(planted.filter(k => files.has(k))).toHaveLength(50);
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

  const warned = (text: string) => vi.mocked(log.server.warn).mock.calls.some(c => String(c[0]).includes(text));
  const DRAFT = normalize('community/_drafts/drf_x.json');
  const CLAIM = normalize('community/_drafts/claims/drf_x.json');

  it.each([['', 'empty'], ['  \n', 'whitespace-only'], ['{bad', 'corrupt'], ['{"expiresAt":"not-a-date"}', 'undated']])('t/3013: a draft or claim marker that reads as %j (%s) is never deleted', async (content) => {
    let t = 1_000_000;
    const store = createDraftStore({ backend: mockBackend, now: () => t });
    files.set(DRAFT, content);
    files.set(CLAIM, content);
    for (let i = 0; i < 3; i++) { expect((await store.sweepExpiredDrafts()).deleted).toBe(0); t += AGE; }
    expect(mockBackend.deleteFile).not.toHaveBeenCalled();
    expect(files.get(DRAFT)).toBe(content);
    expect(warned('kept 2 unreadable or undated record(s)')).toBe(true);
  });

  it('t/3013: a record that reads as expired is deleted only when a second read, just before the delete, says so too', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 5_000_000 });
    const live = JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(9_000_000).toISOString() });
    const stale = JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(1_000_000).toISOString() });
    files.set(DRAFT, live);
    let reads = 0;
    (mockBackend.readFile as any).mockImplementation(async (p: string) =>
      (normalize(p) === DRAFT && reads++ === 0 ? stale : files.get(normalize(p)) ?? null));
    expect((await store.sweepExpiredDrafts()).deleted).toBe(0);
    expect(mockBackend.deleteFile).not.toHaveBeenCalled();
    expect(files.get(DRAFT)).toBe(live);
  });

  it('t/738: an expired record is deleted and a live one is kept, with no WARN', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 5_000_000 });
    files.set(DRAFT, JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(1_000_000).toISOString() }));
    files.set(CLAIM, JSON.stringify({ draftId: 'drf_x', expiresAt: new Date(9_000_000).toISOString() }));
    expect((await store.sweepExpiredDrafts()).deleted).toBe(1);
    expect(files.has(DRAFT)).toBe(false);
    expect(files.has(CLAIM)).toBe(true);
    expect(log.server.warn).not.toHaveBeenCalled();
  });

  // ── t/756 ──
  const FULL = 'drf_0123456789abcdef0123456789abcdef';
  const FULL_PATH = normalize(`community/_drafts/${FULL}.json`);
  const allLogged = () => [log.server.warn, log.server.error, log.server.info]
    .flatMap(f => vi.mocked(f).mock.calls.map(c => c.map(String).join(' '))).join('\n');

  it('t/3013: the kept-record WARN carries counts only: no id, no content', async () => {
    const store = createDraftStore({ backend: mockBackend, now: () => 1_000_000 });
    files.set(FULL_PATH, '{"secret-payload-marker": ');
    await store.sweepExpiredDrafts();
    await store.createDraft(basePayload, { topic: aiTopic, nodesById: FIXTURE_NODES, clientId: 'c-count' });
    const logged = allLogged();
    expect(logged).toContain('kept 1 unreadable or undated record(s)');
    expect(logged).not.toContain('drf_0123');
    expect(logged).not.toContain('secret-payload-marker');
    expect(logged).not.toMatch(/Unexpected|JSON at position|Expected property/);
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
