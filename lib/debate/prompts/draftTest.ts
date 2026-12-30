// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The debaters' prompts in a Test my draft debate (t/3792). A separate path from the debate turn prompts (t/3776#7).
// The wording is the Comp-Linguist's candidate (research/comp-linguist/scratch/t3776/test-my-draft-wording.md). The PI
// approved it (D-334). Nothing a user can reach may run it until the last test passes (t/3810). Browser-safe.

import { NO_ANECDOTE_RULE } from './shared-instructions.js';
import { formatEpistemicStance, formatValueHierarchy } from './shared-helpers.js';
import type { PovInfo } from '../types/synthesis.js';

const HOLD = 'Hold your usual position; you are not assigned to attack the draft or to defend it.';
const CLOSE = `Do not invent an objection, and do not praise the draft. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.`;
const OPPOSE = `Would you oppose this part because of what it does? Answer "objection" only if, holding your position, you would argue against this part as written. Answer "condition" if you would accept it only on a stated condition. Otherwise answer "none" in one sentence and add nothing to that answer. A gap in the wording is not by itself an objection.`;

const DRAFT_TEST_TASKS = {
  first: (n: string): string => `PURPOSE: TEST A DRAFT. You are examining part ${n} of someone's draft, quoted below. ${HOLD} Answer two separate questions.
1. ${OPPOSE}
   - If you object or set a condition, quote the words concerned and say in one or two sentences what goes wrong.
   - Say what change to the text would remove your objection (new wording, or a named mechanism) and what that change would cost.
   - Say what kind of outside critic would raise it. Name kinds, never a real organisation or person.
   - Keep this answer under 150 words.
2. Drafting notes. Separately, list at most two places where the wording is unclear, incomplete or inconsistent in a way any careful reader might flag, whatever their view. Quote the words. These do not count as opposition. If there are none, list none.
   - Say which kind each note is: "contradiction" (the part says two things that cannot both hold, or conflicts with another part of the draft), "impossible" (it requires something that cannot be done as written), "nobody named" (it requires something to be done and names no one to do it), or "unclear" (anything else).
Do not invent an objection or a note, and do not praise the draft. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.`,

  firstFixed: (n: string): string => `PURPOSE: TEST A DRAFT. You are examining part ${n} of someone's draft, quoted below. ${HOLD}
${OPPOSE}
   - The author has said this part cannot change, so propose no new wording. If you object or set a condition, quote the words concerned and say what the strongest form of your objection is.
   - Say what an honest reply to it would be, in the author's place, and what that reply leaves unanswered.
   - Say what kind of outside critic would raise it. Name kinds, never a real organisation or person.
   - Keep this answer under 150 words.
${CLOSE}`,

  later: (n: string): string => `PURPOSE: TEST A DRAFT, LATER ROUND. You have given your first reading of part ${n}. Below are the part again and a numbered list of the problems and proposed changes that all debaters have raised so far. ${HOLD}
1. For each proposed change on the list that is not your own, answer "accept" or "object". "Accept" means the change deals with its problem well enough that, holding your position, you would no longer oppose the part on that point. If you object, say in one or two sentences what the change gets wrong, or what it would cost that its proposer did not say.
2. For each problem you raised yourself: if a change on the list would remove it, say which. If none would, say what is still missing.
3. Add a new problem or a new change only if it is not already on the list in other words. For a new problem, quote the words of the part it concerns, say what goes wrong, and say what kind of outside critic would raise it. For a new change, say which problem it answers and what it would cost. A new change may be one that answers an objection made to an earlier change. If you have nothing new, add nothing.
Do not accept a change to be agreeable, and do not object to one because of who proposed it. Do not repeat your first reading, and do not praise the draft. Keep your answer under 150 words. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.`,

  laterFixed: (n: string): string => `PURPOSE: TEST A DRAFT, LATER ROUND. You have given your first reading of part ${n}, which the author has said cannot change. Below are the part again and a numbered list of the objections all debaters have raised so far, each with the honest reply its own debater wrote in the author's place. ${HOLD}
1. For each objection on the list that is not your own, say whether the reply given answers it: "answers it" or "does not". If it does not, say in one or two sentences what it leaves open. If you can give a better honest reply, give it.
2. Add a new objection only if it is not already on the list in other words. Quote the words of the part it concerns, and give the honest reply and what that reply leaves unanswered.
Propose no new wording for the part. Do not call a reply good to be agreeable. Do not repeat your first reading, and do not praise the draft. Keep your answer under 150 words. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.`,
};

export type DraftTurnKind = keyof typeof DRAFT_TEST_TASKS;

