// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2895 (TL t/2895#36): one builder for the embedding rank of the policy list, used by the engine and the desktop, so both
// send debaters the same ordered list. The flag `network.policy_rank_embedding_enabled` is read here and nowhere else.

import { loadProvisionalWeights } from './phaseTransitions.js';
import { policyQueryText, rankPolicyActionsByEmbedding, selectPolicyActions, type PolicyRanker, type PolicyRankingRecord, type PolicySelection } from './policySelect.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { isRetiredPolicy } from '../policy/mergedPolicies.js';

export type PolicyVectors = Readonly<Record<string, { vector: number[] } | undefined>>;

export interface PolicyRankerDeps {
  /** The session's topic embedding, when setup computed one. */
  topicVector?: number[];
  /** Embeds the query when there is no stored topic embedding. */
  embedQuery: (query: string) => Promise<number[] | undefined>;
  /** The policy actions' vectors by id (the engine's embeddings map, or `policyVectorsById` on the desktop). */
  vectors: () => Promise<PolicyVectors>;
  debateId?: string;
  /** Called each time a list is built: store it with the turn (the injection manifest's `policy_ranking`). */
  onRank?: (record: PolicyRankingRecord) => void;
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

type Action = { id: string; action: string };

/**
 * The ranker for one turn's policy list: by embedding when the flag is on, else (or when the vectors cannot be read) by
 * word overlap with `query`. Either way it reports which rank it used.
 */
export async function buildPolicyRanker(query: string | undefined, deps: PolicyRankerDeps): Promise<PolicyRanker<Action>> {
  const byWords: PolicyRanker<Action> = (registry, limit) => ({ ...selectPolicyActions(registry, query, limit), ranking: { ranking: 'word_overlap' } });
  const rank = loadProvisionalWeights().network.policy_rank_embedding_enabled ? await embeddingRanker(query, deps) : undefined;
  return (registry, limit) => {
    const selection: PolicySelection<Action> = (rank ?? byWords)(registry, limit);
    if (selection.ranking) deps.onRank?.(selection.ranking);
    return selection;
  };
}

async function embeddingRanker(query: string | undefined, deps: PolicyRankerDeps): Promise<PolicyRanker<Action> | undefined> {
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

/** The debate topic fields the policy list is ranked against, and its stored embedding. */
export interface PolicyTopic { final?: string; title?: string; description?: string; background?: string; embedding?: number[] }

/**
 * t/3170: the one way the engine builds a debate's policy rank, for turns and for the synthesis, so the two cannot drift.
 */
export async function debatePolicyRanker(
  topic: PolicyTopic,
  deps: Omit<PolicyRankerDeps, 'topicVector'>,
): Promise<{ policyQuery: string; policyRanker: PolicyRanker<Action> }> {
  const policyQuery = policyQueryText([topic.final, topic.title, topic.description, topic.background]);
  return { policyQuery, policyRanker: await buildPolicyRanker(policyQuery, { ...deps, topicVector: topic.embedding }) };
}

/** The ten `pol-NNN: action` lines the synthesis is shown, from a debate's ranker; undefined when there is no registry. */
export function synthesisPolicyLines(all: readonly (Action & { status?: string })[], ranker: PolicyRanker<Action>): string[] | undefined {
  const registry = all.filter(p => !isRetiredPolicy(p));
  if (registry.length === 0) return undefined;
  return ranker(registry, 10).policies.map(p => `${p.id}: ${p.action}`);
}
