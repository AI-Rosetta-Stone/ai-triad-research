// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR4b-1: topic-aware readers for the pack files the reading pages load WHOLE (read only): conflicts and their clusters, the aggregated cruxes, the policy registry, the
 * lineage categories and enrichments, and the "is there data" listing. Each is the `...For` form of a fileIO reader over a `TopicReadScope` (topicPackReaders.ts): the topic's
 * backend and its loaded context. Platform Architect's three conditions (t/2172#18):
 *   1. A topic-aware reader never takes a pack's layout from the machine's `.aitriad.json`: every path here is the context's or an entry of PACK_FIXED_PATHS.
 *   2. An ABSENT file is an empty answer for that topic (never the default topic's file, never an error); a file that is PRESENT but cannot be read or parsed is an ERROR
 *      (`pack_file_unreadable`, 500, recorded at error level, no path in the message). This differs from the fileIO readers, which degrade a failure to empty: for a topic
 *      the page must not show "no conflicts" for a pack whose conflicts file is broken.
 *   3. The fixed paths are ONE table below, a line each. It moves to lib/topic when the desktop's readers are converted.
 * No module-level cache here: a caller caches PER TOPIC.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { repairSnapshotMojibake } from '../../../../lib/sanitize/repairSnapshotMojibake.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';
import { followDuplicateOf } from './sourceDuplicateOf.js';
import type { TopicReadScope } from './topicPackReaders.js';

export const PACK_FILE_UNREADABLE = 'pack_file_unreadable';

/** The files a pack keeps at FIXED paths (the manifest does not name them). `under: 'pack'` is relative to the pack root; `under: 'taxonomy'` to the manifest's taxonomy folder. */
export const PACK_FIXED_PATHS = Object.freeze({
  conflicts: { under: 'pack', path: 'conflicts/conflicts.json' }, // the conflicts wrapper file
  conflictClusters: { under: 'pack', path: 'conflicts/_conflict-clusters.json' }, // pipeline-generated clusters of the conflicts
  lineageEnrichments: { under: 'pack', path: 'calibration/core/lineage-enrichments.json' }, // written by the admin promote
  aggregatedCruxes: { under: 'taxonomy', path: 'aggregated-cruxes.json' },
  lineageCategories: { under: 'taxonomy', path: 'lineage_categories.json' }, // pipeline-generated
  organizations: { under: 'taxonomy', path: 'organizations.json' }, // pipeline-curated; read strictly (a transient failure is not 'absent')
  organizationEdges: { under: 'taxonomy', path: 'organization_edges.json' }, // pipeline-curated; strict
  entities: { under: 'taxonomy', path: 'entities.json' }, // pipeline-curated; strict
  sourceIndex: { under: 'taxonomy', path: 'source_index.json' }, // node id to source entries; written by Build-NodeSourceIndex
  sourcesIndex: { under: 'taxonomy', path: 'sources-index.json' }, // the precomputed index of the pack's sources (cards, duplicate_of); the hosted site cannot reach a sources repository
  sourceEvidenceIndex: { under: 'taxonomy', path: 'source_evidence_index.json' }, // the per-node source evidence index; pipeline-generated
  entityMentions: { under: 'taxonomy', path: 'entity_mentions.json' }, // where each entity or container is mentioned; pipeline-generated
  syntheticCorpus: { under: 'taxonomy', path: 'synthetic/corpus_{prefix}.json' }, // a TEMPLATE: {prefix} is a camp's node-id prefix; pipeline-generated
  embeddings: { under: 'taxonomy', path: 'embeddings.json' }, // the precomputed node embeddings (`model`, `dimension`, `nodes`); pipeline-generated, large
  sourcesFolder: { under: 'pack', path: 'sources' }, // a FOLDER per source document: <id>/metadata.json, snapshot.md, raw/*.pdf
  dictionaryStandardized: { under: 'pack', path: 'dictionary/standardized' }, // a FOLDER of one term file each
  dictionaryColloquial: { under: 'pack', path: 'dictionary/colloquial' }, // a FOLDER of one term file each
} as const);
type PackFileKey = keyof typeof PACK_FIXED_PATHS;

type Versioned = { data: unknown; version: string };

function unreadable(scope: TopicReadScope, what: string, transient = false): ActionableError {
  return new ActionableError({
    goal: `Read ${what} of topic '${scope.ctx.id}'`,
    problem: `the ${what} file of topic '${scope.ctx.id}' exists but cannot be read or parsed`,
    location: 'server/storage/topicPackFileReaders.ts',
    nextSteps: ['See the system.error record for the cause; fix or restore the file in the topic\'s pack.'],
    code: PACK_FILE_UNREADABLE,
    httpStatus: transient ? 503 : 500, // the backend could not serve it NOW (rate limit, open circuit, no credentials): a retry later may work
  });
}

function pathOf(scope: TopicReadScope, key: PackFileKey, prefix?: string): string {
  const f = PACK_FIXED_PATHS[key];
  const rel = prefix === undefined ? f.path : f.path.replace('{prefix}', prefix);
  return scope.ctx.resolve(f.under === 'taxonomy' ? `${scope.ctx.taxonomyDir}/${rel}` : rel);
}

/** The ONE read-and-parse: null when absent; the parsed data with the file's version (empty for a backend with no versions); a read or parse failure is recorded and thrown. */
async function readJsonAt(scope: TopicReadScope, what: string, filePath: string, opts?: { ref?: string; optional?: boolean; strict?: boolean }): Promise<Versioned | null> {
  try {
    if (opts?.strict) {
      // The base-branch read that tells "absent" from "the backend cannot serve it now" (a transient failure throws, like fileIO's readFileMainStrict, t/4584).
      const content = scope.backend.readFileStrict ? await scope.backend.readFileStrict(filePath) : await scope.backend.readFile(filePath, { ref: BASE_BRANCH_REF });
      return content === null ? null : { data: JSON.parse(content), version: '' };
    }
    if (scope.backend.readFileWithVersion) {
      const r = await scope.backend.readFileWithVersion(filePath, opts);
      return r === null ? null : { data: JSON.parse(r.content), version: r.version };
    }
    const content = await scope.backend.readFile(filePath, opts);
    return content === null ? null : { data: JSON.parse(content), version: '' };
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'error', message: `${what}(${scope.ctx.id}): the file is present but cannot be read or parsed`, error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    throw unreadable(scope, what, (err as { kind?: unknown } | null)?.kind === 'transient');
  }
}

const readKey = (scope: TopicReadScope, key: PackFileKey, opts?: { ref?: string; optional?: boolean; strict?: boolean }): Promise<Versioned | null> => readJsonAt(scope, key, pathOf(scope, key), opts);

/** One fixed-path pack file of a topic, parsed, with its version; null when absent; unreadable is `pack_file_unreadable`. For readers that cache (topicNodeSources.ts). */
export const readPackFileFor = readKey;

/** `readAllConflictFilesWithVersion` for a topic: the wrapper's `conflicts` array and the file's version; an absent file (or a wrapper with no array) is an empty list with the empty version. */
export async function readConflictsWithVersionFor(scope: TopicReadScope): Promise<{ conflicts: unknown[]; version: string }> {
  const r = await readKey(scope, 'conflicts');
  if (r === null) return { conflicts: [], version: '' };
  const conflicts = (r.data as { conflicts?: unknown } | null)?.conflicts;
  return { conflicts: Array.isArray(conflicts) ? conflicts : [], version: r.version };
}

/** `readConflictClustersWithVersion`: pipeline-generated, pinned to the base branch. Null when absent. */
export function readConflictClustersWithVersionFor(scope: TopicReadScope): Promise<Versioned | null> {
  return readKey(scope, 'conflictClusters', { ref: BASE_BRANCH_REF });
}

/** `readAggregatedCruxesWithVersion`. Null when absent. */
export function readAggregatedCruxesWithVersionFor(scope: TopicReadScope): Promise<Versioned | null> {
  return readKey(scope, 'aggregatedCruxes');
}

/** `readLineageCategories`: pipeline-generated, pinned to the base branch. Null when absent. */
export async function readLineageCategoriesFor(scope: TopicReadScope): Promise<unknown | null> {
  return (await readKey(scope, 'lineageCategories', { ref: BASE_BRANCH_REF }))?.data ?? null;
}

/** `readPolicyRegistry`: the manifest's policy-actions file (not a fixed path); null when the topic has no policy module or the file is absent. */
export async function readPolicyRegistryFor(scope: TopicReadScope): Promise<unknown | null> {
  const filePath = scope.ctx.policyActionsFile();
  if (filePath === undefined) return null;
  return (await readJsonAt(scope, 'policyActions', filePath))?.data ?? null;
}

/** `readLineageEnrichments`, reshaped as fileIO does; `{}` when absent. Not pinned: a promote writes this file through the session backend (t/4391). No cache here. */
export async function readLineageEnrichmentsFor(scope: TopicReadScope): Promise<Record<string, unknown>> {
  const r = await readKey(scope, 'lineageEnrichments', { optional: true });
  if (r === null) return {};
  const data = (r.data ?? {}) as Record<string, { category?: string; description?: string; url?: string | null }>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(data)) {
    result[key] = {
      label: key,
      summary: entry?.description ?? '',
      example: '',
      frequency: entry?.category ? `Category: ${entry.category}` : '',
      links: entry?.url ? [{ label: 'Reference', url: entry.url }] : [],
    };
  }
  return result;
}

