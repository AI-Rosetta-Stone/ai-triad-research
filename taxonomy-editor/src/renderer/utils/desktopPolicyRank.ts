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

type TurnContext = Pick<TaxonomyContext, 'policyRegistry'> & { injectionManifest?: unknown };

export async function desktopPolicyOptions(
  debate: Pick<DebateSession, 'topic' | 'id'> | null | undefined,
  ctx: TurnContext,
): Promise<{ policyQuery: string | undefined; policyRanker: PolicyRanker<PolicyRef> }> {
  const policyQuery = debatePolicyQuery(debate);
  const policyRanker = await buildPolicyRanker(policyQuery, {
    topicVector: debate?.topic.embedding,
    embedQuery: q => api.computeQueryEmbedding(q).then(r => r.vector),
    vectors: () => policyVectorsById(ctx.policyRegistry ?? [], (texts, ids) => api.computeEmbeddings(texts, ids).then(r => r.vectors)),
    debateId: debate?.id,
    onRank: record => { const manifest = ctx.injectionManifest as ContextInjectionManifest | undefined; if (manifest) manifest.policy_ranking = record; },
  }) as PolicyRanker<PolicyRef>;
  return { policyQuery, policyRanker };
}
