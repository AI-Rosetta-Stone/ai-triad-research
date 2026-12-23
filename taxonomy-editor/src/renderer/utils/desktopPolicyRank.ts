// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2895: the desktop's policy-list options. It ranks through the same builder as the engine (lib/debate/policyRanker.ts), with the bridge's embeddings as the
// deps, and writes which rank the turn used on its injection manifest. The flag is read inside the builder, never here.

import { api } from '@bridge';
import { buildPolicyRanker, policyVectorsById } from '@lib/debate/policyRanker';
import type { PolicyRef, TaxonomyContext, ContextInjectionManifest } from '@lib/debate/taxonomyContext';
import type { PolicyRanker } from '@lib/debate/policySelect';
import type { DebateSession } from '../types/debate';
import { debatePolicyQuery } from './debatePolicyQuery';

// One load of the policy vectors per page (TL, #8377): in the hosted app every load is megabytes over HTTP, and the vectors do not change during a
// debate. Keyed by id and action text, so an edited policy is embedded again. A turn that starts while a load runs waits for it; a failed load is not kept.
const policyVectorCache = new Map<string, Promise<number[] | undefined>>();

async function cachedPolicyEmbeddings(texts: string[], ids: string[]): Promise<number[][]> {
  const keys = ids.map((id, i) => JSON.stringify([id, texts[i]]));
  const missing = keys.flatMap((key, i) => (policyVectorCache.has(key) ? [] : [i]));
  if (missing.length > 0) {
    const load = api.computeEmbeddings(missing.map(i => texts[i]), missing.map(i => ids[i])).then(r => r.vectors);
    missing.forEach((i, k) => {
      const key = keys[i];
      const entry = load.then(
        vectors => { if (!vectors[k]) policyVectorCache.delete(key); return vectors[k]; },
        (err: unknown) => { policyVectorCache.delete(key); throw err; }, // the ranker records it and ranks by word overlap (lib/debate/policyRanker.ts)
      );
      policyVectorCache.set(key, entry);
    });
  }
  // A policy with no vector stays a hole: policyVectorsById counts it as missing.
  return await Promise.all(keys.map(key => policyVectorCache.get(key))) as number[][];
}

/** Test hook. */
export function __resetPolicyVectorCacheForTests(): void { policyVectorCache.clear(); }

type TurnContext = Pick<TaxonomyContext, 'policyRegistry'> & { injectionManifest?: unknown };

export async function desktopPolicyOptions(
  debate: Pick<DebateSession, 'topic' | 'id'> | null | undefined,
  ctx: TurnContext,
): Promise<{ policyQuery: string | undefined; policyRanker: PolicyRanker<PolicyRef> }> {
  const policyQuery = debatePolicyQuery(debate);
  const policyRanker = await buildPolicyRanker(policyQuery, {
    topicVector: debate?.topic.embedding,
    embedQuery: q => api.computeQueryEmbedding(q).then(r => r.vector),
    vectors: () => policyVectorsById(ctx.policyRegistry ?? [], cachedPolicyEmbeddings),
    debateId: debate?.id,
    onRank: record => { const manifest = ctx.injectionManifest as ContextInjectionManifest | undefined; if (manifest) manifest.policy_ranking = record; },
  }) as PolicyRanker<PolicyRef>;
  return { policyQuery, policyRanker };
}
