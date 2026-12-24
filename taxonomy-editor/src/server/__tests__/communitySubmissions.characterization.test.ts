// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2560 (t/2446 follow-up, TL ruling (c) p/374#287): characterization pins for community submissions (submitToCommunity,
// listSubmissionsForUser and listSubmissions in community.ts) as they are on main, tests only: the per-user and global caps
// and their messages, the inquiry submission's checks and its run date, the stored submission's file and shape, the creation
// and admin auto-approve logs and the auto-approve itself, the sub-*.json filters, and the malformed-file recorder entries of
// both lists. Scaffold mirrors communityDuplicateSubmit.test.ts (an in-memory backend behind a mocked fileIO).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const files = new Map<string, string>();
const h = vi.hoisted(() => ({
  infoSpy: vi.fn(), warnSpy: vi.fn(), records: [] as Array<Record<string, unknown>>,
  stableId: undefined as string | undefined,
  caps: { maxPendingPerUser: 20, globalPendingCap: 500 },
  inquiry: { result: null as Record<string, unknown> | null, summaries: [] as Array<{ jobId: string; createdAt: string }> },
}));
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    deleteFile: vi.fn(async (p: string) => { files.delete(norm(p)); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).filter(n => !n.includes('/'));
    }),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw Object.assign(new Error(`Invalid ${label}: got "${id}"`), { statusCode: 400 }); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: h.warnSpy, info: h.infoSpy, debug: vi.fn(), error: vi.fn() }, security: { warn: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ community: h.caps }) }));
vi.mock('../storage/inquiryResultStore.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadInquiryResult: vi.fn(async () => h.inquiry.result),
  listInquiryResults: vi.fn(async () => h.inquiry.summaries),
}));
vi.mock('../security/userContext.js', async (orig) => ({
  ...(await orig<typeof import('../security/userContext.js')>()),
  getStorageUserId: () => 'alice',
  getStableId: () => h.stableId,
}));

import { submitToCommunity, listSubmissions } from '../community/community.js';
import { aiTopic } from './communityTopics.js';

const SUBS = '/data/community/_submissions';
const sub = (id: string, over: Record<string, unknown>) =>
  files.set(`${SUBS}/sub-${id}.json`, JSON.stringify({ id, type: 'chat', originalId: `o-${id}`, submittedBy: 'bob', submittedAt: '2026-01-01T00:00:00Z', status: 'pending', data: {}, ...over }));
const subFiles = () => [...files.keys()].filter(k => k.startsWith(`${SUBS}/sub-`));
const chat = (id: string) => ({ id, title: `Chat ${id}`, transcript: [] });

