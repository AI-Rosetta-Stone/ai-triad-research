// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Node→source reverse index (t/4333/t/4334) — extracted from fileIO.ts
 * (ADR-007, same pattern as debateStore.ts/calibrationStore.ts/urlFetch.ts:
 * re-exported from fileIO.ts, so the public surface is unchanged).
 *
 * Scans all summary JSON files and builds nodeId → source reference list,
 * collapsing processing artifacts (split parts, re-ingested copies of the
 * same document) into one `canonicalDocId` per real document via the shared
 * tier 1-4 algorithm in `lib/sourceIndex/types.ts` (also used by Electron's
 * `src/main/fileIO.ts`, for parity). Built lazily, cached until the
 * summaries-dir listing changes — never a TTL.
 */

import path from 'path';
import fsSync from 'fs';
import { createHash } from 'crypto';
import { loadDataConfig, resolveDataPath, getProjectRoot } from '../config.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import {
  groupSourceIdentities, computeSourceContentHash, normalizeUrlForCanonicalId,
  type SourceReference, type SourceCardMeta, type NodeSourceIndex, type SourceIdentityDoc, type SourceIdentityMeta,
  type SourceUrlConflict, type Verbatim,
} from '../../../../lib/sourceIndex/types.js';
import { verbatimSpans } from '../../../../lib/sourceIndex/verbatim.js';
import {
  mergeGroupEvidence, loadLegacyChunkManifest, type EvidenceUnionMember, type GroupMemberKind, type LegacyChunkManifest,
} from '../../../../lib/sourceIndex/evidenceUnion.js';
import { getBackend, getSourcesDir, readFilesBatchOrEmpty } from './fileIO.js';
import {
  type SnapshotHashCache, gitBlobSha, loadSnapshotHashCache, lookupCachedHash, recordHash, pruneAndSaveSnapshotHashCache,
} from './snapshotHashCache.js';
import { loadSourcesIndex, sourcesIndexVersion, clearSourcesIndexVersionMemoForTests } from './sourcesIndexReader.js';
import type { SourcesIndexFile } from '../../../../lib/sourceIndex/sourcesIndexSchema.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

export type { SourceReference, SourceCardMeta, NodeSourceIndex };

type NodeSourceMeta = {
  title: string; url: string | null; sourceType: string; datePublished: string;
  authors: string[]; topicTags: string[]; oneLiner: string | null;
};

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

/** t/4344: a doc with no *recorded* `content_sha256` (ingested before t/4337)
 *  gets a *computed* one from `snapshot.md`, per the shared spec (section
 *  4.0) — this can only ever make a hash edge, never veto a suffix edge
 *  (that needs a recorded hash on both sides), so a missing snapshot file or
 *  a read failure safely degrades to "no hash signal" rather than a wrong one.
 *
 *  t/4350: the normalize-and-hash step is the expensive part (BOM/line-ending/
 *  provenance-header stripping, Unicode NFC, per-line trim), not the file
 *  read itself (still needed every build to derive the blob SHA for
 *  FilesystemBackend/AzureBlobBackend, which have no content hash of their
 *  own) — so `hashCache` skips re-normalizing a doc whose blob SHA hasn't
 *  changed since the last build. */
