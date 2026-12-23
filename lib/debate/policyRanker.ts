// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2895 (TL t/2895#36): one builder for the embedding rank of the policy list, used by the engine and the desktop, so both
// send debaters the same ordered list. The flag `network.policy_rank_embedding_enabled` is read here and nowhere else.

import { loadProvisionalWeights } from './phaseTransitions.js';
import { rankPolicyActionsByEmbedding, type PolicyRanker } from './policySelect.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export type PolicyVectors = Readonly<Record<string, { vector: number[] } | undefined>>;

export interface PolicyRankerDeps {
  /** The session's topic embedding, when setup computed one. */
  topicVector?: number[];
  /** Embeds the query when there is no stored topic embedding. */
  embedQuery: (query: string) => Promise<number[] | undefined>;
  /** The policy actions' vectors by id (the engine's embeddings map, or `policyVectorsById` on the desktop). */
  vectors: () => Promise<PolicyVectors>;
  debateId?: string;
}

/** The topic vector per distinct query text, so the list is stable across a debate's turns. */
const topicVectors = new Map<string, number[]>();

function warn(message: string, err: unknown, debateId: string | undefined): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: debateId, message,
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
}

async function topicVectorFor(query: string, deps: PolicyRankerDeps): Promise<number[] | undefined> {
  const known = deps.topicVector ?? topicVectors.get(query);
  if (known || !query) return known;
  try {
    const vector = await deps.embedQuery(query);
    if (vector && vector.length > 0) topicVectors.set(query, vector);
    return vector;
  } catch (err) {
    warn('Policy topic embedding failed — policy list ranks by word overlap (t/2895)', err, deps.debateId);
    return undefined;
  }
}

/** The embedding ranker for the policy list when the flag is on; undefined (word overlap) when it is off or the vectors cannot be read. */
export async function buildPolicyRanker(query: string | undefined, deps: PolicyRankerDeps): Promise<PolicyRanker<{ id: string; action: string }> | undefined> {
  if (!loadProvisionalWeights().network.policy_rank_embedding_enabled) return undefined;
  const vector = await topicVectorFor(query ?? '', deps);
  try {
    const vectors = await deps.vectors();
    return (registry, limit) => rankPolicyActionsByEmbedding(registry, query, vector, vectors, limit);
  } catch (err) {
    warn('Policy vectors unavailable — policy list ranks by word overlap (t/2895)', err, deps.debateId);
    return undefined;
  }
}

/** For a caller that embeds by id (the desktop: stored vectors are returned for known ids): the registry's vectors as a map. */
export async function policyVectorsById(
  registry: readonly { id: string; action: string }[],
  embed: (texts: string[], ids: string[]) => Promise<number[][]>,
): Promise<PolicyVectors> {
  const vectors = await embed(registry.map(p => p.action), registry.map(p => p.id));
  return Object.fromEntries(registry.map((p, i) => [p.id, vectors[i] ? { vector: vectors[i] } : undefined]));
}
