// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C), after Shared Lib's resolver (t/2037, lib/claims/canonicalPath.ts): the adapter that lets documentEvidence read canonical.txt from
// the private sources repo. documentEvidence calls `EvidenceOptions.sourcesReader.readText('<doc>/derived/<run>/canonical.txt')` through the one resolver,
// which tries this reader first and falls back to the data copy (with its own once-per-run WARN) ONLY when this returns null.
//
// So the contract here is the dual-build rule in one place:
//   - a real 404 from the sources repo is null (the resolver then reads the data copy);
//   - every other failure is a {kind:'transient'} throw from the reader and is NOT caught here, so the route answers 503 and an outage never becomes
//     a read of the public copy;
//   - any path that is not exactly '<doc>/derived/<run>/canonical.txt' is refused (this reader serves one file shape and nothing else).
// A null is also counted (`recordFallback`, the /health `sourcesRepo.fallbacksToLegacy` number the pre-enable checklist reads): a wrong path or a
// missing App installation shows up there as every read falling back, not as an error.

import { ActionableError } from '../../../lib/debate/errors.js';
import type { EvidenceReader } from '../../../lib/claims/documentEvidenceTypes.js';
import type { SourcesRepoReader } from './storage/sourcesRepoReader.js';

const SOURCES_CANONICAL_RE = /^([A-Za-z0-9._-]+)\/derived\/([A-Za-z0-9._-]+)\/canonical\.txt$/;

export function createSourcesEvidenceReader(sources: SourcesRepoReader): EvidenceReader {
  return {
    async readText(relPath: string): Promise<string | null> {
      const m = typeof relPath === 'string' ? SOURCES_CANONICAL_RE.exec(relPath) : null;
      const [docId, runId] = m ? [m[1], m[2]] : ['', ''];
      if (!m || docId === '.' || docId === '..' || runId === '.' || runId === '..') {
        throw new ActionableError({
          goal: 'Read canonical.txt from the sources repo',
          problem: `Not a sources canonical path: "${String(relPath).slice(0, 120)}"`,
          location: 'server/sourcesEvidenceReader.ts → readText',
          nextSteps: ['Ask for <doc>/derived/<run>/canonical.txt with plain segments only'],
        });
      }
      const text = await sources.readCanonical(docId, runId);
      if (text === null) sources.recordFallback(docId);
      return text;
    },
  };
}
