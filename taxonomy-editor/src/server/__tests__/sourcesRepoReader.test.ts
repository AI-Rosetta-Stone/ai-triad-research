// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2042 (D-146 C2): the read-only sources-repo reader. Fake fetch and fake clock only: no network, no token. */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, server: { ...real.log.server, warn } } };
});

import { createSourcesRepoReader, type SourcesRepoReaderOptions, type SourcesTokenMinter } from '../storage/sourcesRepoReader.js';

const SECRET = 'ghs_SECRET_TOKEN_VALUE';
const tick = () => new Promise<void>(res => setImmediate(res));

function setup(over: Partial<SourcesRepoReaderOptions> = {}, token: string | null = SECRET) {
  let t = 1_000_000;
  const minter: SourcesTokenMinter = { getToken: vi.fn(async () => token), tokenExpiresAtMs: () => t + 3_600_000 };
  const fetchImpl = vi.fn<typeof fetch>();
  const reader = createSourcesRepoReader({ minter, repo: 'org/ai-triad-sources', fetchImpl, now: () => t, timeoutMs: 50, ...over });
  return { reader, fetchImpl, minter, advance: (ms: number) => { t += ms; } };
}
const ok = (text: string, headers: Record<string, string> = {}) => new Response(text, { status: 200, headers });
const status = (s: number, headers: Record<string, string> = {}) => new Response('', { status: s, headers });

/** A fetch that answers the contents URL and the repo probe URL separately (a contents 404 is only an absence when the repo probe is 200). */
const routed = (contents: () => Response | Promise<Response>, repo: () => Response | Promise<Response> = () => status(200)) =>
  (async (url: string | URL | Request) => (String(url).includes('/contents/') ? contents() : repo())) as typeof fetch;
const isProbe = (c: unknown[]) => !String(c[0]).includes('/contents/');

beforeEach(() => warn.mockClear());

