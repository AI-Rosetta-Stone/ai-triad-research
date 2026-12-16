// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Structured JSON logger for the taxonomy-editor web server.
 *
 * Uses Pino for fast, structured JSON logging with:
 * - Per-request correlation IDs via AsyncLocalStorage
 * - Component-scoped child loggers (server, auth, data-pull, etc.)
 * - Automatic redaction of sensitive fields (API keys, tokens)
 *
 * In development (NODE_ENV !== 'production'), logs are piped through
 * pino-pretty for human-readable output.
 */

import pino from 'pino';
import { AsyncLocalStorage } from 'async_hooks';
import { Writable } from 'stream';
import crypto from 'crypto';
import { recordServerLog } from './serverLogBuffer.js';
import { ActionableError } from '../../../lib/debate/errors.js';

// ── Request context (correlation ID) ──

export interface RequestContext {
  requestId: string;
  method?: string;
  path?: string;
  userId?: string;
  clientBuild?: string; // t/590: X-Client-Build, ALREADY reduced to [A-Za-z0-9._-] x 40 (sanitizeClientBuild); informational, never a decision input
  debateId?: string; // t/966: set by /api/ai/generate so debate sessions are filterable in logs
  topicId?: string; // t/2160 F2: the topic this request means (its /t/<id>/ prefix, else the site's default); set once at the top of handleRequest
}

const requestAls = new AsyncLocalStorage<RequestContext>();

/** Run a callback with a request-scoped correlation ID. */
export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return requestAls.run(ctx, fn);
}

/** Get the current request's correlation ID, or undefined outside a request. */
export function getRequestId(): string | undefined {
  return requestAls.getStore()?.requestId;
}

/** Get the full request context, or undefined outside a request. */
export function getRequestContext(): RequestContext | undefined {
  return requestAls.getStore();
}

/** t/2160 F2: the current request's topic id. THROWS when the request has no topic resolution (outside a request, or a path that did not go through
 *  handleRequest's prefix step), so a reader can never fall back to a default by accident. */
export function getRequestTopicId(): string {
  const id = requestAls.getStore()?.topicId;
  if (id === undefined) {
    throw new ActionableError({
      goal: 'Read the topic of the current request',
      problem: 'this request has no topic resolution (no topic was set at the top of handleRequest)',
      location: 'logger.getRequestTopicId',
      nextSteps: ['Call this only inside a request that handleRequest resolved (t/2160 F2); never fall back to the default topic here.'],
      code: 'request_topic_unresolved',
    });
  }
  return id;
}

/** Generate a unique request ID (UUID-based, prefixed for easy grep; no PII). */
export function generateRequestId(): string {
  return `req-${crypto.randomUUID()}`;
}

// ── Logger configuration ──

const isProduction = process.env.NODE_ENV === 'production';

function hasPinoPretty(): boolean {
  try { require.resolve('pino-pretty'); return true; } catch { /* telemetry — silent by design */ return false; }
}

// Evaluate before pino constructor — pino resolves transports eagerly
const usePretty = !isProduction && hasPinoPretty();

// Tee every emitted (already-redacted) log line into the bounded server-log
// buffer so flight-recorder dumps are self-contained. Only on the non-pretty
// path (pretty mode runs a worker transport that bypasses an in-process
// destination); opt out with FR_DUMP_INCLUDE_LOGS=0.
const teeLogs = !usePretty && process.env.FR_DUMP_INCLUDE_LOGS !== '0';

