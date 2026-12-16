// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The lead image pick with the phrase query (t/2364, PI D-188): the title cascade first (no model); only when it finds NO candidate, ONE capped model call
 * writes photographable phrases and the pick searches with them under the same ranking and licence rules. A refused, failed or empty phrase call leaves the
 * title cascade's no-match as the result (never a single-term fallback, never a failed debate). Callers use this in place of `pickAndStoreLeadImage`.
 */

import { pickAndStoreLeadImage, type PickDeps, type PickOutcome } from './leadImagePick.js';
import { runLeadImagePhrases, type LeadImagePhrasesInput, type LeadImagePhrasesResult } from './leadImagePhrases.js';

/** What the caller supplies for the phrase call: everything of `LeadImagePhrasesInput` except the title (the pick's own). */
export type PhraseCallDeps = Omit<LeadImagePhrasesInput, 'title'>;

export interface PickWithPhrasesOutcome extends PickOutcome {
  /** Present only when the phrase path was reached (the title cascade found nothing): the call's outcome, for the caller's spend accounting. */
  phraseCall?: LeadImagePhrasesResult;
}

export async function pickLeadImageWithPhrases(
  deps: PickDeps, input: { debateId: string; title: string; nodeLabels?: readonly string[] }, phrasing?: PhraseCallDeps,
): Promise<PickWithPhrasesOutcome> {
  const first = await pickAndStoreLeadImage(deps, input);
  // Only a genuine "nothing found" goes on: a failed search or download (quota, 5xx) is not a reason to spend, and a stored pick is done.
  if (first.attempt.outcome !== 'no-match' || !phrasing) return first;
  const phraseCall = await runLeadImagePhrases({ ...phrasing, title: input.title });
  if (phraseCall.outcome !== 'ok') return { ...first, phraseCall };
  const second = await pickAndStoreLeadImage(deps, { ...input, phrases: phraseCall.phrases });
  return { ...second, searches: first.searches + second.searches, phraseCall };
}
