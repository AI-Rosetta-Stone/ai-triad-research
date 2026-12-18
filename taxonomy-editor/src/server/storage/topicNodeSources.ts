// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR4b-3c (Platform Architect's ruling, t/2584#14 and #18): the node Sources answer of a NON-default topic, from the two files its pack already carries:
 *  - `<taxonomy dir>/source_index.json`, written by Build-NodeSourceIndex: node id to entries `{source_id, link_source, quote, doc_position, evidence_level, extraction_confidence}`;
 *  - `<taxonomy dir>/sources-index.json`, the precomputed index of the pack's sources: the card of each document and its `duplicate_of` mark. The hosted site cannot reach a sources
 *    repository, so a card never comes from a `sources/` folder, and never from the AI topic's index.
 * The default topic keeps the run-time builder (nodeSourceIndex.ts), untouched. Same answer shape as `getNodeSources` ({sources, cards, indexVersion}), with EXPLICIT NULLS where the pack
 * has no value: `point`, `stance`, `pov`, `excerptContext` and `sourceType` are never in the pack file; a card field is null when its source is absent from sources-index.json or omits it.
 * One WARN per topic load names the `point` gap (the TL's ruling, t/2584#15). Absent file: empty. A file that exists but cannot be read or parsed: `pack_file_unreadable`.
 * The parsed files are cached PER TOPIC for CACHE_TTL_MS, and kept across a reload when the file version is unchanged.
 */

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { resolveRefsThroughDuplicateOf } from '../../../../lib/sourceIndex/types.js';
import { readPackFileFor } from './topicPackFileReaders.js';
import type { TopicReadScope } from './topicPackReaders.js';

export const NODE_SOURCES_CACHE_TTL_MS = 60_000;

export interface TopicSourceReference {
  docId: string;
  canonicalDocId: string;
  title: string | null;
  /** Never in the pack file: always null (the TL's ruling; Design's empty state). */
  point: null; stance: null; pov: null; excerptContext: null; sourceType: null;
  /** The quote as the pack stores it: a string, or an array of spans. */
  verbatim: string | string[];
  url: string | null;
  datePublished: string | null;
  linkSource: string | null; docPosition: unknown; evidenceLevel: unknown; extractionConfidence: unknown;
}
export interface TopicSourceCard { title: string | null; url: string | null; authors: string[] | null; datePublished: string | null; topicTags: string[] | null; oneLiner: string | null }
export interface TopicNodeSources { sources: TopicSourceReference[]; cards: Record<string, TopicSourceCard>; indexVersion: number }

interface DocEntry { id: string; title?: string; url?: string; authors?: string[]; date_published?: string; topic_tags?: string[]; one_liner?: string; duplicate_of?: string }
interface Loaded { at: number; srcVersion: string; entries: Record<string, unknown[]>; schemaVersion: number; idxVersion: string; docs: Map<string, DocEntry> }

const cache = new Map<string, Loaded>();
const inflight = new Map<string, Promise<Loaded>>();

/** Test hook. */
export function clearNodeSourcesCacheForTests(): void { cache.clear(); inflight.clear(); }

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function entriesOf(data: unknown): { entries: Record<string, unknown[]>; schemaVersion: number } {
  const file = (data ?? {}) as { schemaVersion?: unknown; schema_version?: unknown; nodes?: unknown; sources?: unknown };
  const raw = (file.nodes ?? file.sources ?? data ?? {}) as Record<string, unknown>;
  const entries: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(raw)) if (Array.isArray(v)) entries[k] = v;
  const sv = file.schemaVersion ?? file.schema_version;
  return { entries, schemaVersion: typeof sv === 'number' ? sv : 0 };
}

function docsOf(data: unknown): Map<string, DocEntry> {
  const docs = new Map<string, DocEntry>();
  const list = (data as { docs?: unknown } | undefined)?.docs;
  for (const d of Array.isArray(list) ? (list as DocEntry[]) : []) if (d && typeof d.id === 'string') docs.set(d.id, d);
  return docs;
}