/** `isDataAvailable`: the topic's taxonomy folder holds a JSON file other than the embeddings and edges files. A folder that cannot be listed is an error, not "no data". */
export async function isDataAvailableFor(scope: TopicReadScope): Promise<boolean> {
  try {
    const files = await scope.backend.listDirectory?.(scope.ctx.resolve(scope.ctx.taxonomyDir));
    return (files ?? []).some((f) => f.endsWith('.json') && f !== 'embeddings.json' && f !== 'edges.json');
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'error', message: `isDataAvailable(${scope.ctx.id}): the taxonomy folder cannot be listed`, error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    throw unreadable(scope, 'taxonomy folder');
  }
}

/** `readOrganizations` for a topic: the whole organizations file, read strictly from the base branch. Null when absent. A transient backend failure is a 503 error, never "no organizations" (t/4584). */
export async function readOrganizationsFor(scope: TopicReadScope): Promise<unknown | null> {
  return (await readKey(scope, 'organizations', { strict: true }))?.data ?? null;
}

/** `readOrganizationEdges` for a topic: the file's `edges` array (`[]` for a file without one). Null when absent. Strict, as above. */
export async function readOrganizationEdgesFor(scope: TopicReadScope): Promise<unknown[] | null> {
  const r = await readKey(scope, 'organizationEdges', { strict: true });
  if (r === null) return null;
  const edges = (r.data as { edges?: unknown } | null)?.edges;
  return Array.isArray(edges) ? edges : [];
}