async function computeSnapshotHash(sourcesDir: string, docId: string, hashCache: SnapshotHashCache): Promise<string | null> {
  const backend = getBackend();
  const snapshotPath = path.join(sourcesDir, docId, 'snapshot.md');
  try {
    const raw = await backend.readFile(snapshotPath, { ref: BASE_BRANCH_REF });
    if (raw === null) return null;
    const blobSha = gitBlobSha(raw);
    const cached = lookupCachedHash(hashCache, docId, blobSha);
    if (cached !== undefined) return cached;
    const hash = computeSourceContentHash(raw, sha256Hex);
    recordHash(hashCache, docId, blobSha, hash);
    return hash;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: `computeSnapshotHash: failed to read/hash snapshot, degrading to no hash signal for this doc: ${snapshotPath}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}

type SourceMetaEntry = { metaCache: NodeSourceMeta; identityMeta: SourceIdentityMeta; snapshotHash: string | null };

// Raw metadata.json shape asserted field-by-field, not typed — JSON.parse's
// result is unknown and every field below is read defensively regardless.
function buildCardMetaFromRawJson(meta: Record<string, unknown>, name: string): NodeSourceMeta {
  return {
    title: (meta.title as string) || name,
    url: (meta.url as string) || null,
    sourceType: (meta.source_type as string) || 'unknown',
    datePublished: (meta.date_published as string) || (meta.source_time as string) || '',
    authors: Array.isArray(meta.authors) ? meta.authors as string[] : [],
    topicTags: Array.isArray(meta.topic_tags) ? meta.topic_tags as string[] : [],
    oneLiner: (meta.one_liner as string) || null,
  };
}

function buildIdentityMetaFromRawJson(meta: Record<string, unknown>): SourceIdentityMeta {
  return {
    title: (meta.title as string) ?? null,
    url: (meta.url as string) ?? null,
    resolved_url: (meta.resolved_url as string) ?? null,
    provenance: Array.isArray(meta.provenance) ? meta.provenance as SourceIdentityMeta['provenance'] : [],
    content_sha256: (meta.content_sha256 as string) ?? null,
    same_as: (meta.same_as as string) ?? null,
    parent_doc_id: (meta.parent_doc_id as string) ?? null,
    duplicate_of: (meta.duplicate_of as string) ?? null, // t/4337 C1 (spec section 6)
  };
}

async function readAndParseMetadata(backend: ReturnType<typeof getBackend>, metaPath: string): Promise<unknown> {
  let metaRaw: string | null;
  try {
    metaRaw = await backend.readFile(metaPath, { ref: BASE_BRANCH_REF });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: `readAndParseMetadata: failed to read metadata.json, excluding this doc from the index build: ${metaPath}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return undefined;
  }
  if (metaRaw === null) return undefined;
  try {
    return JSON.parse(metaRaw);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: `readAndParseMetadata: malformed metadata.json, excluding this doc from the index build: ${metaPath}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return undefined;
  }
}

async function loadOneSourceMetaEntry(sourcesDir: string, name: string, hashCache: SnapshotHashCache): Promise<SourceMetaEntry | null> {
  const metaPath = path.join(sourcesDir, name, 'metadata.json');
  const meta = await readAndParseMetadata(getBackend(), metaPath);
  if (meta === undefined) return null;

  const raw = meta as Record<string, unknown>;
  const metaCache = buildCardMetaFromRawJson(raw, name);
  const identityMeta = buildIdentityMetaFromRawJson(raw);
  const snapshotHash = identityMeta.content_sha256 ? null : await computeSnapshotHash(sourcesDir, name, hashCache);
  return { metaCache, identityMeta, snapshotHash };
}

type LoadedNodeMeta = { metaCache: Record<string, NodeSourceMeta>; identityMeta: Record<string, SourceIdentityMeta>; snapshotHashes: Record<string, string | null> };

function cardMetaFromSourcesIndexEntry(entry: SourcesIndexFile['docs'][number]): NodeSourceMeta {
  return {
    title: entry.title || entry.id,
    url: entry.url || null,
    sourceType: 'unknown', // not carried by the index — no card consumer reads it
    datePublished: entry.date_published || '',
    authors: entry.authors ?? [],
    topicTags: entry.topic_tags ?? [],
    oneLiner: entry.one_liner ?? null,
  };
}

function identityMetaFromSourcesIndexEntry(entry: SourcesIndexFile['docs'][number]): SourceIdentityMeta {
  return {
    title: entry.title ?? null,
    url: entry.url ?? null,
    resolved_url: entry.resolved_url ?? null,
    provenance: entry.provenance ?? [],
    content_sha256: entry.content_sha256 ?? null,
    same_as: entry.same_as ?? null,
    parent_doc_id: entry.parent_doc_id ?? null,
    duplicate_of: entry.duplicate_of ?? null, // t/4357: carry the mark through the hosted index path too
  };
}

/** t/4334#18: the index's own recorded-vs-computed hash split
 *  (`content_sha256` / `snapshot_sha256`) maps directly onto
 *  `identityMeta.content_sha256` (recorded, suffix-veto-eligible) and
 *  `snapshotHashes` (computed, never veto-eligible) — the exact distinction
 *  `groupSourceIdentities` already depends on via `SourceIdentityDoc`. */
function buildNodeMetaFromSourcesIndex(index: SourcesIndexFile): LoadedNodeMeta {
  const metaCache: Record<string, NodeSourceMeta> = {};
  const identityMeta: Record<string, SourceIdentityMeta> = {};
  const snapshotHashes: Record<string, string | null> = {};
  for (const entry of index.docs) {
    metaCache[entry.id] = cardMetaFromSourcesIndexEntry(entry);
    identityMeta[entry.id] = identityMetaFromSourcesIndexEntry(entry);
    snapshotHashes[entry.id] = entry.snapshot_sha256 ?? null;
  }
  return { metaCache, identityMeta, snapshotHashes };
}

/** t/4334#18: a configured data directory that lists empty is a silent
 *  failure mode, not a legitimate "nothing here yet" — e.g. `getSourcesDir()`
 *  returning a path the backend's tree doesn't actually cover (the hosted
 *  AC1 bug: `sources/` from a separate repo, read via a single-repo
 *  `GitHubAPIBackend`). `dirPath === null` ("sources not configured at all")
 *  is NOT warned here — that's a legitimate, already-handled absence. */
function warnIfEmptyConfiguredDir(label: string, dirPath: string, entries: string[]): void {
  if (entries.length > 0) return;
  log.server.warn({ label, dirPath }, `Node source index: listDirectory returned no entries for a configured data directory (${label})`);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'node-source-index', level: 'warn',
    message: `listDirectory returned no entries for a configured data directory: ${label}`,
    data: { label, dirPath },
  });
}

/** Scans `getSourcesDir()` directly, per doc: `metadata.json` plus (when no
 *  recorded hash) a computed `snapshot.md` hash. The original (pre-index)
 *  path — still used when `sources-index.json` is missing or stale. */
async function loadNodeMetaCacheFromSourcesDir(sourcesDir: string | null): Promise<LoadedNodeMeta> {
  const metaCache: Record<string, NodeSourceMeta> = {};
  const identityMeta: Record<string, SourceIdentityMeta> = {};
  const snapshotHashes: Record<string, string | null> = {};
  const sourceEntries = sourcesDir ? await getBackend().listDirectory(sourcesDir, { ref: BASE_BRANCH_REF }) : [];
  if (sourcesDir) warnIfEmptyConfiguredDir('sourcesDir', sourcesDir, sourceEntries);
  // t/4350: one persisted cache load/save per build, not per doc — entries
  // for docs no longer in sourceEntries are dropped on save.
  const hashCache = loadSnapshotHashCache();
  await Promise.all(sourceEntries.map(async (name) => {
    const entry = await loadOneSourceMetaEntry(sourcesDir!, name, hashCache);
    if (!entry) return;
    metaCache[name] = entry.metaCache;
    identityMeta[name] = entry.identityMeta;
    snapshotHashes[name] = entry.snapshotHash;
  }));
  pruneAndSaveSnapshotHashCache(hashCache, sourceEntries);
  return { metaCache, identityMeta, snapshotHashes };
}

/** t/4499: `usedSourcesIndex` tells the phase-timing log which path
 *  `loadNodeMetaMs` actually measured — the fast `sources-index.json` read
 *  (hosted's normal case) or the slow per-doc `sourcesDir` fallback scan —
 *  since the same field name covers two very differently-shaped costs. */
async function loadNodeMetaCache(sourcesDir: string | null): Promise<LoadedNodeMeta & { usedSourcesIndex: boolean }> {
  const sourcesIndex = await loadSourcesIndex();
  if (sourcesIndex) return { ...buildNodeMetaFromSourcesIndex(sourcesIndex), usedSourcesIndex: true };
  return { ...await loadNodeMetaCacheFromSourcesDir(sourcesDir), usedSourcesIndex: false };
}

/** t/4334/t/4333 (PI scope addition, p/548#306): % of sources carrying each
 *  optional card field, so the UI's "how often is the card partial" question
 *  has a real number instead of a guess. Logged once per build, not per request. */
function sourceCardFieldCoverage(metaCache: Record<string, NodeSourceMeta>): { authorsPct: number; topicTagsPct: number; oneLinerPct: number; total: number } {
  const entries = Object.values(metaCache);
  const total = entries.length;
  if (total === 0) return { authorsPct: 0, topicTagsPct: 0, oneLinerPct: 0, total: 0 };
  const pct = (n: number) => Math.round((n / total) * 1000) / 10;
  return {
    total,
    authorsPct: pct(entries.filter(e => e.authors.length > 0).length),
    topicTagsPct: pct(entries.filter(e => e.topicTags.length > 0).length),
    oneLinerPct: pct(entries.filter(e => e.oneLiner !== null).length),
  };
}

// t/4517: a summary file just came back from listDirectory() moments ago, so
// a null/thrown read here is anomalous (not "legitimately absent" — that case
// doesn't exist for a freshly-listed file), most likely a transient backend
// hiccup (GitHub secondary rate limit, a tripped circuit breaker, a timeout).
// Bounded retry gives a transient failure a real chance before this doc is
// dropped from the build.
const SUMMARY_READ_MAX_ATTEMPTS = 3;
const SUMMARY_READ_RETRY_BACKOFF_MS = [50, 150];

async function readSummaryFileWithRetry(summariesDir: string, file: string): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < SUMMARY_READ_MAX_ATTEMPTS; attempt++) {
    try {
      const raw = await getBackend().readFile(path.join(summariesDir, file), { ref: BASE_BRANCH_REF });
      if (raw !== null) return raw;
      lastErr = new Error('backend.readFile returned null for a just-listed summary file');
    } catch (err) {
      // t/4517: per-attempt only — a transient hiccup that succeeds on retry
      // is not worth recording. The FINAL outcome (all attempts exhausted) is
      // recorded by indexSummaryFile's catch below, aggregated per build.
      lastErr = err; /* telemetry — silent by design, see comment above */
    }
    if (attempt < SUMMARY_READ_MAX_ATTEMPTS - 1) {
      await new Promise(resolve => setTimeout(resolve, SUMMARY_READ_RETRY_BACKOFF_MS[attempt]));
    }
  }
  throw lastErr;
}

type SummaryDoc = {
  pov_summaries?: Record<string, {
    key_points?: Array<{
      taxonomy_node_id?: string | null;
      point?: string; stance?: string; verbatim?: Verbatim; excerpt_context?: string; // t/1225: a string or an array of spans, carried as written
    }>;
  }>;
};

function applySummaryToIndex(
  docId: string, summary: SummaryDoc, metaCache: Record<string, NodeSourceMeta>, index: NodeSourceIndex, missingMetaIds: Set<string>,
): void {
  const cached = metaCache[docId];
  if (!cached) missingMetaIds.add(docId); // t/4334#25: aggregated, not per-occurrence — logged once per build
  const meta = cached ?? { title: docId, url: null, sourceType: 'unknown', datePublished: '', authors: [], topicTags: [], oneLiner: null };
  for (const [pov, povData] of Object.entries(summary.pov_summaries || {})) {
    for (const kp of povData.key_points || []) {
      const nodeId = kp.taxonomy_node_id;
      if (!nodeId) continue;
      if (!index[nodeId]) index[nodeId] = [];
      index[nodeId].push({
        docId, canonicalDocId: docId, title: meta.title, pov,
        stance: kp.stance || 'neutral',
        point: kp.point || '',
        verbatim: kp.verbatim || '', // a string[] is carried unchanged (t/1225)
        excerptContext: kp.excerpt_context || '',
        url: meta.url, sourceType: meta.sourceType, datePublished: meta.datePublished,
      });
    }
  }
}

/** Shared by both the batch-fetched path and the per-file retry path below —
 *  parses + applies one summary doc's already-read content, recording the
 *  same aggregated-by-caller failure shape (t/4517) for a parse error as for
 *  a read error, since both end up excluding the doc from this build. */
function applyParsedSummaryOrRecordFailure(
  docId: string, raw: string, metaCache: Record<string, NodeSourceMeta>, index: NodeSourceIndex,
  missingMetaIds: Set<string>, readFailures: Map<string, string>,
): void {
  try {
    applySummaryToIndex(docId, JSON.parse(raw), metaCache, index, missingMetaIds);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: `applyParsedSummaryOrRecordFailure: summary JSON parse failed, excluding doc from this build: ${docId}`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    readFailures.set(docId, (err as Error)?.name ?? 'Error');
  }
}

async function indexSummaryFile(
  summariesDir: string, file: string, metaCache: Record<string, NodeSourceMeta>, index: NodeSourceIndex,
  missingMetaIds: Set<string>, readFailures: Map<string, string>,
): Promise<void> {
  const docId = file.replace(/\.json$/, '');
  try {
    const raw = await readSummaryFileWithRetry(summariesDir, file);
    applyParsedSummaryOrRecordFailure(docId, raw, metaCache, index, missingMetaIds, readFailures);
  } catch (err) {
    // t/4517: was silent — no WARN, no record, nothing. Under concurrent
    // cold-boot reads against a shared rate-limited backend, a subset of
    // these failing would silently and non-deterministically shrink the
    // index (TL root-cause, t/4499#7/t/4517). Aggregated, not per-occurrence,
    // by warnSummaryReadFailures below (matches readAndParseMetadata's
    // per-occurrence record() above, but this one is already covered by that
    // aggregate WARN+record, so a second per-occurrence record() here would
    // just double the signal for the same failure).
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: `indexSummaryFile: summary read/parse failed after retry, excluding doc from this build: ${docId}`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    readFailures.set(docId, (err as Error)?.name ?? 'Error');
  }
}

// t/4517 (TL concurrency note, t/4517#1): ~900 unbounded parallel reads at
// cold boot, across multiple replicas booting near-simultaneously, share one
// GitHub App's rate-limit budget — the same load that produces the transient
// failures this ticket retries. Capping concurrency reduces how often that
// budget gets exhausted in the first place (also helps t/4499's summaryReadMs).
const SUMMARY_READ_CONCURRENCY = 16;

async function mapWithConcurrencyLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** t/4499 (TL design t/4499#18): a chunked GraphQL batch fetch replaces most
 *  of the ~900 per-file Contents-API reads that dominated `summaryReadMs`
 *  (the concurrency cap alone didn't move it — round-trip count, not
 *  concurrency, was the cost, per DevOps's t/4499#16 re-measurement). A path
 *  the batch didn't resolve (chunk failure, null or truncated blob) falls
 *  back to the existing per-file retry path unchanged — same result either
 *  way, just a different source for the raw content. */
async function indexSummaryFiles(
  summaryFiles: string[], summariesDir: string, metaCache: Record<string, NodeSourceMeta>, index: NodeSourceIndex,
): Promise<{ missingMetaIds: Set<string>; readFailures: Map<string, string>; batchFetchMs: number; archiveFallbackCount: number; graphqlCost: number }> {
  const missingMetaIds = new Set<string>();
  const readFailures = new Map<string, string>();
  const jsonFiles = summaryFiles.filter(f => f.endsWith('.json'));

  const batchStart = Date.now();
  const absolutePaths = jsonFiles.map(f => path.join(summariesDir, f));
  const { contents, fallbackCount: archiveFallbackCount, graphqlCost } = await readFilesBatchOrEmpty(absolutePaths, { ref: BASE_BRANCH_REF });
  const batchFetchMs = Date.now() - batchStart;

  await mapWithConcurrencyLimit(jsonFiles, SUMMARY_READ_CONCURRENCY, async (file) => {
    const docId = file.replace(/\.json$/, '');
    const raw = contents.get(path.join(summariesDir, file));
    if (raw !== undefined) {
      applyParsedSummaryOrRecordFailure(docId, raw, metaCache, index, missingMetaIds, readFailures);
      return;
    }
    await indexSummaryFile(summariesDir, file, metaCache, index, missingMetaIds, readFailures);
  });

  return { missingMetaIds, readFailures, batchFetchMs, archiveFallbackCount, graphqlCost };
}

/** t/4517: the aggregated counterpart to indexSummaryFile's per-doc catch —
 *  one WARN per build naming the count and the doc ids/error classes, never
 *  one per occurrence. Mirrors warnMissingMetaIds' shape. */
function warnSummaryReadFailures(readFailures: Map<string, string>): void {
  if (readFailures.size === 0) return;
  log.server.warn(
    { summaryReadFailures: readFailures.size, failedDocIds: [...readFailures.keys()].sort(), failures: Object.fromEntries(readFailures) },
    'Node source index: some summary files failed to read after retry — index for this build is INCOMPLETE, will rebuild on next access',
  );
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'node-source-index', level: 'warn',
    message: 'Node source index: summary read failures after retry — build marked incomplete',
    data: { summaryReadFailures: readFailures.size, failedDocIds: [...readFailures.keys()] },
  });
}

/** t/4334#25 (Rosetta): a per-doc fallback (no `metaCache` entry — identity
 *  metadata never loaded for this doc, the empty-listing WARN's per-doc
 *  counterpart) WARNs once per build with the count, never once per
 *  occurrence — the same aggregation shape as the title-collision/
 *  url-conflict reports below. */
function warnMissingMetaIds(missingMetaIds: Set<string>): void {
  if (missingMetaIds.size === 0) return;
  log.server.warn(
    { missingCount: missingMetaIds.size, missingDocIds: [...missingMetaIds].sort() },
    'Node source index: some docs have no source metadata (title/url/authors fall back to the bare doc id)',
  );
}

/** t/4337 section 7 (the post-apply gap, t/4337#60, SO e/347#2): a
 *  `duplicate_of`-marked entry's node attribution is never dropped wholesale
 *  — its quote survives whenever it isn't near-equal (spec 7.3) to one
 *  already kept on this node, attributed to the resolved id using its own
 *  card metadata when known. The resolved id's own entries are always kept
 *  whole, including repeats, and never deduped against each other — a
 *  pre-existing, duplicate_of-unrelated pattern this doesn't change. A
 *  group with no mark at all (grouping-only duplicates, e.g. split parts)
 *  collapses to one member and so is likewise untouched. See
 *  `lib/sourceIndex/evidenceUnion.ts` for the shared algorithm (also used by
 *  Electron's `main/fileIO.ts`, for parity). */
// ── t/572 (t/586): the legacy-chunk manifest (spec 6.2) ──

/** Where the manifest lives: one shared file, also read by PowerShell and Python. It is versioned config that ships
 *  with the code, not data, so it is read from local disk, not through the storage backend. */
const LEGACY_CHUNK_MANIFEST_REL = path.join('docs', 'specs', 'source-identity-legacy-chunks.json');
let legacyChunkManifestPathOverride: string | null = null;

/** Test-only: read the manifest from another path (a mkdtemp fixture), or null for the shipped file. */
export function setLegacyChunkManifestPathForTests(p: string | null): void {
  legacyChunkManifestPathOverride = p;
}

/** Spec 6.2: the chunk id to base id map. A missing file folds nothing, with a WARN, as PowerShell's
 *  Get-EvidenceLegacyChunkManifest does; so does a file of the wrong shape (logged at error level). Read once per build. */
function readLegacyChunkManifest(): LegacyChunkManifest {
  const p = legacyChunkManifestPathOverride ?? path.join(getProjectRoot(), LEGACY_CHUNK_MANIFEST_REL);
  let raw: string;
  try {
    raw = fsSync.readFileSync(p, 'utf-8');
  } catch (err) {
    log.server.warn({ path: p, code: (err as NodeJS.ErrnoException)?.code },
      'Node source index: legacy-chunk manifest not found; no summary is folded into a base as a chunk (spec 6.2, t/586)');
    return {};
  }
  try {
    return loadLegacyChunkManifest(JSON.parse(raw));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'error',
      message: `legacy-chunk manifest unreadable; no chunk is folded this build: ${p}`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    log.server.error({ path: p, err: String(err) }, 'Node source index: legacy-chunk manifest unreadable; no chunk is folded (t/586)');
    return {};
  }
}

/** Spec 6.2 (t/586): extend the duplicate_of resolution with the manifest's chunks. A listed chunk in this build resolves
 *  to its base's resolved id, so a chunk of a marked copy lands on the copy's canonical. A listed chunk whose base is not
 *  in the build is reported at error level (log and flight recorder) and left as its own source: the live reader degrades
 *  loudly, while the build-time PowerShell refusal keeps a bad manifest from landing (TL p/50#178, t/572). Returns the
 *  ids reported. */
function applyChunkResolution(
  resolved: Record<string, string>, allDocIds: ReadonlySet<string>, manifest: LegacyChunkManifest,
): string[] {
  const missingBase: string[] = [];
  for (const [chunk, base] of Object.entries(manifest)) {
    if (!allDocIds.has(chunk)) continue;
    if (!allDocIds.has(base)) { missingBase.push(chunk); continue; }
    resolved[chunk] = resolved[base] ?? base;
  }
  if (missingBase.length > 0) {
    missingBase.sort();
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'error',
      message: `legacy chunk(s) listed against a base that is not in the corpus, left unfolded: ${missingBase.join(', ')}`,
      data: { code: 'missing_base', ids: missingBase },
    });
    log.server.error({ code: 'missing_base', ids: missingBase },
      'Node source index: legacy chunk listed against a missing base; left as its own source (spec 6.2, t/586)');
  }
  return missingBase;
}

type GroupMemberRef = { id: string; kind: GroupMemberKind; viaCopy?: string };

/** The member kind of a non-canonical doc in a group: a chunk of the canonical, a chunk of a marked copy, or a copy. */
function memberKind(docId: string, resolvedId: string, manifest: LegacyChunkManifest): { kind: GroupMemberKind; viaCopy?: string } {
  const base = Object.prototype.hasOwnProperty.call(manifest, docId) ? manifest[docId] : null;
  if (base === null) return { kind: 'copy' };
  return base === resolvedId ? { kind: 'chunk_D' } : { kind: 'chunk_copy', viaCopy: base };
}

function trailingN(id: string): number {
  const m = /(\d+)$/.exec(id);
  return m ? Number(m[1]) : 0;
}

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Spec 7.1 order, as lib `groupMembers` builds it: marked copies by ordinal id, then the canonical's chunks, then each
 *  copy's chunks (copies by ordinal id), chunks by their trailing N. */
function compareMembers(a: GroupMemberRef, b: GroupMemberRef): number {
  const rank = (m: GroupMemberRef) => (m.kind === 'copy' ? 0 : m.kind === 'chunk_D' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (a.kind === 'copy') return ordinal(a.id, b.id);
  if (a.kind === 'chunk_copy' && a.viaCopy !== b.viaCopy) return ordinal(a.viaCopy ?? '', b.viaCopy ?? '');
  return trailingN(a.id) - trailingN(b.id) || ordinal(a.id, b.id);
}

/** A `SourceReference` plus the `node`/`quote` the shared evidence-union
 *  helper needs (`lib/sourceIndex/evidenceUnion.ts`, spec section 7).
 *  `node` is constant within one call (one nodeId at a time, below);
 *  `quote` is the same text spec 7.1's table picks for a key_point
 *  (`verbatim`, else `point`) — this index only ever carries key_points.
 *  A `Verbatim` (string or span array, t/1225) is carried as written; the shared union compares it
 *  through `comparisonText`, so an array is never joined here. */
type SourceEvidenceLink = SourceReference & { node: string; quote: Verbatim };

/** One resolved-id group within one node (spec 7.1's group — duplicate_of
 *  marks only, never the section-4 hash/suffix grouping that already set
 *  `canonicalDocId`). An "own" ref (resolvedId === docId) is never touched
 *  — pushed exactly as it already is, repeats included, so an unmarked
 *  group (including grouping-only duplicates like split parts, whose
 *  shared `canonicalDocId` lives outside this pass) keeps its pre-existing
 *  fields untouched. Own refs still feed `mergeGroupEvidence` as the
 *  canonical member, so a marked ref's quote de-dups against them; only the
 *  merge's `via`-tagged output (a marked ref's surviving quote) is new — an
 *  untagged entry just mirrors an own ref already pushed. */
function resolveGroupRefs(
  nodeId: string, resolvedId: string, groupRefs: SourceReference[], metaCache: Record<string, NodeSourceMeta>,
  manifest: LegacyChunkManifest = {},
): SourceReference[] {
  const ownRefs = groupRefs.filter(r => r.docId === resolvedId);
  const markedRefs = groupRefs.filter(r => r.docId !== resolvedId);
  if (markedRefs.length === 0) return ownRefs;

  const byDocId = new Map<string, SourceReference[]>();
  for (const r of markedRefs) {
    const bucket = byDocId.get(r.docId);
    if (bucket) bucket.push(r); else byDocId.set(r.docId, [r]);
  }
  // `verbatim`, else `point` when it holds no non-blank span (an empty or blank array falls back like an empty string).
  const toLink = (r: SourceReference) => ({ ...r, node: nodeId, quote: verbatimSpans(r.verbatim).length > 0 ? r.verbatim : r.point });
  // t/586: a member is a marked copy, a chunk of the canonical (chunk_D) or a chunk of a marked copy (chunk_copy).
  const others = [...byDocId.entries()]
    .map(([docId, docRefs]) => ({ id: docId, links: docRefs.map(toLink), ...memberKind(docId, resolvedId, manifest) }))
    .sort(compareMembers);
  const members: EvidenceUnionMember<SourceEvidenceLink>[] = [
    ...(ownRefs.length > 0 ? [{ id: resolvedId, links: ownRefs.map(toLink) }] : []),
    ...others,
  ];

  const target = metaCache[resolvedId];
  const kept = [...ownRefs];
  for (const { quote: _quote, doc: _doc, via, chunk_of, chunk_generated_at: _cga, chunk_model: _cm, ...r }
    of mergeGroupEvidence(resolvedId, members)[nodeId] ?? []) {
    // An own ref's entry carries neither tag: already pushed above, unchanged. via and chunk_of are stripped
    // (t/586, agreed with ElectronMain's fileIO.ts), so SourceReference keeps its shape.
    if (!via && !chunk_of) continue;
    kept.push({
      ...r, docId: resolvedId, canonicalDocId: resolvedId,
      title: target?.title ?? r.title, url: target?.url ?? r.url,
    });
  }
  return kept;
}

function dedupeByResolvedId(
  index: NodeSourceIndex, resolved: Record<string, string>, metaCache: Record<string, NodeSourceMeta>,
  manifest: LegacyChunkManifest = {},
): void {
  for (const [nodeId, refs] of Object.entries(index)) {
    const byResolvedId = new Map<string, SourceReference[]>();
    for (const r of refs) {
      const resolvedId = resolved[r.docId] ?? r.docId;
      const bucket = byResolvedId.get(resolvedId);
      if (bucket) bucket.push(r); else byResolvedId.set(resolvedId, [r]);
    }

    const kept: SourceReference[] = [];
    for (const [resolvedId, groupRefs] of byResolvedId) {
      kept.push(...resolveGroupRefs(nodeId, resolvedId, groupRefs, metaCache, manifest));
    }
    index[nodeId] = kept;
  }
}

/** Fills in `canonicalDocId` (today it's set to each ref's own `docId` by
 *  `indexSummaryFile`) using the shared source-identity algorithm
 *  (`docs/specs/source-identity.md`, t/4344), mutating `index` in place.
 *  Every `docId` seen anywhere in the index participates, so a split part
 *  reachable only via one node still resolves against the full known-id
 *  set. Also applies t/4337 section 7: a valid `duplicate_of` mark unions
 *  that node's evidence across the group (`dedupeByResolvedId`), attributed
 *  to the resolved id. Returns the title-collision, url-conflict
 *  (spec 4.5) and duplicate-of-error (spec 6.1) reports for the caller to
 *  log — all three are signals for a human, never applied as a merge. */
function applyCanonicalDocIds(
  index: NodeSourceIndex, identityMeta: Record<string, SourceIdentityMeta>, snapshotHashes: Record<string, string | null>,
  metaCache: Record<string, NodeSourceMeta>, manifest: LegacyChunkManifest = {},
): { titleCollisions: string[][]; urlConflicts: SourceUrlConflict[]; duplicateOfErrorCount: number; chunkMissingBaseCount: number } {
  // t/4357: every doc under sourcesDir participates, not just the ones cited
  // by a summary today — a `duplicate_of` target otherwise cited by nothing
  // would wrongly validate as `missing_target` (it genuinely IS in the
  // corpus; it just has no key-point referencing this particular build).
  const allDocIds = new Set<string>(Object.keys(identityMeta));
  for (const refs of Object.values(index)) for (const r of refs) allDocIds.add(r.docId);
  const docs: SourceIdentityDoc[] = [...allDocIds].map(id => ({
    id,
    metadata: identityMeta[id] ?? { title: id },
    snapshotSha256: snapshotHashes[id] ?? null,
  }));
  const { canonical, titleCollisions, urlConflicts, resolved, duplicateOfErrors } = groupSourceIdentities(docs);
  for (const refs of Object.values(index)) {
    for (const r of refs) r.canonicalDocId = canonical[r.docId] ?? r.docId;
  }
  // t/586: a listed chunk resolves to its base's resolved id, and its refs take that canonical.
  const chunkMissingBase = applyChunkResolution(resolved, allDocIds, manifest);
  for (const refs of Object.values(index)) {
    for (const r of refs) {
      if (Object.prototype.hasOwnProperty.call(manifest, r.docId) && resolved[r.docId]) r.canonicalDocId = resolved[r.docId];
    }
  }
  dedupeByResolvedId(index, resolved, metaCache, manifest);
  if (duplicateOfErrors.length > 0) {
    // spec 6.1: WARN, never throw — an invalid mark is visible and treated as absent.
    log.server.warn({ duplicateOfErrors }, 'Node source index: invalid duplicate_of marks found (treated as absent)');
  }
  return { titleCollisions, urlConflicts, duplicateOfErrorCount: duplicateOfErrors.length, chunkMissingBaseCount: chunkMissingBase.length };
}

/**
 * Scan all summary JSON files and build a reverse index:
 * nodeId → list of source references that mapped to it.
 */
export async function buildNodeSourceIndex(): Promise<NodeSourceIndex> {
  const backend = getBackend();
  const summariesDir = resolveDataPath(loadDataConfig().summaries_dir);
  const sourcesDir = getSourcesDir();
  const index: NodeSourceIndex = {};

  const summaryFiles = await backend.listDirectory(summariesDir, { ref: BASE_BRANCH_REF });
  if (summaryFiles.length === 0) {
    warnIfEmptyConfiguredDir('summariesDir', summariesDir, summaryFiles);
    return index;
  }

  const { metaCache, identityMeta, snapshotHashes } = await loadNodeMetaCache(sourcesDir);
  const { missingMetaIds, readFailures } = await indexSummaryFiles(summaryFiles, summariesDir, metaCache, index);
  warnMissingMetaIds(missingMetaIds);
  warnSummaryReadFailures(readFailures);
  applyCanonicalDocIds(index, identityMeta, snapshotHashes, metaCache, readLegacyChunkManifest());
  return index;
}

// ── t/4334: build-once, invalidate-on-change cache + per-node lookup ──

type NodeSourceIndexCache = {
  index: NodeSourceIndex;
  cards: Record<string, SourceCardMeta>;
  /** Monotonic generation, bumped on every (re)build — mirrors
   *  `GitHubAPIBackend.getCacheGeneration()`'s existing convention. Callers
   *  (ServerAPI's route, Rosetta's client cache) key off this, not a TTL. */
  indexVersion: number;
  /** The summaries-dir listing at build time — the cheapest available
   *  data-change signal: an add/remove changes the file count or names. */
  invalidationSignature: string;
  /** t/4517: count of summary files that failed to read after retry during
   *  this build (0 = complete). Still served to the caller that produced it
   *  (prefer serving something over nothing, TL t/4517#1 option (a)) — but a
   *  non-zero count is never reused by a later call, so the next request
   *  retries the build instead of silently living with a shrunk index until
   *  the next unrelated data change. */
  summaryReadFailures: number;
  /** t/498: how much this build produced. `complete` only says that no summary read failed; a build
   *  that found nothing to read has no failures either, so the counts are what tell an empty index
   *  from a full one. */
  entryCount: number;
  canonicalDocCount: number;
  /** t/1278: how many summary documents had no source metadata. When it covers every document the sources
   *  listing was empty or unmounted: nothing failed to read, yet the index says nothing about any source. */
  missingMetaCount: number;
  /** t/2908: normalizeUrlForCanonicalId(card url) -> distinct canonical doc ids, built with the cards. */
  docIdsByUrl: Map<string, string[]>;
};

let nodeSourceIndexCache: NodeSourceIndexCache | null = null;
let nodeSourceIndexGeneration = 0;
let nodeSourceIndexBuildPromise: Promise<NodeSourceIndexCache> | null = null;
let nodeSourceIndexBuildStartMs: number | null = null;
let nodeSourceIndexFirstRequestLogged = false;

async function currentInvalidationSignature(): Promise<string> {
  const summariesDir = resolveDataPath(loadDataConfig().summaries_dir);
  const files = await getBackend().listDirectory(summariesDir, { ref: BASE_BRANCH_REF });
  // t/1278: the sources-index.json version too, or a changed file is not seen until a restart or a summary add/remove.
  return `${files.slice().sort().join('|')}#sources-index:${await sourcesIndexVersion()}`;
}

function buildCardMetaByCanonicalId(index: NodeSourceIndex, metaCache: Record<string, NodeSourceMeta>): Record<string, SourceCardMeta> {
  const cards: Record<string, SourceCardMeta> = {};
  for (const refs of Object.values(index)) {
    for (const r of refs) {
      if (cards[r.canonicalDocId]) continue; // one card per canonical document, not per reference
      cards[r.canonicalDocId] = cardMetaFor(r, metaCache);
    }
  }
  return cards;
}

function buildDocIdsByUrl(cards: Record<string, SourceCardMeta>): Map<string, string[]> {
  const byUrl = new Map<string, string[]>();
  for (const [docId, card] of Object.entries(cards)) {
    const key = normalizeUrlForCanonicalId(card.url);
    if (key === null) continue;
    const ids = byUrl.get(key);
    if (ids) ids.push(docId); else byUrl.set(key, [docId]);
  }
  return byUrl;
}

function cardMetaFor(r: SourceReference, metaCache: Record<string, NodeSourceMeta>): SourceCardMeta {
  const m = metaCache[r.docId] ?? metaCache[r.canonicalDocId];
  return {
    title: m?.title ?? r.title,
    url: m?.url ?? r.url,
    authors: m?.authors ?? [],
    datePublished: m?.datePublished ?? r.datePublished,
    topicTags: m?.topicTags ?? [],
    oneLiner: m?.oneLiner ?? null,
  };
}

async function rebuildNodeSourceIndexCache(): Promise<NodeSourceIndexCache> {
  // t/4499: phase timing, split out of the single `coldBuildMs` total — a
  // real prod cold build (t/4333#11: ~5.5-5.7s of server time) needs to say
  // WHICH phase is expensive before anything can be fixed. Each `*Ms` field
  // below times exactly the step it's named for; `coldBuildMs` stays the
  // existing end-to-end total so nothing that already reads it breaks.
  const start = Date.now();
  const summariesDir = resolveDataPath(loadDataConfig().summaries_dir);
  const sourcesDir = getSourcesDir();
  const index: NodeSourceIndex = {};

  let t = Date.now();
  const summaryFiles = await getBackend().listDirectory(summariesDir, { ref: BASE_BRANCH_REF });
  warnIfEmptyConfiguredDir('summariesDir', summariesDir, summaryFiles);
  const summaryListMs = Date.now() - t;

  t = Date.now();
  const { metaCache, identityMeta, snapshotHashes, usedSourcesIndex } = await loadNodeMetaCache(sourcesDir);
  const loadNodeMetaMs = Date.now() - t;

  t = Date.now();
  const { missingMetaIds, readFailures, batchFetchMs, archiveFallbackCount, graphqlCost } =
    await indexSummaryFiles(summaryFiles, summariesDir, metaCache, index);
  warnMissingMetaIds(missingMetaIds);
  warnSummaryReadFailures(readFailures);
  if (archiveFallbackCount > 0) {
    // t/4499 (TL design t/4499#18): the GraphQL batch read's own fallback
    // count — distinct from readFailures (a doc that failed even the
    // per-file retry). A fallback here just means this doc took the slower
    // per-file path this build, not that it's missing from the index.
    log.server.warn({ archiveFallbackCount, graphqlCost }, 'Node source index: some summary reads fell back from the GraphQL batch to per-file');
  }
  const summaryReadMs = Date.now() - t;

  t = Date.now();
  const { titleCollisions, urlConflicts, duplicateOfErrorCount, chunkMissingBaseCount } =
    applyCanonicalDocIds(index, identityMeta, snapshotHashes, metaCache, readLegacyChunkManifest());
  const applyCanonicalMs = Date.now() - t;

  t = Date.now();
  const cards = buildCardMetaByCanonicalId(index, metaCache);
  const cardBuildMs = Date.now() - t;
  nodeSourceIndexGeneration += 1;

  const entryCount = Object.values(index).reduce((n, refs) => n + refs.length, 0);
  const payloadBytes = Buffer.byteLength(JSON.stringify(index), 'utf-8');
  const coldBuildMs = Date.now() - start;
  const coverage = sourceCardFieldCoverage(metaCache);
  const phaseMs = {
    summaryListMs, loadNodeMetaMs, usedSourcesIndex, summaryReadMs, batchFetchMs, archiveFallbackCount, graphqlCost,
    applyCanonicalMs, cardBuildMs,
  };
  log.server.info(
    {
      coldBuildMs, entryCount, payloadBytes, nodeCount: Object.keys(index).length, canonicalDocCount: Object.keys(cards).length,
      titleCollisionCount: titleCollisions.length, urlConflictCount: urlConflicts.length,
      missingMetaCount: missingMetaIds.size, summaryReadFailures: readFailures.size, complete: readFailures.size === 0,
      duplicateOfErrorCount, chunkMissingBaseCount, ...coverage, ...phaseMs,
    },
    'Node source index rebuilt',
  );
  const canonicalDocCount = Object.keys(cards).length;
  if (entryCount === 0 && canonicalDocCount === 0) {
    // t/498: an index with nothing in it still reports complete (no read failed). That is a silent
    // degradation: every node shows no sources. Say so, where the build's own numbers are.
    log.server.warn(
      { entryCount, canonicalDocCount, summaryReadFailures: readFailures.size, usedSourcesIndex, complete: readFailures.size === 0 },
      'Node source index is EMPTY (0 entries, 0 documents) although the build reports complete: no summaries or sources were found (t/498)',
    );
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: 'Node source index is empty although the build reports complete',
      data: { entryCount, canonicalDocCount, summaryReadFailures: readFailures.size, usedSourcesIndex },
    });
  }
  if (titleCollisions.length > 0) {
    // t/4344 spec 4.5: a report for a human cleanup pass (t/4337), never applied as a merge.
    log.server.warn({ titleCollisions }, 'Node source index: title collisions found (no merge applied, human review needed)');
  }
  if (urlConflicts.length > 0) {
    // t/4344 spec 4.3/4.5: a pair vetoed from joining on a shared URL key, reported for the same human cleanup pass.
    log.server.warn({ urlConflicts }, 'Node source index: URL conflicts found (no merge applied, human review needed)');
  }
  getGlobalRecorder()?.record({
    type: 'system.info', component: 'node-source-index', level: 'info',
    message: 'Node source index rebuilt',
    data: {
      coldBuildMs, entryCount, payloadBytes, indexVersion: nodeSourceIndexGeneration,
      summaryReadFailures: readFailures.size, complete: readFailures.size === 0, ...coverage, ...phaseMs,
    },
  });

  return {
    index, cards, indexVersion: nodeSourceIndexGeneration,
    invalidationSignature: await currentInvalidationSignature(), summaryReadFailures: readFailures.size,
    entryCount, canonicalDocCount, missingMetaCount: missingMetaIds.size,
    docIdsByUrl: buildDocIdsByUrl(cards),
  };
}