// ── Log-line size caps (t/1475) ──
// Azure Container Apps captures stdout via Fluent Bit, which slices lines past a
// ~16 KB per-line buffer; a sliced JSON line is invalid and unparseable in Log
// Analytics. Pino can emit arbitrarily large lines (full request/response bodies,
// deep objects, base64). We truncate oversized string fields and cap the whole
// object so every line stays parseable. Logs are telemetry — the flight recorder
// (getGlobalRecorder events) keeps full fidelity and is untouched by this.
export const LOG_MAX_FIELD_CHARS = 4096;   // per-string-field cap (AC#3)
export const LOG_MAX_LINE_BYTES = 15_000;  // object cap, under the 16 KB line limit (level/time/msg add ~200B)
const LOG_MAX_DEPTH = 8;
const LOG_MAX_ARRAY = 100;
// Small, always-keep triage fields (present in the merged log object; level/time/
// msg are pino-managed and re-added after formatters). Never dropped by the cap.
const LOG_TRIAGE_KEYS = ['component', 'requestId', 'userId', 'debateId', 'method', 'path', 'status', 'statusCode', 'duration_ms', 'type', 'reason'] as const;

function truncateLogString(s: string): string {
  return s.length <= LOG_MAX_FIELD_CHARS ? s : `${s.slice(0, LOG_MAX_FIELD_CHARS)}…[truncated ${s.length - LOG_MAX_FIELD_CHARS} chars]`;
}

/** Deep-truncate oversized strings / long arrays / deep nesting. Structure and
 *  small fields are preserved; only long strings (bodies, stacks, base64) are cut. */
export function truncateLogValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return truncateLogString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= LOG_MAX_DEPTH) return '…[truncated: max depth]';
  if (Array.isArray(value)) {
    const out = value.slice(0, LOG_MAX_ARRAY).map(v => truncateLogValue(v, depth + 1));
    if (value.length > LOG_MAX_ARRAY) out.push(`…[truncated ${value.length - LOG_MAX_ARRAY} items]`);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = truncateLogValue(v, depth + 1);
  return out;
}

/** Pino `formatters.log` hook: field-truncate the merged log object, then enforce
 *  a hard total-size cap as a backstop (many small fields can still add up). On
 *  overflow, keep the triage fields + err/error name+message and mark the rest. */
export function capLogObject(obj: Record<string, unknown>): Record<string, unknown> {
  const truncated = truncateLogValue(obj) as Record<string, unknown>;
  if (JSON.stringify(truncated).length <= LOG_MAX_LINE_BYTES) return truncated;

  const reduced: Record<string, unknown> = {};
  for (const k of LOG_TRIAGE_KEYS) if (k in obj) reduced[k] = truncateLogValue(obj[k]);
  const err = obj.err as { type?: string; message?: string } | undefined;
  if (err && typeof err === 'object') reduced.err = { type: err.type, message: truncateLogString(String(err.message ?? '')) };
  const error = obj.error as { name?: string; message?: string } | undefined;
  if (error && typeof error === 'object') reduced.error = { name: error.name, message: truncateLogString(String(error.message ?? '')) };
  reduced._log_truncated = `line exceeded ${LOG_MAX_LINE_BYTES}B — verbose fields dropped for ACA/Fluent Bit; full detail in the flight recorder`;
  return reduced;
}

// ── Emitted-line guard (t/2860) ──
// capLogObject (formatters.log) only sees the merged OBJECT — pino appends `msg`/
// `level`/`time` afterwards — so an oversized `msg`, the object-cap + msg + meta
// compose-overflow (15K + 4K + meta ≈ 19K > 16K), and any non-pino line routed
// through the sink all escape it. The guard below runs on the FINAL serialized line
// (real bytes) as the hard backstop, so the actually-emitted stdout line can never
// exceed the ACA/Fluent Bit slice limit.

/** Reduce a parsed, over-cap emitted line to triage keys + truncated `msg` + err/error
 *  + marker. Always small and valid JSON; keeps `requestId` for Get-ServerLog
 *  correlation. Unlike capLogObject this sees the serialized line's pino-added fields. */
