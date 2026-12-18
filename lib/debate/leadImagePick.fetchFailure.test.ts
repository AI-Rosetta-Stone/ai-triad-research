// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2412: a failed fetch of the lead image pick says why: the reason, the HTTP status when the fetch gave one, and the host (never the path or query). */
import { describe, it, expect, vi } from 'vitest';
import { OPENVERSE_HOST, describeFetchFailure, pickAndStoreLeadImage, type LeadImageFetch } from './leadImagePick.js';

const hit = {
  id: 'ov-1', title: 'AI governance policy workshop', creator: 'A', url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Secret_File_Name.jpg?token=abc', foreign_landing_url: 'https://example.org/p/1',
  license: 'by', license_version: '2.0', tags: [{ name: 'policy' }], width: 1600, height: 900, mature: false,
};
const store = { write: async () => undefined };

describe('describeFetchFailure', () => {
  it('names reason, status and host', () => {
    expect(describeFetchFailure({ reason: 'http-error', status: 403 }, 'https://upload.wikimedia.org/x/y.jpg?q=1')).toBe('http-error, HTTP 403, upload.wikimedia.org');
  });
  it('leaves the status out when the fetch gave none, and names an unparseable URL as unknown', () => {
    expect(describeFetchFailure({ reason: 'timeout' }, 'https://img.example/a.png')).toBe('timeout, img.example');
    expect(describeFetchFailure({ reason: 'http-error', status: 500 }, 'not a url')).toBe('http-error, HTTP 500, unknown host');
  });
  it('ignores a status that is not an integer', () => {
    expect(describeFetchFailure({ reason: 'http-error', status: Number.NaN }, 'https://h.example/')).toBe('http-error, h.example');
  });
});

describe('the pick records why a download failed', () => {
  it('a 403 from the image host reaches the warn as status and host, without the path or query', async () => {
    const fetch: LeadImageFetch = async (url) => {
      if (new URL(url).hostname === OPENVERSE_HOST) {
        return { ok: true, bytes: new TextEncoder().encode(JSON.stringify({ results: [hit] })), finalUrl: `https://${OPENVERSE_HOST}/v1/images/` };
      }
      return { ok: false, reason: 'http-error', status: 403 };
    };
    const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch, store, warn }, { debateId: 'd1', title: 'Should AI governance be set by policy' });
    expect(r.attempt.outcome).toBe('fetch-failed');
    const text = warn.mock.calls.map(c => String(c[0])).join('\n');
    expect(text).toContain('the image download failed (http-error, HTTP 403, upload.wikimedia.org)');
    expect(text).not.toContain('Secret_File_Name');
    expect(text).not.toContain('token=abc');
  });

  it('a search failure names the status and the Openverse host', async () => {
    const fetch: LeadImageFetch = async () => ({ ok: false, reason: 'http-error', status: 429 });
    const warn = vi.fn();
    await pickAndStoreLeadImage({ fetch, store, warn }, { debateId: 'd1', title: 'Should AI governance be set by policy' });
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toContain('the search failed (http-error, HTTP 429, api.openverse.org)');
  });
});
