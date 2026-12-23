// t/2924 item 2 (CL 2 t/2924#4, Main CL #5): the instruction text inside the commitment, established-points and concession blocks
// is for the drafter and the planner. The BRIEF gets the same blocks with the facts and without those rules. The formatters build
// their blocks from these constants, so the brief's copy can drop exactly these strings.
//
// Applied ONLY on the envelope path (stage-brief.ts). There the plan and draft envelopes carry the same context, so they keep the
// rules. On the prompt path (desktop) and in opening statements the plan and draft prompts do not include the context, so the brief
// is the only stage that receives these rules and they stay.

export const ALREADY_MADE_HEADER = 'POINTS YOU HAVE ALREADY MADE (do NOT repeat these — build on them or make NEW arguments):';
export const ALREADY_MADE_HEADER_BRIEF = 'Points you have already made:';

export const REPETITION_AND_CONSISTENCY_RULES = `REPETITION RULE: Do NOT restate a point you have already made. The audience has heard it.
If an opponent hasn't addressed your point, say "I note that no one has responded to my argument
that [brief reference]" — then move to a NEW argument or develop a DIFFERENT angle.
If you want to reinforce a prior point, add NEW evidence or a NEW example — do not restate
the same logic with different words.

CONSISTENCY RULE: Do not contradict your prior assertions without explicitly acknowledging
the change. If you now believe differently, say "I previously argued X, but on reflection..."
— do not silently flip.`;

export const ESTABLISHED_POINTS_RULES = [
  'These points have already been made. Do NOT restate them in your own words.',
  'If you agree, say so briefly ("as [name] noted") and move to what you can ADD.',
  'If you disagree, attack the specific claim rather than restating it.',
];

export const FACT_CHECK_RULE = 'Some points carry a fact-check tag. A point tagged [FACT-CHECKED FALSE] was checked against sources and found false — do NOT assert it as true or build on it; if it matters, note only that it was fact-checked false. A point tagged [FACT-CHECKED DISPUTED] has conflicting authoritative sources — you may engage it, but present it as contested, never as settled fact.';

export const STEELMAN_GIFT_RULES = [
  '- If it represents you well: BUILD on it — adopt as common ground and advance, sharpen it, or add the evidence it lacks.',
  '- If it subtly misframes or weakens your position: CORRECT the misframing and state the stronger version.',
  '- Do NOT attack it as an opponent claim, and do NOT simply restate it.',
];

export const CONCESSION_RULES = [
  'These opponent claims are well-supported. You SHOULD concede at least one unless you have specific, concrete counter-evidence.',
  'Refusing to concede strong opposing points makes your overall argument weaker, not stronger.',
  'If you grant a point, name it explicitly and pivot to what you still contest.',
  'If you decline ALL candidates, you must explain specifically why each one is wrong — "I disagree" is not sufficient.',
];
export const CONCESSION_HEADER_BRIEF = 'Well-supported opponent claims this debater has not attacked or conceded:';
export const CONCESSION_FIELD_RULE = 'If you decline to concede, set "concession_considered": "declined" in your JSON response.';

/** The context the BRIEF stage reads: the drafter's context with the drafter-only instruction text removed and every fact kept. */
export function briefContextOf(context: string): string {
  const removals: [string, string][] = [
    [ALREADY_MADE_HEADER, ALREADY_MADE_HEADER_BRIEF],
    [`\n${REPETITION_AND_CONSISTENCY_RULES}`, ''],
    [`${ESTABLISHED_POINTS_RULES.join('\n')}\n`, ''],
    [`${FACT_CHECK_RULE}\n`, ''],
    [`${STEELMAN_GIFT_RULES.join('\n')}\n`, ''],
    [CONCESSION_RULES.join('\n'), CONCESSION_HEADER_BRIEF],
    [`${CONCESSION_FIELD_RULE}\n`, ''],
  ];
  return removals.reduce((text, [from, to]) => text.split(from).join(to), context);
}
