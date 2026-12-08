// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Similar-entity search for the "Define this term" editor on desktop (t/1530, HLD t1524 §3.5
// step 2). Wraps Shared Lib's pure rankSimilarEntities (t/1537) with the local registry reads and
// the local query embedding. Dependencies are injected so the wiring is unit-testable; the IPC
// handler supplies fileIO's readEntities/readEntityEmbeddings and embeddings.computeQueryEmbedding.

import { rankSimilarEntities, type RankableEntityView } from '../../../lib/entities/rankSimilarEntities.js';
import type { EntityVectorStored } from '../../../lib/entities/entityVectors.js';
import type { Entity } from '../../../lib/entities/types.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { SimilarEntitiesResult } from './debateGlossaryTypes.js';

export interface EntityEmbeddingsFile {
  vectors?: Record<string, EntityVectorStored>;
  _src_hashes?: Record<string, string>;
}

export interface SimilarEntityDeps {
  entities: Entity[];
  embeddings: EntityEmbeddingsFile | null;
  embedQuery: (text: string) => Promise<number[]>;
  digest: (utf8Bytes: Uint8Array) => string;
}

/** Every fallback is recorded as a WARN (the flight recorder), never silent. */
function warnFallback(message: string, err?: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'glossarySimilarEntities', level: 'warn', message,
    error: { name: (err as Error | undefined)?.name ?? 'Fallback', message: err === undefined ? message : String(err) },
  });
}

const MAX_TERM_CHARS = 200;

export async function findSimilarEntities(term: string, deps: SimilarEntityDeps): Promise<SimilarEntitiesResult> {
  const q = typeof term === 'string' ? term.trim().slice(0, MAX_TERM_CHARS) : '';
  if (!q) return { candidates: [], preselect: false };

  const approved: RankableEntityView[] = deps.entities.map((e) => ({
    id: e.id,
    name: e.name,
    aliases: e.aliases ?? [],
    description: e.description ?? '',
    status: e.status,
    merged_into: e.merged_into ?? null,
  }));

  let queryVector: number[] | undefined;
  if (!deps.embeddings?.vectors) {
    warnFallback('entity_embeddings.json is missing or unreadable; suggesting entities by exact name or alias only');
  } else {
    try {
      queryVector = await deps.embedQuery(q);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'glossarySimilarEntities', level: 'warn',
        message: 'query embedding failed; suggesting entities by exact name or alias only',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }

  const vectors = deps.embeddings?.vectors ?? {};
  const hashes = deps.embeddings?._src_hashes ?? {};
  const ranking = rankSimilarEntities(q, queryVector, approved, (id) => vectors[id], (id) => hashes[id], deps.digest);

  const byId = new Map(deps.entities.map((e) => [e.id, e]));
  return {
    preselect: ranking.preselect,
    candidates: ranking.candidates.flatMap((c) => {
      const e = byId.get(c.ref.id);
      return e
        ? [{ ref: e.id, via: c.via, ...(c.score !== undefined ? { score: c.score } : {}), name: e.name, entity_type: e.entity_type, description: e.description ?? '' }]
        : [];
    }),
  };
}