/** Builds on first call — originally never at boot (t/4333 point 2's design),
 *  but t/4499's `prewarmNodeSourceIndex()` now makes that first call happen
 *  at server startup instead of waiting for the first real request, so a
 *  cold build's ~5.5s (t/4333#11) lands before traffic arrives rather than
 *  blocking it. This function itself is unchanged either way: it reuses an
 *  in-flight build rather than starting a second one for concurrent callers
 *  — exactly what makes the prewarm safe, since a request arriving mid-warm
 *  gets that same build, never a redundant one. Invalidated by comparing the
 *  summaries-dir listing, not a TTL. */
async function getNodeSourceIndexCache(): Promise<NodeSourceIndexCache> {
  // t/4517: an incomplete cache (some summary reads failed after retry) is
  // still returned to the caller whose build produced it, but is never
  // reused by a later call — the signature check alone would otherwise treat
  // a permanently-shrunk index as "unchanged" forever, until the next
  // unrelated data edit happened to trigger a rebuild.
  if (nodeSourceIndexCache && nodeSourceIndexCache.summaryReadFailures === 0) {
    const sig = await currentInvalidationSignature();
    if (sig === nodeSourceIndexCache.invalidationSignature) return nodeSourceIndexCache;
  }
  if (!nodeSourceIndexBuildPromise) {
    nodeSourceIndexBuildStartMs = Date.now();
    nodeSourceIndexBuildPromise = rebuildNodeSourceIndexCache().finally(() => { nodeSourceIndexBuildPromise = null; });
  }
  nodeSourceIndexCache = await nodeSourceIndexBuildPromise;
  return nodeSourceIndexCache;
}

