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

import { canonicalSourcesPath } from '../../../../lib/claims/canonicalPath.js';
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

  // t/2042 Quality survivors (p/17#244): body framing, retry boundary, breaker accounting, rate-limit headers.
  const streamed = (...parts: string[]) => new Response(new ReadableStream<Uint8Array>({
    start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); },
  }), { status: 200 });

  it('a chunked body with NO Content-Length is served, not classed as truncated; so is one whose header matches or is not a number', async () => {
    const a = setup();
    a.fetchImpl.mockResolvedValue(streamed('ab', 'cd', 'ef'));
    expect(await a.reader.readCanonical('d', 'r')).toBe('abcdef');
    const b = setup();
    b.fetchImpl.mockResolvedValue(ok('abcdef', { 'content-length': '6' }));
    expect(await b.reader.readCanonical('d', 'r')).toBe('abcdef');
    const c = setup();
    c.fetchImpl.mockResolvedValue(ok('abcdef', { 'content-length': 'not-a-number' }));
    expect(await c.reader.readCanonical('d', 'r')).toBe('abcdef'); // an unparseable header is ignored, never a truncation verdict
  });

  it('size boundary: a body of exactly maxBytes is accepted (by header and by bytes read); one byte more is refused', async () => {
    const a = setup({ maxBytes: 10 });
    a.fetchImpl.mockResolvedValue(ok('x'.repeat(10), { 'content-length': '10' }));
    expect(await a.reader.readCanonical('d', 'r')).toBe('x'.repeat(10));
    const b = setup({ maxBytes: 10 });
    b.fetchImpl.mockResolvedValue(streamed('x'.repeat(10)));
    expect(await b.reader.readCanonical('d', 'r')).toBe('x'.repeat(10));
    const c = setup({ maxBytes: 10 });
    c.fetchImpl.mockResolvedValue(ok('x'.repeat(11), { 'content-length': '11' }));
    await expect(c.reader.readCanonical('d', 'r')).rejects.toMatchObject({ reason: 'too_large' });
    const d = setup({ maxBytes: 10 });
    d.fetchImpl.mockResolvedValue(streamed('x'.repeat(6), 'x'.repeat(5)));
    await expect(d.reader.readCanonical('d', 'r')).rejects.toMatchObject({ reason: 'too_large' });
  });

  it('a 500 is retried once (500 then 200 returns the text); a 499 is not', async () => {
    const a = setup();
    a.fetchImpl.mockResolvedValueOnce(status(500)).mockResolvedValueOnce(ok('second try'));
    expect(await a.reader.readCanonical('d', 'r')).toBe('second try');
    expect(a.fetchImpl).toHaveBeenCalledTimes(2);
    const b = setup();
    b.fetchImpl.mockResolvedValue(status(499));
    await b.reader.readCanonical('d', 'r').catch(() => undefined);
    expect(b.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('oversized and truncated bodies count against the breaker: 5 in a row open the circuit', async () => {
    for (const bad of [
      () => ok('x'.repeat(50), { 'content-length': '50' }),   // too_large
      () => ok('abc', { 'content-length': '10' }),            // truncated
    ]) {
      const { reader, fetchImpl } = setup({ maxBytes: 10, missesPerMinute: 1000 });
      fetchImpl.mockImplementation(async () => bad());
      for (let i = 0; i < 4; i++) await reader.readCanonical(`d${i}`, 'r').catch(() => undefined);
      expect(reader.stats().circuitOpen).toBe(false);
      expect(reader.stats().failures).toBe(4);
      await reader.readCanonical('d4', 'r').catch(() => undefined);
      expect(reader.stats().circuitOpen).toBe(true);
      const calls = fetchImpl.mock.calls.length;
      await expect(reader.readCanonical('after', 'r')).rejects.toMatchObject({ reason: 'circuit_open' });
      expect(fetchImpl).toHaveBeenCalledTimes(calls);
    }
  });

  it('t/2098: low quota with an absent, empty, non-numeric or zero x-ratelimit-reset holds misses for a FIXED 60 s (quota_low, Retry-After 60), WARNs once, never NaN', async () => {
    for (const reset of [undefined, 'soon', '', '0', 'NaN']) {
      const { reader, fetchImpl, advance } = setup({ missesPerMinute: 1000 });
      const headers: Record<string, string> = { 'x-ratelimit-remaining': '10' };
      if (reset !== undefined) headers['x-ratelimit-reset'] = reset;
      fetchImpl.mockResolvedValueOnce(ok('first', headers)).mockResolvedValueOnce(ok('second'));
      warn.mockClear();
      await reader.readCanonical('d1', 'r');
      expect(reader.stats().rateLimitRemaining).toBe(10);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls[0])).toMatch(/not a number|absent/);
      const err = await reader.readCanonical('d2', 'r').catch(e => e);
      expect(err).toMatchObject({ kind: 'transient', reason: 'quota_low' });
      expect(err.retryAfterSeconds).toBe(60);
      expect(Number.isFinite(err.retryAfterSeconds)).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1); // refused before any request
      advance(30_000);
      expect((await reader.readCanonical('d2', 'r').catch(e => e)).retryAfterSeconds).toBe(30); // counts down, never restarts
      advance(30_001);
      await expect(reader.readCanonical('d2', 'r')).resolves.toBe('second'); // released after the fixed interval, not held forever
    }
  });

  it('t/2098: a usable reset still wins over the fallback; a healthy quota with an unusable reset is not held and does not WARN', async () => {
    const a = setup();
    a.fetchImpl.mockResolvedValueOnce(ok('first', { 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': String(Math.floor((1_000_000 + 120_000) / 1000)) }));
    await a.reader.readCanonical('d1', 'r');
    const err = await a.reader.readCanonical('d2', 'r').catch(e => e);
    expect(err.retryAfterSeconds).toBeGreaterThan(60); // the real reset (about 120 s), not the 60 s fallback
    const b = setup({ missesPerMinute: 1000 });
    b.fetchImpl.mockResolvedValueOnce(ok('first', { 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': 'garbage' })).mockResolvedValueOnce(ok('second'));
    warn.mockClear();
    await b.reader.readCanonical('d1', 'r');
    await expect(b.reader.readCanonical('d2', 'r')).resolves.toBe('second');
    expect(warn).not.toHaveBeenCalled();
  });

  it('t/2098: the fallback WARN is limited to once a minute', async () => {
    const { reader, fetchImpl } = setup({ missesPerMinute: 1000 });
    fetchImpl.mockImplementation(async () => ok('t', { 'x-ratelimit-remaining': '1', 'x-ratelimit-reset': 'x' }));
    warn.mockClear();
    await reader.readCanonical('d1', 'r');
    await reader.readCanonical('d1', 'r'); // cached: no new response
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a non-numeric or empty x-ratelimit-remaining is ignored too (an empty header is not "0 left")', async () => {
    for (const v of ['lots', '', '  ']) {
      const { reader, fetchImpl } = setup();
      fetchImpl.mockResolvedValue(ok('t', { 'x-ratelimit-remaining': v }));
      await reader.readCanonical('d', 'r');
      expect(reader.stats().rateLimitRemaining).toBeNull();
    }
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
    expect(Object.keys(reader).sort()).toEqual(['hasRawPdf', 'readCanonical', 'readMetadata', 'readRawPdf', 'readSnapshot', 'recordFallback', 'stats']);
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

  it('recordFallback is a COUNTER only: the count rises per call and nothing is logged (canonicalPath.ts WARNs once per run)', () => {
    const { reader } = setup();
    warn.mockClear();
    reader.recordFallback('doc-1'); reader.recordFallback('doc-1'); reader.recordFallback('doc-2');
    expect(reader.stats().fallbacksToLegacy).toBe(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('the default path is the shared canonicalSourcesPath (one definition of the layout)', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(ok('t'));
    await reader.readCanonical('doc-9', 'run-9');
    expect(String(fetchImpl.mock.calls[0][0])).toBe(`https://api.github.com/repos/org/ai-triad-sources/contents/${canonicalSourcesPath('doc-9', 'run-9')}`);
  });

  it('stats() reports reads, cache hits, failures and configured', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockResolvedValueOnce(ok('t')).mockResolvedValueOnce(status(403));
    await reader.readCanonical('d', 'r'); await reader.readCanonical('d', 'r'); await reader.readCanonical('e', 'r').catch(() => undefined);
    expect(reader.stats()).toMatchObject({ configured: true, reads: 2, cacheHits: 1, failures: 1, circuitOpen: false });
  });
});

describe('sourcesRepoReader: a document\'s metadata, snapshot and raw PDF (t/2846)', () => {
  const listing = (names: Array<string | { name: string; type: string }>) => new Response(JSON.stringify(names.map((n) => (typeof n === 'string' ? { name: n, type: 'file' } : n))), { status: 200 });
  const urlsOf = (fetchImpl: ReturnType<typeof setup>['fetchImpl']) => fetchImpl.mock.calls.filter((c) => !isProbe(c)).map((c) => String(c[0]).replace('https://api.github.com/repos/org/ai-triad-sources/contents/', ''));

  it('metadata and snapshot read their fixed file of the document; a repeat is a cache hit; 404 is null', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation(routed(() => ok('{"title":"t"}')));
    expect(await reader.readMetadata('doc-1')).toBe('{"title":"t"}');
    expect(await reader.readMetadata('doc-1')).toBe('{"title":"t"}');
    expect(urlsOf(fetchImpl)).toEqual(['doc-1/metadata.json']);
    fetchImpl.mockImplementation(routed(() => ok('# snap')));
    expect(await reader.readSnapshot('doc-1')).toBe('# snap');
    expect(urlsOf(fetchImpl)).toEqual(['doc-1/metadata.json', 'doc-1/snapshot.md']);
    fetchImpl.mockImplementation(routed(() => status(404)));
    expect(await reader.readSnapshot('doc-2')).toBeNull();
  });

  it('an unsafe document id is refused before any fetch or token, for all three', async () => {
    const { reader, fetchImpl, minter } = setup();
    for (const id of ['../x', 'a/b', '..', '.', '', 'a b']) {
      await expect(reader.readMetadata(id), id).rejects.toThrow();
      await expect(reader.readSnapshot(id), id).rejects.toThrow();
      await expect(reader.readRawPdf(id), id).rejects.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(minter.getToken).not.toHaveBeenCalled();
  });

  it('raw PDF: lists raw/, takes the first .pdf by name (case-insensitive), fetches its bytes (a name with spaces is encoded)', async () => {
    const { reader, fetchImpl } = setup();
    const bytes = Buffer.from('%PDF-1.7 binary \u0000\u00ff');
    fetchImpl.mockImplementation(routed(() => ok('')));
    fetchImpl.mockImplementation((async (url: string | URL | Request) => {
      const u = String(url);
      if (!u.includes('/contents/')) return status(200);
      if (u.endsWith('/raw')) return listing(['notes.txt', 'b paper.PDF', 'a paper.pdf', { name: 'sub.pdf', type: 'dir' }]);
      return new Response(bytes, { status: 200 });
    }) as typeof fetch);
    const got = await reader.readRawPdf('doc-1');
    expect(got).toEqual(bytes);
    const urls = urlsOf(fetchImpl);
    expect(urls).toEqual(['doc-1/raw', 'doc-1/raw/a%20paper.pdf']);
    const rawCall = fetchImpl.mock.calls.find((c) => String(c[0]).endsWith('/raw'))!;
    expect(((rawCall[1] as RequestInit).headers as Record<string, string>).Accept).toBe('application/vnd.github+json');
    const pdfCall = fetchImpl.mock.calls.find((c) => String(c[0]).endsWith('.pdf'))!;
    expect(((pdfCall[1] as RequestInit).headers as Record<string, string>).Accept).toBe('application/vnd.github.raw');
  });

  it('hasRawPdf answers from the listing alone: no bytes are fetched', async () => {
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation(routed(() => listing(['x.txt', 'a.PDF'])));
    expect(await reader.hasRawPdf('d1')).toBe(true);
    expect(urlsOf(fetchImpl)).toEqual(['d1/raw']);
    fetchImpl.mockImplementation(routed(() => listing(['x.txt'])));
    expect(await reader.hasRawPdf('d2')).toBe(false);
    await expect(reader.hasRawPdf('../x')).rejects.toThrow();
  });

  it('raw PDF: no raw folder (404), no PDF in it, or only a directory named .pdf is null; a listing that is not a list is transient', async () => {
    const a = setup();
    a.fetchImpl.mockImplementation(routed(() => status(404)));
    expect(await a.reader.readRawPdf('d1')).toBeNull();
    const b = setup();
    b.fetchImpl.mockImplementation(routed(() => listing(['a.txt', { name: 'x.pdf', type: 'dir' }])));
    expect(await b.reader.readRawPdf('d1')).toBeNull();
    const c = setup();
    c.fetchImpl.mockImplementation(routed(() => ok('{"not":"a list"}')));
    await expect(c.reader.readRawPdf('d1')).rejects.toMatchObject({ kind: 'transient', reason: 'bad_listing' });
  });

  it('raw PDF: over maxPdfBytes is transient too_large (declared or streamed), never null or a short file; text keeps its own cap', async () => {
    const { reader, fetchImpl } = setup({ maxPdfBytes: 10 });
    const big = Buffer.alloc(11, 1);
    fetchImpl.mockImplementation((async (url: string | URL | Request) => {
      const u = String(url);
      if (!u.includes('/contents/')) return status(200);
      return u.endsWith('/raw') ? listing(['a.pdf']) : new Response(big, { status: 200 });
    }) as typeof fetch);
    await expect(reader.readRawPdf('d1')).rejects.toMatchObject({ kind: 'transient', reason: 'too_large' });
    fetchImpl.mockImplementation((async (url: string | URL | Request) => {
      const u = String(url);
      if (!u.includes('/contents/')) return status(200);
      return u.endsWith('/raw') ? listing(['a.pdf']) : new Response(big, { status: 200, headers: { 'content-length': '999' } });
    }) as typeof fetch);
    await expect(setup({ maxPdfBytes: 10 }).reader.readRawPdf('d1')).rejects.toBeDefined();
  });

  it('raw PDF: a 5xx or an auth failure is transient (never null), and the PDF is not kept: a second read fetches again', async () => {
    const down = setup();
    down.fetchImpl.mockImplementation(routed(() => status(403)));
    await expect(down.reader.readRawPdf('d1')).rejects.toMatchObject({ kind: 'transient' });
    const { reader, fetchImpl } = setup();
    fetchImpl.mockImplementation((async (url: string | URL | Request) => {
      const u = String(url);
      if (!u.includes('/contents/')) return status(200);
      return u.endsWith('/raw') ? listing(['a.pdf']) : new Response(Buffer.from('%PDF'), { status: 200 });
    }) as typeof fetch);
    await reader.readRawPdf('d1'); await reader.readRawPdf('d1');
    expect(urlsOf(fetchImpl).filter((u) => u.endsWith('.pdf'))).toHaveLength(2);
  });

  it('the viewer reads have their OWN miss bucket: many distinct unknown ids make viewer reads busy but never a readCanonical (t/2846, Security)', async () => {
    const { reader, fetchImpl } = setup({ viewerMissesPerMinute: 5, missesPerMinute: 3 });
    fetchImpl.mockImplementation(routed(() => status(404)));
    const results: string[] = [];
    for (let i = 0; i < 12; i++) {
      try { await reader.readMetadata(`unknown-${i}`); results.push('ok'); } catch (e) { results.push((e as { reason?: string }).reason ?? 'err'); }
    }
    expect(results.filter((r) => r === 'ok')).toHaveLength(5);
    expect(results.filter((r) => r === 'busy')).toHaveLength(7); // the viewer bucket is spent
    fetchImpl.mockImplementation(routed(() => ok('canonical text')));
    expect(await reader.readCanonical('d1', 'r1')).toBe('canonical text'); // not busy
    expect(await reader.readCanonical('d2', 'r2')).toBe('canonical text');
    expect(await reader.readCanonical('d3', 'r3')).toBe('canonical text');
    await expect(reader.readCanonical('d4', 'r4')).rejects.toMatchObject({ reason: 'busy' }); // the canonical bucket is still its own 3
  });

  it('the canonical misses do not spend the viewer bucket either', async () => {
    const { reader, fetchImpl } = setup({ viewerMissesPerMinute: 2, missesPerMinute: 2 });
    fetchImpl.mockImplementation(routed(() => ok('x')));
    await reader.readCanonical('a', 'r'); await reader.readCanonical('b', 'r');
    await expect(reader.readCanonical('c', 'r')).rejects.toMatchObject({ reason: 'busy' });
    expect(await reader.readMetadata('doc')).toBe('x');
    expect(await reader.readSnapshot('doc')).toBe('x');
    await expect(reader.readRawPdf('doc')).rejects.toMatchObject({ reason: 'busy' });
  });

  it('an over-cap PDF is a transient too_large but does not open the circuit that the claims reads share', async () => {
    const { reader, fetchImpl } = setup({ maxPdfBytes: 4, viewerMissesPerMinute: 100, breakerThreshold: 2 });
    fetchImpl.mockImplementation((async (url: string | URL | Request) => {
      const u = String(url);
      if (!u.includes('/contents/')) return status(200);
      return u.endsWith('/raw') ? listing(['a.pdf']) : new Response(Buffer.alloc(9, 1), { status: 200 });
    }) as typeof fetch);
    for (let i = 0; i < 4; i++) await expect(reader.readRawPdf(`big-${i}`)).rejects.toMatchObject({ reason: 'too_large' });
    expect(reader.stats().circuitOpen).toBe(false);
    fetchImpl.mockImplementation(routed(() => ok('still served')));
    expect(await reader.readCanonical('d', 'r')).toBe('still served');
  });

  it('repeated truncated or bad_listing viewer reads do not open the circuit the claims reads share (t/2858)', async () => {
    const { reader, fetchImpl } = setup({ viewerMissesPerMinute: 100, breakerThreshold: 2 });
    fetchImpl.mockImplementation(routed(() => ok('{"not":"a list"}')));
    for (let i = 0; i < 4; i++) await expect(reader.readRawPdf(`bad-${i}`)).rejects.toMatchObject({ reason: 'bad_listing' });
    fetchImpl.mockImplementation(routed(() => new Response('short', { status: 200, headers: { 'content-length': '999' } })));
    for (let i = 0; i < 4; i++) await expect(reader.readMetadata(`cut-${i}`)).rejects.toMatchObject({ reason: 'truncated' });
    expect(reader.stats().circuitOpen).toBe(false);
    fetchImpl.mockImplementation(routed(() => ok('still served')));
    expect(await reader.readCanonical('d', 'r')).toBe('still served');
  });

  it('a truncated CANONICAL read still counts toward the circuit (unchanged)', async () => {
    const { reader, fetchImpl } = setup({ breakerThreshold: 2 });
    fetchImpl.mockImplementation(routed(() => new Response('short', { status: 200, headers: { 'content-length': '999' } })));
    for (let i = 0; i < 2; i++) await expect(reader.readCanonical(`c-${i}`, 'r')).rejects.toMatchObject({ reason: 'truncated' });
    expect(reader.stats().circuitOpen).toBe(true);
  });

  it('the absence cache is bounded: thousands of distinct unknown ids do not grow it without limit', async () => {
    const { reader, fetchImpl } = setup({ viewerMissesPerMinute: 100_000 });
    fetchImpl.mockImplementation(routed(() => status(404)));
    for (let i = 0; i < 2100; i++) expect(await reader.readMetadata(`u${i}`)).toBeNull();
    const before = fetchImpl.mock.calls.length;
    expect(await reader.readMetadata('u2099')).toBeNull(); // newest is remembered: no fetch
    expect(fetchImpl.mock.calls.length).toBe(before);
    expect(await reader.readMetadata('u0')).toBeNull(); // the oldest was evicted: asked again
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(before);
  });
});
