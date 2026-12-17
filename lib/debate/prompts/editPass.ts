// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateAudience } from '../types.js';
import { AUDIENCE_GRADE_TARGET } from './shared-helpers.js';

/** t/2342: the one rule added to the edit pass's hard constraints when the draft opens with a lead-in sentence (text for Comp-Linguist's review). */
export const LEAD_IN_EDIT_RULE = `- The turn may open with a short lead-in sentence that says how it uses an earlier point (it starts with a form such as "Adopting the other debater's point that", "Building on my point that", "Refining" or "Disputing"). KEEP that sentence's opening form and the point it names; you may simplify the other words in it, but do not rephrase it into a different kind of opening.`;

/** The rule as its own line (so `readabilityEditPassPrompt` keeps its complexity budget); empty when the draft has no lead-in to keep. */
const leadInRuleLine = (keep?: boolean): string => (keep ? `\n${LEAD_IN_EDIT_RULE}` : '');

export function readabilityEditPassPrompt(
  draft: string,
  audience: DebateAudience,
  violations: string,
  /** t/2342: the turn opens with a lead-in sentence (the `statementLeadIn` option); the edit must keep its form. Absent or false: the prompt is unchanged. */
  keepLeadIn?: boolean,
): string {
  const { target, ceiling } = AUDIENCE_GRADE_TARGET[audience];
  const audienceLabel = audience.replace(/_/g, ' ');
  const leadInRule = leadInRuleLine(keepLeadIn);

  return `You are a copy editor preparing an AI-debate turn for a ${audienceLabel} reader. The argument, the debater's position, every concession/rebuttal move, and every fact are FINAL and correct. Your ONLY job is to make it readable at the target level WITHOUT changing what it argues, its debate moves, or its voice.

THE TURN:
${draft}

MEASURED PROBLEMS:
${violations}

RULES:
- Reading level: target Flesch-Kincaid grade ~${target} (ceiling ${ceiling}).
- VOCABULARY IS THE MAIN FIX: replace polysyllabic/abstract/jargon words with plain equivalents; de-nominalize ("regulators decided", not "the regulatory decision"); a technical term only when load-bearing, defined in the same sentence on first use.${audience === 'policymakers' ? ' POLICYMAKERS ESPECIALLY: every verb-derived noun ("implementation", "enforcement", "facilitation", "feasibility", "utilization") is a suspect — try the verb form or a shorter noun. Prefer two-syllable words over four-syllable ones.' : ''}
- Sentences: no sentence over 30 words; one idea per sentence; split multi-claim sentences.
- Paragraphs: no wall of text; one point per paragraph.

HARD CONSTRAINTS (violating any is worse than leaving the draft):
- Do NOT change the position, the argument, any claim, number, name, or quote.
- Do NOT remove or alter debate MOVES: concessions, steelmans, rebuttals, crux engagement, the disagreement register. These drive the calibration signals, preserve them exactly.
- Do NOT introduce "Furthermore," "Moreover," "In conclusion," "Ultimately," "It is important to note."
- Keep length within ~10% (do not cut content); if the draft is pathologically long (>2x the turn's word budget), flag via edit_notes, do not silently truncate.${leadInRule}

Return ONLY JSON (no markdown, no code fences):
{"statement": "<edited turn>", "changed": <bool>, "edit_notes": "<one sentence>"}`;
}
