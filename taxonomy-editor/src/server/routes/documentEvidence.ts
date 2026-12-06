// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1427 (t/1423, design §4.4): GET /api/documents/:docId/evidence[?includeRejected=1] -> DocumentEvidence.
// One read layer (lib/claims/documentEvidence.ts, t/1424) answers from the v2 claims store or from the old summaries and
// says which (`format`); this route only validates the id, supplies the hosted reader (t/1428) and maps the outcomes.
// Read-only and SIGN-IN ONLY (TL ruling t/1423): a hosted anonymous caller gets the 403 anon_route_blocked (the /api/snapshots pattern,
// t/677); the allowlist's 'deny' is report-only until the t/590 flip, so the handler refuses itself. Anonymous access (span cap,
// per-address limit, shared-quota bound) is rebuilt in t/1440 / t/1442. The full snapshot text is not served here, only the spans and passages the evidence items carry.

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query, statusForError, codeForError } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import { createHostedEvidenceReader } from '../storage/hostedEvidenceReader.js';
import { refuseAnonymousSignInRequired } from './signInRequired.js';
import { log } from '../logger.js';

/** Same pattern the read layer enforces (it throws an ActionableError otherwise), checked first so a bad id is a 400. */
const DOC_ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_DOC_ID_LENGTH = 200;

/** The id pattern, the length bound, and no dot segments ('.' and '..' match the pattern but are path segments; the hosted
 *  reader refuses them, and a request path cannot carry them past the URL parser, so this is a second line, not the first). */
export function isValidDocId(docId: string): boolean {
  return DOC_ID_RE.test(docId) && docId.length <= MAX_DOC_ID_LENGTH && docId !== '.' && docId !== '..';
}

/** A document just found unknown is remembered briefly instead of asking GitHub again (Security, t/1427#6). */
export const NEGATIVE_CACHE_TTL_MS = 60_000;
export const NEGATIVE_CACHE_MAX = 2000;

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
    if (refuseAnonymousSignInRequired(res)) return;
    const docId = readDocId(req, res);
    if (docId === null) return;
    if (unknown.has(docId)) { error(res, 'Document not found', 404); return; }
    // includeRejected is the diagnostics view (rejected and unresolved claims) for a signed-in caller.
    const includeRejected = query(req, 'includeRejected') === '1';
    try {
      const evidence = await getDocumentEvidence(docId, makeReader(), { includeRejected });
      // The read layer reports an unknown document as legacy with no items and fallback 'no_evidence' (and logs a WARN).
      if (evidence.fallback?.reason === 'no_evidence') { unknown.add(docId); error(res, 'Document not found', 404); return; }
      res.setHeader('Cache-Control', 'no-store'); // current.json is re-read on every call so a new run takes effect at once
      json(res, evidence);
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
