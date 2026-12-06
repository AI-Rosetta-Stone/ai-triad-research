// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1427 (t/1423, design §4.4): GET /api/documents/:docId/evidence[?includeRejected=1] -> DocumentEvidence.
// One read layer (lib/claims/documentEvidence.ts, t/1424) answers from the v2 claims store or from the old summaries and
// says which (`format`); this route only validates the id, supplies the hosted reader (t/1428) and maps the outcomes.
// Read-only. Same anonymous class as /api/summaries/:docId (shared: summaries, quotes and passages stay anonymous, PI t/574#13);
// the full snapshot text is not served here, only the spans and passages the evidence items carry.

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query, statusForError, codeForError } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import { createHostedEvidenceReader } from '../storage/hostedEvidenceReader.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';
import { log } from '../logger.js';

/** Same pattern the read layer enforces (it throws an ActionableError otherwise), checked first so a bad id is a 400. */
const DOC_ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_DOC_ID_LENGTH = 200;

export interface DocumentEvidenceRouteDeps {
  /** Tests inject a reader; production builds the hosted one per call (it reads the backend at call time). */
  reader?: () => EvidenceReader;
}

export function registerDocumentEvidenceRoutes(r: Router, _ctx: ServerCtx, deps: DocumentEvidenceRouteDeps = {}): void {
  const { get } = r;
  const makeReader = deps.reader ?? createHostedEvidenceReader;

  get('/api/documents/:docId/evidence', async (req, res) => {
    let docId: string;
    try { docId = param(req, 'docId', '/api/documents/:docId/evidence'); } catch (err) {
      log.api.warn({ component: 'document-evidence', reason: 'bad_escape' }, 'GET /api/documents/:docId/evidence: malformed percent escape in the document id; 400');
      error(res, 'Invalid document id', 400, err);
      return;
    }
    if (!DOC_ID_RE.test(docId) || docId.length > MAX_DOC_ID_LENGTH) { error(res, 'Invalid document id', 400); return; }

    // includeRejected is the diagnostics view (rejected and unresolved claims). A hosted anonymous caller gets the default
    // view whatever the query says: the diagnostics tab is for signed-in users.
    const wantsRejected = query(req, 'includeRejected') === '1';
    const includeRejected = wantsRejected && !isHostedAnonymousRequest();

    try {
      const evidence = await getDocumentEvidence(docId, makeReader(), { includeRejected });
      // The read layer reports an unknown document as legacy with no items and fallback 'no_evidence' (and logs a WARN).
      if (evidence.fallback?.reason === 'no_evidence') { error(res, 'Document not found', 404); return; }
      res.setHeader('Cache-Control', 'no-store'); // current.json is re-read on every call so a new run takes effect at once
      json(res, evidence);
    } catch (err) {
      // A degraded storage read throws a transient ActionableError (t/1428): retryable, and never an absent document.
      if ((err as { kind?: unknown })?.kind === 'transient') {
        log.api.warn({ component: 'document-evidence', reason: 'transient_read' }, 'GET /api/documents/:docId/evidence: storage read degraded; 503');
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'document-evidence', level: 'warn',
          message: 'Document evidence read degraded; answered 503',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        res.setHeader('Retry-After', '10');
        error(res, 'Evidence is temporarily unavailable. Retry in a moment.', 503, err, { code: 'EVIDENCE_UNAVAILABLE' });
        return;
      }
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'document-evidence', level: 'error',
        message: 'Failed to read document evidence',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, 'Failed to read document evidence', statusForError(err, 500), err, codeForError(err));
    }
  });
}
