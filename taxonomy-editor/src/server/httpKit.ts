// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1295 (route extraction seam, repo-review B-209): the request/response helpers
// that every route handler shares. Extracted verbatim from server.ts so route
// clusters can move to routes/*.ts and still call the same json/error/param/query
// contract. No module state lives here — these are pure over (req, res). The
// route registrar (Router) and per-request context (ServerCtx) build on this.

import type { IncomingMessage, ServerResponse } from 'http';
import { isIPv4, isIPv6 } from 'node:net';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { log, getRequestId } from './logger.js';
import { clientSafeMessage } from './security/accessControl.js';

export type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;

/** t/376 (CodeQL js/stack-trace-exposure, Security): json() and error() responses carry no `stack` key, at any depth.
 *  jsonStringifyChunked is NOT covered: it serializes trusted taxonomy data and has no error stacks in it.
 *  Stacks are opt-in per route: only GET /api/admin/errors/:id passes `keepStack`. */
export function dropStackFields(key: string, value: unknown): unknown {
  return key === 'stack' ? undefined : value;
}

export function json(res: ServerResponse, data: unknown, status = 200, opts: { keepStack?: boolean } = {}): void {
  // t/1515: idempotent write. A second response (a handler replying after a client
  // abort, or after the endpoint timeout guard already answered) would throw
  // ERR_STREAM_WRITE_AFTER_END and crash the request. No-op with a trace instead.
  if (res.writableEnded || res.headersSent) {
    log.server.warn({ component: 'httpKit', status }, 'json(): response already sent — skipping duplicate write');
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data, opts.keepStack ? undefined : dropStackFields));
}

const OPEN_BRACKET = Buffer.from('[');
const CLOSE_BRACKET = Buffer.from(']');
const OPEN_BRACE = Buffer.from('{');
const CLOSE_BRACE = Buffer.from('}');
const COMMA = Buffer.from(',');
const COLON = Buffer.from(':');

const yieldToLoop = (): Promise<void> => new Promise<void>((r) => setImmediate(r));

// t/4286 (canary re-run, p/793#39): item-COUNT yielding (every `yieldEvery` entries) doesn't
// bound the WORK between yields when items vary wildly in size — the synthetic-embeddings
// corpus's 831 nodes range from a handful of vectors to 90, so 256 node-entries between yields
// could still be ~700ms of synchronous JSON.stringify work (the exact block the canary kept
// finding after load/extract/concat were all ruled out and fixed). Same class of bug Shared
// Lib fixed in extractNodeVectorsAsync (node-count → float-count yielding, t/4286#22) — this is
// the equivalent fix one level up, in the stringify loop itself: yield on cumulative OUTPUT
// BYTES as well as item count, whichever comes first, so one big item can't blow the budget.
const YIELD_BYTES_THRESHOLD = 2 * 1024 * 1024; // ~2MB — small enough to keep any single gap well under the gate's margin

/** Filled by jsonStringifyChunked when passed: how the work was sliced (t/4286 diagnosis,
 *  same shape as lib/npy.ts's ExtractStats). */
export interface SerializeStats {
  /** Number of synchronous slices (yields + 1). */
  slices: number;
  /** The longest synchronous slice, in ms: the event-loop block this call can cause. */
  maxSliceMs: number;
}

/** t/4286 (canary re-run, p/793#25): `Buffer.concat(chunks)` is ONE synchronous native memcpy
 *  over the full output size — for the ~300MB synthetic-embeddings payload that alone measured
 *  ~700ms (canary: window-gate max 732ms at prod size, after t/3165/t/3415's stringify-loop and
 *  string-join fixes had already landed). `Buffer.concat` is a single call; there's no way to
 *  yield mid-call, so this copies each chunk into a preallocated buffer itself, in the SAME
 *  yielding cadence as the caller's stringify loop. Byte-identical output to `Buffer.concat`. */