/** `readEntities` for a topic: the `entities` array of the entity file (`[]` for a file without one). Null when absent. Strict, as above. No cache here: the caller caches PER TOPIC. */
export async function readEntitiesFor(scope: TopicReadScope): Promise<unknown[] | null> {
  const r = await readKey(scope, 'entities', { strict: true });
  if (r === null) return null;
  const entities = (r.data as { entities?: unknown } | null)?.entities;
  return Array.isArray(entities) ? entities : [];
}

/** `loadSyntheticCorpus` for a topic: `synthetic/corpus_<prefix>.json` in its taxonomy folder, for a prefix that is one of THIS topic's camps (any other is null, as fileIO answers a prefix it does not know).
 *  Pinned to the base branch; a UTF-8 BOM is stripped; null when absent. The graph-attribute type check fileIO runs (warn only) is not repeated here. */
export async function loadSyntheticCorpusFor(scope: TopicReadScope, prefix: string): Promise<unknown | null> {
  if (scope.ctx.campByPrefix(prefix) === undefined) return null;
  const filePath = pathOf(scope, 'syntheticCorpus', prefix);
  try {
    const raw = await scope.backend.readFile(filePath, { ref: BASE_BRANCH_REF });
    return raw === null ? null : JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'error', message: `loadSyntheticCorpus(${scope.ctx.id}): the file is present but cannot be read or parsed`, error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    throw unreadable(scope, 'synthetic corpus');
  }
}

