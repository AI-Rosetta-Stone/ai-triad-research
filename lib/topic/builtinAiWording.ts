// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The built-in AI topic's own wording values that the platform needs before the AI pack's wording file is written (t/2752): the readers of
 * `ai-usages.json` use them as the logged fallback for the built-in topic (phase 3 rule 3). The AI pack file carries the same text.
 */

import { BUILTIN_AI_MANIFEST } from './builtinAi.js';

/**
 * `campWorldview` (t/2912): the phrase after each camp's name in the bdi-decomposition system message, character for character from
 * `ai-usages.json` `enrichment.situation-bdi-decomposition` as it stood on 2026-12-22.
 */
export const BUILTIN_AI_CAMP_WORLDVIEW: Readonly<Record<'accelerationist' | 'safetyist' | 'skeptic', string>> = Object.freeze({
  accelerationist: 'capability growth, scaling, transformative upside',
  safetyist: 'alignment, catastrophic/existential risk, deployment caution',
  skeptic: 'immediate harms, institutional capture, labor/bias, accountability',
});

/** `domainShortName` (t/3105): without it the built-in AI topic would derive its domain phrase, and the prompts say the short form. */
export const BUILTIN_AI_DOMAIN_SHORT_NAME = 'AI';

/** The op-ed prompts' AI text (t/3272), character for character what they said before. PowerShell holds the same in `AIWordingFallback.ps1`. */
export const BUILTIN_AI_OPED_WORDING = Object.freeze({
  domainScope: Object.freeze({ 'op-ed-generation-system': 'the trajectory of artificial intelligence' }),
  workedExamples: Object.freeze({
    'op-ed-source-brief-actor-type': '- "actor_type": what KIND of actor that author is — one of "industry AI lab", "trade association", "public-interest advocacy group", "government agency", "academic researcher", "think tank", "individual commentator", or "other/unclear". Judge only from the text.',
  }),
});

/**
 * The wording a TypeScript caller gives `renderPromptTemplate`: the pack's slots, plus the built-in AI topic's own values where its pack has none (by id;
 * any other topic gets exactly its pack). The renderer takes no topic id, so the fallback is applied here, by the caller.
 */
export function builtinAiPromptWording(topicId: string, wording: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (topicId !== BUILTIN_AI_MANIFEST.topic.id) return wording;
  // A by-key slot is filled key by key: a pack that holds one key keeps the AI text of the others.
  const byKey = Object.fromEntries(Object.entries(BUILTIN_AI_OPED_WORDING).map(([id, own]) => [id, { ...own, ...(wording[id] as object | undefined) }]));
  return { domainShortName: BUILTIN_AI_DOMAIN_SHORT_NAME, ...wording, ...byKey };
}