/**
 * t/4499 AC2/AC3 — kicks off the index build at server startup instead of
 * waiting for the first real request to pay for it. Fire-and-forget: never
 * throws, never blocks the caller (server.ts's startup sequence), and never
 * races itself into a second build — `getNodeSourceIndexCache()`'s existing
 * in-flight-promise dedup (above) is the only concurrency mechanism, unchanged.
 * A real request arriving before the prewarm finishes awaits that exact same
 * promise through the normal `getNodeSources()` path; it never starts (or
 * waits on) a second one.
 */
export function prewarmNodeSourceIndex(): void {
  getNodeSourceIndexCache().catch((err: unknown) => {
    // TL p/538#207 point 1: the recorder alone is in-memory — a prewarm
    // failure needs a real log line too, or it's invisible in Log Analytics
    // and the 5.5s first-request cost (AC4) comes back with no WARN anywhere.
    log.api.warn({ component: 'node-source-index', err }, 'prewarmNodeSourceIndex: boot prewarm failed — first real request will rebuild');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: 'prewarmNodeSourceIndex: boot prewarm failed; the first real request will build it instead',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  });
}

/**
 * t/4334 — per-node lookup for the Sources tab (t/4333), replacing the
 * whole-corpus `/api/node-source-index` response for a single-node render.
 * `verbatim`/`excerptContext` stay in the full reference list (not split into
 * an on-demand-only shape yet — ServerAPI's transport, t/4335, decides the
 * wire format); this just scopes the build to one node's references plus one
 * source card per canonical document referenced.
 */
