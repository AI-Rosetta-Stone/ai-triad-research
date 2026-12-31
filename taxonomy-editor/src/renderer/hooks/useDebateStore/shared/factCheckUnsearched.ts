// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3418: the app's copy of the engine's rule (`gapAndDrift.ts` `recordedAsUnsearched`, t/3397). A check with no query and no
// source rests on the model's memory, so the claim is `unverifiable` and its strength and scoring method stay as they were. The
// model's answer is kept under its own name, never as evidence. `web_search_used` can't decide this: any returned text set it.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { ArgumentNetworkNode } from '@lib/debate/types';
import { formatFactCheckContent } from './factCheckFormat';
import { patchAnNode } from './anNodePatch';

/** The engine's words; a test keeps the two the same. */
export const NOT_SEARCHED = 'No web search ran, so this claim is not checked.';

/** t/3612: shown under NOT_SEARCHED when it was a key that stopped the search (Design's words). */
export const NEEDS_SEARCH_KEY = 'To search the web, fact checks need a working Gemini or Tavily key (Settings → API Keys).';

/** t/3938: a draft debate never searches the web (`draftConfinement`), so the card says that is why. */
export const SEARCH_OFF_FOR_DRAFT = 'Web search is off for a debate on your own draft: the app can\u2019t yet make sure a search stays with the AI company you chose.';

export function recordUnsearched(
  claim: Pick<ArgumentNetworkNode, 'id' | 'text'>, modelAnswer: string, model: string | undefined, debateId: string,
  get: () => any, set: (partial: any) => void, why?: string,
): boolean {
  const explanation = why ? `${NOT_SEARCHED} ${why}` : NOT_SEARCHED;
  getGlobalRecorder()?.record({ type: 'ai.fallback', component: 'debate-store', level: 'warn', debate_id: debateId, message: `Fact check ran no web search; recorded unverifiable. claim=${claim.id} model=${model}` });
  console.warn(`WARN fact check ran no web search; recorded unverifiable. claim=${claim.id}`);
  if (!patchAnNode(get, set, claim, { verification_status: 'unverifiable', verification_evidence: explanation })) return false; // t/3528
  get().addTranscriptEntry?.({
    type: 'fact-check',
    speaker: 'system',
    content: formatFactCheckContent(claim.text, explanation),
    taxonomy_refs: [],
    metadata: {
      fact_check: { verdict: 'unverifiable', explanation, checked_text: claim.text, model_answer: modelAnswer, web_search_used: false, target_an_id: claim.id, ...(why === SEARCH_OFF_FOR_DRAFT ? { search_off: why } : {}) },
    },
  });
  return true;
}
