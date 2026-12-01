// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4746/t/4612: web build's REST implementation of the desktop/web-shared Ask
// "Share to Community" upload — POST /api/community/submit/draft. Extracted out of
// web-bridge.ts (ADR-007 line budget); tested standalone so importing it doesn't require
// mocking the rest of web-bridge.ts's large dependency surface.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { resilientFetch } = vi.hoisted(() => ({ resilientFetch: vi.fn() }));

vi.mock('../resilience', () => ({
  resilientFetch,
  categorizeEndpoint: () => 'mutation',
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { submitAskToCommunityRest, absoluteDraftLink } from '../communityAskSubmit';
import { makeValidResult } from '@lib/inquiry/__fixtures__/validResult';
import type { InquiryResult } from '@lib/inquiry';

const RESULT = makeValidResult() as unknown as InquiryResult;

function jsonResponse(body: unknown, ok = true, status = 200, statusText = 'OK'): Response {
  return { ok, status, statusText, json: async () => body } as unknown as Response;
}

describe('submitAskToCommunityRest (t/4746)', () => {
  beforeEach(() => {
    resilientFetch.mockReset();
  });

  it('POSTs { result, note } to /api/community/submit/draft and returns { draftId, link }', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ draftId: 'd1', link: `${window.location.origin}/community/draft/d1` }));
    const result = await submitAskToCommunityRest(RESULT, 'my note');

    expect(result).toEqual({ draftId: 'd1', link: `${window.location.origin}/community/draft/d1` });
    expect(resilientFetch).toHaveBeenCalledTimes(1);
    const [path, init, opts] = resilientFetch.mock.calls[0];
    expect(path).toBe('/api/community/submit/draft');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ result: JSON.parse(JSON.stringify(RESULT)), note: 'my note' });
    expect(opts.maxRetries).toBe(0); // non-idempotent POST — never auto-retried
  });

  // t/924 + t/933: the server returns the review link relative (no configured public origin); callers get an openable
  // URL on this origin, and a link that is missing, off-site or not http(s) is refused.
  it('turns a relative review link into an absolute URL on this origin', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ draftId: 'drf_1', link: '/community/draft/drf_1' }));
    expect((await submitAskToCommunityRest(RESULT, '')).link).toBe(`${window.location.origin}/community/draft/drf_1`);
  });

  it('refuses an off-site link and a missing link instead of returning them', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ draftId: 'drf_2', link: 'https://elsewhere.example/community/draft/drf_2' }));
    await expect(submitAskToCommunityRest(RESULT, '')).rejects.toThrow(/not on this site/);
    resilientFetch.mockResolvedValue(jsonResponse({ draftId: 'drf_3' }));
    await expect(submitAskToCommunityRest(RESULT, '')).rejects.toThrow(/no review link/);
  });

  // t/733 (t/285#53): the strict upload schema refuses the gated fields, so they never leave.
  it('sends the projected result: no drift warning, no per-camp flag or note, directAnswer and debatedTopic kept', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ draftId: 'd1', link: '/community/draft/d1' }));
    const full = {
      ...(makeValidResult() as Record<string, unknown>),
      directAnswer: { text: 'Yes, with limits.', agreement: 'split' },
      questionDrift: { debatedTopic: 'A neighbouring question', driftScore: 0.4, warning: true },
    } as unknown as InquiryResult;
    full.campVerdicts = full.campVerdicts.map((cv) => ({ ...cv, answeredLiteralQuestion: false, answerNote: 'SECRET' })) as never;
    await submitAskToCommunityRest(full, 'n');
    const sent = JSON.parse(resilientFetch.mock.calls[0][1].body).result;
    expect(sent.questionDrift).toEqual({ debatedTopic: 'A neighbouring question', driftScore: 0.4 });
    expect(sent.questionDrift).not.toHaveProperty('warning');
    expect(sent.directAnswer).toEqual({ text: 'Yes, with limits.', agreement: 'split' });
    for (const cv of sent.campVerdicts) {
      expect(cv).not.toHaveProperty('answeredLiteralQuestion');
      expect(cv).not.toHaveProperty('answerNote');
    }
    expect(JSON.stringify(sent)).not.toContain('SECRET');
  });

  it('throws the server-supplied error message on a non-ok response', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ error: 'Client submissions at quota' }, false, 429, 'Too Many Requests'));
    await expect(submitAskToCommunityRest(RESULT, 'note')).rejects.toThrow('Client submissions at quota');
  });

  it('falls back to statusText when the non-ok response body is not valid JSON', async () => {
    resilientFetch.mockResolvedValue({ ok: false, status: 500, statusText: 'Internal Server Error', json: async () => { throw new Error('not json'); } } as unknown as Response);
    await expect(submitAskToCommunityRest(RESULT, 'note')).rejects.toThrow('Internal Server Error');
  });

  it('falls back to "HTTP {status}" when the non-ok JSON body has no error field', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({}, false, 500, 'Internal Server Error'));
    await expect(submitAskToCommunityRest(RESULT, 'note')).rejects.toThrow('HTTP 500');
  });

  it('rethrows a network failure (t/4611: never swallowed)', async () => {
    resilientFetch.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(submitAskToCommunityRest(RESULT, 'note')).rejects.toThrow('ECONNREFUSED');
  });
});