export async function getNodeSources(nodeId: string): Promise<{ sources: SourceReference[]; cards: Record<string, SourceCardMeta>; indexVersion: number }> {
  const isBuildInProgress = !!nodeSourceIndexBuildPromise;
  const buildStartMs = nodeSourceIndexBuildStartMs;
  const requestStartMs = Date.now();

  const cache = await getNodeSourceIndexCache();

  // t/4657: log the first request's wait time on the in-flight cold build.
  if (!nodeSourceIndexFirstRequestLogged) {
    nodeSourceIndexFirstRequestLogged = true;
    const waitedOnBuildMs = isBuildInProgress ? Date.now() - requestStartMs : 0;
    const msSinceBuildStart = buildStartMs ? requestStartMs - buildStartMs : 0;
    const buildComplete = cache.summaryReadFailures === 0;

    log.server.info(
      { waitedOnBuildMs, msSinceBuildStart, buildComplete },
      'Node source index first request',
    );
    if (waitedOnBuildMs > 3000) {
      log.server.warn(
        { waitedOnBuildMs, msSinceBuildStart, buildComplete },
        'Node source index first request: waited over 3s on cold build',
      );
    }
    getGlobalRecorder()?.record({
      type: 'system.info', component: 'node-source-index', level: 'info',
      message: 'Node source index first request',
      data: { waitedOnBuildMs, msSinceBuildStart, buildComplete },
    });
  }

  const sources = cache.index[nodeId] ?? [];
  const cards: Record<string, SourceCardMeta> = {};
  for (const ref of sources) {
    if (cards[ref.canonicalDocId]) continue;
    const card = cache.cards[ref.canonicalDocId];
    if (card) cards[ref.canonicalDocId] = card;
  }
  return { sources, cards, indexVersion: cache.indexVersion };
}