beforeEach(() => {
  files.clear();
  h.infoSpy.mockClear(); h.warnSpy.mockClear(); h.records.length = 0;
  h.stableId = undefined;
  h.caps = { maxPendingPerUser: 20, globalPendingCap: 500 };
  h.inquiry = { result: null, summaries: [] };
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('submitToCommunity: caps (t/2560 pins)', () => {
  it('the per-user cap counts only the caller\'s pending submissions and names the limit', async () => {
    h.caps.maxPendingPerUser = 2;
    sub('a', { submittedBy: 'alice', status: 'pending' });
    sub('b', { submittedBy: 'alice', status: 'rejected' });
    sub('c', { submittedBy: 'bob', status: 'pending' });
    await expect(submitToCommunity('chat', chat('n1'), undefined, aiTopic)).resolves.toBeTruthy(); // alice has 1 pending
    await expect(submitToCommunity('chat', chat('n2'), undefined, aiTopic)).rejects.toMatchObject({ message: 'Maximum 2 pending submissions allowed', statusCode: 429 });
  });

  it('the global cap counts everyone\'s pending submissions and says the queue is full', async () => {
    h.caps.globalPendingCap = 2;
    sub('a', { submittedBy: 'bob', status: 'pending' });
    sub('b', { submittedBy: 'carol', status: 'pending' });
    sub('c', { submittedBy: 'dave', status: 'approved' });
    await expect(submitToCommunity('chat', chat('n3'), undefined, aiTopic)).rejects.toMatchObject({ message: 'Community submission queue is full; please try again later.', statusCode: 503 });
  });
});

describe('submitToCommunity: the stored submission and its log (t/2560 pins)', () => {
  it('writes _submissions/sub-<uuid>.json, pretty-printed, with every field, and logs its creation', async () => {
    const { submissionId } = await submitToCommunity('chat', chat('c1'), 'please', aiTopic);
    const key = `${SUBS}/sub-${submissionId}.json`;
    expect(submissionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const text = files.get(key)!;
    const s = JSON.parse(text);
    expect(text).toBe(JSON.stringify(s, null, 2));
    expect(Object.keys(s)).toEqual(['id', 'type', 'originalId', 'submittedBy', 'submittedAt', 'status', 'note', 'data']);
    expect(s).toMatchObject({ id: submissionId, type: 'chat', originalId: 'c1', submittedBy: 'alice', status: 'pending', note: 'please', data: chat('c1') });
    expect(h.infoSpy).toHaveBeenCalledWith({ submissionId, type: 'chat', userId: 'alice' }, 'Community submission created');
    expect(h.infoSpy).not.toHaveBeenCalledWith(expect.anything(), 'Admin submission auto-approved');
  });

  it('an admin\'s submission is approved at once: published under its type\'s prefix and logged', async () => {
    vi.stubEnv('ADMIN_USERS', 'github:1');
    h.stableId = 'github:1';
    const { submissionId } = await submitToCommunity('oped', { set_id: 'set-1', topic: 'T', opeds: [{ pov: 'skeptic', headline: 'H', body: 'B' }] }, undefined, aiTopic);
    expect(JSON.parse(files.get(`${SUBS}/sub-${submissionId}.json`)!).status).toBe('approved');
    const published = [...files.keys()].filter(k => k.startsWith('/data/community/opeds/'));
    expect(published.some(k => /\/community\/opeds\/oped-[0-9a-f-]{36}\.json$/.test(k))).toBe(true);
    expect(h.infoSpy).toHaveBeenCalledWith({ submissionId, type: 'oped', userId: 'alice' }, 'Admin submission auto-approved');
  });
});

describe('submitToCommunity: inquiries (t/2560 pins)', () => {
  it('needs a non-empty string id', async () => {
    await expect(submitToCommunity('inquiry', {}, undefined, aiTopic)).rejects.toMatchObject({ message: 'inquiry submission requires { id: jobId }', statusCode: 400 });
    await expect(submitToCommunity('inquiry', { id: '' }, undefined, aiTopic)).rejects.toMatchObject({ message: 'inquiry submission requires { id: jobId }', statusCode: 400 });
    await expect(submitToCommunity('inquiry', { id: 7 }, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('an unknown job is "Inquiry result not found" (404)', async () => {
    await expect(submitToCommunity('inquiry', { id: 'job-1' }, undefined, aiTopic)).rejects.toMatchObject({ message: 'Inquiry result not found', statusCode: 404 });
  });

  it('stores the server\'s copy of the result, dated by its own run', async () => {
    h.inquiry.result = { question: 'Q?', answer: 'A', id: 'ignored' };
    h.inquiry.summaries = [{ jobId: 'other', createdAt: '2025-01-01T00:00:00Z' }, { jobId: 'job-2', createdAt: '2025-06-01T00:00:00Z' }];
    const { submissionId } = await submitToCommunity('inquiry', { id: 'job-2', question: 'client-supplied, never stored' }, undefined, aiTopic);
    const s = JSON.parse(files.get(`${SUBS}/sub-${submissionId}.json`)!);
    expect(s.data).toEqual({ question: 'Q?', answer: 'A', id: 'job-2', created_at: '2025-06-01T00:00:00Z' });
  });

  it('with no summary for the job, the stored date is now', async () => {
    h.inquiry.result = { question: 'Q?' };
    h.inquiry.summaries = [{ jobId: 'other', createdAt: '2025-01-01T00:00:00Z' }];
    const before = Date.now();
    const { submissionId } = await submitToCommunity('inquiry', { id: 'job-3' }, undefined, aiTopic);
    const at = Date.parse(JSON.parse(files.get(`${SUBS}/sub-${submissionId}.json`)!).data.created_at);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
  });
});

describe('listSubmissions and the per-user list (t/2560 pins)', () => {
  it('reads only sub-*.json files, newest first, filtered by status when asked', async () => {
    sub('a', { submittedAt: '2026-01-01T00:00:00Z', status: 'pending' });
    sub('b', { submittedAt: '2026-03-01T00:00:00Z', status: 'approved' });
    sub('c', { submittedAt: '2026-02-01T00:00:00Z', status: 'pending' });
    files.set(`${SUBS}/notes.json`, JSON.stringify({ id: 'x', submittedAt: '2026-09-01T00:00:00Z', status: 'pending' }));
    files.set(`${SUBS}/sub-d.txt`, JSON.stringify({ id: 'y', submittedAt: '2026-09-01T00:00:00Z', status: 'pending' }));
    expect(((await listSubmissions(undefined, 'ai-policy')) as Array<{ id: string }>).map(s => s.id)).toEqual(['b', 'c', 'a']);
    expect(((await listSubmissions('pending', 'ai-policy')) as Array<{ id: string }>).map(s => s.id)).toEqual(['c', 'a']);
  });

  it('a malformed file is skipped with one WARN (admin list)', async () => {
    sub('a', {});
    files.set(`${SUBS}/sub-bad.json`, '{oops');
    expect(((await listSubmissions(undefined, 'ai-policy')) as Array<{ id: string }>).map(s => s.id)).toEqual(['a']);
    const r = h.records.filter(x => x.message === 'Skipping malformed submission file (admin list)');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'SyntaxError' } });
  });

  it('the per-user list skips a malformed file with its own WARN, and ignores non sub-*.json files', async () => {
    h.caps.maxPendingPerUser = 1;
    files.set(`${SUBS}/sub-bad.json`, '{oops');
    files.set(`${SUBS}/other.json`, JSON.stringify({ id: 'o', submittedBy: 'alice', status: 'pending', submittedAt: 'x' }));
    await expect(submitToCommunity('chat', chat('u1'), undefined, aiTopic)).resolves.toBeTruthy(); // other.json is not counted
    const r = h.records.filter(x => x.message === 'Skipping malformed submission file (user list)');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'SyntaxError' } });
    expect(subFiles()).toHaveLength(2);
  });
});
