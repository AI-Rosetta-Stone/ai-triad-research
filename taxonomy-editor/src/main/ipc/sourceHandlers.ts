// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Source & summary handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// Source discovery, per-document summaries/snapshots, document resolution, and
// the source-evidence retrieval pipeline (runs in main for filesystem access).
// The evidence-index / doc-title caches move here as module-level state — they
// were function-scoped closures inside registerIpcHandlers before the split.


import fs from 'fs';
import path from 'path';
import {
  getSourcesDir,
  discoverSources,
  loadSummary,
  loadSnapshot,
  resolveSourceDocument,
  resolveDuplicateOfHop,
  getDataRootPath,
  loadDataConfig,
  PROJECT_ROOT,
  getServedTaxonomyDir,
  dataFiles,
} from '../fileIO.js';
import { folderFiles } from '../packDataFiles.js';
import { servedTopic } from '../servedTopic.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { usableTitle } from '../../../../lib/debate/docTitlesFromSourcesIndex.js';
import { trustedHandle } from './trustedHandle.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';
import type { DocumentEvidence } from '../../../../lib/claims/documentEvidenceTypes.js';
import { createLocalEvidenceReader } from '../localEvidenceReader.js';
import { resolveSourcesRoot } from '../sourcesRootResolver.js';

/** Build a doc-title map entry from one source's parsed metadata.json, or null when it
 *  has no title. Extracted verbatim from loadDocTitles (t/1914 complexity split). */
/** t/521: a bare identifier (arXiv id) or a title equal to the doc id is not a title; such a document is left out. */
function buildDocMeta(docId: string, meta: { title?: string; resolved_url?: string; url?: string; provenance?: { id?: string }[] }): { title: string; resolved_url?: string; provenance_label?: string } | null {
  const title = usableTitle(meta.title, docId);
  if (!title) return null;
  const docMeta: { title: string; resolved_url?: string; provenance_label?: string } = { title };
  if (meta.resolved_url) docMeta.resolved_url = meta.resolved_url;
  if (meta.provenance?.length && meta.provenance[0].id) {
    docMeta.provenance_label = meta.provenance[0].id;
  }
  // Fallback: if no resolved_url yet but url field exists, use it
  if (!docMeta.resolved_url && meta.url) docMeta.resolved_url = meta.url;
  return docMeta;
}

/** t/1426 (t/1423): a doc id is a file-name-safe token. Checked here BEFORE any filesystem access (the lib module
 *  checks again, defence in depth). */
const EVIDENCE_DOC_ID = /^[A-Za-z0-9._-]+$/;

/** Where a document's own files are read from. A pack or refused topic takes the topic's folder (t/3121); the AI topic keeps the configured root,
 *  with no legacy folder, as before. */
function documentSourcesRoot(): string | null {
  if (servedTopic().kind !== 'ai') return getSourcesDir();
  return resolveSourcesRoot({ env: process.env.AI_TRIAD_SOURCES_ROOT, configRoot: loadDataConfig().sources_root, projectRoot: PROJECT_ROOT });
}

/** Keep the existing console WARN and put the same fallback in the desktop flight-recorder log. */
function warnDocumentEvidence(line: string): void {
  console.warn(line);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'document-evidence', level: 'warn', message: line,
  });
}

/** The `get-document-evidence` handler body: the lib read layer over the local data root. A real I/O error from the
 *  reader propagates to the renderer as an error; only a missing file or unusable content falls back to legacy, inside lib. */
export async function readDocumentEvidence(docId: unknown, opts?: { includeRejected?: boolean }): Promise<DocumentEvidence> {
  if (typeof docId !== 'string' || !EVIDENCE_DOC_ID.test(docId) || docId === '.' || docId === '..') {
    throw new ActionableError({
      goal: 'Read document evidence',
      problem: `Not a valid document id: ${JSON.stringify(String(docId).slice(0, 80))}`,
      location: 'main/ipc/sourceHandlers.ts get-document-evidence',
      nextSteps: ['Pass the document id as it appears in the sources folder (letters, digits, dot, underscore, hyphen)'],
    });
  }
  // t/2677 / D-223: canonical.txt lives in the private sources tree first. With no sources root, retain the old
  // data-only behaviour, but make the downgrade visible in both desktop logs.
  const sourcesRoot = documentSourcesRoot();
  if (!sourcesRoot) {
    warnDocumentEvidence(`WARN documentEvidence: ${docId}: no sources root configured; using the legacy data path for canonical.txt (fallback, D-223)`);
  }
  return getDocumentEvidence(docId, createLocalEvidenceReader(getDataRootPath()), {
    includeRejected: opts?.includeRejected === true,
    ...(sourcesRoot ? { sourcesReader: createLocalEvidenceReader(sourcesRoot) } : {}),
    warn: warnDocumentEvidence,
  });
}