export async function concatChunked(chunks: readonly Buffer[], yieldEvery: number): Promise<Buffer> {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    offset += chunks[i].copy(out, offset);
    if ((i + 1) % yieldEvery === 0) await yieldToLoop();
  }
  return out;
}

/** t/3165/t/4286: serialize a large array or plain object to a JSON Buffer WITHOUT a single
 *  un-yielded JSON.stringify, string-join, OR buffer-concat. A ~4144-entry synthetic-
 *  embeddings map (or a big number[][]) stringified at once blocked the prod event loop ~3s —
 *  t/3165 fixed that by chunk-yielding the per-item JSON.stringify calls, but still assembled
 *  the final payload with ONE synchronous `parts.join(',')` + string concatenation over the
 *  full ~400MB result. V8 string concatenation at that size is itself a multi-second, un-
 *  yieldable block (t/4286: canary found 1.7-3.8s depending on vCPU) — chunking the stringify
 *  loop did nothing to shrink it. t/3415 fixed that by converting each item straight to a UTF-8
 *  Buffer as it's built (already inside the yielding loop) — but the one remaining
 *  `Buffer.concat(chunks)` assembly step is ITSELF a single un-yielded native copy over the
 *  whole output; `concatChunked` (above) replaces it with the same yielding cadence. Output is
 *  byte-identical to JSON.stringify for arrays / plain objects of JSON-safe values (same key
 *  order, no whitespace, undefined/function-valued keys omitted, array holes → null). Non-array/
 *  non-object values fall back to a direct stringify.
 *  CAVEAT (t/3237): assumes a PLAIN top-level array/object — a top-level `toJSON()` is NOT honored
 *  (the top level is iterated by entries/elements directly). Nested `toJSON()` IS honored (handled by
 *  the inner JSON.stringify of each value). Callers with a custom top-level toJSON should use json(). */
/** Tracks slice timing for `SerializeStats` (t/4286) and decides, after each chunk is pushed,
 *  whether the stringify loop should yield now — every `yieldEvery` items (unchanged behavior
 *  for uniform-size payloads) OR whenever cumulative bytes since the last yield cross
 *  `YIELD_BYTES_THRESHOLD` (bounds the worst case for wildly uneven item sizes). Extracted out of
 *  jsonStringifyChunked's two branches so each branch's own complexity stays within budget. */
class SliceTracker {
  private bytesSinceYield = 0;
  private sliceStart = performance.now();
  constructor(private readonly stats?: SerializeStats) {
    if (stats) { stats.slices = 1; stats.maxSliceMs = 0; }
  }
  /** Call after pushing one chunk. Yields (and starts a new slice) if this chunk's position or
   *  the accumulated bytes cross either threshold. */
  async afterChunk(itemIndex1Based: number, yieldEvery: number, chunkBytes: number): Promise<void> {
    this.bytesSinceYield += chunkBytes;
    if (itemIndex1Based % yieldEvery !== 0 && this.bytesSinceYield < YIELD_BYTES_THRESHOLD) return;
    if (this.stats) { this.stats.maxSliceMs = Math.max(this.stats.maxSliceMs, performance.now() - this.sliceStart); this.stats.slices++; }
    await yieldToLoop();
    this.sliceStart = performance.now();
    this.bytesSinceYield = 0;
  }
  /** Call once after the loop ends, to capture the final (possibly never-yielded) slice. */
  finish(): void {
    if (this.stats) this.stats.maxSliceMs = Math.max(this.stats.maxSliceMs, performance.now() - this.sliceStart);
  }
}

async function stringifyArrayChunked(value: unknown[], yieldEvery: number, tracker: SliceTracker): Promise<Buffer> {
  if (value.length === 0) return Buffer.from('[]');
  const chunks: Buffer[] = [OPEN_BRACKET];
  for (let i = 0; i < value.length; i++) {
    if (i > 0) chunks.push(COMMA);
    const chunk = Buffer.from(JSON.stringify(value[i]) ?? 'null', 'utf-8'); // array slot of undefined/function → null
    chunks.push(chunk);
    await tracker.afterChunk(i + 1, yieldEvery, chunk.length);
  }
  chunks.push(CLOSE_BRACKET);
  tracker.finish();
  return concatChunked(chunks, yieldEvery);
}

