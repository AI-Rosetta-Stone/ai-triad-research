// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1428 (t/1423): the hosted-storage reader for the document-evidence read layer. It satisfies the
 * `EvidenceReader` contract from lib/claims (t/1423#4): `readText(relPath)` takes a path relative to the data
 * root, returns the file's text, `null` when the file genuinely does not exist, and THROWS on an I/O error.
 *
 * The throw matters on hosted: `GitHubAPIBackend.readFile` collapses "absent" and "GitHub could not serve it"
 * (no credentials, tripped circuit breaker, rate limit, any non-404 status) into the same `null`, and the read
 * layer treats `null` as "no v2 store, fall back to legacy". Left alone, an outage would silently serve legacy
 * evidence, which the dual-build rule forbids. So:
 *   - `claims/v2/<doc>/current.json` (the pointer that decides v2 versus legacy, re-read on every call) goes through
 *     `readFileStrict` where the backend has it: a real 404 is `null`, anything else throws a transient error.
 *     That read skips the disk cache by design (t/4778), so it is one fetch per call, except that a positive result is
 *     kept in the process-wide pointer cache for 30 s (pointerCache.ts, t/1774), so a burst of reads shares one fetch.
 *   - every other file (run manifests, claims, canonical.txt: immutable per run; the legacy summary) is read through
 *     the cached `readFile`. A `null` there for a file the backend says exists is a degraded read, not an absence,
 *     and throws.
 * `claims/v2/<doc>/runs/<run>/canonical.txt` is served from the private sources repo when it is configured (t/2042,
 * sourcesRepoReader.ts), with the legacy path only on a real 404.
 * Reads are pinned to the base branch (pipeline-generated data, same rule as nodeSourceIndex.ts / t/4428), never a
 * user's session branch, and only the claims store and the summaries directory can be read.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { loadDataConfig, resolveDataPath } from '../config.js';
import { log } from '../logger.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';
import { getBackend } from './fileIO.js';
import { sharedPointerCache, type PointerCache } from './pointerCache.js';
import type { SourcesRepoReader } from './sourcesRepoReader.js';
import type { StorageBackend } from './storageBackend.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';


const CLAIMS_PREFIX = 'claims/v2/';
/** claims/v2/<doc>/runs/<run>/canonical.txt: the one shape served from the private sources repo (t/2042, D-146). */
const CANONICAL_RE = /^claims\/v2\/([^/]+)\/runs\/([^/]+)\/canonical\.txt$/;

let configuredSources: SourcesRepoReader | null = null;
/** Boot wiring (server.ts): the sources reader, or null when SOURCES_* is unset (then behaviour is exactly the legacy data path). */
export function configureSourcesReader(reader: SourcesRepoReader | null): void {
  configuredSources = reader;
  if (reader === null) log.server.warn({}, 'SOURCES_* is not configured: canonical.txt is read from the legacy data path only (t/2042)');
}
export function getSourcesReader(): SourcesRepoReader | null { return configuredSources; }
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function refuse(relPath: string, problem: string): never {
  throw new ActionableError({
    goal: 'Read document evidence from hosted storage',
    problem: `${problem}: "${relPath}"`,
    location: 'server/storage/hostedEvidenceReader.ts → readText',
    nextSteps: ['Pass a path relative to the data root under claims/v2/ or the summaries directory, with plain segments only'],
  });
}

/** The data-root-relative path, validated: plain segments, no traversal, under an allowed prefix. */
function checkedRelPath(relPath: string): string {
  if (typeof relPath !== 'string' || relPath === '') return refuse(String(relPath), 'Empty evidence path');
  const segments = relPath.split('/');
  if (segments.some(s => s === '.' || s === '..' || !SEGMENT_RE.test(s))) return refuse(relPath, 'Evidence path has an unsafe segment');
  const summariesPrefix = `${loadDataConfig().summaries_dir.split('\\').join('/').replace(/\/+$/, '')}/`;
  if (!relPath.startsWith(CLAIMS_PREFIX) && !relPath.startsWith(summariesPrefix)) return refuse(relPath, 'Evidence path is outside the claims store and the summaries directory');
  return relPath;
}

function transient(relPath: string, reason: string): never {
  log.server.warn({ relPath, reason }, 'evidence read: the backend could not serve a file it lists; failing the read instead of reporting it absent (t/1428)');
  throw Object.assign(new ActionableError({
    goal: 'Read document evidence from hosted storage',
    problem: `The backend could not serve "${relPath}" (${reason}); this is not an absent file`,
    location: 'server/storage/hostedEvidenceReader.ts → readText',
    nextSteps: ['Retry the request', 'Check the GitHub circuit breaker and rate-limit state on /health'],
  }), { kind: 'transient' as const, reason });
}

/** Builds the reader over the server's data backend (read at call time, so a test or boot swap of the backend applies). */
export function createHostedEvidenceReader(
  store: () => StorageBackend = getBackend,
  opts: { pointerCache?: PointerCache; sources?: SourcesRepoReader | null } = {},
): EvidenceReader {
  const pointerCache = opts.pointerCache ?? sharedPointerCache;
  return {
    async readText(relPath: string): Promise<string | null> {
      const checked = checkedRelPath(relPath);
      const backend = store();
      const abs = resolveDataPath(checked);
      const canonical = CANONICAL_RE.exec(checked);
      const sources = opts.sources === undefined ? configuredSources : opts.sources;
      if (canonical && sources) {
        // Sources first. A real null (404) falls through to the legacy read below; any outage throws {kind:'transient'}
        // from the sources reader and is never turned into a legacy read. The sha256 check stays in documentEvidence.
        const text = await sources.readCanonical(canonical[1], canonical[2]);
        if (text !== null) return text;
        sources.recordFallback(canonical[1]);
      }
      if (checked.startsWith(CLAIMS_PREFIX) && checked.endsWith('/current.json') && backend.readFileStrict) {
        // 404 -> null; anything else throws { kind: 'transient' }. Positive results are cached for 30 s process-wide
        // (t/1774); null and throws are not, so an outage or a missing pointer is re-read on the next call.
        return pointerCache.getOrLoad(checked, () => backend.readFileStrict!(abs));
      }
      const text = await backend.readFile(abs, { ref: BASE_BRANCH_REF, optional: true });
      if (text === null && await backend.fileExists(abs, { ref: BASE_BRANCH_REF })) return transient(checked, 'read returned nothing for a file the backend lists');
      return text;
    },
  };
}
