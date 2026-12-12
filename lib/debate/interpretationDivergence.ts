// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The pure parts of the interpretation-divergence batch script (computeInterpretationDivergence.ts), moved here so they can be tested: the script runs its
 * `main()` on import, so nothing in it could be imported (t/2064, phase 2 slice B4).
 */

import { cosineSimilarity } from './taxonomyRelevance.js';

export const POVS = ['accelerationist', 'safetyist', 'skeptic'] as const;

/**
 * Compute mean pairwise cosine distance across three POV embeddings.
 * Returns a value in [0, 1] where 0 = identical and 1 = orthogonal.
 */
export function computeDivergence(
  accEmbed: number[],
  safEmbed: number[],
  skpEmbed: number[],
): number {
  const dAccSaf = 1 - cosineSimilarity(accEmbed, safEmbed);
  const dAccSkp = 1 - cosineSimilarity(accEmbed, skpEmbed);
  const dSafSkp = 1 - cosineSimilarity(safEmbed, skpEmbed);
  return (dAccSaf + dAccSkp + dSafSkp) / 3;
}

/** The camps a cached embedding entry lacks (a partial entry from an interrupted run would crash cosineSimilarity). */
export function missingPovs(embs: Record<string, number[] | undefined>): string[] {
  return (['accelerationist', 'safetyist', 'skeptic'] as const).filter(p => !embs[p]?.length);
}