describe('absoluteDraftLink (t/933, Quality p/57#160)', () => {
  const ORIGIN = 'https://app.example';

  it('resolves a root-relative path and passes a same-origin absolute link', () => {
    expect(absoluteDraftLink('/community/draft/drf_1', ORIGIN)).toBe('https://app.example/community/draft/drf_1');
    expect(absoluteDraftLink('https://app.example/community/draft/drf_1', ORIGIN)).toBe('https://app.example/community/draft/drf_1');
  });

  it.each([
    ['javascript:alert(1)'],
    ['//evil.example/community/draft/drf_1'],
    ['https://evil.example/community/draft/drf_1'],
    ['http://app.example/community/draft/drf_1'], // a scheme change is a different origin
    ['https://app.example:8443/community/draft/drf_1'],
    ['data:text/html,<script>1</script>'],
  ])('refuses %s', (link) => {
    expect(() => absoluteDraftLink(link, ORIGIN)).toThrow(/not on this site/);
  });

  it.each([[undefined], [null], [''], ['   '], [42], [{}]])('refuses a missing or non-string link (%j)', (link) => {
    expect(() => absoluteDraftLink(link, ORIGIN)).toThrow(/no review link/);
  });

  // t/935 (Quality p/57#162): credentials never belong in the link, and it stays on the review page.
  it.each([
    ['https://user:pass@app.example/community/draft/drf_1'],
    ['https://user@app.example/community/draft/drf_1'],
    ['https://:pw@app.example/community/draft/drf_1'], // password only: Quality's #5731 survivor
    ['/x/community/draft/drf_1'],         // the ^ anchor: a prefix before the review path (Quality's #5731 survivor)
    ['/evil/community/draft/drf_1'],
    ['/community/draft/%2e%2e/x'],        // resolves out of the review page
    ['/community/draft/../x'],
    ['/x'],
    ['/'],
    ['/community/draft/'],                // no id
    ['/community/draft/drf_1/extra'],
    ['/community/other/drf_1'],
    ['/community/draft/drf_1/../../x'],
  ])('refuses %s', (link) => {
    expect(() => absoluteDraftLink(link, ORIGIN)).toThrow(/not a draft review link/);
  });

  it('accepts the review page with a trailing slash, a query or a fragment', () => {
    expect(absoluteDraftLink('/community/draft/drf_1/', ORIGIN)).toBe('https://app.example/community/draft/drf_1/');
    expect(absoluteDraftLink('/community/draft/drf_1?src=app#top', ORIGIN)).toBe('https://app.example/community/draft/drf_1?src=app#top');
  });
});