async function stringifyObjectChunked(value: Record<string, unknown>, yieldEvery: number, tracker: SliceTracker): Promise<Buffer> {
  const entries = Object.entries(value);
  const chunks: Buffer[] = [OPEN_BRACE];
  let emitted = 0;
  for (let i = 0; i < entries.length; i++) {
    const sv = JSON.stringify(entries[i][1]);
    if (sv === undefined) continue; // undefined/function/symbol values are omitted, like JSON.stringify
    if (emitted > 0) chunks.push(COMMA);
    const keyChunk = Buffer.from(JSON.stringify(entries[i][0]), 'utf-8');
    const valChunk = Buffer.from(sv, 'utf-8');
    chunks.push(keyChunk, COLON, valChunk);
    emitted++;
    await tracker.afterChunk(i + 1, yieldEvery, keyChunk.length + valChunk.length);
  }
  chunks.push(CLOSE_BRACE);
  tracker.finish();
  return concatChunked(chunks, yieldEvery);
}

export async function jsonStringifyChunked(value: unknown, yieldEvery = 256, stats?: SerializeStats): Promise<Buffer> {
  const tracker = new SliceTracker(stats);
  if (Array.isArray(value)) return stringifyArrayChunked(value, yieldEvery, tracker);
  if (value !== null && typeof value === 'object') return stringifyObjectChunked(value as Record<string, unknown>, yieldEvery, tracker);
  return Buffer.from(JSON.stringify(value) ?? 'null');
}

/** t/3165: send a pre-serialized JSON Buffer. Mirrors json()'s idempotent-write guard; use with a
 *  cached Buffer (e.g. the serialize-once synthetic-embeddings cache) to skip re-stringifying. */
export function sendJsonBuffer(res: ServerResponse, buffer: Buffer, status = 200): void {
  if (res.writableEnded || res.headersSent) {
    log.server.warn({ component: 'httpKit', status }, 'sendJsonBuffer(): response already sent — skipping duplicate write');
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(buffer);
}

// t/1379: record 4xx client errors to the flight recorder (warn — expected
// client errors, not server faults) so a client-side 4xx can be correlated with
// server state by requestId. Server-side dump only; never leaked to the client.
function recordClientError(res: ServerResponse, route: string, status: number, message: string): void {
  getGlobalRecorder()?.record({
    type: 'lifecycle', component: 'server', level: 'warn',
    message: `${route}: ${status} client error`,
    data: {
      method: (res as unknown as { req?: { method?: string } }).req?.method,
      path: route, status, requestId: getRequestId(), errorMessage: message,
    },
  });
}

// Prod 5xx: record the real detail server-side (withheld from the client body).
function recordServerError(route: string, status: number, message: string, cause: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: route,
    level: 'error',
    message: `${route}: server error (detail withheld from client)`,
    error: { name: (cause as Error)?.name ?? 'Error', message, stack: (cause as Error)?.stack },
    data: { response_status: status },
  });
}

/** t/4185: map a thrown ActionableError's `httpStatus` (e.g. 409 on a storage write conflict) to
 *  the HTTP response status, falling back when the error didn't set one (an ordinary unexpected
 *  failure stays a 500). Server-side counterpart to the renderer's existing bridge convention —
 *  chatStream.ts/electron-bridge.ts already set `err.httpStatus` from `res.status` on the client
 *  side; this makes the same field load-bearing end to end instead of server-only dead code. */
export function statusForError(err: unknown, fallback = 500): number {
  return err instanceof ActionableError && err.httpStatus ? err.httpStatus : fallback;
}