/**
 * t/2908 (for t/2840): the canonical document ids whose card url equals `url` once both sides pass
 * `normalizeUrlForCanonicalId`. Empty when none match or `url` is not an absolute http(s) URL; several
 * when two documents carry one URL (the caller must not guess). Distinct ids, in index order.
 */
export async function findDocIdsByUrl(url: string): Promise<string[]> {
  const key = normalizeUrlForCanonicalId(url);
  if (key === null) return [];
  const cache = await getNodeSourceIndexCache();
  return [...(cache.docIdsByUrl.get(key) ?? [])];
}

function allDocsMissingMeta(c: NodeSourceIndexCache): boolean {
  return c.canonicalDocCount > 0 && c.missingMetaCount >= c.canonicalDocCount;
}

/** t/4517 AC3: exposes build completeness for ServerAPI's `/health` wiring
 *  (the visibility TL's design requires, t/4517#1 point 3) without this module
 *  reaching into ServerAPI's route files. `null` means no build has happened
 *  yet (nothing to report). */
export function getNodeSourceIndexStatus(): {
  built: boolean; complete: boolean; indexVersion: number; summaryReadFailures: number;
  /** t/498: `complete` means no summary read failed, not that anything was found. `empty` is true
   *  when the build produced no entries and no documents, so a caller can show "complete but empty". */
  empty: boolean; entryCount: number; canonicalDocCount: number;
  /** t/1278: documents with no source metadata; when it equals canonicalDocCount `complete` is false. */
  missingMetaCount: number;
} | null {
  if (!nodeSourceIndexCache) return null;
  return {
    built: true,
    // t/1278: not complete when every document lacks its source metadata (an empty or unmounted sources dir).
    complete: nodeSourceIndexCache.summaryReadFailures === 0 && !allDocsMissingMeta(nodeSourceIndexCache),
    indexVersion: nodeSourceIndexCache.indexVersion,
    summaryReadFailures: nodeSourceIndexCache.summaryReadFailures,
    empty: nodeSourceIndexCache.entryCount === 0 && nodeSourceIndexCache.canonicalDocCount === 0,
    entryCount: nodeSourceIndexCache.entryCount,
    canonicalDocCount: nodeSourceIndexCache.canonicalDocCount,
    missingMetaCount: nodeSourceIndexCache.missingMetaCount,
  };
}

/** Test-only: forces the next `getNodeSourceIndexCache()` call to rebuild,
 *  regardless of the invalidation signature. */
export function resetNodeSourceIndexCacheForTests(): void {
  clearSourcesIndexVersionMemoForTests();
  nodeSourceIndexCache = null;
  nodeSourceIndexGeneration = 0;
  nodeSourceIndexBuildStartMs = null;
  nodeSourceIndexFirstRequestLogged = false;
}
