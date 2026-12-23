// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The built-in AI topic's own wording values that the platform needs before the AI pack's wording file is written (t/2752): the readers of
 * `ai-usages.json` use them as the logged fallback for the built-in topic (phase 3 rule 3). The AI pack file carries the same text.
 */

/**
 * `campWorldview` (t/2912): the phrase after each camp's name in the bdi-decomposition system message, character for character from
 * `ai-usages.json` `enrichment.situation-bdi-decomposition` as it stood on 2026-12-22.
 */
export const BUILTIN_AI_CAMP_WORLDVIEW: Readonly<Record<'accelerationist' | 'safetyist' | 'skeptic', string>> = Object.freeze({
  accelerationist: 'capability growth, scaling, transformative upside',
  safetyist: 'alignment, catastrophic/existential risk, deployment caution',
  skeptic: 'immediate harms, institutional capture, labor/bias, accountability',
});
