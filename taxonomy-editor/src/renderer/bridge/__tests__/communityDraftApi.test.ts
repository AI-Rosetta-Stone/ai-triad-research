// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/924: the draft review page's two calls map every server outcome to a fixed reason; server wording is never echoed.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ resilientFetch: vi.fn(), record: vi.fn() }));
vi.mock('../resilience', () => ({ resilientFetch: h.resilientFetch, categorizeEndpoint: () => 'community' }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

import { getCommunityDraft, finalizeCommunityDraft } from '../communityDraftApi';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const DRAFT = { draftId: 'drf_1', projection: { request: { question: 'Q?' } }, note: 'n', droppedRefs: ['acc-x-1', 7], droppedAuthFields: ['a.b'], provenance: 'client-supplied', degraded: 'unknown', expiresAt: '2026-12-03T21:12:00.000Z' };

beforeEach(() => { h.resilientFetch.mockReset(); h.record.mockClear(); });

describe('getCommunityDraft (t/924)', () => {
  it('returns the draft, keeping only string refs, and reads it with one retry allowed', async () => {
    h.resilientFetch.mockResolvedValue(json(200, DRAFT));
    const res = await getCommunityDraft('drf_1');
    expect(res).toMatchObject({ ok: true, value: { draftId: 'drf_1', note: 'n', droppedRefs: ['acc-x-1'], droppedAuthFields: ['a.b'], expiresAt: DRAFT.expiresAt } });
    const [path, init, opts] = h.resilientFetch.mock.calls[0];
    expect(path).toBe('/api/community/submit/draft/drf_1');
    expect(init.method).toBe('GET');
    expect(opts.maxRetries).toBe(1);
    expect(opts.critical).toBe(false); // a review page read must never queue behind or throttle critical writes
  });

  it.each([
    [401, 'anonymous'], [404, 'unavailable'], [410, 'unavailable'], [409, 'already_claimed'],
    [429, 'user_cap_reached'], [503, 'queue_full'], [500, 'failed'],
  ])('maps HTTP %i to %s', async (status, reason) => {
    h.resilientFetch.mockResolvedValue(json(status, { error: 'server wording that must not be echoed' }));
    const res = await getCommunityDraft('drf_1');
    expect(res).toMatchObject({ ok: false, reason });
    expect(JSON.stringify(res)).not.toMatch(/server wording/);
  });

  it('a body without a projection or expiry is a failure, not a crash', async () => {
    h.resilientFetch.mockResolvedValue(json(200, { draftId: 'drf_1' }));
    expect(await getCommunityDraft('drf_1')).toMatchObject({ ok: false, reason: 'failed' });
  });

  it('a network error is a failure with a recorded WARN', async () => {
    h.resilientFetch.mockRejectedValue(new TypeError('network down'));
    expect(await getCommunityDraft('drf_1')).toMatchObject({ ok: false, reason: 'failed' });
    expect(h.record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'community-draft-api' });
  });

  it('encodes the id in the path', async () => {
    h.resilientFetch.mockResolvedValue(json(404, {}));
    await getCommunityDraft('a/b');
    expect(h.resilientFetch.mock.calls[0][0]).toBe('/api/community/submit/draft/a%2Fb');
  });
});

describe('finalizeCommunityDraft (t/924)', () => {
  it('POSTs finalize once, never auto-retried, and returns the submission id', async () => {
    h.resilientFetch.mockResolvedValue(json(200, { submissionId: 's1' }));
    expect(await finalizeCommunityDraft('drf_1')).toEqual({ ok: true, value: { submissionId: 's1' } });
    const [path, init, opts] = h.resilientFetch.mock.calls[0];
    expect(path).toBe('/api/community/submit/draft/drf_1/finalize');
    expect(init.method).toBe('POST');
    expect(opts.maxRetries).toBe(0);
    expect(opts.critical).toBe(false);
  });

  it('carries the server Retry-After on a full queue, and none when it is absent', async () => {
    h.resilientFetch.mockResolvedValueOnce(json(503, {}, { 'Retry-After': '60' }));
    expect(await finalizeCommunityDraft('drf_1')).toEqual({ ok: false, reason: 'queue_full', retryAfterS: 60 });
    h.resilientFetch.mockResolvedValueOnce(json(503, {}));
    expect(await finalizeCommunityDraft('drf_1')).toEqual({ ok: false, reason: 'queue_full' });
  });

  it('a 2xx with an unreadable body still counts as submitted', async () => {
    h.resilientFetch.mockResolvedValue(new Response('not json', { status: 200 }));
    expect(await finalizeCommunityDraft('drf_1')).toEqual({ ok: true, value: { submissionId: '' } });
  });
});