/** t/4185: pull a machine-readable `code` (e.g. 'WRITE_CONFLICT') off a thrown ActionableError for
 *  the `extra` param of `error()` below — the UI branches on `code`, never on the transport status,
 *  because the same HTTP status can mean different things across routes. Returns undefined when
 *  the error didn't set one, so callers can spread it without adding a stray `code: undefined` key. */
export function codeForError(err: unknown): { code: string } | undefined {
  return err instanceof ActionableError && err.code ? { code: err.code } : undefined;
}

/** t/4187/t/4189/t/4190/t/4192: the If-Match precondition shared by every GitHub-backed save
 *  route (taxonomy, edges, conflicts, proposals) — a missing header means the client loaded the
 *  file before this contract existed (or skipped the version-returning read), so there's no base
 *  version to protect against a lost update. Returns the unquoted baseSha on success, or
 *  undefined after already writing the 428 response. */
export function requireBaseVersion(req: IncomingMessage, res: ServerResponse): string | undefined {
  const ifMatch = req.headers?.['if-match'];
  // t/4184 GV (TL, p/775#56): strip a leading weak-validator `W/` marker before the quotes — a
  // client that forwards the GET's ETag verbatim (RFC 7232 allows either strength) must still
  // match, since this route compares the raw git blob SHA, not validator semantics.
  const baseSha = typeof ifMatch === 'string' ? ifMatch.replace(/^W\//, '').replace(/^"|"$/g, '') : undefined;
  if (!baseSha) {
    error(res, 'Save requires an If-Match header carrying the base version read before editing.', 428, undefined, { code: 'BASE_VERSION_REQUIRED' });
    return undefined;
  }
  return baseSha;
}

/** t/553 (t/552, ServerStorage p/52#50): a save refused by shared overlay storage is retryable, not a server fault.
 *  Whatever status the route's catch chose, the caller gets the backend's 503 with its `code`, a fixed message (the
 *  OVERLAY_STAGE_FAILED problem text carries the storage error, so it is never echoed) and Retry-After, in production
 *  too. Logged at WARN: the backend already logged the cause. */
const RETRYABLE_STORAGE_REFUSALS: Record<string, { message: string; retryAfterSeconds: number }> = {
  OVERLAY_DRAINING: { message: 'Saving is paused for a few minutes while pending changes are written out. Nothing was saved.', retryAfterSeconds: 120 },
  OVERLAY_STAGE_FAILED: { message: 'Your change could not be saved right now. Nothing was saved. Retry in a moment.', retryAfterSeconds: 10 },
};

function replyRetryableStorageRefusal(res: ServerResponse, route: string, cause: unknown): boolean {
  if (!(cause instanceof ActionableError) || !cause.code) return false;
  const refusal = RETRYABLE_STORAGE_REFUSALS[cause.code];
  if (!refusal) return false;
  const status = cause.httpStatus ?? 503;
  log.server.warn({ component: route, status, code: cause.code }, `${route}: save refused by shared overlay storage (${cause.code}); retryable`);
  res.setHeader?.('Retry-After', String(refusal.retryAfterSeconds));
  json(res, { error: refusal.message, code: cause.code, requestId: getRequestId() }, status);
  return true;
}

export function error(res: ServerResponse, message: string, status = 500, cause?: unknown, extra?: Record<string, unknown>): void {
  // M4: don't leak internal detail (file paths, stack) to clients on server
  // errors in production — record the real message server-side, return generic.
  const route: string = (res as unknown as { __routePath?: string }).__routePath ?? 'server';
  // t/1515: if the response already went out (client abort, or the endpoint timeout
  // guard answered first), skip — avoids a duplicate log/FR record and a crash.
  if (res.writableEnded || res.headersSent) {
    log.server.warn({ component: route, status }, `${route}: response already sent — skipping duplicate error(${status})`);
    return;
  }
  if (replyRetryableStorageRefusal(res, route, cause)) return;
  // t/1362: every 500 logs at error level to Pino — the always-on safety net so
  // server errors are visible in container logs (az containerapp logs show)
  // without a browser-triggered FR dump. The FR record below is prod+dump-gated;
  // this is not. Full message stays server-side (never leaked to the client body).
  if (status >= 500) {
    log.server.error({ component: route, status, err: cause }, `${route}: server error (${status}) — ${message}`);
  }
  if (status >= 400 && status < 500) {
    recordClientError(res, route, status, message);
  }
  if (status >= 500 && process.env.NODE_ENV === 'production') {
    recordServerError(route, status, message, cause);
    json(res, { error: 'Internal server error', requestId: getRequestId() }, status);
    return;
  }
  // t/853: strip ActionableError internals (location, resolve steps) from <500
  // responses in production; keep the user-actionable summary.
  // t/3261 (TL ruling t/3261#1, option B): CodeQL js/stack-trace-exposure here is a FALSE POSITIVE —
  // clientSafeMessage (security/accessControl.ts) NEVER returns cause.stack: in production it returns
  // only the ActionableError `goal: problem` or a Goal/Error-stripped summary; the prod 5xx branch above
  // returns a constant. The only uncurated path is DEV (!isProduction), which returns `message`
  // (= String(err), the message — not the stack). CodeQL taints the caught `cause` Error into the
  // response but can't see the sanitizer barrier. A true structural fix = modeling clientSafeMessage as a
  // CodeQL sanitizer (query-side, DevOps), not app code — so suppress with justification here.
  // REVISIT if that sanitizer model lands or clientSafeMessage's contract changes.
  json(res, { error: clientSafeMessage(message, cause), requestId: getRequestId(), ...extra }, status); // codeql[js/stack-trace-exposure]
}

/** t/1515/t/1516 — defense-in-depth wall-clock cap for handlers that call out to
 * slow subsystems (AI compute, subprocesses). The inner calls should self-bound;
 * set `ms` deliberately ABOVE the inner timeout so in normal operation the inner
 * answers first and this never fires. It only trips if the inner timeout fails to
 * bound the request, guaranteeing the HTTP layer still returns a structured 504 and
 * frees the socket instead of hanging until the client aborts. Relies on the
 * idempotent json()/error() above so a late inner response after the guard is a
 * no-op, not a write-after-end crash. */
export function withEndpointTimeout(
  res: ServerResponse, ms: number, label: string, fn: () => Promise<void>,
): Promise<void> {
  const timer = setTimeout(() => {
    if (res.writableEnded || res.headersSent) return;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'server', level: 'error',
      message: `${label}: endpoint timeout guard fired after ${ms / 1000}s — inner timeout did not bound the request`,
    });
    error(res, `${label} timed out after ${ms / 1000}s`, 504);
  }, ms);
  return fn().finally(() => clearTimeout(timer));
}

