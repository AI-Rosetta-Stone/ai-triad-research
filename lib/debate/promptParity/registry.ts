// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The prompt modules the parity test covers (t/1952): every file in lib/debate/prompts/ that is not a test, plus envelopes.ts. A new prompt file is
 * not in this list until someone adds it here, and the test fails until they do (it lists the directory).
 *
 * Each module has a cases file (`cases/<module>.ts`) exporting `cases` (one entry per function export, or several per camp/flag as
 * `<module>.<export>@<variant>`) and `excluded` (an export that is not a prompt, with the reason). Non-function exports (prompt constants) are
 * snapshotted automatically.
 */

import type { CaseMap } from './harness.js';

export interface ModuleCases {
  cases: CaseMap;
  /** Export name -> why it is not a prompt (state setters, parsers). Never a way to skip a builder. */
  excluded: Record<string, string>;
}

/** module name -> loader of the real module (the prompt text) and of its cases. */
export const MODULES: Record<string, { load: () => Promise<Record<string, unknown>>; cases: () => Promise<ModuleCases> }> = {
  debateTitle: { load: () => import('../prompts/debateTitle.js'), cases: () => import('./cases/debateTitle.js') },
  editPass: { load: () => import('../prompts/editPass.js'), cases: () => import('./cases/editPass.js') },
  leadIn: { load: () => import('../prompts/leadIn.js'), cases: () => import('./cases/leadIn.js') },
  glossary: { load: () => import('../prompts/glossary.js'), cases: () => import('./cases/glossary.js') },
  inquiry: { load: () => import('../prompts/inquiry.js'), cases: () => import('./cases/inquiry.js') },
  moderator: { load: () => import('../prompts/moderator.js'), cases: () => import('./cases/moderator.js') },
  narrative: { load: () => import('../prompts/narrative.js'), cases: () => import('./cases/narrative.js') },
  opening: { load: () => import('../prompts/opening.js'), cases: () => import('./cases/opening.js') },
  reflection: { load: () => import('../prompts/reflection.js'), cases: () => import('./cases/reflection.js') },
  reflectionTagCheck: { load: () => import('../prompts/reflectionTagCheck.js'), cases: () => import('./cases/reflectionTagCheck.js') },
  reflectionReview: { load: () => import('../prompts/reflectionReview.js'), cases: () => import('./cases/reflectionReview.js') },
  reflectionOperations: { load: () => import('../prompts/reflectionOperations.js'), cases: () => import('./cases/reflectionOperations.js') },
  reflectionScoped: { load: () => import('../prompts/reflectionScoped.js'), cases: () => import('./cases/reflectionScoped.js') },
  reflectionSections: { load: () => import('../prompts/reflectionSections.js'), cases: () => import('./cases/reflectionSections.js') },
  'shared-helpers': { load: () => import('../prompts/shared-helpers.js'), cases: () => import('./cases/shared-helpers.js') },
  'shared-instructions': { load: () => import('../prompts/shared-instructions.js'), cases: () => import('./cases/shared-instructions.js') },
  state: { load: () => import('../prompts/state.js'), cases: () => import('./cases/state.js') },
  leadImagePhrases: { load: () => import('../prompts/leadImagePhrases.js'), cases: () => import('./cases/leadImagePhrases.js') },
  roundTitles: { load: () => import('../prompts/roundTitles.js'), cases: () => import('./cases/roundTitles.js') },
  synthesis: { load: () => import('../prompts/synthesis.js'), cases: () => import('./cases/synthesis.js') },
  'topic-crux': { load: () => import('../prompts/topic-crux.js'), cases: () => import('./cases/topic-crux.js') },
  'turn-pipeline': { load: () => import('../prompts/turn-pipeline.js'), cases: () => import('./cases/turn-pipeline.js') },
  turn: { load: () => import('../prompts/turn.js'), cases: () => import('./cases/turn.js') },
  envelopes: { load: () => import('../envelopes.js'), cases: () => import('./cases/envelopes.js') },
  argumentNetworkPrompts: { load: () => import('../argumentNetwork/prompts.js'), cases: () => import('./cases/argumentNetworkPrompts.js') },
  documentAnalysis: { load: () => import('../documentAnalysis.js'), cases: () => import('./cases/documentAnalysis.js') },
  turnValidatorRepair: { load: () => import('../turnValidator/repair.js'), cases: () => import('./cases/turnValidatorRepair.js') },
  topicCritique: { load: () => import('../topicCritique.js'), cases: () => import('./cases/topicCritique.js') },
  researchBrief: { load: () => import('../researchBrief.js'), cases: () => import('./cases/researchBrief.js') },
  researchPlans: { load: () => import('../researchPlans.js'), cases: () => import('./cases/researchPlans.js') },
};

/** Prompt sources outside prompts/ that A3 added (t/2746). Keep this separate from MODULES so dropping a registration fails coverage. */
export const EXTRA_PROMPT_MODULES = ['argumentNetworkPrompts', 'documentAnalysis', 'turnValidatorRepair', 'topicCritique', 'researchBrief', 'researchPlans'] as const;

/** Module files that hold prompt text, by name (the directory listing the test compares with MODULES). */
export const PROMPT_DIR_MODULES = Object.keys(MODULES).filter(m => m !== 'envelopes' && !(EXTRA_PROMPT_MODULES as readonly string[]).includes(m));
