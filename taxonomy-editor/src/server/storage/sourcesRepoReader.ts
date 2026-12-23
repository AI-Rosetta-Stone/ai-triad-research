// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2042 (D-146 C2, design t/2038#1): a READ-ONLY reader for the private `ai-triad-sources` repo, used by the hosted
 * evidence reader to serve one file shape only: `<doc>/derived/<run>/canonical.txt` (the third-party source text).
 *
 *   - It is NOT a second GitHubAPIBackend. One GET per miss: `/repos/<repo>/contents/<path>` with
 *     `Accept: application/vnd.github.raw`, no `ref` (the repo's default branch). There is no write method.
 *   - 404 is the only "absent" (returns null, remembered 60 s). EVERYTHING else (no token, 401/403, 429, 5xx after
 *     one retry, timeout, a body over the cap, a truncated body, an open circuit, a spent budget) throws the existing
 *     `{ kind: 'transient' }` ActionableError, never null: the dual-build rule (an outage must not look like "no v2 text").
 *   - Runs are immutable, so an in-memory LRU keyed (doc, run) holds 24 entries / 64 MB, single-flight per key. No disk
 *     cache (D-146: third-party texts stay off the container disk).
 *   - Bounds on misses only (a hit costs nothing): 20 fetches per rolling minute process-wide; a miss is refused while
 *     the sources installation reports fewer than 500 requests remaining; 5 consecutive failures open a circuit for 30 s,
 *     then one half-open probe.
 *   - The token comes from Security's minter (security/githubAppAuth.ts, t/2041) and is never logged.
 * The canonical_sha256 check stays in lib/claims/documentEvidence.ts: the text comes from here, the manifest from the
 * data repo, so a swapped text is a `canonical_mismatch` exactly as before.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { canonicalSourcesPath } from '../../../../lib/claims/canonicalPath.js';

/** The slice of Security's minter this reader needs (t/2041 contract). getToken never throws; null means no token. */
export interface SourcesTokenMinter {
  getToken(): Promise<string | null>;
  tokenExpiresAtMs(): number;
}

export interface SourcesReaderStats {
  configured: boolean;
  reads: number;
  cacheHits: number;
  fallbacksToLegacy: number;
  failures: number;
  circuitOpen: boolean;
  rateLimitRemaining: number | null;
}

export interface SourcesRepoReader {
  /** The run's canonical text, or null when the sources repo has no such file (a real 404). Throws {kind:'transient'} otherwise. */
  readCanonical(docId: string, runId: string): Promise<string | null>;
  /** t/2846: `<doc>/metadata.json`, or null on a real 404. Throws {kind:'transient'} otherwise. Plain-segment ids only. */
  readMetadata(docId: string): Promise<string | null>;
  /** t/2846: `<doc>/snapshot.md`, or null on a real 404. Throws {kind:'transient'} otherwise. */
  readSnapshot(docId: string): Promise<string | null>;
  /** t/2846: the bytes of the first `*.pdf` (case-insensitive, name-sorted) of `<doc>/raw/`; null when there is no raw folder or no PDF. Over `maxPdfBytes` is transient `too_large`. Never cached. */
  readRawPdf(docId: string): Promise<Buffer | null>;
  /** t/2846: whether `<doc>/raw/` holds a PDF, from the listing alone (no bytes). Same errors as `readRawPdf`. */
  hasRawPdf(docId: string): Promise<boolean>;
  /** Called by the sources adapter when it falls back to the data copy after a null: a COUNTER only (fallbacksToLegacy). The WARN is lib/claims/canonicalPath.ts's, once per run. */
  recordFallback(docId: string): void;
  stats(): SourcesReaderStats;
}

/** A pure (docId, runId) -> repo-relative path function; the default is Shared Lib's one definition of the sources layout (t/2037). */
export type SourcesPathResolver = (docId: string, runId: string) => string;

export interface SourcesRepoReaderOptions {
  minter: SourcesTokenMinter;
  /** owner/repo */
  repo: string;
  resolvePath?: SourcesPathResolver;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
  /** t/2846: the cap of one raw PDF (default 25 MB). */
  maxPdfBytes?: number;
  lruMaxEntries?: number;
  lruMaxBytes?: number;
  missesPerMinute?: number;
  /** t/2846: the SEPARATE per-minute budget of the viewer reads (metadata, snapshot, raw listing, PDF); default 30. A flood of them can never make a `readCanonical` answer `busy`. */
  viewerMissesPerMinute?: number;
  minRemaining?: number;
  negativeTtlMs?: number;
  breakerThreshold?: number;
  breakerOpenMs?: number;
}

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const MINUTE_MS = 60_000;
const NEGATIVE_MAX_ENTRIES = 2000;
const REPO_OK_MS = 5 * MINUTE_MS;
/** t/2098: how long misses are held when the quota is low and x-ratelimit-reset is unusable. */
const FALLBACK_RETRY_MS = 60_000;

function transient(reason: string, problem: string, extra: { retryAfterSeconds?: number } = {}): never {
  throw Object.assign(new ActionableError({
    goal: 'Read a source text from the sources repo',
    problem,
    location: 'server/storage/sourcesRepoReader.ts → readCanonical',
    nextSteps: ['Retry the request', 'Check the sources App, its token and the GitHub rate limit on /health (sourcesRepo)'],
  }), { kind: 'transient' as const, reason, ...extra });
}

/** The one path shape this client may ask for: plain segments, no traversal, only canonical.txt. */
function checkedPath(docId: string, runId: string, resolve: SourcesPathResolver): string {
  const bad = (what: string): never => { throw new ActionableError({
    goal: 'Read a source text from the sources repo',
    problem: `Refused: ${what}`,
    location: 'server/storage/sourcesRepoReader.ts → readCanonical',
    nextSteps: ['Ask for <doc>/derived/<run>/canonical.txt with plain segments only'],
  }); };
  if (!SEGMENT_RE.test(docId) || docId === '.' || docId === '..') bad('unsafe document id');
  if (!SEGMENT_RE.test(runId) || runId === '.' || runId === '..') bad('unsafe run id');
  const p = resolve(docId, runId);
  const segs = p.split('/');
  if (segs.length < 2 || segs.some(s => s === '' || s === '.' || s === '..' || !SEGMENT_RE.test(s)) || segs[segs.length - 1] !== 'canonical.txt') {
    bad('the resolved path is not a plain <doc>/.../canonical.txt path');
  }
  return p;
}

/** t/2846: a file name inside `<doc>/raw/`: no separator, no control character (a real name may hold spaces and parentheses; the URL builder encodes each segment). */
const SAFE_FILE_NAME = /^[^/\\\u0000-\u001f]{1,200}$/;

/** t/2846: the one id shape this client may ask for: a plain segment, no traversal. */
function checkedDocId(docId: string): void {
  if (!SEGMENT_RE.test(docId) || docId === '.' || docId === '..') {
    throw new ActionableError({
      goal: 'Read a source file from the sources repo', problem: 'Refused: unsafe document id',
      location: 'server/storage/sourcesRepoReader.ts → checkedDocId', nextSteps: ['Ask for <doc>/metadata.json, snapshot.md or raw/*.pdf with a plain document id'],
    });
  }
}

/** The two independent per-minute miss budgets: the claims canonical reads, and the viewer reads (t/2846). */
function newMissBuckets(opts: SourcesRepoReaderOptions): Record<'canonical' | 'viewer', { times: number[]; limit: number }> {
  return {
    canonical: { times: [], limit: opts.missesPerMinute ?? 20 },
    viewer: { times: [], limit: opts.viewerMissesPerMinute ?? 30 },
  };
}

interface Hit { text: string; bytes: number }

export function createSourcesRepoReader(opts: SourcesRepoReaderOptions): SourcesRepoReader {
  if (!REPO_RE.test(opts.repo)) {
    throw new ActionableError({
      goal: 'Configure the sources repo reader',
      problem: `SOURCES_REPO must be owner/repo, got "${opts.repo}"`,
      location: 'server/storage/sourcesRepoReader.ts → createSourcesRepoReader',
      nextSteps: ['Set SOURCES_REPO to the sources repo as owner/repo'],
    });
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const resolve = opts.resolvePath ?? canonicalSourcesPath;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const maxPdfBytes = opts.maxPdfBytes ?? 25 * 1024 * 1024;
  const lruMaxEntries = opts.lruMaxEntries ?? 24;
  const lruMaxBytes = opts.lruMaxBytes ?? 64 * 1024 * 1024;
  const missBuckets = newMissBuckets(opts);
  const minRemaining = opts.minRemaining ?? 500;
  const negativeTtlMs = opts.negativeTtlMs ?? MINUTE_MS;
  const breakerThreshold = opts.breakerThreshold ?? 5;
  const breakerOpenMs = opts.breakerOpenMs ?? 30_000;

  const lru = new Map<string, Hit>(); // insertion order = recency (a hit re-inserts)
  let lruBytes = 0;
  const negative = new Map<string, number>(); // key -> expiry
  /** An absence is remembered for `negativeTtlMs`; the map is bounded (oldest first), because viewer ids come from callers and a flood of random ids must not grow it without limit. */
  function rememberAbsent(key: string): void {
    if (negative.size >= NEGATIVE_MAX_ENTRIES) negative.delete(negative.keys().next().value as string);
    negative.set(key, now() + negativeTtlMs);
  }
  const inflight = new Map<string, Promise<string | null>>();
  let consecutiveFailures = 0;
  let openUntil = 0;
  let probing = false;
  let remaining: number | null = null;
  let resetAtMs = 0;
  const counters = { reads: 0, cacheHits: 0, fallbacksToLegacy: 0, failures: 0 };
  const lastWarn = new Map<string, number>();
  let repoOkUntil = 0;
  let repoProbe: Promise<void> | null = null;
  const contentsUrl = (path: string): string => `https://api.github.com/repos/${opts.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;

  function warnOnce(klass: string, fields: Record<string, unknown>, message: string): void {
    const t = now();
    const last = lastWarn.get(klass);
    if (last !== undefined && t - last < MINUTE_MS) return;
    if (lastWarn.size > 500) lastWarn.clear();
    lastWarn.set(klass, t);
    log.server.warn({ ...fields, repo: opts.repo }, message);
  }

  function lruGet(key: string): string | null {
    const e = lru.get(key);
    if (!e) return null;
    lru.delete(key); lru.set(key, e);
    return e.text;
  }
  function lruPut(key: string, text: string): void {
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > lruMaxBytes) return; // larger than the whole cache: serve it, never keep it
    const old = lru.get(key);
    if (old) { lruBytes -= old.bytes; lru.delete(key); }
    lru.set(key, { text, bytes });
    lruBytes += bytes;
    while (lru.size > lruMaxEntries || lruBytes > lruMaxBytes) {
      const oldest = lru.keys().next().value as string;
      lruBytes -= lru.get(oldest)!.bytes;
      lru.delete(oldest);
    }
  }

  function admitMiss(bucket: keyof typeof missBuckets): void {
    const { times: missTimes, limit: missesPerMinute } = missBuckets[bucket];
    const t = now();
    if (t < openUntil) transient('circuit_open', 'The sources repo reader is paused after repeated failures (circuit open)', { retryAfterSeconds: Math.ceil((openUntil - t) / 1000) });
    if (openUntil !== 0 && t >= openUntil) { // half-open: exactly one probe at a time
      if (probing) transient('circuit_open', 'The sources repo reader is probing after repeated failures (circuit half-open)', { retryAfterSeconds: 5 });
      probing = true;
    }
    if (remaining !== null && remaining < minRemaining && t < resetAtMs) {
      if (probing) probing = false;
      transient('quota_low', `The sources App has ${remaining} GitHub requests left (guard ${minRemaining})`, { retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - t) / 1000)) });
    }
    while (missTimes.length > 0 && t - missTimes[0] >= MINUTE_MS) missTimes.shift();
    if (missTimes.length >= missesPerMinute) {
      if (probing) probing = false;
      transient('busy', `More than ${missesPerMinute} uncached source reads in a minute`, { retryAfterSeconds: Math.max(1, Math.ceil((MINUTE_MS - (t - missTimes[0])) / 1000)) });
    }
    missTimes.push(t);
  }

  function noteSuccess(): void { consecutiveFailures = 0; openUntil = 0; probing = false; }
  function noteFailure(): void {
    counters.failures++;
    consecutiveFailures++;
    if (probing || consecutiveFailures >= breakerThreshold) { openUntil = now() + breakerOpenMs; probing = false; }
  }

  function readHeaders(res: Response): void {
    const remHeader = res.headers.get('x-ratelimit-remaining');
    const rem = Number(remHeader);
    if (remHeader !== null && remHeader.trim() !== '' && Number.isFinite(rem)) remaining = rem;
    const resetHeader = res.headers.get('x-ratelimit-reset');
    const reset = Number(resetHeader);
    if (resetHeader !== null && resetHeader.trim() !== '' && Number.isFinite(reset) && reset > 0) { resetAtMs = reset * 1000; return; }
    // t/2098: the quota is low but GitHub gave no usable reset time (absent, empty, non-numeric, zero). Never NaN, never
    // "wait forever" and never "retry at once": hold misses for a FIXED interval from now, and say why (once a minute).
    if (remaining !== null && remaining < minRemaining) {
      resetAtMs = now() + FALLBACK_RETRY_MS;
      warnOnce('reset_unusable', { remaining, resetHeader, fallbackSeconds: FALLBACK_RETRY_MS / 1000 }, 'sources rate-limit reset header is absent or not a number while the quota is low; holding misses for a fixed interval (t/2098)');
    }
  }

  /** The body bytes, bounded by `cap`, and checked against Content-Length so a cut-off body is a failure, not short text. */
  async function readBody(res: Response, cap: number): Promise<Buffer> {
    const declared = res.headers.get('content-length');
    const declaredN = declared === null ? null : Number(declared);
    if (declaredN !== null && Number.isFinite(declaredN) && declaredN > cap) transient('too_large', `A source file is larger than ${cap} bytes (Content-Length ${declaredN})`);
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > cap) { try { await reader.cancel(); } catch { /* telemetry — silent by design: the body is already refused */ } transient('too_large', `A source file is larger than ${cap} bytes`); }
        chunks.push(value);
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      total = buf.byteLength;
      if (total > cap) transient('too_large', `A source file is larger than ${cap} bytes`);
      chunks.push(buf);
    }
    if (declaredN !== null && Number.isFinite(declaredN) && total !== declaredN) transient('truncated', `A source file body ended early (${total} of ${declaredN} bytes)`);
    return Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  }

  type Want = 'text' | 'bytes' | 'json' | 'none';
  type Outcome = { status: number; text: string | null; bytes?: Buffer; retryAfter?: number };

  async function attempt(token: string, url: string, want: Want = 'text'): Promise<Outcome> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: want === 'json' ? 'application/vnd.github+json' : 'application/vnd.github.raw', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ai-triad-taxonomy-editor' },
        signal: ctrl.signal,
      });
      readHeaders(res);
      if (res.status === 200) {
        if (want === 'none') { try { await res.body?.cancel(); } catch { /* telemetry — silent by design: the repo probe needs the status only */ } return { status: 200, text: null }; }
        const bytes = await readBody(res, want === 'bytes' ? maxPdfBytes : maxBytes);
        return want === 'bytes' ? { status: 200, text: null, bytes } : { status: 200, text: bytes.toString('utf8') };
      }
      const ra = Number(res.headers.get('retry-after'));
      try { await res.body?.cancel(); } catch { /* telemetry — silent by design: status already decided */ }
      return { status: res.status, text: null, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : undefined };
    } finally {
      clearTimeout(timer);
    }
  }

  /** One request, retried once on a 5xx, timeout or network error. Never throws except for the transient too_large / truncated body refusals. */
  async function fetchWithRetry(token: string, url: string, want: Want): Promise<Outcome> {
    let last: Outcome = { status: -2, text: null };
    for (let i = 0; i < 2; i++) {
      try {
        last = await attempt(token, url, want);
      } catch (e) {
        if ((e as { kind?: string }).kind === 'transient') throw e;
        const aborted = (e as { name?: string }).name === 'AbortError';
        log.server.warn({ aborted, repo: opts.repo }, 'sources fetch attempt failed (t/2042)');
        last = { status: aborted ? -1 : -2, text: null };
      }
      if (last.status > 0 && last.status < 500) break; // 200, 404 and the other 4xx are final; only 5xx, timeout and network errors retry
    }
    return last;
  }

  function failureClass(status: number): string {
    if (status === -1) return 'timeout';
    if (status === -2) return 'network';
    if (status === 429) return 'rate_limited';
    return status === 401 || status === 403 ? 'auth' : `http_${status}`;
  }

  function failTransient(klass: string, status: number, retryAfter?: number): never {
    noteFailure();
    warnOnce(`fail:${klass}`, { status, reason: klass }, 'sources read failed; serving a transient error, not an absence (t/2042)');
    return transient(klass, `The sources repo could not serve the text (${klass}${status > 0 ? ` ${status}` : ''})`, retryAfter ? { retryAfterSeconds: retryAfter } : {});
  }

  /**
   * GitHub answers 404 (not 403) when a token cannot see a private repo, so a contents 404 only means "absent" once
   * GET /repos/<repo> is 200 with the same token. A positive answer is kept 5 minutes (single-flight); a negative one is
   * never kept and is a transient 'repo_unreachable' (a mis-installed App or a wrong SOURCES_REPO must not read as "no text").
   */
  async function ensureRepoReachable(token: string): Promise<void> {
    if (now() < repoOkUntil) return;
    if (!repoProbe) {
      repoProbe = (async () => {
        let r: Outcome;
        try { r = await attempt(token, `https://api.github.com/repos/${opts.repo}`, 'none'); } catch (e) {
          log.server.warn({ aborted: (e as { name?: string }).name === 'AbortError', repo: opts.repo }, 'sources repo probe failed (t/2042)');
          r = { status: (e as { name?: string }).name === 'AbortError' ? -1 : -2, text: null };
        }
        if (r.status !== 200) return failTransient('repo_unreachable', r.status, 30);
        repoOkUntil = now() + REPO_OK_MS;
      })().finally(() => { repoProbe = null; });
    }
    return repoProbe;
  }

  /** One admitted, retried read of a repo-relative path: the 200 outcome, or null on a real 404 (after the repo-reachability probe); every other outcome is a transient throw. */
  async function fetchAt(path: string, want: Want, bucket: keyof typeof missBuckets = 'canonical'): Promise<Outcome | null> {
    admitMiss(bucket);
    let r: Outcome;
    try {
      const token = await opts.minter.getToken();
      if (!token) return failTransient('no_token', 0);
      r = await fetchWithRetry(token, contentsUrl(path), want);
      if (r.status === 404) await ensureRepoReachable(token);
    } catch (e) {
      // A body refusal (too_large, truncated) counts as a failure; it was thrown by readBody, not classified yet.
      const reason = (e as { reason?: string }).reason;
      if ((reason === 'too_large' || reason === 'truncated') && bucket === 'viewer') {
        noteSuccess(); // the repo answered: a file that is over its cap or cut short says nothing about the repo's health (t/2858), so it must not open the circuit the claims reads share
        log.server.warn({ reason, repo: opts.repo }, 'a viewer file was refused (over its cap or cut short); serving a transient error (t/2846, t/2858)');
      } else if (reason === 'too_large' || reason === 'truncated') {
        noteFailure();
        log.server.warn({ reason, repo: opts.repo }, 'sources read failed; serving a transient error, not an absence (t/2042)');
      }
      throw e;
    }
    counters.reads++;
    if (r.status === 200) { noteSuccess(); return r; }
    if (r.status === 404) { noteSuccess(); return null; }
    return failTransient(failureClass(r.status), r.status, r.retryAfter);
  }

  async function load(docId: string, runId: string, key: string): Promise<string | null> {
    const r = await fetchAt(checkedPath(docId, runId, resolve), 'text');
    if (r === null) { rememberAbsent(key); return null; }
    lruPut(key, r.text as string);
    return r.text as string;
  }

  /** The LRU, the 60 s negative cache and single-flight around one text read. */
  function cachedText(key: string, run: () => Promise<string | null>): Promise<string | null> {
    const hit = lruGet(key);
    if (hit !== null) { counters.cacheHits++; return Promise.resolve(hit); }
    const neg = negative.get(key);
    if (neg !== undefined) {
      if (now() < neg) { counters.cacheHits++; return Promise.resolve(null); }
      negative.delete(key);
    }
    const pending = inflight.get(key);
    if (pending) return pending;
    let p!: Promise<string | null>;
    p = (async () => {
      try { return await run(); } finally { if (inflight.get(key) === p) inflight.delete(key); }
    })();
    inflight.set(key, p);
    return p;
  }

  /** t/2846: a file of one document: the id is a plain segment, the file name is fixed by the caller. Null on a real 404. */
  function readDocFile(docId: string, file: 'metadata.json' | 'snapshot.md'): Promise<string | null> {
    checkedDocId(docId);
    return cachedText(`${docId}\u0001${file}`, async () => {
      const r = await fetchAt(`${docId}/${file}`, 'text', 'viewer');
      const key = `${docId}\u0001${file}`;
      if (r === null) { rememberAbsent(key); return null; }
      lruPut(key, r.text as string);
      return r.text as string;
    });
  }

  const rawPdfInflight = new Map<string, Promise<Buffer | null>>();
  /** The first PDF (name-sorted, case-insensitive) of `<doc>/raw/`: a listing, then its bytes. A name with a separator, a dot-only name or a control character is never fetched. */
  async function rawPdfName(docId: string): Promise<string | null> {
    const listing = await fetchAt(`${docId}/raw`, 'json', 'viewer');
    if (listing === null) return null;
    let entries: unknown;
    try { entries = JSON.parse(listing.text as string); } catch (err) { /* telemetry — silent by design: counted as a transient failure below, the body is never logged */ void err; entries = null; }
    if (!Array.isArray(entries)) { noteSuccess(); log.server.warn({ repo: opts.repo }, 'a raw-folder listing was not a list (t/2858)'); return transient('bad_listing', 'The sources repo answered a raw-folder listing that is not a list'); }
    const names = entries
      .filter((e): e is { name: string; type?: unknown } => typeof e === 'object' && e !== null && typeof (e as { name?: unknown }).name === 'string' && ((e as { type?: unknown }).type ?? 'file') === 'file')
      .map((e) => e.name)
      .filter((n) => SAFE_FILE_NAME.test(n) && n !== '.' && n !== '..' && n.toLowerCase().endsWith('.pdf'))
      .sort();
    return names[0] ?? null;
  }

  async function loadRawPdf(docId: string): Promise<Buffer | null> {
    const name = await rawPdfName(docId);
    if (name === null) return null;
    const file = await fetchAt(`${docId}/raw/${name}`, 'bytes', 'viewer');
    return file === null ? null : (file.bytes as Buffer);
  }

  return {
    async readCanonical(docId, runId) {
      checkedPath(docId, runId, resolve); // refuse unsafe ids before touching any cache
      const key = `${docId}\u0000${runId}`;
      return cachedText(key, () => load(docId, runId, key));
    },
    async readMetadata(docId) { return readDocFile(docId, 'metadata.json'); },
    async readSnapshot(docId) { return readDocFile(docId, 'snapshot.md'); },
    async hasRawPdf(docId) { checkedDocId(docId); return (await rawPdfName(docId)) !== null; },
    async readRawPdf(docId) {
      checkedDocId(docId);
      const pending = rawPdfInflight.get(docId);
      if (pending) return pending;
      let p!: Promise<Buffer | null>;
      p = (async () => {
        try { return await loadRawPdf(docId); } finally { if (rawPdfInflight.get(docId) === p) rawPdfInflight.delete(docId); }
      })();
      rawPdfInflight.set(docId, p);
      return p;
    },
    recordFallback() {
      counters.fallbacksToLegacy++; // counter only: canonicalPath.ts WARNs once per run, so a second WARN here would double the noise (t/2038)
    },
    stats() {
      return { configured: true, ...counters, circuitOpen: now() < openUntil, rateLimitRemaining: remaining };
    },
  };
}
