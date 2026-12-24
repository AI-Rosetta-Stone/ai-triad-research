// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2442 (Design t/2442#2, t/2439 C): the research plan for one crux. The text is built by code (lib/debate/researchBrief, t/2441), from the raw synthesis
// crux the panel's view model does not carry, so it is built here, once per synthesis, and keyed by the crux number the panel shows (C1, C2, ...).
// t/2586 (Design t/2586#2): the plans of the Open questions and Next moves rows; the builders (lib/debate/researchPlans) work from the view the panel
// already has, so these wrap them and key the result the way the panel keys its rows.

import { buildResearchBrief, type ResearchBriefResult } from '@lib/debate/researchBrief';
import { buildOpenQuestionPlan, buildNextMovePlan } from '@lib/debate/researchPlans';
import type { NextMoveView, OpenQuestionView, SynthesisView } from '@lib/debate/synthesisView';
import type { SynthesisCrux } from '@lib/debate/types/synthesis';
import type { CampSlice } from '@lib/debate/campSlice';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const GEMINI_URL = 'https://gemini.google.com/app';
export const CLAUDE_URL = 'https://claude.ai/new';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasQuestion = (c: Record<string, unknown>): boolean => typeof c.question === 'string' && c.question.trim() !== '';

/** The plan (or the note saying why there is none) for each crux the panel lists, by its number. The panel numbers the synthesis's cruxes that are
 *  objects with a question, in order (`buildCruxes`); this walks the same list so C3 here is C3 there. `shown` is how many the panel lists: on a mismatch no
 *  plan is offered at all (a plan on the wrong crux is worse than none) and a WARN says so. */
export function researchPlansOf(synthesis: unknown, shown: number, camps: CampSlice): Map<string, ResearchBriefResult> {
  const plans = new Map<string, ResearchBriefResult>();
  const list = isRec(synthesis) && Array.isArray(synthesis.cruxes) ? synthesis.cruxes.filter(isRec).filter(hasQuestion) : [];
  if (list.length !== shown) {
    if (shown > 0) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'research-plan', level: 'warn', message: `Research plans: ${list.length} cruxes in the synthesis but ${shown} listed; no plan is offered`,
        error: { name: 'ResearchPlanMismatch', message: 'crux count mismatch', stack: '' },
      });
    }
    return plans;
  }
  list.forEach((c, i) => { plans.set(`C${i + 1}`, buildResearchBrief(c as unknown as SynthesisCrux, camps)); });
  return plans;
}

/** t/2586: the plan (or the note that says why there is none) for each open question, keyed by the id the panel shows (Q1, Q2, ...). */
export function openQuestionPlansOf(view: SynthesisView, camps: CampSlice): Map<string, ResearchBriefResult> {
  const plans = new Map<string, ResearchBriefResult>();
  for (const q of view.openQuestions) plans.set(q.id, buildOpenQuestionPlan(view, q, camps));
  return plans;
}

/** t/2586: the plan for each next move, keyed by the move's kind (the panel keys its cards by it). */
export function nextMovePlansOf(view: SynthesisView, camps: CampSlice): Map<string, ResearchBriefResult> {
  const plans = new Map<string, ResearchBriefResult>();
  for (const m of view.nextMoves) plans.set(m.kind, buildNextMovePlan(view, m, camps));
  return plans;
}
