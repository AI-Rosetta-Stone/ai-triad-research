// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The request-body reader (moved out of server.ts so it can be tested against a real http server, t/926).
//
// t/926 (Diagnostics): a client that goes away while its body is still arriving (a page unload, a phone going to the
// background, a flaky network: the PUT /api/debates autosave is up to 5 MB) surfaces here as ECONNRESET / "aborted" /
// ERR_STREAM_PREMATURE_CLOSE. That is a client abort, not a server fault, and it used to be logged at error level with only
// `err.code`, so triage could not tell it from a server-side reset. A failure while READING the body is now thrown as a
// ClientAbortedError carrying how much arrived and for how long, so the request handler can log one warn with the numbers.
// Errors from anywhere else (the route handler, an upstream provider) are untouched and keep their level.

import type http from 'http';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { log } from './logger.js';

export type RawBodyReq = http.IncomingMessage & { __rawBody?: string; __rawBodyBuffer?: Buffer };

export const MAX_BODY_BYTES = 50 * 1024 * 1024; // 50 MB — debate sessions can reach 10+ MB at 14 rounds

/** The body-read failures that mean "the client went away": the socket reset, the request was aborted, or the stream closed early. */
const CLIENT_ABORT_CODES = new Set(['ECONNRESET', 'ECONNABORTED', 'ERR_STREAM_PREMATURE_CLOSE', 'ABORT_ERR']);

export function isClientAbortError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (typeof e.code === 'string' && CLIENT_ABORT_CODES.has(e.code)) return true;
  return typeof e.message === 'string' && /^aborted$/i.test(e.message);
}

/** A request body that stopped arriving because the client went away. Numbers only, never any of the bytes. */
export class ClientAbortedError extends Error {
  readonly clientAborted = true;
  constructor(
    readonly causeCode: string | undefined,
    /** The Content-Length the client declared, or null when it sent none (chunked) or it is not a number. */
    readonly contentLength: number | null,
    readonly bytesRead: number,
    readonly durationMs: number,
  ) {
    super('Client aborted the request body');
    this.name = 'ClientAbortedError';
  }
}

export function isClientAborted(err: unknown): err is ClientAbortedError {
  return err instanceof ClientAbortedError;
}

function declaredLength(req: http.IncomingMessage): number | null {
  const raw = req.headers['content-length'];
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const startedAt = Date.now();
  try {
    for await (const chunk of req) {
      totalBytes += (chunk as Buffer).length;
      // L10: cap request/upload body size, surfaced as HTTP 413 (covers
      // /api/upload-document and every other POST/PUT, which all read via readBody).
      if (totalBytes > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
      chunks.push(chunk as Buffer);
    }
  } catch (err) { /* telemetry — silent by design: classified and rethrown, never swallowed; server.ts's request handler logs the abort (logClientAborted) or the error */
    if (isClientAbortError(err)) {
      throw new ClientAbortedError((err as { code?: string }).code, declaredLength(req), totalBytes, Date.now() - startedAt);
    }
    throw err;
  }
  const rawBuffer = Buffer.concat(chunks);
  const raw = rawBuffer.toString('utf-8');
  // Stash raw bytes so HMAC-verified endpoints (webhook) can recompute the
  // signature. Parse-then-stringify would change whitespace and break it.
  (req as RawBodyReq).__rawBody = raw;
  // Binary-safe buffer for handlers that need unmodified bytes (e.g. template upload).
  (req as RawBodyReq).__rawBodyBuffer = rawBuffer;
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch (err) {
    // Non-JSON bodies (raw text uploads) legitimately land here, so warn-only —
    // but record so malformed-JSON API calls aren't invisible.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'http-body', level: 'warn',
      message: 'Request body is not valid JSON — passing raw string through',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return raw;
  }
}

/** One warn for a client abort (t/926): the route pattern (never the raw path, which can hold an id), the numbers, and whether any
 *  response had started. Nothing is written to the client; its socket is gone. */
export function logClientAborted(err: ClientAbortedError, method: string | undefined, routePath: string, headersSent: boolean): void {
  log.server.warn({
    event: 'client_aborted', method, route: routePath, cause: err.causeCode,
    content_length: err.contentLength, bytes_read: err.bytesRead, duration_ms: err.durationMs, headers_sent: headersSent,
  }, 'Client aborted the request body');
}
