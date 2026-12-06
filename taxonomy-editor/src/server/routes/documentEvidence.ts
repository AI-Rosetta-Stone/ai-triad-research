// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1427 (t/1423, design §4.4): GET /api/documents/:docId/evidence[?includeRejected=1] -> DocumentEvidence.
// One read layer (lib/claims/documentEvidence.ts, t/1424) answers from the v2 claims store or from the old summaries and
// says which (`format`); this route only validates the id, supplies the hosted reader (t/1428) and maps the outcomes.
// Read-only. NOT in the anonymous GET allowlist (TL ruling, t/1423: anonymous access is phase 3); the anonymous branches below (span cap, includeRejected ignored, per-IP limit) are dormant until a screen needs it.
// the full snapshot text is not served here, only the spans and passages the evidence items carry.

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query, statusForError, codeForError, limiterKeyIp } from '../httpKit.js';
import { checkRate } from '../security/rateLimiter.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';
import type { DocumentEvidence, EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import { createHostedEvidenceReader } from '../storage/hostedEvidenceReader.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';
import { log } from '../logger.js';

/** Same pattern the read layer enforces (it throws an ActionableError otherwise), checked first so a bad id is a 400. */
const DOC_ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_DOC_ID_LENGTH = 200;

/** The id pattern, the length bound, and no dot segments ('.' and '..' match the pattern but are path segments; the hosted
 *  reader refuses them, and a request path cannot carry them past the URL parser, so this is a second line, not the first). */
export function isValidDocId(docId: string): boolean {
  return DOC_ID_RE.test(docId) && docId.length <= MAX_DOC_ID_LENGTH && docId !== '.' && docId !== '..';
}

/** Security (t/1427#6): a hosted anonymous caller gets at most this many characters of any one evidence span's passage
 *  (offsets are kept; `truncated: true` is added). Evidence items are quotes, not the source text (PI t/574#13). */
export const ANON_SPAN_TEXT_MAX_CHARS = 2000;
/** Security (t/1427#6): every request reads current.json live (uncached by design), so an anonymous caller is limited per
 *  address, and a document that was just found unknown is remembered briefly instead of asking GitHub again. */
export const ANON_EVIDENCE_PER_IP_PER_MINUTE = 60;
export const NEGATIVE_CACHE_TTL_MS = 60_000;
export const NEGATIVE_CACHE_MAX = 2000;
const MINUTE_MS = 60_000;

/** The first `max` UTF-16 units, without leaving half of a surrogate pair at the end. */
function cutText(text: string, max: number): string {
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** Caps span passages for an anonymous response; returns a copy and leaves `evidence` untouched. */
export function capSpanText(evidence: DocumentEvidence, max = ANON_SPAN_TEXT_MAX_CHARS): DocumentEvidence {
  return {
    ...evidence,
    items: evidence.items.map((item) => ({
      ...item,
      spans: item.spans.map((sp) => (sp.text.length > max ? { ...sp, text: cutText(sp.text, max), truncated: true } : sp)),
    })),
  };
}

export interface DocumentEvidenceRouteDeps {
  /** Tests inject a reader; production builds the hosted one per call (it reads the backend at call time). */
  reader?: () => EvidenceReader;
}

/** The validated document id, or null after the 400 has been written. */
function readDocId(req: IncomingMessage, res: ServerResponse): string | null {
  let docId: string;
  try { docId = param(req, 'docId', '/api/documents/:docId/evidence'); } catch (err) {
    log.api.warn({ component: 'document-evidence', reason: 'bad_escape' }, 'GET /api/documents/:docId/evidence: malformed percent escape in the document id; 400');
    error(res, 'Invalid document id', 400, err);
    return null;
  }
  if (!isValidDocId(docId)) { error(res, 'Invalid document id', 400); return null; }
  return docId;
}

/** True when the request may go on; a hosted anonymous caller over the per-address limit gets the 429 here. */
function admitAnonymous(req: IncomingMessage, res: ServerResponse): boolean {
  const rate = checkRate(`doc-evidence:${limiterKeyIp(req)}`, ANON_EVIDENCE_PER_IP_PER_MINUTE, MINUTE_MS);
  if (rate.allowed) return true;
  const retryAfter = Math.max(1, Math.ceil((rate.retryAfterMs ?? MINUTE_MS) / 1000));
  log.api.warn({ component: 'document-evidence', reason: 'anon_rate_limited', limit: rate.limit }, 'GET /api/documents/:docId/evidence: anonymous per-address limit; 429');
  res.setHeader('Retry-After', String(retryAfter));
  error(res, 'Too many requests. Try again shortly.', 429, undefined, { code: 'RATE_LIMITED', retryAfter });
  return false;
}

/** Documents just found unknown, remembered for NEGATIVE_CACHE_TTL_MS (bounded, oldest out first). */
function createUnknownMemory(): { has(id: string): boolean; add(id: string): void } {
  const until = new Map<string, number>();
  return {
    has(id) {
      const expiry = until.get(id);
      if (expiry === undefined) return false;
      if (expiry > Date.now()) return true;
      until.delete(id);
      return false;
    },
    add(id) {
      if (until.size >= NEGATIVE_CACHE_MAX) { const oldest = until.keys().next().value; if (oldest !== undefined) until.delete(oldest); }
      until.set(id, Date.now() + NEGATIVE_CACHE_TTL_MS);
    },
  };
}

const isTransient = (err: unknown): boolean => (err as { kind?: unknown })?.kind === 'transient';

function respondFailure(res: ServerResponse, err: unknown): void {
  // A degraded storage read throws a transient ActionableError (t/1428): retryable, and never an absent document.
  if (isTransient(err)) {
    log.api.warn({ component: 'document-evidence', reason: 'transient_read' }, 'GET /api/documents/:docId/evidence: storage read degraded; 503');
    res.setHeader('Retry-After', '10');
    error(res, 'Evidence is temporarily unavailable. Retry in a moment.', 503, err, { code: 'EVIDENCE_UNAVAILABLE' });
    return;
  }
  error(res, 'Failed to read document evidence', statusForError(err, 500), err, codeForError(err));
}

export function registerDocumentEvidenceRoutes(r: Router, _ctx: ServerCtx, deps: DocumentEvidenceRouteDeps = {}): void {
  const { get } = r;
  const makeReader = deps.reader ?? createHostedEvidenceReader;
  const unknown = createUnknownMemory();

  get('/api/documents/:docId/evidence', async (req, res) => {
    const docId = readDocId(req, res);
    if (docId === null) return;
    const anonymous = isHostedAnonymousRequest();
    if (anonymous && !admitAnonymous(req, res)) return;
    if (unknown.has(docId)) { error(res, 'Document not found', 404); return; }
    // includeRejected is the diagnostics view (rejected and unresolved claims); a hosted anonymous caller gets the default
    // view whatever the query says.
    const includeRejected = query(req, 'includeRejected') === '1' && !anonymous;
    try {
      const evidence = await getDocumentEvidence(docId, makeReader(), { includeRejected });
      // The read layer reports an unknown document as legacy with no items and fallback 'no_evidence' (and logs a WARN).
      if (evidence.fallback?.reason === 'no_evidence') { unknown.add(docId); error(res, 'Document not found', 404); return; }
      res.setHeader('Cache-Control', 'no-store'); // current.json is re-read on every call so a new run takes effect at once
      json(res, anonymous ? capSpanText(evidence) : evidence);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'document-evidence', level: isTransient(err) ? 'warn' : 'error',
        message: isTransient(err) ? 'Document evidence read degraded; answered 503' : 'Failed to read document evidence',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      respondFailure(res, err);
    }
  });
}
