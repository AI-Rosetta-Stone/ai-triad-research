// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4746/t/4612: the 'submit-ask-to-community' IPC handler — uploads the full InquiryResult to
// the unauthenticated draft endpoint for desktop Ask "Share to Community" (a desktop result has
// no server-side counterpart, t/4611). Mirrors the shape of the existing 'community-submit'
// handler in the same file (same CORS-bypass rationale, same SSRF guard, same
// never-swallow-errors contract), with its own (stricter) payload schema (t/4743).

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchMock = vi.fn();
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

vi.mock('../communityReviewIO.js', () => ({
  isAzureReviewConfigured: vi.fn(() => false),
  adminReviewQueue: vi.fn(),
  adminReviewStats: vi.fn(),
  adminReviewDetail: vi.fn(),
  adminReviewAction: vi.fn(),
  adminRemoveCommunityItem: vi.fn(),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => null) }));

import { ipcMain } from 'electron';
import { registerCommunityHandlers } from '../ipc/communityHandlers.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';
import type { InquiryResult } from '../../../../lib/inquiry/index.js';
import { makeDriftedResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';

type Handler = (...args: unknown[]) => unknown;
function handlers(): Record<string, Handler> {
  const map: Record<string, Handler> = {};
  for (const [ch, fn] of (ipcMain.handle as unknown as { mock: { calls: [string, Handler][] } }).mock.calls) map[ch] = fn;
  return map;
}

function fakeResult(): InquiryResult {
  return {
    schemaVersion: 1,
    request: { question: 'Should AI be paused?', fidelity: 'quick' },
    campVerdicts: [], convergences: [], evidenceLayers: [], unresolvedGaps: [], calibration: [],
    derivation: { fidelity: 'quick', models: {}, rounds: 4, callBudget: 20 },
    grounding: { nodesByCamp: {} },
    singleRunCaveat: 'Single run; not yet replicated.',
  } as unknown as InquiryResult;
}

const BASE_URL = 'https://community.example.com';

describe('submit-ask-to-community IPC handler (t/4746)', () => {
  beforeEach(() => {
    (ipcMain.handle as unknown as { mockReset: () => void }).mockReset();
    fetchMock.mockReset();
    registerCommunityHandlers(BUILTIN_AI_CONTEXT);
  });

  it('POSTs the validated { result, note } payload to /api/community/submit/draft and returns { draftId, link }', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ draftId: 'abc123', link: 'https://community.example.com/community/draft/abc123' }),
    });
    const h = handlers();
    const result = await h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'my note');

    expect(result).toEqual({ draftId: 'abc123', link: 'https://community.example.com/community/draft/abc123' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://community.example.com/api/community/submit/draft');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body.result.schemaVersion).toBe(1);
    expect(body.note).toBe('my note');
  });

  it('defaults note to empty string when omitted (t/4743 schema default)', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'x', link: '/community/draft/x' }) });
    const h = handlers();
    await h['submit-ask-to-community'](null, BASE_URL, fakeResult(), undefined);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.note).toBe('');
  });

  it('rejects a non-http(s) baseUrl before any network call', async () => {
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, 'file:///etc/passwd', fakeResult(), 'note')).rejects.toThrow(/http\(s\)/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid payload (oversized note) before any network call', async () => {
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'x'.repeat(5001))).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid payload (malformed result) before any network call', async () => {
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, { bogus: true }, 'note')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces the server error message on a non-ok response (t/4611: never swallowed)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429, statusText: 'Too Many Requests', json: async () => ({ error: 'Client submissions at quota' }) });
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'note')).rejects.toThrow('Client submissions at quota');
  });

  it('rethrows a network failure (t/4611: never swallowed)', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'note')).rejects.toThrow('ECONNREFUSED');
  });

  // t/931 (t/924): the server now returns a relative link; the handler makes it absolute.
  it('turns a relative draft link into base + path', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd1', link: '/community/draft/d1' }) });
    const h = handlers();
    const out = await h['submit-ask-to-community'](null, `${BASE_URL}/`, fakeResult(), 'n');
    expect(out).toEqual({ draftId: 'd1', link: 'https://community.example.com/community/draft/d1' });
  });

  it('passes a same-origin absolute draft link through', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd2', link: 'https://community.example.com/community/draft/d2' }) });
    const h = handlers();
    const out = await h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n');
    expect(out).toEqual({ draftId: 'd2', link: 'https://community.example.com/community/draft/d2' });
  });

  // t/934 (t/933): the link must be a present, same-origin http(s) URL.
  it.each([
    ['javascript:alert(1)'],
    ['//evil.example/community/draft/d3'],
    ['https://other.example.com/community/draft/d3'],
    ['http://community.example.com/community/draft/d3'], // same host, different scheme = different origin
  ])('refuses a draft link that is not on the base origin: %s', async (link) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd3', link }) });
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n')).rejects.toThrow('on its own origin');
  });

  it.each([[undefined], [null], [''], ['   '], [42]])('refuses a missing or non-string draft link: %s', async (link) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd4', link }) });
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n')).rejects.toThrow('no draft link');
  });

  // t/936 (t/935): credentials and paths outside /community/draft/<id> are refused.
  it.each([
    ['https://user:pass@community.example.com/community/draft/d5'],
    ['https://user@community.example.com/community/draft/d5'],
    ['/community/draft/%2e%2e/x'],
    ['/community/draft/../x'],
    ['/x'],
    ['/community/draft/'],
    ['/community/draft/d5/extra'],
    ['/x/community/draft/abc'], // pins the ^ anchor: a prefixed path must not pass
    ['/evil/community/draft/abc'],
    ['https://:pw@community.example.com/community/draft/abc'], // password only, no username
  ])('refuses a draft link outside /community/draft/<id> or with credentials: %s', async (link) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd5', link }) });
    const h = handlers();
    await expect(h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n')).rejects.toThrow(/draft link/);
  });

  it.each([
    ['/community/draft/abc/', 'https://community.example.com/community/draft/abc/'],
    ['/community/draft/abc?ref=app#top', 'https://community.example.com/community/draft/abc?ref=app#top'],
  ])('accepts and keeps an optional trailing slash or query/fragment on a valid path: %s', async (link, expected) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'abc', link }) });
    const h = handlers();
    const out = await h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n');
    expect(out).toEqual({ draftId: 'abc', link: expected });
  });

  it('trims surrounding whitespace on a valid draft link', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd6', link: '  /community/draft/drf_0a1b2c  ' }) });
    const h = handlers();
    const out = await h['submit-ask-to-community'](null, BASE_URL, fakeResult(), 'n');
    expect(out).toEqual({ draftId: 'd6', link: 'https://community.example.com/community/draft/drf_0a1b2c' });
  });

  // t/735 (t/285 gated keys): the stored result carries questionDrift.warning and per-camp
  // answeredLiteralQuestion/answerNote; the posted body must carry none of them.
  it('posts none of the t/285 gated keys even when the stored result has them', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ draftId: 'x', link: '/community/draft/x' }) });
    const h = handlers();
    const drifted = makeDriftedResult() as unknown as InquiryResult;
    expect(JSON.stringify(drifted)).toContain('answerNote'); // the fixture does carry them
    await h['submit-ask-to-community'](null, BASE_URL, drifted, 'note');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.result.questionDrift ?? {}).not.toHaveProperty('warning');
    expect(body.result.campVerdicts.length).toBeGreaterThan(0);
    for (const v of body.result.campVerdicts) {
      expect(v).not.toHaveProperty('answeredLiteralQuestion');
      expect(v).not.toHaveProperty('answerNote');
    }
    expect(init.body as string).not.toMatch(/"warning"|answeredLiteralQuestion|answerNote/);
  });
});
