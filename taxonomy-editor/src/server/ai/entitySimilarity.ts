// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C, HLD §3.5 step 2): the server side of GET /api/entities/similar. lib/entities/rankSimilarEntities (t/1537, Shared
// Lib) is the pure ranking; this module loads what it needs: the entity registry, the vectors in taxonomy/Origin/entity_embeddings.json
// (envelope { vectors, _src_hashes }, 456 entities, 6.7 MB), and the query vector from the local ONNX model (no key, no cost).
// Degradation is logged, never silent: with no usable vectors, or no query embedding, the answer is alias/name hits only plus a WARN.

import { createHash } from 'crypto';
import path from 'path';
import { log } from '../logger.js';
import { EMBEDDINGS_LOAD_RETRY_MS } from '../topicEmbeddingsReadiness.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { rankSimilarEntities, type RankableEntityView } from '../../../../lib/entities/rankSimilarEntities.js';
import type { EntityVectorStored } from '../../../../lib/entities/entityVectors.js';
import type { Entity } from '../../../../lib/entities/types.js';
import type { SimilarEntitiesResult } from '../routes/glossary.js';

const VECTORS_TTL_MS = 5 * 60_000;

export interface EntityVectorEnvelope { vectors: Record<string, EntityVectorStored>; _src_hashes: Record<string, string> }

export interface SimilarityDeps {
  readRegistry(): Promise<Map<string, Entity> | null>;
  readVectors(): Promise<EntityVectorEnvelope | null>;
  embedQuery(text: string): Promise<number[]>;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function record(message: string, err?: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'entity-similarity', level: 'warn', message,
    ...(err ? { error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } } : {}),
  });
}

function approvedViews(registry: Map<string, Entity>): RankableEntityView[] {
  return [...registry.values()].map((e) => ({
    id: e.id, name: e.name, aliases: Array.isArray(e.aliases) ? e.aliases.filter((a) => typeof a === 'string') : [],
    description: typeof (e as { description?: unknown }).description === 'string' ? (e as { description: string }).description : '',
    status: e.status, merged_into: (e as { merged_into?: string | null }).merged_into ?? null,
  }));
}

const MAX_TERM_CHARS = 200;

/** The up-to-3 entities a term most likely names, alias/name hits first, then by cosine (min 0.60); `preselect` says whether the top one is
 *  safe to highlight (an alias hit with no collision, or a cosine hit that beats the runner-up by the margin), as the desktop answers. */
export async function rankEntitiesForTerm(term: string, deps: SimilarityDeps): Promise<SimilarEntitiesResult> {
  const q = typeof term === 'string' ? term.trim().slice(0, MAX_TERM_CHARS) : '';
  const registry = q ? await deps.readRegistry() : null;
  if (!registry) return { candidates: [], preselect: false };
  let envelope: EntityVectorEnvelope | null = null;
  try { envelope = await deps.readVectors(); } catch (err) {
    log.api.warn({ component: 'entity-similarity', reason: 'vectors_unreadable', err: String(err).slice(0, 200) }, 'Entity similarity: the vectors file could not be read; answering alias hits only');
    record('Entity similarity: vectors unreadable; alias hits only', err);
  }
  let queryVector: number[] | undefined;
  if (envelope) {
    try { queryVector = await deps.embedQuery(q); } catch (err) {
      log.api.warn({ component: 'entity-similarity', reason: 'embed_failed', err: String(err).slice(0, 200) }, 'Entity similarity: the query could not be embedded; answering alias hits only');
      record('Entity similarity: query embedding failed; alias hits only', err);
    }
  }
  const ranking = rankSimilarEntities(q, queryVector, approvedViews(registry), (id) => envelope?.vectors?.[id], (id) => envelope?._src_hashes?.[id], sha256);
  return {
    preselect: ranking.preselect,
    candidates: ranking.candidates.flatMap((c) => {
      const e = registry.get(c.ref.id);
      return e ? [{ ref: e.id, via: c.via, ...(c.score !== undefined ? { score: c.score } : {}), name: e.name, entity_type: e.entity_type, description: (e as { description?: string }).description ?? '' }] : [];
    }),
  };
}

let cached: { at: number; source: 'repo' | 'share'; envelope: EntityVectorEnvelope } | null = null;
let failed: { at: number; err: unknown } | null = null; // hosted: a failed first load is not repeated on every search (t/2941)

/** The production dependencies. The heavy imports are lazy so loading the routes does not load the storage layer or the model. */
export function productionSimilarityDeps(): SimilarityDeps {
  return {
    readRegistry: async () => (await import('../storage/fileIO.js')).readEntityRegistry(),
    readVectors: async () => {
      if (cached && Date.now() - cached.at < VECTORS_TTL_MS) return cached.envelope;
      const { readVectorFile, isRepoBackedSource } = await import('./vectorSource.js');
      if (!cached && failed && isRepoBackedSource() && Date.now() - failed.at < EMBEDDINGS_LOAD_RETRY_MS) throw failed.err;
      let buf: Buffer;
      let source: 'repo' | 'share';
      try { ({ buf, source } = await readVectorFile('entity_embeddings.json')); } catch (err) {
        if (!cached) { failed = { at: Date.now(), err }; throw err; }
        log.server.warn({ component: 'entity-similarity', err: String(err).slice(0, 200) }, 'entity vectors: the reload failed; serving the previous vectors (t/2941)');
        cached = { ...cached, at: Date.now() };
        return cached.envelope;
      }
      failed = null;
      // t/2941 (Quality on #8358): a share answer never replaces vectors already read from the repository
      if (source === 'share' && cached?.source === 'repo') { cached = { ...cached, at: Date.now() }; return cached.envelope; }
      const parsed = JSON.parse(buf.toString('utf-8')) as Partial<EntityVectorEnvelope>;
      if (!parsed.vectors || typeof parsed.vectors !== 'object') return null;
      cached = { at: Date.now(), source, envelope: { vectors: parsed.vectors, _src_hashes: parsed._src_hashes ?? {} } };
      return cached.envelope;
    },
    embedQuery: async (text) => (await import('./aiBackends.js')).computeQueryEmbedding(text),
  };
}

/** Test seam: forget the cached vectors. */
export function _resetEntityVectorCacheForTest(): void { cached = null; failed = null; }