describe('sourcesRepoReader (t/2042)', () => {
  it('200: returns the text; asks the contents API for the raw file on the default branch with a bearer token', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(ok('canonical text'));
    expect(await reader.readCanonical('doc-1', 'run-1')).toBe('canonical text');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://api.github.com/repos/org/ai-triad-sources/contents/doc-1/derived/run-1/canonical.txt');
    expect(String(url)).not.toContain('ref=');
    expect((init as RequestInit).method).toBe('GET');
    const h = (init as RequestInit).headers as Record<string, string>;
    expect(h.Accept).toBe('application/vnd.github.raw');
    expect(h.Authorization).toBe(`Bearer ${SECRET}`);
  });

  it('404 is an absence (null), remembered for 60 s, then asked again', async () => {
    const { reader, fetchImpl, advance } = setup();
    fetchImpl.mockImplementation(routed(() => status(404)));
    expect(await reader.readCanonical('d', 'r')).toBeNull();
    expect(await reader.readCanonical('d', 'r')).toBeNull();
    expect(fetchImpl.mock.calls.filter(c => !isProbe(c))).toHaveLength(1); // the second answer is the negative cache
    advance(60_001);
    fetchImpl.mockImplementation(routed(() => ok('now present')));
    expect(await reader.readCanonical('d', 'r')).toBe('now present');
  });

  it('a contents 404 is an absence only if GET /repos/<repo> is 200 with the same token; otherwise transient repo_unreachable (never null, no fallback)', async () => {
    for (const repoAnswer of [404, 401, 403, 500]) {
      const { reader, fetchImpl, minter } = setup({ missesPerMinute: 1000 });
      fetchImpl.mockImplementation(routed(() => status(404), () => status(repoAnswer)));
      const err = await reader.readCanonical('d', 'r').catch(e => e);
      expect(err).toMatchObject({ kind: 'transient', reason: 'repo_unreachable', retryAfterSeconds: 30 });
      expect(minter.getToken).toHaveBeenCalled();
      const probe = fetchImpl.mock.calls.find(isProbe)!;
      expect(String(probe[0])).toBe('https://api.github.com/repos/org/ai-triad-sources');
      expect(((probe[1] as RequestInit).headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
      expect(reader.stats().failures).toBe(1); // counted for the breaker
      // the failed answer is not negative-cached: once the repo is visible, the next read asks again
      fetchImpl.mockImplementation(routed(() => ok('visible now')));
      expect(await reader.readCanonical('d', 'r')).toBe('visible now');
    }
  });

  it('a repo probe that times out or fails on the network is transient repo_unreachable', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation(routed(() => status(404), () => Promise.reject(new Error('ECONNRESET'))));
    await expect(reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'repo_unreachable' });
  });

  it('a positive repo probe is cached 5 minutes (one probe for N misses), then asked again; concurrent 404s share one probe', async () => {
    const { reader, fetchImpl, advance } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(routed(() => status(404)));
    for (let i = 0; i < 5; i++) expect(await reader.readCanonical(`d${i}`, 'r')).toBeNull();
    expect(fetchImpl.mock.calls.filter(isProbe)).toHaveLength(1);
    advance(5 * 60_000 + 1);
    expect(await reader.readCanonical('late', 'r')).toBeNull();
    expect(fetchImpl.mock.calls.filter(isProbe)).toHaveLength(2);
    // single-flight: a burst of 404s on different documents shares one probe
    const b = setup({ missesPerMinute: 1000 });
    let release!: (r: Response) => void;
    b.fetchImpl.mockImplementation(routed(() => status(404), () => new Promise<Response>(res => { release = res; })));
    const calls = Array.from({ length: 6 }, (_, i) => b.reader.readCanonical(`x${i}`, 'r'));
    await tick(); await tick();
    release(status(200));
    expect(await Promise.all(calls)).toEqual(Array(6).fill(null));
    expect(b.fetchImpl.mock.calls.filter(isProbe)).toHaveLength(1);
  });

  it('a 200 or any non-404 contents answer does not spend a repo probe', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation(routed(() => ok('t')));
    await reader.readCanonical('d', 'r');
    expect(fetchImpl.mock.calls.filter(isProbe)).toHaveLength(0);
  });

  it.each([[401, 'auth'], [403, 'auth'], [429, 'rate_limited']])('%i is a transient error, never null, and is not cached', async (code, reason) => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValueOnce(status(code, code === 429 ? { 'retry-after': '17' } : {}));
    const err = await reader.readCanonical('d', 'r').catch(e => e);
    expect(err).toMatchObject({ kind: 'transient', reason });
    if (code === 429) expect(err.retryAfterSeconds).toBe(17);
    fetchImpl.mockResolvedValueOnce(ok('back'));
    expect(await reader.readCanonical('d', 'r')).toBe('back');
  });

  it('a 5xx is retried once: 5xx then success returns the text; 5xx twice is transient', async () => {
    const a = setup();
    a.fetchImpl.mockResolvedValueOnce(status(502)).mockResolvedValueOnce(ok('second try'));
    expect(await a.reader.readCanonical('d', 'r')).toBe('second try');
    expect(a.fetchImpl).toHaveBeenCalledTimes(2);
    const b = setup();
    b.fetchImpl.mockImplementation(async () => status(503));
    await expect(b.reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'http_503' });
    expect(b.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('a 4xx other than 404 is not retried', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(status(403));
    await reader.readCanonical('d', 'r').catch(() => undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a timeout (the fetch never answers) is retried once, then transient', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation((_u, init) => new Promise((_res, rej) => {
      (init as RequestInit).signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    await expect(reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'timeout' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('a network error is transient', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockRejectedValue(new Error('ECONNRESET'));
    await expect(reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'network' });
  });

  it('no token (minter returns null) is transient, with no fetch', async () => {
    const { reader, fetchImpl } = setup({}, null);
    await expect(reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'no_token' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a body over the cap is refused, by Content-Length and by bytes read', async () => {
    const a = setup({ maxBytes: 10 });
    a.fetchImpl.mockResolvedValue(ok('x'.repeat(5), { 'content-length': '999' }));
    await expect(a.reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'too_large' });
    const b = setup({ maxBytes: 10 });
    b.fetchImpl.mockResolvedValue(ok('x'.repeat(11)));
    await expect(b.reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'too_large' });
  });

  it('a truncated body (fewer bytes than Content-Length) is transient, not short text', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(ok('abc', { 'content-length': '10' }));
    await expect(reader.readCanonical('d', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'truncated' });
  });

  it('LRU: bounded by entry count (oldest first) and by bytes', async () => {
    const a = setup({ lruMaxEntries: 2 });
    a.fetchImpl.mockImplementation(async () => ok('t'));
    await a.reader.readCanonical('d1', 'r'); await a.reader.readCanonical('d2', 'r'); await a.reader.readCanonical('d3', 'r');
    expect(a.fetchImpl).toHaveBeenCalledTimes(3);
    await a.reader.readCanonical('d3', 'r'); await a.reader.readCanonical('d2', 'r');
    expect(a.fetchImpl).toHaveBeenCalledTimes(3); // d2 and d3 are still held
    await a.reader.readCanonical('d1', 'r');
    expect(a.fetchImpl).toHaveBeenCalledTimes(4); // d1 was evicted
    const b = setup({ lruMaxBytes: 10 });
    b.fetchImpl.mockImplementation(async () => ok('123456'));
    await b.reader.readCanonical('d1', 'r'); await b.reader.readCanonical('d2', 'r'); // 12 bytes > 10: d1 goes
    await b.reader.readCanonical('d2', 'r');
    expect(b.fetchImpl).toHaveBeenCalledTimes(2);
    await b.reader.readCanonical('d1', 'r');
    expect(b.fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('a recently used entry is kept over an older one', async () => {
    const { reader, fetchImpl } = setup({ lruMaxEntries: 2 });
    fetchImpl.mockImplementation(async () => ok('t'));
    await reader.readCanonical('a', 'r'); await reader.readCanonical('b', 'r');
    await reader.readCanonical('a', 'r'); // a is now newest
    await reader.readCanonical('c', 'r'); // evicts b
    await reader.readCanonical('a', 'r');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await reader.readCanonical('b', 'r');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('single flight: 10 concurrent callers share one fetch', async () => {
    const { reader, fetchImpl } = setup();
    let release!: (r: Response) => void;
    fetchImpl.mockImplementation(() => new Promise<Response>(res => { release = res; }));
    const calls = Array.from({ length: 10 }, () => reader.readCanonical('d', 'r'));
    await tick();
    release(ok('shared'));
    expect(await Promise.all(calls)).toEqual(Array(10).fill('shared'));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('miss budget: the 21st miss in a minute is a transient busy with Retry-After; hits are free; the window slides', async () => {
    const { reader, fetchImpl, advance } = setup();
    fetchImpl.mockImplementation(async () => ok('t'));
    for (let i = 0; i < 20; i++) await reader.readCanonical(`d${i}`, 'r');
    const err = await reader.readCanonical('d20', 'r').catch(e => e);
    expect(err).toMatchObject({ kind: 'transient', reason: 'busy' });
    expect(err.retryAfterSeconds).toBeGreaterThan(0);
    await expect(reader.readCanonical('d19', 'r')).resolves.toBe('t'); // a cached entry costs no token
    advance(60_001);
    await expect(reader.readCanonical('d20', 'r')).resolves.toBe('t');
  });

  it('quota guard: a miss is refused while the sources App reports fewer than 500 requests left, until the reset time', async () => {
    const { reader, fetchImpl, advance } = setup();
    fetchImpl.mockResolvedValueOnce(ok('first', { 'x-ratelimit-remaining': '499', 'x-ratelimit-reset': String(Math.floor((1_000_000 + 120_000) / 1000)) }));
    await reader.readCanonical('d1', 'r');
    expect(reader.stats().rateLimitRemaining).toBe(499);
    await expect(reader.readCanonical('d2', 'r')).rejects.toMatchObject({ kind: 'transient', reason: 'quota_low' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    advance(130_000);
    fetchImpl.mockResolvedValueOnce(ok('later'));
    await expect(reader.readCanonical('d2', 'r')).resolves.toBe('later');
  });

  it('circuit breaker: 5 consecutive failures open it for 30 s; then one half-open probe closes it on success', async () => {
    const { reader, fetchImpl, advance } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(async () => status(403));
    for (let i = 0; i < 5; i++) await reader.readCanonical(`d${i}`, 'r').catch(() => undefined);
    expect(reader.stats().circuitOpen).toBe(true);
    const calls = fetchImpl.mock.calls.length;
    await expect(reader.readCanonical('x', 'r')).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
    advance(30_001);
    fetchImpl.mockImplementation(async () => ok('recovered'));
    await expect(reader.readCanonical('x', 'r')).resolves.toBe('recovered');
    expect(reader.stats().circuitOpen).toBe(false);
  });

  it('circuit breaker: a failed half-open probe re-opens it', async () => {
    const { reader, fetchImpl, advance } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(async () => status(403));
    for (let i = 0; i < 5; i++) await reader.readCanonical(`d${i}`, 'r').catch(() => undefined);
    advance(30_001);
    await reader.readCanonical('probe', 'r').catch(() => undefined);
    expect(reader.stats().circuitOpen).toBe(true);
  });

  it('a 404 and a 200 reset the failure count (only consecutive failures open the circuit)', async () => {
    const { reader, fetchImpl } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(async () => status(403));
    for (let i = 0; i < 4; i++) await reader.readCanonical(`f${i}`, 'r').catch(() => undefined);
    fetchImpl.mockImplementation(routed(() => status(404)));
    await reader.readCanonical('gone', 'r');
    fetchImpl.mockImplementation(async () => status(403));
    for (let i = 0; i < 4; i++) await reader.readCanonical(`g${i}`, 'r').catch(() => undefined);
    expect(reader.stats().circuitOpen).toBe(false);
  });

  it.each([
    ['../x', 'r'], ['d', '..'], ['d/e', 'r'], ['d', 'r/../x'], ['', 'r'], ['d', ''], ['d e', 'r'], ['d', 'r%2e'], ['d\\e', 'r'],
  ])('refuses an unsafe id (%j, %j) before any fetch or token', async (doc, run) => {
    const { reader, fetchImpl, minter } = setup();
    await expect(reader.readCanonical(doc, run)).rejects.toThrow(/Refused/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(minter.getToken).not.toHaveBeenCalled();
  });

  it('a resolver that names any other file or a traversal is refused', async () => {
    for (const p of ['d/derived/r/other.txt', 'd/../canonical.txt', '/abs/canonical.txt', 'canonical.txt']) {
      const { reader, fetchImpl } = setup({ resolvePath: () => p });
      await expect(reader.readCanonical('d', 'r')).rejects.toThrow(/Refused/);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('a swappable resolver changes the path (Shared Lib t/2037)', async () => {
    const { reader, fetchImpl } = setup({ resolvePath: (d, r) => `sources/${d}/${r}/canonical.txt` });
    fetchImpl.mockResolvedValue(ok('t'));
    await reader.readCanonical('d', 'r');
    expect(String(fetchImpl.mock.calls[0][0])).toContain('/contents/sources/d/r/canonical.txt');
  });

  it('rejects a repo that is not owner/repo', () => {
    expect(() => createSourcesRepoReader({ minter: { getToken: async () => 't', tokenExpiresAtMs: () => 0 }, repo: 'a/b/../c' })).toThrow(/owner\/repo/);
  });

  it('there is no write surface', () => {
    const { reader } = setup();
    expect(Object.keys(reader).sort()).toEqual(['readCanonical', 'recordFallback', 'stats']);
  });

  it('the token and the Authorization header never reach a log line', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(status(403));
    await reader.readCanonical('d', 'r').catch(() => undefined);
    reader.recordFallback('d');
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Bearer|Authorization/i);
  });

  it('failure WARNs are limited to one per class per minute', async () => {
    const { reader, fetchImpl, advance } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(async () => status(403));
    for (let i = 0; i < 3; i++) await reader.readCanonical(`d${i}`, 'r').catch(() => undefined);
    expect(warn).toHaveBeenCalledTimes(1);
    advance(60_001);
    await reader.readCanonical('d9', 'r').catch(() => undefined);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('recordFallback counts every fallback and WARNs once per document per minute, naming only the doc', () => {
    const { reader, advance } = setup();
    reader.recordFallback('doc-1'); reader.recordFallback('doc-1'); reader.recordFallback('doc-2');
    expect(reader.stats().fallbacksToLegacy).toBe(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls[0])).toContain('sources_fallback_to_legacy');
    advance(60_001);
    reader.recordFallback('doc-1');
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('stats() reports reads, cache hits, failures and configured', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValueOnce(ok('t')).mockResolvedValueOnce(status(403));
    await reader.readCanonical('d', 'r'); await reader.readCanonical('d', 'r'); await reader.readCanonical('e', 'r').catch(() => undefined);
    expect(reader.stats()).toMatchObject({ configured: true, reads: 2, cacheHits: 1, failures: 1, circuitOpen: false });
  });
});