export function param(req: IncomingMessage, name: string, routePath: string): string {
  // Simple :param extraction from URL
  const urlParts = new URL(req.url!, `http://localhost`).pathname.split('/');
  const routeParts = routePath.split('/');
  for (let i = 0; i < routeParts.length; i++) {
    if (routeParts[i] === `:${name}`) return decodeURIComponent(urlParts[i]);
  }
  return '';
}

export function query(req: IncomingMessage, name: string): string | null {
  const url = new URL(req.url!, `http://localhost`);
  return url.searchParams.get(name);
}

/** t/2019 (js/user-controlled-bypass) — the ONE canonical request-path parse shared
 *  by the auth gate and the router, so both make their allow/deny + routing decision
 *  on the *identical* normalized pathname. The gate previously derived its path from
 *  raw `req.url.split('?')` while the router used `new URL().pathname`: an
 *  encoded-traversal path (e.g. `/api/public/%2e%2e/admin`) read as a public prefix at
 *  the gate but resolved elsewhere (`/api/admin`) at the router — an auth bypass.
 *  Routing both through this helper makes "gate and router agree" structural, not two
 *  parses that happen to coincide. A malformed URL fails secure. */
export function normalizedRequestPath(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', `http://localhost`).pathname;
  } catch {
    // Malformed URL (bad percent-encoding, protocol-relative '//'): fail secure to a
    // sentinel that is never in the public allowlist and matches no route — the
    // request is gated, then 404s, and the gate never throws mid-decision. Logged (not
    // flight-recorder-recorded) so a hostile/garbled path is visible to ops without an
    // attacker-controlled dump-amplification vector; the raw URL is withheld because a
    // query string can carry a secret (no-secrets-in-logs rule).
    log.server.warn({ component: 'httpKit' }, 'normalizedRequestPath: unparseable req.url — failing secure to gated sentinel');
    return '/__malformed_url__';
  }
}

