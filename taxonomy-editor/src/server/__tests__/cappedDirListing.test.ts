// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1220: a Contents-API directory listing of 1000 entries or more may have been cut with no flag.
 * completeCappedListing re-lists it through the Git Trees API and reports 'listing-truncated' when it
 * cannot show the listing complete, so record-counting callers fail closed.
 */

import { describe, it, expect, vi } from 'vitest';
import { completeCappedListing, noteTruncatedTree, CONTENTS_API_DIR_CAP } from '../storage/githubRestClient.js';
import type { GitHubRestClient } from '../storage/githubRestClient.js';
import type { SyncCredentials } from '../security/githubAppAuth.js';

const creds = { repo: 'o/r' } as unknown as SyncCredentials;

function fakeClient(respond: (path: string) => { ok: boolean; status: number; data: unknown }) {
  const request = vi.fn(async (_c: SyncCredentials, _m: string, path: string) => respond(path));
  return { client: { request } as unknown as GitHubRestClient, request };
}

const names = (n: number, prefix = 'doc') => Array.from({ length: n }, (_v, i) => `${prefix}-${i}.json`);

describe('completeCappedListing (t/1220)', () => {
  it('the cap constant is the Contents API limit', () => {
    expect(CONTENTS_API_DIR_CAP).toBe(1000);
  });

  it('a directory past the Contents cap is re-listed through the Trees API and is complete', async () => {
    const { client, request } = fakeClient(() => ({
      ok: true, status: 200, data: { truncated: false, tree: names(1250).map(path => ({ path, type: 'blob' })) },
    }));
    const seen = new Set<string>(names(1000)); // what the Contents API already gave
    expect(await completeCappedListing(client, creds, 'main', 'summaries', seen)).toBeNull();
    expect(seen.size).toBe(1250);
    expect(seen.has('doc-1249.json')).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toBe('GET');
    expect(request.mock.calls[0][2]).toBe('/repos/o/r/git/trees/main:summaries');
  });

  it('builds the tree-ish for a nested path and encodes each part', async () => {
    const { client, request } = fakeClient(() => ({ ok: true, status: 200, data: { tree: [] } }));
    await completeCappedListing(client, creds, 'api-session/s1', 'a b/c', new Set());
    expect(request.mock.calls[0][2]).toBe('/repos/o/r/git/trees/api-session%2Fs1:a%20b/c');
  });

  it('the repo root lists by ref alone', async () => {
    const { client, request } = fakeClient(() => ({ ok: true, status: 200, data: { tree: [] } }));
    await completeCappedListing(client, creds, 'main', '', new Set());
    expect(request.mock.calls[0][2]).toBe('/repos/o/r/git/trees/main');
  });

  it('a truncated Trees answer is reported degraded, never read as complete', async () => {
    const { client } = fakeClient(() => ({ ok: true, status: 200, data: { truncated: true, tree: [{ path: 'x.json' }] } }));
    const seen = new Set<string>(names(1000));
    expect(await completeCappedListing(client, creds, 'main', 'summaries', seen)).toBe('listing-truncated');
    expect(seen.has('x.json')).toBe(false);
  });

  it('a failed Trees call is reported degraded', async () => {
    const { client } = fakeClient(() => ({ ok: false, status: 502, data: null }));
    expect(await completeCappedListing(client, creds, 'main', 'summaries', new Set(names(1000)))).toBe('listing-truncated');
  });

  it('a not-OK answer is degraded even if its body carries a tree (the !resp.ok clause)', async () => {
    const { client } = fakeClient(() => ({ ok: false, status: 502, data: { tree: [{ path: 'a.json' }], truncated: false } }));
    const seen = new Set<string>();
    expect(await completeCappedListing(client, creds, 'main', 'summaries', seen)).toBe('listing-truncated');
    expect(seen.size).toBe(0);
  });

  it('an OK answer with no tree array is reported degraded', async () => {
    const { client } = fakeClient(() => ({ ok: true, status: 200, data: { message: 'weird' } }));
    expect(await completeCappedListing(client, creds, 'main', 'summaries', new Set())).toBe('listing-truncated');
    const { client: c2 } = fakeClient(() => ({ ok: true, status: 200, data: null }));
    expect(await completeCappedListing(c2, creds, 'main', 'summaries', new Set())).toBe('listing-truncated');
  });

  it('entries without a path are ignored', async () => {
    const { client } = fakeClient(() => ({ ok: true, status: 200, data: { tree: [{ path: 'a.json' }, {}, { path: '' }] } }));
    const seen = new Set<string>();
    expect(await completeCappedListing(client, creds, 'main', 'd', seen)).toBeNull();
    expect([...seen]).toEqual(['a.json']);
  });
});

describe('noteTruncatedTree (t/1240)', () => {
  it('true: records the scaling warning once and returns true', () => {
    const record = vi.fn();
    expect(noteTruncatedTree(true, record, 'sha1', 100000)).toBe(true);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({
      type: 'system.scaling_warning', component: 'github-api', level: 'warn', data: { sha: 'sha1', entryCount: 100000 },
    });
  });

  it('false or missing: records nothing and returns false', () => {
    const record = vi.fn();
    expect(noteTruncatedTree(false, record, 's', 3)).toBe(false);
    expect(noteTruncatedTree(undefined, record, 's', 3)).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
});
