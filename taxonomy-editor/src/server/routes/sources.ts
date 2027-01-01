// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1687 (Phase 2 server.ts split, ADR-007): the summaries / sources / source-
// documents / dictionary / source-evidence / evidence-qbaf / proposals /
// ps-prompts / fetch-url / upload-document route run, moved verbatim out of
// server.ts behind the registration seam. This run sits between
// registerHarvestRoutes and registerSyncRoutes, so registration order — and the
// routeTable snapshot — is preserved by placing registerSourcesRoutes() at its
// former position.
//
// The run's two module-local caches (_evidenceIndex/loadEvidenceIndex and
// _docTitles/loadDocTitles) are read only by handlers in this run, so they move
// in as module-local state — no ServerCtx surface, no setter/invalidator.
//
// Two necessary, behaviour-preserving path adjustments (routes/ is one directory
// deeper than server.ts):
//   1. lib dynamic/type imports go from '../../../lib/...' to '../../../../lib/...'.
//   2. loadDocTitles walks up from __dirname to find .aitriad.json; server.ts
//      resolved '..','..','..' from src/server (→ repo root), so from src/server/
//      routes we resolve one extra '..' ('..','..','..','..') to land on the same
//      repo root before the upward .aitriad.json search.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, statusForError, codeForError, requireBaseVersion, limiterKeyIp } from '../httpKit.js';
import { checkAnonSourceRead, warnAnonSourceLimited, SIGNED_IN_SOURCE_PER_USER_PER_MINUTE } from './anonSourceLimits.js';
import { sourceDocumentFilePath } from '../storage/topicClientPath.js'; // t/2899
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_MODEL, withTimeout } from '../../../../lib/ai-client/index.js';
import { log } from '../logger.js';
import { docIdForUrlId, loggableId } from '../sourceUrlId.js'; // t/2840
import { loadSourcesIndex } from '../storage/sourcesIndexReader.js';
import { docMetaMapFromSourcesIndex, usableTitle } from '../../../../lib/debate/docTitlesFromSourcesIndex.js';
import * as ai from '../ai/aiBackends.js';
import { resolveGenerationContext, enforceBackendAllowed } from './generationContext.js';
import { getDataRoot } from '../config.js';
import { readDataFile } from '../storage/readDataFile.js';
import { greatestHitsPath } from '../../../../lib/debate/corpusCoverage.js';
import * as fileIO from '../storage/fileIO.js';
import { topicReaders } from './topicReaders.js';
import { withoutRemovedSentences } from './summaryResponse.js';
import { readPackFileFor, resolveSourceDocumentFor, readSourceDocumentPdfFor } from '../storage/topicPackFileReaders.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import { createTopicEvidenceIndexCache } from './topicEvidenceIndexCache.js';
import { requireAdminOrOperator } from './adminGate.js';
import { validateProposalFile } from './proposalSchema.js';
import { assertProposalFilename } from './proposalFilename.js';
import { refuseAnonymousSignInRequired, anonSourceDocumentView } from './signInRequired.js';
import { isHostedAnonymousRequest, getCurrentUser } from '../security/userContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Source evidence (module-local caches, read only by the routes below) ──

type SourceEvidenceIndex = import('../../../../lib/debate/evidenceFromSummaries.js').SourceEvidenceIndex;
let _evidenceIndex: SourceEvidenceIndex | null = null;
async function loadEvidenceIndex(): Promise<SourceEvidenceIndex | null> {
  if (_evidenceIndex) return _evidenceIndex;
  try {
    const taxDir = fileIO.getTaxonomyDir();
    const relPath = path.relative(getDataRoot(), path.join(taxDir, 'source_evidence_index.json'));
    const buf = await readDataFile(relPath);
    _evidenceIndex = JSON.parse(buf.toString('utf-8')) as SourceEvidenceIndex;
    return _evidenceIndex;
  } catch (err) {
    // Fallback-Path Logging (t/3200/t/3169): the source-evidence index failed to load/parse →
    // evidence-backed source features degrade to null. Cached above, so this warns at most once per
    // process until a load succeeds; the error distinguishes absent from malformed.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'sources-routes', level: 'warn',
      message: `source_evidence_index load failed — evidence features degraded to null: ${String(err)}`,
      data: { fallback: 'evidence-index-null' },
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    log.server.warn({ component: 'sources-routes', err: String(err) }, 'source_evidence_index load failed — evidence features degraded to null');
    return null;
  }
}