/** True for loopback, RFC 1918, CGNAT (100.64/10), link-local and IPv6 ULA
 *  addresses: a peer that can only be our own proxy hop, never a real client. */
export function isPrivateOrLoopback(addr: string): boolean {
  const a = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) return isPrivateV4(Number(v4[1]), Number(v4[2]));
  const v6 = a.toLowerCase();
  return v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}

/** [first octet, second-octet min, second-octet max] for each private/loopback IPv4 range. */
const PRIVATE_V4: ReadonlyArray<readonly [number, number, number]> = [
  [127, 0, 255], [10, 0, 255], [172, 16, 31], [192, 168, 168], [100, 64, 127], [169, 254, 254],
];
function isPrivateV4(o1: number, o2: number): boolean {
  return PRIVATE_V4.some(([first, lo, hi]) => o1 === first && o2 >= lo && o2 <= hi);
}

const warnedClientIp = new Set<string>();
function warnClientIpOnce(reason: string, fields: Record<string, unknown>): void {
  if (warnedClientIp.has(reason)) return;
  warnedClientIp.add(reason);
  log.security.warn({ component: 'client-ip', reason, ...fields }, `getClientIp fallback: ${reason}`);
}

/** Client IP for per-IP rate-limit and quota keys (t/4410).
 *
 *  Captured on staging behind ACA ingress + the Easy Auth sidecar: the socket peer is
 *  always 127.0.0.1, and the ingress APPENDS the real client IP as the LAST
 *  X-Forwarded-For entry. Anything to its left (and X-Real-IP / Forwarded) is whatever
 *  the client sent, so the old first-entry read let any caller pick its own bucket.
 *
 *  So: trust exactly one proxy hop — the rightmost XFF entry — and only when the peer
 *  is a private/loopback proxy. A direct (public) peer is the client itself; its XFF is
 *  ignored. */
export function getClientIp(req: IncomingMessage): string {
  const peer = req.socket?.remoteAddress || '';
  if (!peer || !isPrivateOrLoopback(peer)) return peer || 'unknown';
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff.join(',') : xff;
  const last = raw ? raw.split(',').map(s => s.trim()).filter(Boolean).pop() : undefined;
  if (last) return last;
  warnClientIpOnce('proxy peer without X-Forwarded-For; keying on the proxy address', { peer });
  return peer;
}

/** The fixed bucket for a client address that isn't an IP (t/841): one shared key, so a
 *  garbage value can never mint a fresh bucket per request. */
export const UNPARSEABLE_IP_KEY = 'ip-unparseable';