function warnPointGap(scope: TopicReadScope, nodes: number, sources: number): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'node-source-index', level: 'warn',
    message: `node sources of topic '${scope.ctx.id}': the pack's source_index.json does not carry the key point, so every reference answers point null (TL t/2584#15)`,
    data: { topic: scope.ctx.id, nodes, sourcesInIndex: sources },
  });
}

async function load(scope: TopicReadScope, previous: Loaded | undefined, now: () => number): Promise<Loaded> {
  const src = await readPackFileFor(scope, 'sourceIndex');
  const idx = await readPackFileFor(scope, 'sourcesIndex');
  const srcVersion = src?.version ?? '';
  const idxVersion = idx?.version ?? '';
  // Same non-empty versions on both files: nothing changed, keep what was parsed and only renew the clock. An empty version means 'no version carried': always rebuild.
  if (previous && srcVersion !== '' && idxVersion !== '' && previous.srcVersion === srcVersion && previous.idxVersion === idxVersion) return { ...previous, at: now() };
  const { entries, schemaVersion } = entriesOf(src?.data);
  const docs = docsOf(idx?.data);
  warnPointGap(scope, Object.keys(entries).length, docs.size);
  return { at: now(), srcVersion, entries, schemaVersion, idxVersion, docs };
}

async function loaded(scope: TopicReadScope, now: () => number): Promise<Loaded> {
  const key = scope.ctx.id;
  const hit = cache.get(key);
  if (hit && now() - hit.at < NODE_SOURCES_CACHE_TTL_MS) return hit;
  let p = inflight.get(key);
  if (!p) {
    p = load(scope, hit, now).then((l) => { cache.set(key, l); return l; }).finally(() => { inflight.delete(key); });
    inflight.set(key, p);
  }
  return p;
}

function cardOf(d: DocEntry | undefined): TopicSourceCard {
  return { title: d?.title ?? null, url: d?.url ?? null, authors: d?.authors ?? null, datePublished: d?.date_published ?? null, topicTags: d?.topic_tags ?? null, oneLiner: d?.one_liner ?? null };
}

/** The node Sources answer of a topic. A node id that is not an OWN key of the file, or a topic with no file, answers no sources. */
export async function readNodeSourcesFor(scope: TopicReadScope, nodeId: string, opts: { now?: () => number } = {}): Promise<TopicNodeSources> {
  const l = await loaded(scope, opts.now ?? Date.now);
  const raw = own(l.entries, nodeId) ? l.entries[nodeId] ?? [] : [];
  const lookup = (id: string): { duplicate_of?: string | null } | undefined => (l.docs.has(id) ? { duplicate_of: l.docs.get(id)?.duplicate_of ?? null } : undefined);
  const sources: TopicSourceReference[] = [];
  const cards: Record<string, TopicSourceCard> = {};
  for (const e of raw) {
    const r = e as { source_id?: unknown; link_source?: unknown; quote?: unknown; doc_position?: unknown; evidence_level?: unknown; extraction_confidence?: unknown };
    if (typeof r.source_id !== 'string') continue;
    const canonicalDocId = resolveRefsThroughDuplicateOf([r.source_id], lookup)[0] ?? r.source_id;
    const card = cardOf(l.docs.get(canonicalDocId));
    if (!own(cards, canonicalDocId)) cards[canonicalDocId] = card;
    sources.push({
      docId: r.source_id, canonicalDocId, title: card.title, point: null, stance: null, pov: null, excerptContext: null, sourceType: null,
      verbatim: Array.isArray(r.quote) ? (r.quote as unknown[]).map(String) : typeof r.quote === 'string' ? r.quote : '',
      url: card.url, datePublished: card.datePublished,
      linkSource: typeof r.link_source === 'string' ? r.link_source : null, docPosition: r.doc_position ?? null, evidenceLevel: r.evidence_level ?? null, extractionConfidence: r.extraction_confidence ?? null,
    });
  }
  return { sources, cards, indexVersion: l.schemaVersion };
}