/** One dictionary folder: every `.json` file in it, parsed, in listing order. A folder that is missing is empty; a folder that cannot be listed, or a term file that cannot be read or parsed, is an error. */
async function termsIn(scope: TopicReadScope, key: 'dictionaryStandardized' | 'dictionaryColloquial'): Promise<unknown[]> {
  const dir = pathOf(scope, key);
  let names: string[];
  try {
    names = (await scope.backend.listDirectory?.(dir)) ?? [];
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return []; // no folder: no terms
    getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'error', message: `loadDictionary(${scope.ctx.id}): the ${key} folder cannot be listed`, error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    throw unreadable(scope, 'dictionary folder');
  }
  const out: unknown[] = [];
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const r = await readJsonAt(scope, 'dictionary term', `${dir}/${name}`);
    if (r !== null) out.push(r.data);
  }
  return out;
}

/** `loadDictionary` for a topic: the standardized and colloquial terms of its `dictionary/` folder (`lintViolations` is always empty, as in fileIO). */
export async function loadDictionaryFor(scope: TopicReadScope): Promise<{ standardized: unknown[]; colloquial: unknown[]; lintViolations: unknown[] }> {
  return { standardized: await termsIn(scope, 'dictionaryStandardized'), colloquial: await termsIn(scope, 'dictionaryColloquial'), lintViolations: [] };
}

/** The topic's `embeddings.json` (t/2735): the envelope AS STORED (`model`, `dimension`, `nodes`), pinned to the base branch; null when the file is absent. Unparsable is `pack_file_unreadable`.
 *  No cache here: the file is large and a caller caches PER TOPIC. The envelope's shape is not validated here (the writer and the search cache own it). */
export async function readEmbeddingsFileFor(scope: TopicReadScope): Promise<unknown | null> {
  return (await readKey(scope, 'embeddings', { ref: BASE_BRANCH_REF }))?.data ?? null;
}

/** The colloquial terms of a topic (t/2776): `loadDictionaryFor`'s `colloquial` list WITHOUT listing or reading the standardized folder (the entity `term` refs need only these). Same errors: a folder that cannot be listed or a term file that cannot be parsed is `pack_file_unreadable`. No cache here: a caller caches PER TOPIC. */
export function loadColloquialTermsFor(scope: TopicReadScope): Promise<unknown[]> {
  return termsIn(scope, 'dictionaryColloquial');
}

/** The source-evidence index of a topic (`source_evidence_index.json`): null when absent. Unparsable is `pack_file_unreadable`. No cache here: a caller caches PER TOPIC. */
export async function readSourceEvidenceIndexFor(scope: TopicReadScope): Promise<unknown | null> {
  return (await readKey(scope, 'sourceEvidenceIndex'))?.data ?? null;
}

/** `readContainerMentions` for a topic: the mentions recorded for ONE container in the topic's `entity_mentions.json`, or null when the file or the container is absent. The id is looked up as an OWN key
 *  only (an id such as `constructor` or `__proto__` finds nothing). */
export async function readContainerMentionsFor(scope: TopicReadScope, containerId: string): Promise<unknown | null> {
  const containers = ((await readKey(scope, 'entityMentions'))?.data as { containers?: Record<string, unknown> } | null | undefined)?.containers;
  return containers && Object.prototype.hasOwnProperty.call(containers, containerId) ? (containers[containerId] ?? null) : null;
}

/** A folder's names; a folder that does not exist is empty; one that cannot be listed is `pack_file_unreadable` (recorded). */
async function listFolder(scope: TopicReadScope, what: string, dir: string, opts?: { ref?: string }): Promise<string[]> {
  try {
    return (await scope.backend.listDirectory?.(dir, opts)) ?? [];
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'error', message: `${what}(${scope.ctx.id}): the folder cannot be listed`, error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    throw unreadable(scope, what);
  }
}

