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
import { json, error, param, query, statusForError, codeForError, limiterKeyIp, sendJsonBuffer } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import { createHostedEvidenceReader, getSourcesReader } from '../storage/hostedEvidenceReader.js';
import type { SourcesRepoReader } from '../storage/sourcesRepoReader.js';
import { createSourcesEvidenceReader } from '../sourcesEvidenceReader.js';
import { sharedPointerCache } from '../storage/pointerCache.js';
import { refuseAnonymousSignInRequired } from './signInRequired.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';
import { isAnonGetAllowlisted } from '../security/anonGetAllowlist.js';
import { getConfig } from '../runtimeConfig.js';
import { checkAnonEvidence, warnLimiter } from './anonEvidenceLimits.js';
import { capAnonymousEvidence } from './anonEvidenceCap.js';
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
  /** t/1440: true when this document's current.json pointer is in the fresh pointer cache (ServerStorage, t/1774), so a read costs no GitHub request.
   *  Default: the process-wide cache the hosted reader fills (a legacy document has no pointer, so it is never cached: each read of it spends the uncached budget). */
  pointerFresh?: (docId: string) => boolean;
  /** t/2038: the configured sources-repo reader, or null when SOURCES_* is unset (then canonical.txt is read from the data path only, as before). Default: the boot-configured one, read per request. */
  sources?: () => SourcesRepoReader | null;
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

export function registerDocumentEvidenceRoutes(r: Router, ctx: ServerCtx, deps: DocumentEvidenceRouteDeps = {}): void {
  const { get } = r;
  const makeReader = deps.reader ?? createHostedEvidenceReader;
  const getSources = deps.sources ?? getSourcesReader;
  const unknown = createUnknownMemory();
  const pointerFresh = deps.pointerFresh ?? ((docId: string) => sharedPointerCache.has(`claims/v2/${docId}/current.json`));

  /** t/1440: the anonymous limits (address, quota guard, uncached budget). True when it answered 429/503. */
  function refuseAnonymousOverLimit(req: IncomingMessage, res: ServerResponse, docId: string): boolean {
    const cfg = getConfig().sessions;
    const verdict = checkAnonEvidence(
      limiterKeyIp(req), pointerFresh(docId) || unknown.has(docId), // a document just found unknown is answered from memory: no GitHub read
      ctx.getGithubBackend?.()?.getRateLimitRemaining() ?? null,
      { uncachedPerMinute: cfg.anonEvidenceUncachedPerMinute, perAddressPerMinute: cfg.anonEvidencePerAddressPerMinute, uncachedPerAddressPerMinute: cfg.anonEvidenceUncachedPerAddressPerMinute },
    );
    if (verdict.ok) return false;
    warnLimiter(verdict.code);
    res.setHeader('Retry-After', String(verdict.retryAfterSec));
    error(res, verdict.status === 429 ? 'Too many evidence requests; retry shortly.' : 'Evidence is temporarily unavailable. Retry in a moment.', verdict.status, undefined, { code: verdict.code });
    return true;
  }

  /** t/1440: an anonymous response, capped (items, spans, text, bytes); the cuts are logged (rate-limited) and signalled. */
  function sendCapped(res: ServerResponse, evidence: Parameters<typeof capAnonymousEvidence>[0]): void {
    const capped = capAnonymousEvidence(evidence);
    const cuts = [capped.droppedItems > 0 ? 'items' : '', capped.droppedSpans > 0 ? 'spans' : '', capped.textsCut > 0 ? 'text' : ''].filter(Boolean);
    if (cuts.length > 0) {
      warnLimiter('truncated');
      res.setHeader('X-Evidence-Truncated', cuts.join(',')); // what was cut, so a screen can say the evidence is shortened
    }
    sendJsonBuffer(res, Buffer.from(capped.body, 'utf8'));
  }

  /** t/1440: who may read, and the validated id; null after the 4xx has been written. A hosted anonymous caller is let in ONLY when the allowlist entry
   *  says so (it stays 'deny' until the live check passes), so this handler can ship before the entry flips and nothing is exposed early; then the limits apply. */
  function admit(req: IncomingMessage, res: ServerResponse): { docId: string; anonymous: boolean } | null {
    const anonymous = isHostedAnonymousRequest();
    if (anonymous && !isAnonGetAllowlisted('/api/documents/x/evidence').allowed && refuseAnonymousSignInRequired(res)) return null;
    const docId = readDocId(req, res);
    if (docId === null) return null;
    if (anonymous && refuseAnonymousOverLimit(req, res, docId)) return null;
    return { docId, anonymous };
  }

  get('/api/documents/:docId/evidence', async (req, res) => {
    const admitted = admit(req, res);
    if (admitted === null) return;
    const { docId, anonymous } = admitted;
    if (unknown.has(docId)) { error(res, 'Document not found', 404); return; }
    // includeRejected is the diagnostics view (rejected and unresolved claims): signed-in only, ignored for an anonymous caller.
    const includeRejected = !anonymous && query(req, 'includeRejected') === '1';
    try {
      // t/2038: canonical.txt comes from the sources repo first when it is configured (the one resolver, lib/claims/canonicalPath.ts, falls back to the data copy
      // only on a real 404; an outage throws {kind:'transient'} and answers 503 below). Unset: no sources reader, behaviour exactly as before.
      const sources = getSources();
      const evidence = await getDocumentEvidence(docId, makeReader(), { includeRejected, ...(sources ? { sourcesReader: createSourcesEvidenceReader(sources) } : {}) });
      // The read layer reports an unknown document as legacy with no items and fallback 'no_evidence' (and logs a WARN).
      if (evidence.fallback?.reason === 'no_evidence') { unknown.add(docId); error(res, 'Document not found', 404); return; }
      res.setHeader('Cache-Control', 'no-store'); // current.json is re-read on every call so a new run takes effect at once
      if (anonymous) { sendCapped(res, evidence); return; }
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