type DocMetaMap = import('../../../../lib/debate/evidenceFromSummaries.js').DocMetaMap;
let _docTitles: DocMetaMap | null | undefined;

/** Walk up from this module to find .aitriad.json and resolve its sources_root, or null. */
function resolveSourcesRootFromConfig(): string | null {
  let searchDir = path.resolve(__dirname, '..', '..', '..', '..');
  let aitriadPath = '';
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(searchDir, '.aitriad.json');
    if (fs.existsSync(candidate)) { aitriadPath = candidate; break; }
    searchDir = path.dirname(searchDir);
  }
  if (!aitriadPath) return null;
  const aitriadConfig = JSON.parse(fs.readFileSync(aitriadPath, 'utf-8'));
  const sourcesRoot = aitriadConfig.sources_root
    ? path.resolve(path.dirname(aitriadPath), aitriadConfig.sources_root)
    : null;
  if (!sourcesRoot || !fs.existsSync(sourcesRoot)) return null;
  return sourcesRoot;
}

/** Read per-source metadata.json titles/urls under sourcesRoot into a DocMetaMap. */
function readDocMetaMap(sourcesRoot: string): DocMetaMap {
  const metaMap: DocMetaMap = {};
  for (const entry of fs.readdirSync(sourcesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(sourcesRoot, entry.name, 'metadata.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      // t/522: a title that is only an identifier (an arXiv id, or the doc's own id) is no title, the same rule as the
      // hosted index mapping (Comp-Linguist, t/492#18). Such a document is left out and is cited by its id.
      const title = usableTitle(meta.title, entry.name);
      if (title) {
        const docMeta: { title: string; resolved_url?: string; provenance_label?: string } = { title };
        if (meta.resolved_url) docMeta.resolved_url = meta.resolved_url;
        if (meta.provenance?.length > 0 && meta.provenance[0].id) docMeta.provenance_label = meta.provenance[0].id;
        if (!docMeta.resolved_url && meta.url) docMeta.resolved_url = meta.url;
        metaMap[entry.name] = docMeta;
      }
    } catch { /* telemetry — silent by design;  skip */ }
  }
  return metaMap;
}

/** Filesystem titles, read once and cached. A null (no sources directory, or no titles on disk) is cached too. */
function readFsDocTitles(): DocMetaMap | null {
  try {
    const sourcesRoot = resolveSourcesRootFromConfig();
    if (!sourcesRoot) return null;
    const metaMap = readDocMetaMap(sourcesRoot);
    return Object.keys(metaMap).length > 0 ? metaMap : null;
  } catch (err) {
    // t/492: an unreadable sources directory is a fallback taken, so it is logged, not silent.
    log.server.warn({ component: 'sources-routes', err: String(err) }, 'doc-titles: sources directory unreadable; falling back to sources-index.json (t/492)');
    return null;
  }
}

/** t/492: the sources index as a title map. Cached for a short TTL, a null included, so an unusable index is
 *  retried after the TTL and not on every request (anonymous callers reach this via source-evidence). */
const INDEX_TITLES_TTL_MS = 5 * 60_000;
let _indexTitles: { value: DocMetaMap | null; at: number } | null = null;

