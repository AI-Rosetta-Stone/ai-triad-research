// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The pure parts of the interpretation-divergence batch script (computeInterpretationDivergence.ts), moved here so they can be tested: the script runs its
 * `main()` on import, so nothing in it could be imported (t/2064, phase 2 slice B4).
 */

import { cosineSimilarity } from './taxonomyRelevance.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

/**
 * Compute the mean pairwise cosine distance across the camps' embeddings of a topic, the pairs taken in declared camp order (i before j) and added in that order.
 * Returns a value in [0, 1] where 0 = identical and 1 = orthogonal. For the three AI camps this is exactly (acc-saf + acc-skp + saf-skp) / 3.
 */
export function computeDivergenceIn(ctx: TopicContext, embeddingsByCamp: Record<string, number[]>): number {
  const keys = ctx.campKeys;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      sum += 1 - cosineSimilarity(embeddingsByCamp[keys[i]], embeddingsByCamp[keys[j]]);
      pairs++;
    }
  }
  return pairs === 0 ? 0 : sum / pairs;
}

/** The camps of the topic that a cached embedding entry lacks (a partial entry from an interrupted run would crash cosineSimilarity), in camp order. */
export function missingCampsIn(ctx: TopicContext, embs: Record<string, number[] | undefined>): string[] {
  return ctx.campKeys.filter(p => !embs[p]?.length);
}

/** The camp keys of the built-in AI topic. @deprecated [topic-wrapper] Reads the built-in AI context; use ctx.campKeys. */
export const POVS = BUILTIN_AI_CONTEXT.campKeys as unknown as readonly ['accelerationist', 'safetyist', 'skeptic'];

/** @deprecated [topic-wrapper] Reads the built-in AI context; use computeDivergenceIn(ctx, embeddingsByCamp). */
export function computeDivergence(accEmbed: number[], safEmbed: number[], skpEmbed: number[]): number {
  const [a, b, c] = BUILTIN_AI_CONTEXT.campKeys;
  return computeDivergenceIn(BUILTIN_AI_CONTEXT, { [a]: accEmbed, [b]: safEmbed, [c]: skpEmbed });
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use missingCampsIn(ctx, embs). */
export function missingPovs(embs: Record<string, number[] | undefined>): string[] {
  return missingCampsIn(BUILTIN_AI_CONTEXT, embs);
}