export function reduceEmittedLine(obj: Record<string, unknown>): Record<string, unknown> {
  const reduced: Record<string, unknown> = {};
  for (const k of [...LOG_TRIAGE_KEYS, 'level', 'time', 'name', 'pid', 'hostname']) {
    if (k in obj) reduced[k] = truncateLogValue(obj[k]);
  }
  if (typeof obj.msg === 'string') reduced.msg = truncateLogString(obj.msg);
  const err = obj.err as { type?: string; message?: string } | undefined;
  if (err && typeof err === 'object') reduced.err = { type: err.type, message: truncateLogString(String(err.message ?? '')) };
  const error = obj.error as { name?: string; message?: string } | undefined;
  if (error && typeof error === 'object') reduced.error = { name: error.name, message: truncateLogString(String(error.message ?? '')) };
  reduced._log_truncated = `emitted line exceeded ${LOG_MAX_LINE_BYTES}B — reduced for ACA/Fluent Bit; full detail in the flight recorder`;
  return reduced;
}

/** Last-resort fail-safe: byte-truncate a line that isn't valid JSON (or is still
 *  over-cap after reduction). The result may not be valid JSON, but a self-contained
 *  truncated line is strictly better than one Fluent Bit slices — a slice corrupts
 *  the ADJACENT record too (the t/2860 `completed"}` tails). */
function byteTruncateLine(line: string): string {
  const marker = '…[truncated oversized log line]';
  const budget = Math.max(0, LOG_MAX_LINE_BYTES - Buffer.byteLength(marker));
  return Buffer.from(line, 'utf8').subarray(0, budget).toString('utf8') + marker;
}

/** Guarantee an emitted line is ≤ LOG_MAX_LINE_BYTES bytes. Structured-reduce when
 *  parseable (keeps triage + requestId), else byte-truncate. Never throws — logging
 *  must never take the process down. */
export function capEmittedLine(line: string): string {
  try {
    if (Buffer.byteLength(line) <= LOG_MAX_LINE_BYTES) return line;
    const obj = JSON.parse(line) as Record<string, unknown>;
    const s = JSON.stringify(reduceEmittedLine(obj));
    return Buffer.byteLength(s) <= LOG_MAX_LINE_BYTES ? s : byteTruncateLine(s);
  } catch { /* telemetry — silent by design */ return byteTruncateLine(line); }
}

/** Writable that buffers partial chunks, splits on newline, and passes every complete
 *  line through capEmittedLine before the sink. Fail-safe: never throws, never drops. */
function makeGuardedDestination(sink: (line: string) => void): Writable {
  let pending = '';
  const emit = (raw: string) => { try { sink(capEmittedLine(raw)); } catch { /* telemetry — silent by design (logging must never throw) */ } };
  return new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      try {
        pending += chunk.toString();
        let nl: number;
        while ((nl = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, nl);
          pending = pending.slice(nl + 1);
          if (line.length > 0) emit(line);
        }
      } catch { /* telemetry — silent by design (logging must never throw) */ }
      cb();
    },
    final(cb) { if (pending.length > 0) { emit(pending); pending = ''; } cb(); },
  });
}

// ── Framed NDJSON writer (t/2865) ──
// The SIGUSR2 flight-recorder dump (githubAPIBackend) writes NDJSON straight to
// stderr, bypassing pino and the destination guard above. This bounds each record
// to the same ACA/Fluent Bit line limit so an oversized dump record can't slice.
const FRAMED_TRUNCATION_MARKER = '...[line truncated: exceeded LOG_MAX_LINE_BYTES]';

/** Write NDJSON line-by-line to `out`, bounding each line to LOG_MAX_LINE_BYTES.
 *  Oversized records are character-sliced and suffixed with a truncation marker
 *  so they stay under the ACA/Fluent Bit 16KB slice boundary. Never silently drops records. */