async function loadTitlesFromIndex(): Promise<DocMetaMap | null> {
  const now = Date.now();
  if (_indexTitles && now - _indexTitles.at < INDEX_TITLES_TTL_MS) return _indexTitles.value;
  const value = docMetaMapFromSourcesIndex(await loadSourcesIndex()) ?? null;
  log.server.warn(
    { component: 'sources-routes', titles: value ? Object.keys(value).length : 0 },
    'doc-titles: no titles from the sources directory; fell back to sources-index.json (t/492)',
  );
  _indexTitles = { value, at: now };
  return value;
}

/** Document titles for evidence citations: the sources directory when it has titles, else the sources index. */
async function loadDocTitles(): Promise<DocMetaMap | null> {
  if (_docTitles === undefined) _docTitles = readFsDocTitles();
  if (_docTitles) return _docTitles;
  return loadTitlesFromIndex();
}

/**
 * t/1998: read `calibration/greatest-hits.json` and return its node IDs as
 * `{ node_ids }` for the renderer's greatest-hits exclusion. Returns null when the
 * file is absent or unreadable (graceful no-op — the renderer treats null as "no
 * exclusion available"; see the loud-degrade design in t/1998#2). Mirrors
 * loadDocTitles (fs read, null on absence). Deliberately does NOT use
 * corpusCoverage.loadGreatestHitsFile(): that returns a Set (JSON.stringify(new
 * Set()) → {}) and throws on a missing file.
 *
 * t/2003: accepts BOTH file shapes so it survives the DebateTool v2 data regen on
 * either side of it — v1 = flat `node_ids: string[]`; v2 = `nodes: [{ node_id, pov,
 * bdi_category, ... }]`. Without this, v2 leaves `node_ids` undefined → `{ node_ids:
 * [] }` → exclusion silently no-ops. The response contract (`{ node_ids: string[] }`)
 * is unchanged — the renderer builds the Set + filters vs. live nodes.
 */
export async function loadGreatestHitsNodeIds(): Promise<{ node_ids: string[] } | null> {
  try {
    const absPath = greatestHitsPath(getDataRoot());
    const relPath = path.relative(getDataRoot(), absPath);
    const buf = await readDataFile(relPath);
    const parsed = JSON.parse(buf.toString('utf-8')) as {
      node_ids?: unknown;
      nodes?: Array<{ node_id?: unknown }>;
    };
    const raw: unknown[] = Array.isArray(parsed.node_ids)
      ? parsed.node_ids
      : Array.isArray(parsed.nodes)
        ? parsed.nodes.map(n => n?.node_id)
        : [];
    const node_ids = raw.filter((id): id is string => typeof id === 'string');
    return { node_ids };
  } catch (err) {
    // Fallback-Path Logging (t/3200/t/3169): the greatest-hits asset failed to load/parse →
    // GET /api/greatest-hits degrades to null (client shows no curated set). Warn so a missing or
    // corrupt asset is visible instead of a silent empty; the error distinguishes absent from malformed.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'sources-routes', level: 'warn',
      message: `greatest-hits asset load failed — degraded to null: ${String(err)}`,
      data: { fallback: 'greatest-hits-null' },
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    log.server.warn({ component: 'sources-routes', err: String(err) }, 'greatest-hits asset load failed — degraded to null');
    return null;
  }
}

/** t/2845: a degraded read of the sources repo throws {kind:'transient'} (ServerStorage, t/2846): answer a retryable 503, never an absent document. True when it answered. */
function refuseTransientSourceRead(res: Parameters<typeof error>[0], err: unknown): boolean {
  const e = err as { kind?: unknown; retryAfterSeconds?: unknown } | null;
  if (e?.kind !== 'transient') return false;
  log.api.warn({ component: 'source-documents', reason: 'transient_read' }, 'source document read degraded; 503');
  res.setHeader('Retry-After', String(typeof e.retryAfterSeconds === 'number' && e.retryAfterSeconds > 0 ? Math.ceil(e.retryAfterSeconds) : 10));
  error(res, 'Source documents are temporarily unavailable. Retry in a moment.', 503, err);
  return true;
}