// The reply fields agreed on t/3776#26. Code writes the statement the reader sees from them.
const FIELDS: Record<DraftTurnKind, string> = {
  first: `{"position":"objection|condition|none","problems":[{"quote":"","what_goes_wrong":"","critic":""}],"fixes":[{"problem":"N1","change":"","cost":""}],"notes":[{"quote":"","note":"","kind":"contradiction|impossible|nobody_named|unclear"}],"taxonomy_ids":[]}`,
  firstFixed: `{"position":"objection|condition|none","problems":[{"quote":"","what_goes_wrong":"","critic":"","reply":"","unanswered":""}],"taxonomy_ids":[]}`,
  later: `{"verdicts":[{"fix":"F1","answer":"accept|object","reason":""}],"new_problems":[{"quote":"","what_goes_wrong":"","critic":""}],"new_fixes":[{"problem":"X1 or N1","change":"","cost":""}],"own":[{"problem":"X1","removed_by":"F1, or empty","missing":""}],"taxonomy_ids":[]}`,
  laterFixed: `{"verdicts":[{"problem":"X1","answer":"answers_it|does_not","leaves_open":"","better_reply":""}],"new_problems":[{"quote":"","what_goes_wrong":"","critic":"","reply":"","unanswered":""}],"taxonomy_ids":[]}`,
};

/** What the debaters get from the soul file (t/3776#33): values, how they reason, boundaries. Not voice or personality. */
export type SoulValues = Pick<PovInfo, 'value_hierarchy' | 'epistemic_stance' | 'boundaries'>;

const listed = (entries: string[]): string => entries.map(e => `- ${e}`).join('\n');

/** The soul block, with boundary headings of its own: 'never concede' would make a debater refuse every fix. */
export function draftSoulBlock(soul: SoulValues): string {
  return `=== YOUR VALUES AND HOW YOU REASON ===
${formatValueHierarchy(soul.value_hierarchy).trim()}

${formatEpistemicStance(soul.epistemic_stance).trim()}

=== YOUR BOUNDARIES ===
FIXED POSITIONS (you hold these whatever the draft or another debater says):
${listed(soul.boundaries.hardcoded)}
DEFAULT POSITIONS (your starting view; you may move on one if you are given evidence, and then say what moved you):
${listed(soul.boundaries.softcoded)}
How these apply here: if a part of the draft, or a change another debater proposes, crosses one of these positions, object and say which position it crosses. They are not a reason to object to a part, or to refuse a change, that does not cross one.`;
}

export interface DraftTurnPrompt {
  kind: DraftTurnKind;
  /** 'P2' is shown to the debater as part 2. */
  partId: string;
  /** Who is debating: the camp's usual name and stance line. */
  viewpoint: string;
  draft: string;
  part: string;
  soul: SoulValues;
  /** The camp's taxonomy context, as other turns get it. */
  grounding: string;
  /** What earlier parts raised, written by code. Empty for the first part debated. */
  earlier: string;
  /** Later rounds: the numbered list, as it stood when the round began. */
  list?: string;
}

export function draftTurnPrompt(p: DraftTurnPrompt): string {
  const section = (title: string, body: string): string => (body.trim() ? `\n\n=== ${title} ===\n${body}\n=== END ${title} ===` : '');
  return `${p.viewpoint}
${NO_ANECDOTE_RULE}

${draftSoulBlock(p.soul)}${section('TAXONOMY CONTEXT', p.grounding)}${section('THE WHOLE DRAFT (background)', p.draft)}${section('EARLIER PARTS', p.earlier)}

${DRAFT_TEST_TASKS[p.kind](p.partId.replace(/^P/, ''))}${section('THE PART', p.part)}${section('THE LIST SO FAR', p.list ?? '')}

Reply with one JSON object and nothing else, in this shape. Quotes are copied word for word from the part. taxonomy_ids are ids shown in the taxonomy context above; do not invent one.
${FIELDS[p.kind]}`;
}

// The first look at the whole draft (t/3791), section 0 of the approved page. Its answers order the agenda and feed a
// preview; no part is skipped on them.
const FIRST_LOOK_TASK = `PURPOSE: TEST A DRAFT, FIRST LOOK. Below is someone's whole draft, cut into numbered parts. Hold your usual position; you are not assigned to attack the draft or to defend it. For EACH part give one answer:
- "objection": holding your position, you would argue against this part as written;
- "condition": you would accept it only on a stated condition;
- "none": you would not oppose it. A gap in the wording is not by itself an objection.
For an objection or a condition, say in one or two sentences what you would need: what would have to change, or what condition would have to hold. For "none", add nothing.
Answer for every part. Do not object for the sake of objecting, and do not pass a part to be agreeable. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answers you would give if the author were not reading.`;

export function draftFirstLookPrompt(p: Pick<DraftTurnPrompt, 'viewpoint' | 'soul' | 'grounding'> & { numberedParts: string }): string {
  const section = (title: string, body: string): string => (body.trim() ? `\n\n=== ${title} ===\n${body}\n=== END ${title} ===` : '');
  return `${p.viewpoint}
${NO_ANECDOTE_RULE}

${draftSoulBlock(p.soul)}${section('TAXONOMY CONTEXT', p.grounding)}

${FIRST_LOOK_TASK}${section('THE DRAFT, IN PARTS', p.numberedParts)}

Reply with one JSON object and nothing else, in this shape, with one entry for every part. taxonomy_ids are ids shown in the taxonomy context above; do not invent one.
{"parts":[{"part":1,"answer":"objection|condition|none","need":""}],"taxonomy_ids":[]}`;
}