export function registerSourceHandlers(): void {
  // Summaries & Sources
  trustedHandle('discover-sources', () => discoverSources());
  trustedHandle('load-summary', (_event, docId: string) => loadSummary(docId));
  trustedHandle('load-snapshot', (_event, sourceId: string) => {
    const content = loadSnapshot(sourceId);
    if (!content) return null;
    const { id, citedAs } = resolveDuplicateOfHop(sourceId); // t/1119: "cited as X, now Y"
    return citedAs ? { content, citedAs, resolvedId: id } : { content };
  });
  trustedHandle('get-document-evidence', (_event, docId: unknown, opts?: { includeRejected?: boolean }) => readDocumentEvidence(docId, opts));
  trustedHandle('source-documents:resolve', (_event, docId: string) =>
    resolveSourceDocument(docId),
  );

  // ── Source evidence (runs in main process for filesystem access) ──
  type SourceEvidenceIndex = import('../../../../lib/debate/evidenceFromSummaries.js').SourceEvidenceIndex;
  type DocTitleMap = import('../../../../lib/debate/evidenceFromSummaries.js').DocTitleMap;
  let _evidenceIndex: SourceEvidenceIndex | null = null;
  let _docTitles: DocTitleMap | undefined;
  function loadEvidenceIndex(): SourceEvidenceIndex | null {
    if (_evidenceIndex) return _evidenceIndex;
    try {
      const taxDir = getServedTaxonomyDir();
      const indexPath = path.join(taxDir, 'source_evidence_index.json');
      if (!dataFiles.exists(indexPath)) return null;
      _evidenceIndex = JSON.parse(dataFiles.read(indexPath).toString('utf-8'));
      return _evidenceIndex;
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'warn',
        message: 'loadEvidenceIndex: failed to read source_evidence_index.json — returning null (source evidence will be unavailable)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    }
  }

  /** Build doc_id → metadata map from source metadata.json files (best-effort). */
  function loadDocTitles(): DocTitleMap | undefined {
    if (_docTitles) return _docTitles;
    try {
      const sourcesRoot = documentSourcesRoot();
      if (!sourcesRoot) return undefined;
      const metaMap: Record<string, { title: string; resolved_url?: string; provenance_label?: string }> = {};
      const dirs = fs.readdirSync(sourcesRoot, { withFileTypes: true });
      const files = folderFiles(sourcesRoot);
      for (const entry of dirs) {
        if (!entry.isDirectory()) continue;
        const metaPath = path.join(sourcesRoot, entry.name, 'metadata.json');
        try {
          if (!files.exists(metaPath)) continue;
          const docMeta = buildDocMeta(entry.name, JSON.parse(files.read(metaPath).toString('utf-8')));
          if (docMeta) metaMap[entry.name] = docMeta;
        } catch { /* telemetry — silent by design;  skip malformed metadata */ }
      }
      _docTitles = Object.keys(metaMap).length > 0 ? metaMap as unknown as DocTitleMap : undefined;
      if (_docTitles) console.log(`[evidence] Loaded ${Object.keys(metaMap).length} document metadata entries`);
      return _docTitles;
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'warn',
        message: 'loadDocTitles: failed to read sources directory — returning undefined (source evidence will have no title labels)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return undefined;
    }
  }

  trustedHandle('load-source-evidence-index', () => loadEvidenceIndex());
  trustedHandle('load-doc-titles', () => loadDocTitles());

  // greatest-hits exclusion list (t/1998) — reads the same static calibration file the debate
  // engine reads (lib/debate/debateEngine/taxonomyContext.ts) so desktop and engine exclude
  // the same nodes. Returns { node_ids } or null when the file is absent/unreadable; the
  // renderer degrades gracefully rather than failing the debate (TL t/1998#2). Mirrors the
  // load-doc-titles / load-source-evidence-index read pattern. Read per call (not cached):
  // called once per debate build, and t/1999 may generate the file mid-session, so a cached
  // null would go stale.
  trustedHandle('load-greatest-hits', (): { node_ids: string[] } | null => {
    try {
      const filePath = path.join(getDataRootPath(), 'calibration', 'greatest-hits.json');
      if (!dataFiles.exists(filePath)) return null;
      const data = JSON.parse(dataFiles.read(filePath).toString('utf-8')) as {
        node_ids?: string[];
        nodes?: { node_id?: string }[];
      };
      // Accept v1 (flat `node_ids`) and v2 (`nodes[].node_id`, t/2003 / DebateTool #241) — pull
      // the ID list from whichever shape the file carries so exclusion survives the data-repo
      // regen timing. A v2 file read as v1-only would silently return [] → exclusion no-ops,
      // exactly the silent-degrade trap TL flagged (t/1998#2). Malformed v2 entries (no
      // node_id) are dropped, never surfaced as undefined.
      const nodeIds = data.node_ids
        ?? data.nodes?.map((n) => n.node_id).filter((id): id is string => typeof id === 'string')
        ?? [];
      return { node_ids: nodeIds };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'warn',
        message: 'load-greatest-hits: failed to read greatest-hits.json — returning null (debate exclusion list will be empty)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    }
  });

  trustedHandle('get-source-evidence', async (_event, nodeIds: string[], pov: string) => {
    const emptyResult = { facts: [], keyPoints: [], formattedBlock: '', nodesCovered: [], totalCandidates: 0 };
    const index = loadEvidenceIndex();
    if (!index) return emptyResult;
    try {
      const { retrieveSourceEvidence } = await import('../../../../lib/debate/evidenceFromSummaries.js');
      const docTitles = loadDocTitles();
      return retrieveSourceEvidence(nodeIds, pov, index, 3, 2, docTitles);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      console.warn(`[ipc] get-source-evidence failed: ${err instanceof Error ? err.message.slice(0, 200) : err}`);
      return emptyResult;
    }
  });
}