/** t/2845 (Security) and t/2858: a read of the card, the resolution, the summary or the file costs sources-repo reads, so an ANONYMOUS caller is limited per client address and a SIGNED-IN caller per user; a local operator with no user is never limited. True when it answered 429. */
function refuseAnonymousSourceOverLimit(req: Parameters<typeof limiterKeyIp>[0], res: Parameters<typeof error>[0]): boolean {
  const user = getCurrentUser();
  const signedIn = !isHostedAnonymousRequest() && user !== null && user.isAnonymous !== true;
  if (!isHostedAnonymousRequest() && !signedIn) return false;
  const verdict = signedIn ? checkAnonSourceRead(`user:${user.storageUserId}`, Date.now(), SIGNED_IN_SOURCE_PER_USER_PER_MINUTE) : checkAnonSourceRead(limiterKeyIp(req));
  if (verdict.ok) return false;
  warnAnonSourceLimited();
  res.setHeader('Retry-After', String(verdict.retryAfterSec));
  error(res, 'Too many source requests; retry shortly.', 429);
  return true;
}

export function registerSourcesRoutes(r: Router, ctx: ServerCtx): void {
  const { isDefault, scopeOf } = topicReaders(ctx);
  const { get, post, put } = r;

  // ── Summaries & Sources ──

  get('/api/sources', async (_req, res) => {
    json(res, await fileIO.discoverSources());
  });

  // t/2400 (DebateWorkspace, t/2384 item 3): the card of ONE source document for a debate Sources row that has a document id and no taxonomy node.
  // Public metadata only (title, authors, date, url, type, one-liner: what /api/node-source-index/:nodeId already serves anonymously; PI t/574#13 keeps
  // source metadata anonymous), never a path or text. A duplicate_of copy answers with its canonical document's card (`id` is the canonical id). An unknown,
  // unreadable or path-shaped id is { available: false }, never an error: the panel shows a row without a card.
  get('/api/source-card/:docId', async (req, res) => {
    if (refuseAnonymousSourceOverLimit(req, res)) return;
    const docId = await docIdForUrlId(param(req, 'docId', '/api/source-card/:docId'), true); // t/2840: a URL id is mapped to its document id first
    if (docId === null) { json(res, { available: false }); return; }
    try {
      const card = await fileIO.loadSourceCard(docId);
      json(res, card === null ? { available: false } : { available: true, ...card });
    } catch (err) {
      if (refuseTransientSourceRead(res, err)) return;
      const unsafe = (err as { statusCode?: unknown } | null)?.statusCode === 400;
      if (!unsafe) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'source-card', level: 'warn', message: 'Source card could not be read; answered unavailable',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
      json(res, { available: false });
    }
  });

  get('/api/summaries/:docId', async (req, res) => {
    if (refuseAnonymousSourceOverLimit(req, res)) return; // t/2845 (Security p/93#674): loadSummary reads the sources repo through resolveDuplicateOf, same counter as the card
    const docId = await docIdForUrlId(param(req, 'docId', '/api/summaries/:docId'), true); // t/2840
    if (docId === null) { error(res, 'Summary not found', 404); return; }
    try {
      const data = await fileIO.loadSummary(docId);
      if (data === null) { error(res, `Summary not found: ${docId}`, 404); return; }
      json(res, withoutRemovedSentences(data)); // t/3967
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'warn', message: 'summary read failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      if (refuseTransientSourceRead(res, err)) return; // t/2845 (Second Opinion): a degraded duplicate_of read is a retryable 503, not a 500
      throw err;
    }
  });

  get('/api/snapshots/:sourceId', async (req, res) => {
    if (refuseAnonymousSignInRequired(res)) return; // t/677: sign-in only (PI, t/574#13)
    const sourceId = await docIdForUrlId(param(req, 'sourceId', '/api/snapshots/:sourceId'), true); // t/2840
    if (sourceId === null) { error(res, 'Snapshot not found', 404); return; }
    try {
      const data = await fileIO.loadSnapshot(sourceId);
      if (data === null) { error(res, `Snapshot not found: ${sourceId}`, 404); return; }
      json(res, { content: data });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'warn', message: 'snapshot read failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      if (refuseTransientSourceRead(res, err)) return; // t/2845 (Second Opinion)
      throw err;
    }
  });

  // ── Source documents (resolve doc_id → content/path; serve raw PDF) ──

  // t/2170 B2 group 3c: both source-document routes answer for the request topic, so the JSON's PDF path and the file it names are always the SAME topic's. The default topic reads through
  // fileIO as before; another topic reads its own folder through its own backend (ServerStorage's resolveSourceDocumentFor and readSourceDocumentPdfFor, base ref pinned).
  get('/api/source-documents/:docId', async (req, res) => {
    if (refuseAnonymousSourceOverLimit(req, res)) return;
    const rawId = param(req, 'docId', '/api/source-documents/:docId');
    let docId: string | null = rawId;
    try {
      const topic = await ctx.topic.forRequest();
      // t/2840 (Security p/93#704): a URL id is mapped through the DEFAULT topic's source index, so only the default topic maps it; another topic answers not-available (never a lookup in its store with the default's id)
      docId = await docIdForUrlId(rawId, isDefault(topic));
      if (docId === null) { const gone = { available: false, type: null }; json(res, isHostedAnonymousRequest() ? anonSourceDocumentView(gone) : gone); return; }
      const doc = isDefault(topic) ? await fileIO.resolveSourceDocument(docId) : await resolveSourceDocumentFor(await scopeOf(topic), docId, { fileUrl: (id) => sourceDocumentFilePath(ctx.topic.registry, topic.id, id) }); // the PDF path carries the topic prefix, so the client's iframe loads THIS topic's file (Quality p/17#459)
      // t/677 (Rosetta Stone p/74#30): anonymous callers learn only that it exists and its type, never its text or path.
      json(res, isHostedAnonymousRequest() ? anonSourceDocumentView(doc as { available?: unknown; type?: unknown }) : doc);
    } catch (err) {
      if (refuseTransientSourceRead(res, err)) return;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      log.api.warn({ err, docId: loggableId(docId) }, 'source-document resolution failed');
      // AC #3 graceful degradation — never surface a 500 for a missing/bad doc.
      const unavailable = { available: false, type: null };
      json(res, isHostedAnonymousRequest() ? anonSourceDocumentView(unavailable) : unavailable); // t/677: same contract
    }
  });

  get('/api/source-documents/:docId/file', async (req, res) => {
    if (refuseAnonymousSignInRequired(res)) return; // t/677: sign-in only (PI, t/574#13)
    if (refuseAnonymousSourceOverLimit(req, res)) return; // t/2858: the signed-in per-user ceiling
    const rawId = param(req, 'docId', '/api/source-documents/:docId/file');
    let docId: string | null = rawId;
    try {
      const topic = await ctx.topic.forRequest();
      docId = await docIdForUrlId(rawId, isDefault(topic)); // t/2840 (Security p/93#704): only the default topic maps a URL id
      if (docId === null) { error(res, 'Source document not found', 404); return; }
      const pdf = isDefault(topic) ? await fileIO.readSourceDocumentPdf(docId) : await readSourceDocumentPdfFor(await scopeOf(topic), docId);
      if (pdf === null) { error(res, 'Source document not found', 404); return; }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdf.length,
        'Content-Disposition': `inline; filename="${encodeURIComponent(docId)}.pdf"`,
        'Cache-Control': 'private, no-store', // t/2845 (Security): a source file is for the signed-in caller only, never cached by a shared cache
      });
      res.end(pdf);
    } catch (err) {
      if (refuseTransientSourceRead(res, err)) return;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      log.api.warn({ err, docId: loggableId(docId) }, 'source-document file serve failed');
      error(res, 'The source document could not be read', (err as { statusCode?: number }).statusCode ?? statusForError(err), err); // an unsafe id carries statusCode 400, as before
    }
  });

  // ── Dictionary ──

  const DICTIONARY_TIMEOUT_MS = 10_000;

  get('/api/dictionary', async (_req, res) => {
    const t0 = Date.now();
    try {
      json(res, await withTimeout(fileIO.loadDictionary(), DICTIONARY_TIMEOUT_MS, 'dictionary-github'));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'dictionary', level: 'warn',
        message: 'dictionary.github.timeout',
        data: { duration_ms: Date.now() - t0 },
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      json(res, { standardized: [], colloquial: [], lintViolations: [] });
    }
  });

  // ── Source evidence ──

  // t/2170 B2 group 3b: the request topic's index. The default topic keeps loadEvidenceIndex() (its own module-local cache); another topic reads its own file through its own backend, cached PER TOPIC.
  const topicEvidenceIndexes = createTopicEvidenceIndexCache();
  get('/api/source-evidence-index', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest();
      if (!isDefault(topic) && !ctx.topicAllowsAnonymousReading(topic.id)) res.setHeader('Cache-Control', 'private, no-store'); // a closed topic's answer is never shared (PA t/2170#63)
      // The entry is the same for every caller, so the read is pinned to the base ref, never a caller's session branch.
      json(res, isDefault(topic) ? await loadEvidenceIndex() : await topicEvidenceIndexes.get(topic.id, async () => (await readPackFileFor(await scopeOf(topic), 'sourceEvidenceIndex', { ref: BASE_BRANCH_REF }))?.data ?? null));
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to read source evidence index', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, 'The source evidence index could not be read', statusForError(err), err);
    }
  });

  get('/api/doc-titles', async (_req, res) => {
    json(res, await loadDocTitles());
  });

  // t/1998: greatest-hits exclusion list for the renderer's node scoring. Returns
  // `{ node_ids }` or null (absent file) — never the Set that loadGreatestHitsFile
  // yields (JSON.stringify(new Set()) → {}). Renderer builds the Set + filters vs.
  // live nodes, so no server-side knownNodeIds filtering here.
  get('/api/greatest-hits', async (_req, res) => {
    json(res, await loadGreatestHitsNodeIds());
  });

  post('/api/source-evidence', async (_req, res, body) => {
    const { nodeIds, pov } = body as { nodeIds: string[]; pov: string };
    const emptyResult = { facts: [], keyPoints: [], formattedBlock: '', nodesCovered: [], totalCandidates: 0 };
    const index = await loadEvidenceIndex();
    if (!index) { json(res, emptyResult); return; }
    try {
      const { retrieveSourceEvidence } = await import('../../../../lib/debate/evidenceFromSummaries.js');
      const docTitles = (await loadDocTitles()) ?? undefined;
      json(res, retrieveSourceEvidence(nodeIds, pov, index, 3, 2, docTitles));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      log.api.warn({ err }, 'source-evidence failed');
      json(res, emptyResult);
    }
  });

  // ── Evidence QBAF (runs full pipeline server-side) ──

  post('/api/evidence-qbaf', async (req, res, body) => {
    const { claimText, claimId, model } = body as { claimText: string; claimId: string; model?: string };
    if (!claimText || !claimId) { error(res, 'claimText and claimId are required', 400); return; }

    // t/2625: gate the user-supplied model through the shared entitlement path — a
    // free/restricted tier can't select a premium backend via body.model. Pins free tier.
    const { tier, effectiveModel, backend } = resolveGenerationContext(req, model);
    if (enforceBackendAllowed(res, tier, backend)) return;

    const sourcesDir = fileIO.getSourcesDir();
    if (!sourcesDir || !fs.existsSync(sourcesDir)) { json(res, null); return; }

    try {
      const { retrieveEvidence } = await import('../../../../lib/debate/evidenceRetriever.js');
      const { buildEvidenceQbaf } = await import('../../../../lib/debate/evidenceQbaf.js');
      type AIAdapter = import('../../../../lib/debate/aiAdapter.js').AIAdapter;

      const evidenceItems = retrieveEvidence(claimText, sourcesDir, { topK: 10 });
      if (evidenceItems.length === 0) { json(res, null); return; }

      const adapter: AIAdapter = {
        generateText: async (prompt: string, mdl: string) => {
          const result = await ai.generateText(prompt, mdl);
          return result.text;
        },
        // t/3614: required AIAdapter member (host-loaded registry, cached). This evidence-qbaf adapter
        // never runs the debate engine, but the interface requires it uniformly.
        registry: ai.getModelRegistry(),
      };

      const evalModel = effectiveModel || DEFAULT_MODEL;
      const result = await buildEvidenceQbaf(claimText, evidenceItems, adapter, evalModel, {
        claimBaseStrength: 0.5,
      });
      json(res, { ...result, claim_id: claimId });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      log.api.warn({ err }, `evidence-qbaf failed for ${claimId}`);
      json(res, null);
    }
  });

  // ── Proposals ──

  get('/api/proposals', async (_req, res) => { json(res, await fileIO.listProposals()); });

  // t/4192: single-proposal read with its version — the client loads this (or the
  // filename+content from the list above) before editing, then carries the version
  // back as If-Match on the PUT below.
  get('/api/proposals/:filename', async (req, res) => {
    const filename = param(req, 'filename', '/api/proposals/:filename');
    assertProposalFilename(filename); // t/2034: only proposal names, never another root-level file
    const loaded = await fileIO.readProposalWithVersion(filename);
    if (!loaded) { error(res, 'Proposal not found', 404); return; }
    if (loaded.version) res.setHeader('ETag', `"${loaded.version}"`);
    json(res, loaded.data);
  });

  put('/api/proposals/:filename', async (req, res, body) => {
    // t/641 (t/629): this commits to the root of the PUBLIC data repo, so it is admin or operator only, and the body
    // must be a taxonomy-proposal file: known fields only (others dropped), capped lengths, no email addresses.
    if (!requireAdminOrOperator(res)) return;
    const checked = validateProposalFile(body);
    if (!checked.ok) { error(res, `Invalid proposal file: ${checked.reason}`, 400); return; }
    const baseSha = requireBaseVersion(req, res);
    if (!baseSha) return;
    try {
      const filename = param(req, 'filename', '/api/proposals/:filename');
      assertProposalFilename(filename); // t/2034: only proposal names, never another root-level file (topic.json)
      const { version } = await fileIO.saveProposal(filename, checked.value, { baseSha });
      if (version) res.setHeader('ETag', `"${version}"`);
      json(res, { saved: true });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to save proposal', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), statusForError(err), err, codeForError(err)); }
  });

  // ── PowerShell prompts ──

  get('/api/ps-prompts', async (_req, res) => { json(res, await fileIO.listPsPrompts()); });

  get('/api/ps-prompts/:name', async (req, res) => {
    const dir = new URL(req.url ?? '', 'http://localhost').searchParams.get('dir') ?? 'ps';
    json(res, await fileIO.readPsPrompt(param(req, 'name', '/api/ps-prompts/:name'), dir));
  });

  // ── URL content ──

  post('/api/fetch-url', async (_req, res, body) => {
    const { url } = body as { url: string };
    try {
      json(res, await fileIO.fetchUrlContent(url));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'fetch-url', level: 'warn',
        message: 'Failed to fetch URL content', data: { url },
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 502, err);
    }
  });

  // ── File upload (replaces pickDocumentFile dialog) ──

  post('/api/upload-document', async (req, res) => {
    // Expects multipart form data or raw text body
    // For now, accept raw text with filename header
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const content = Buffer.concat(chunks).toString('utf-8');
    const filename = req.headers['x-filename'] as string || 'uploaded-document';
    json(res, { cancelled: false, filePath: filename, content });
  });
}