/** Expand an IPv6 address (no zone, no brackets) to its eight 16-bit groups, or null. */
function ipv6Groups(addr: string): number[] | null {
  let a = addr;
  const v4Tail = a.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4Tail) {
    if (!isIPv4(v4Tail[2])) return null;
    const o = v4Tail[2].split('.').map(Number);
    a = `${v4Tail[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const parse = (s: string): number[] => (s === '' ? [] : s.split(':').map(h => parseInt(h, 16)));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...new Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail];
  return groups.every(g => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** The per-IP limiter key part for a client address (t/841). An IPv4 address is kept as
 *  is; an IPv6 client usually owns a whole /64, so its address is masked to that /64 and
 *  rotating within it can't escape a limit. An IPv4-mapped IPv6 address keys as its IPv4
 *  address. Zone ids, brackets and a trailing port are dropped. Anything that isn't an IP
 *  maps to the one fixed UNPARSEABLE_IP_KEY bucket (WARN once). The value is a key, never
 *  for logging. */
export function limiterKeyForIp(raw: string): string {
  let a = (raw || '').trim();
  if (a === 'unknown') return a;
  const bracketed = a.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) a = bracketed[1];
  else if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d+$/.test(a)) a = a.slice(0, a.lastIndexOf(':'));
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  a = a.toLowerCase();
  if (isIPv4(a)) return a;
  if (isIPv6(a)) {
    const g = ipv6Groups(a);
    if (g) {
      if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) {
        return `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
      }
      return `${g.slice(0, 4).map(x => x.toString(16)).join(':')}::/64`;
    }
  }
  noteUnparseableClientIp();
  return UNPARSEABLE_IP_KEY;
}

// t/866 (SO p/252#110): every client whose address doesn't parse shares ONE limiter bucket, so a proxy header
// shape we reject would 429 them all together. Count it (on /health) and WARN at most once a minute with the
// count since the last WARN, so the onset is visible. Counts only; the value is never logged.
const UNPARSEABLE_WARN_INTERVAL_MS = 60_000;
let unparseableTotal = 0;
let unparseableSinceWarn = 0;
let unparseableLastWarnAt = 0;
function noteUnparseableClientIp(now = Date.now()): void {
  unparseableTotal++;
  unparseableSinceWarn++;
  if (unparseableLastWarnAt !== 0 && now - unparseableLastWarnAt < UNPARSEABLE_WARN_INTERVAL_MS) return;
  log.security.warn({ component: 'client-ip', reason: 'unparseable_client_ip', count: unparseableSinceWarn, total: unparseableTotal },
    'client address is not an IP; keying on the shared ip-unparseable limiter bucket (t/841, t/866)');
  unparseableSinceWarn = 0;
  unparseableLastWarnAt = now;
}

/** t/866: how many requests keyed on the shared ip-unparseable bucket since this process started (for /health). */
export function unparseableClientIpCount(): number { return unparseableTotal; }

/** Test seam (t/866): reset the counter and its WARN window. */
export function _resetUnparseableClientIpForTest(): void {
  unparseableTotal = 0; unparseableSinceWarn = 0; unparseableLastWarnAt = 0;
}

/** `limiterKeyForIp(getClientIp(req))`: the client part of every per-IP limiter key. */
export function limiterKeyIp(req: IncomingMessage): string {
  return limiterKeyForIp(getClientIp(req));
}

/** Test seam: reset the once-per-process warnings. */
export function _resetClientIpWarningsForTest(): void { warnedClientIp.clear(); }

// ── Route registrar (t/1295) ──
// The surface extracted cluster modules (routes/*.ts) use to register routes into
// the server's shared table, so server.ts only wires the registrar.

type RouteRecord = { method: string; path: string; handler: Handler };

export interface Router {
  get(path: string, h: Handler): void;
  post(path: string, h: Handler): void;
  put(path: string, h: Handler): void;
  patch(path: string, h: Handler): void;
  del(path: string, h: Handler): void;
}

/** A Router that appends to the caller's existing `routes` array — same shape and
 *  order semantics as server.ts's local get/post/put/del helpers. */
export function createRouter(routes: RouteRecord[]): Router {
  return {
    get: (p, h) => { routes.push({ method: 'GET', path: p, handler: h }); },
    post: (p, h) => { routes.push({ method: 'POST', path: p, handler: h }); },
    put: (p, h) => { routes.push({ method: 'PUT', path: p, handler: h }); },
    patch: (p, h) => { routes.push({ method: 'PATCH', path: p, handler: h }); },
    del: (p, h) => { routes.push({ method: 'DELETE', path: p, handler: h }); },
  };
}
