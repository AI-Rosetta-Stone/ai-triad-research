// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2846 (t/2845): where one source document's files come from. The data repo dropped `sources/` on 2026-05-14, so in the hosted site the files live ONLY in the private
 * `ai-triad-sources` repo. When a sources reader is configured (hosted, `SOURCES_*` set: sourcesBoot.ts) `metadata.json`, `snapshot.md` and the raw PDF are read through it;
 * otherwise (desktop, tests, a hosted site with no sources App) they are read from the sources directory through the storage backend, exactly as before.
 *
 * A real 404 from the sources repo is null (an absent file), and ANY other failure is the reader's `{ kind: 'transient' }` error: it propagates and is never turned into a
 * read of the data repo (an outage must not look like "no such document"). `fileIO.ts` is at its line ceiling, so the resolution logic lives here and fileIO delegates.
 */

import path from 'path';
import { BASE_BRANCH_REF } from './baseBranchRef.js';
import { getBackend, getSourcesDir, repairSnapshotForModel, type SourceDocumentResolution } from './fileIO.js';
import { getSourcesReader } from './hostedEvidenceReader.js';

/** True when source files can be read at all: a configured sources reader, or a sources directory. */
export function sourcesAvailable(): boolean {
  return getSourcesReader() !== null || getSourcesDir() !== null;
}

/** `<doc>/metadata.json` text, or null when absent (or when there is no source of files). The id is already `assertSafeId`-checked by the caller; the reader checks it again. */
export async function readSourceMetadata(docId: string): Promise<string | null> {
  const reader = getSourcesReader();
  if (reader) return reader.readMetadata(docId);
  const dir = getSourcesDir();
  return dir ? getBackend().readFile(path.join(dir, docId, 'metadata.json'), { ref: BASE_BRANCH_REF }) : null;
}

/** `<doc>/snapshot.md` text, or null when absent. */
export async function readSourceSnapshot(docId: string): Promise<string | null> {
  const reader = getSourcesReader();
  if (reader) return reader.readSnapshot(docId);
  const dir = getSourcesDir();
  return dir ? getBackend().readFile(path.join(dir, docId, 'snapshot.md'), { ref: BASE_BRANCH_REF }) : null;
}

/** The first PDF of `<sources>/<doc>/raw/` in the legacy layout: its path, or null. */
async function legacyPdfPath(docId: string): Promise<string | null> {
  const dir = getSourcesDir();
  if (!dir) return null;
  const rawDir = path.join(dir, docId, 'raw');
  const pdf = (await getBackend().listDirectory(rawDir, { ref: BASE_BRANCH_REF })).find((e) => e.toLowerCase().endsWith('.pdf'));
  return pdf ? path.join(rawDir, pdf) : null;
}

/** Whether the document has a raw PDF (a listing only: no bytes are read). */
export async function hasSourceRawPdf(docId: string): Promise<boolean> {
  const reader = getSourcesReader();
  return reader ? reader.hasRawPdf(docId) : (await legacyPdfPath(docId)) !== null;
}

/** The raw PDF's bytes, or null when the document has none. */
export async function readSourceRawPdf(docId: string): Promise<Buffer | null> {
  const reader = getSourcesReader();
  if (reader) return reader.readRawPdf(docId);
  const pdfPath = await legacyPdfPath(docId);
  return pdfPath ? getBackend().readBinaryFile(pdfPath) : null;
}

/**
 * `fileIO.resolveSourceDocument`: a `duplicate_of` copy resolves one hop to the canonical document (via `resolveCopy`, `resolveSourceDocument` itself for the canonical id), the markdown snapshot wins over a PDF,
 * a raw PDF alone is a pdf (its `path` is the route's URL), neither is `{ available: false }`.
 */
export async function resolveSourceDocumentFiles(
  docId: string,
  resolveCopy: (id: string) => Promise<string | null>,
  resolveCanonical: (id: string) => Promise<SourceDocumentResolution>,
): Promise<SourceDocumentResolution> {
  if (!sourcesAvailable()) return { available: false, type: null };
  const canonicalId = await resolveCopy(docId);
  if (canonicalId !== null) return { ...(await resolveCanonical(canonicalId)), duplicateOf: { requestedId: docId, canonicalId } };
  const snapshot = await readSourceSnapshot(docId);
  if (snapshot !== null) return { available: true, type: 'markdown', content: repairSnapshotForModel(snapshot, docId) };
  if (await hasSourceRawPdf(docId)) return { available: true, type: 'pdf', path: `/api/source-documents/${encodeURIComponent(docId)}/file` };
  return { available: false, type: null };
}