export interface TopicSourceDocument { available: boolean; type: 'markdown' | 'pdf' | null; content?: string; path?: string; duplicateOf?: { requestedId: string; canonicalId: string } }

const SAFE_DOC_ID = /^[A-Za-z0-9._-]+$/;

/** An unsafe document id is a 400 (the same check for the document and its PDF). */
function assertSafeDocId(docId: string): void {
  if (!SAFE_DOC_ID.test(docId) || docId === '.' || docId === '..') {
    throw Object.assign(new ActionableError({ goal: 'Validate input parameter', problem: 'Invalid document id: letters, digits, dots, hyphens and underscores only', location: 'server/storage/topicPackFileReaders.ts', nextSteps: ['Check the document id'] }), { statusCode: 400 });
  }
}

/** `fileIO.readSourceDocumentPdf` for a topic (t/2170 B2 3c): the raw PDF bytes of `<sources>/<id>/raw/*.pdf` through the topic's backend, pinned to the base ref. A copy (a `duplicate_of`
 *  mark) serves its canonical document's PDF, one hop, as the default reader does. Null when the document has no PDF; an unsafe id is a 400; a backend that cannot read binary is `pack_file_unreadable`. */
export async function readSourceDocumentPdfFor(scope: TopicReadScope, docId: string): Promise<Buffer | null> {
  assertSafeDocId(docId);
  const sources = pathOf(scope, 'sourcesFolder');
  const id = (await followDuplicateOf(docId, (d) => scope.backend.readFile(`${sources}/${d}/metadata.json`, { ref: BASE_BRANCH_REF }), scope.ctx.id)) ?? docId;
  const rawDir = `${sources}/${id}/raw`;
  const pdf = (await listFolder(scope, 'source folder', rawDir, { ref: BASE_BRANCH_REF })).find((e) => e.toLowerCase().endsWith('.pdf'));
  if (pdf === undefined) return null;
  if (!scope.backend.readBinaryFile) throw unreadable(scope, 'source document PDF');
  return scope.backend.readBinaryFile(`${rawDir}/${pdf}`, { ref: BASE_BRANCH_REF });
}

/** `resolveSourceDocument` for a topic: the document folder under the pack's `sources/`. A copy (a `duplicate_of` mark in its metadata) resolves ONE hop to the canonical document; the markdown snapshot
 *  (mojibake repaired, as fileIO does) wins over a raw PDF; neither is `{available:false}`. The metadata memo is namespaced per topic. An unsafe id is a 400. The PDF `path` is the route's URL, as in fileIO. */
export async function resolveSourceDocumentFor(scope: TopicReadScope, docId: string, opts: { fileUrl?: (id: string) => string } = {}): Promise<TopicSourceDocument> {
  assertSafeDocId(docId);
  const sources = pathOf(scope, 'sourcesFolder');
  const canonicalId = await followDuplicateOf(docId, (id) => scope.backend.readFile(`${sources}/${id}/metadata.json`, { ref: BASE_BRANCH_REF }), scope.ctx.id);
  if (canonicalId !== null) return { ...(await resolveSourceDocumentFor(scope, canonicalId, opts)), duplicateOf: { requestedId: docId, canonicalId } };
  const snapshot = await scope.backend.readFile(`${sources}/${docId}/snapshot.md`, { ref: BASE_BRANCH_REF });
  if (snapshot !== null) return { available: true, type: 'markdown', content: repairSnapshotMojibake(snapshot).text };
  const rawDir = `${sources}/${docId}/raw`;
  const entries = await listFolder(scope, 'source folder', rawDir, { ref: BASE_BRANCH_REF });
  if (entries.some((e) => e.toLowerCase().endsWith('.pdf'))) return { available: true, type: 'pdf', path: (opts.fileUrl ?? ((id) => `/api/source-documents/${encodeURIComponent(id)}/file`))(docId) };
  return { available: false, type: null };
}