export function writeFramedNdjson(ndjson: string, out: NodeJS.WritableStream): void {
  const markerBytes = Buffer.byteLength(FRAMED_TRUNCATION_MARKER);
  const limit = LOG_MAX_LINE_BYTES - markerBytes;
  for (const line of ndjson.split('\n')) {
    if (!line) continue;
    if (Buffer.byteLength(line) <= LOG_MAX_LINE_BYTES) {
      out.write(line + '\n');
    } else {
      // Slice by chars (≈ bytes for ASCII-dominant NDJSON) leaving room for the marker.
      out.write(line.slice(0, limit) + FRAMED_TRUNCATION_MARKER + '\n');
    }
  }
}

const pinoOptions = {
  level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
  redact: {
    paths: [
      'apiKey',
      'api_key',
      'token',
      'password',
      'secret',
      'authorization',
      'headers.authorization',
      'headers.cookie',
      'credentials',
      '*.apiKey',
      '*.api_key',
      '*.token',
      '*.password',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  ...(usePretty
    ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } }
    : {}
  ),
  // Inject request context into every log line
  mixin() {
    const ctx = requestAls.getStore();
    if (ctx) {
      const merged: Record<string, unknown> = { requestId: ctx.requestId };
      if (ctx.userId) merged.userId = ctx.userId;
      if (ctx.debateId) merged.debateId = ctx.debateId;
      // t/2164 K3: the topic the request resolved to (its /t/<id>/ prefix, else the default), set once at the top of handleRequest. Never a client field.
      if (ctx.topicId) merged.topicId = ctx.topicId;
      return merged;
    }
    return {};
  },
  // t/2164 K3: pino's default lets a field passed at the call site override the mixin's. Keep that for every key except the topic: the topic of a
  // line is the request's resolved one, so no call-site field (and nothing a client sent) can relabel a line as another topic.
  mixinMergeStrategy: (mergeObject: object, mixinObject: object): object => {
    const topicId = (mixinObject as { topicId?: unknown }).topicId;
    return { ...mixinObject, ...mergeObject, ...(typeof topicId === 'string' ? { topicId } : {}) };
  },
  // Customize the serialized error shape
  serializers: {
    err: pino.stdSerializers.err,
  },
  // t/1475: cap oversized log lines so ACA/Fluent Bit doesn't slice them into
  // unparseable JSON. Field-truncates bodies/stacks/base64 and hard-caps the
  // whole object; applies to Pino output only (stdout + the log-line tee) — the
  // flight recorder's structured events keep full fidelity.
  formatters: {
    log: capLogObject,
  },
};

/** Default line sink: write the (line-guarded) line to stdout and, when teeing is
 *  enabled, into the bounded server-log buffer for flight-recorder dumps. */
function defaultSink(line: string): void {
  const withNl = line.endsWith('\n') ? line : line + '\n';
  process.stdout.write(withNl);
  if (teeLogs) recordServerLog(withNl);
}

/** Build a logger with the production options. `sink` overrides the line destination
 *  (tests capture emitted lines); default → stdout + server-log tee. In pretty mode
 *  (dev) pino owns output via a worker transport, so the in-process sink is bypassed. */
export function buildLogger(sink: (line: string) => void = defaultSink) {
  if (usePretty) return pino(pinoOptions);
  return pino(pinoOptions, makeGuardedDestination(sink));
}

const logger = buildLogger();

// ── Component child loggers ──

export const log = {
  server: logger.child({ component: 'server' }),
  auth: logger.child({ component: 'auth' }),
  dataPull: logger.child({ component: 'data-pull' }),
  storage: logger.child({ component: 'storage' }),
  cache: logger.child({ component: 'cache' }),
  session: logger.child({ component: 'session' }),
  api: logger.child({ component: 'api' }),
  git: logger.child({ component: 'git' }),
  security: logger.child({ component: 'security' }),
  trace: logger.child({ component: 'trace' }),
  github: logger.child({ component: 'github-api' }),
  analytics: logger.child({ component: 'analytics' }),
  fr: logger.child({ component: 'flight-recorder' }),
};

export default logger;
