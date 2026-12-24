// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2586 (parent t/2439; Comp-Linguist's templates analyses/t2586/research-plan-templates.md v1.0, stipulated, one agent author): the research plan for an
 * OPEN QUESTION and for a NEXT MOVE of the debate report, assembled by code from the view the report already shows. No model call, now or at click time. Pure.
 * Same rules as the crux brief (researchBrief.ts): quotes are whitespace-normalised and clipped to 60 words at a sentence end, no ids, no model names, no camp names.
 *
 * Open question: a plan only when it is tied to an EMPIRICAL disagreement (the question's own words cannot say whether data can settle it; the linked
 * disagreement's type can). Tied to a VALUES or DEFINITIONAL one, or to none: a note and no plan. Not a yes/no framing.
 * Next move: one of three fixed tasks by type (measure / define / name the trade-off). The VALUES plan asks for a structured analysis and says it decides nothing.
 * The disagreements are quoted by their own questions, never by `D1`; the body only when it is a real sentence from the synthesis, not a resolvability label.
 */

import type { DisputeTypeKey, NextMoveView, OpenQuestionView, SynthesisView } from './synthesisView.js';
import type { CampSlice } from './campSlice.js';
import {
  between, clipField, countWords, normalise, HOW_TO_SEARCH, PITFALLS, PROVENANCE, NOTE_VALUES, NOTE_DEFINITIONAL,
  type ResearchBriefResult,
} from './researchBrief.js';

export type ResearchPlanResult = ResearchBriefResult;

export const NOTE_OQ_UNLINKED = 'This question is not tied to a disagreement in the debate, so it is not clear whether data can settle it. No research plan is offered.';

export const NOTE_OQ_UNTYPED = 'The disagreement this question belongs to has no recorded type, so it is not clear whether data can settle it. No research plan is offered.';

/** At most this many words of a topic label are quoted. */
export const THEME_MAX_WORDS = 12;
/** At most this many disagreements are quoted in a next-move plan. */
export const NEXT_MOVE_MAX_DISPUTES = 3;
/** A next-move body counts as a sentence of the synthesis from this many words (the three resolvability labels are shorter). */
export const NEXT_MOVE_BODY_MIN_WORDS = 6;

// ── Open question (template section 1.3) ────────────────────────────────────

const openQuestionTask = (camps?: CampSlice): string => `You are helping me research one open question that came out of a debate ${between(camps)} and was left unanswered. Work only on the question below. Do not argue a side.`;
const OQ_QUESTION_NOTE = 'This is an open question, not necessarily a yes/no question. Before any search, restate it as one precise question, write operational definitions of its key terms (what would count as an instance and what would not), and say whether you are treating it as a historical claim, a present-tense claim or a forward-looking prediction.';
const OQ_NEEDS = 'Say first what a good answer would consist of: the quantity, comparison or finding that would settle the disagreement above, and what result would count as an answer. Write that down before searching.';
const OQ_OUTPUT = "Reply with: (1) your restatement and the scope, definitions and time framing you used, in 2 to 4 sentences; (2) what is already known: findings, one block per source; (3) what is not known, and why the evidence stops there; (4) what evidence would answer it: the data or study, the comparison, a decision rule fixed in advance, and whether data that already exists could do it; (5) the best current answer in one or two sentences, with a confidence of high, medium or low, or 'cannot tell: not yet empirically tractable' under the same guard as before (use it only when the question is purely about the future, no relevant analogy exists, and no type of source could settle it; then say which analogies and source types you searched for); (6) what would change your answer. If you cannot find evidence, say so. Do not guess, and do not invent sources.";

function oqNote(type: DisputeTypeKey | 'untyped' | null): string {
  if (type === 'values') return NOTE_VALUES;
  if (type === 'definitional') return NOTE_DEFINITIONAL;
  if (type === 'untyped') return NOTE_OQ_UNTYPED;
  return NOTE_OQ_UNLINKED;
}

/** The first `n` words of a topic label (the theme is a short label; a long one is cut, with no ellipsis). */
const themeWords = (raw: string, n: number): string => normalise(raw).split(' ').filter(w => w !== '').slice(0, n).join(' ');

/** The theme of an open question, from the groups the report renders; null when it has none. */
function themeOf(view: SynthesisView, question: OpenQuestionView): string | null {
  const group = view.openQuestionGroups.find(g => g.questions.some(q => q.id === question.id));
  const theme = group?.theme ? themeWords(group.theme, THEME_MAX_WORDS) : '';
  return theme === '' ? null : theme;
}

/** The plan for one open question, or the note that says why there is none. */
export function buildOpenQuestionPlan(view: SynthesisView, question: OpenQuestionView, camps?: CampSlice): ResearchPlanResult {
  const text = normalise(question.text ?? '');
  const dispute = question.disputeN ? view.disputes.find(d => d.n === question.disputeN) : undefined;
  if (text === '') return { kind: 'note', text: NOTE_OQ_UNLINKED };
  const type = dispute?.type?.key ?? null;
  if (!dispute || type !== 'empirical') return { kind: 'note', text: oqNote(dispute ? (type ?? 'untyped') : null) };
  const theme = themeOf(view, question);
  const where = [`The disagreement this question belongs to, in the debate's words: ${clipField(dispute.point)}`, ...(theme ? [`Topic label: ${theme}.`] : [])].join('\n');
  const plan = [
    openQuestionTask(camps),
    `The question: ${clipField(text)}\n${OQ_QUESTION_NOTE}`,
    `Where it came from:\n${where}`,
    `What the answer would need: ${OQ_NEEDS}`,
    `How to search: ${HOW_TO_SEARCH}`,
    `Pitfalls: ${PITFALLS}`,
    `Output format: ${OQ_OUTPUT}`,
    PROVENANCE,
  ].join('\n\n');
  return { kind: 'brief', text: plan, words: countWords(plan) };
}

// ── Next move (template section 2.3) ────────────────────────────────────────

const nextMoveTask = (camps?: CampSlice): string => `You are helping me plan one next step for a debate ${between(camps)} that ended with disagreements. Work only on the step named below. Do not argue a side and do not decide the disagreement.`;

interface NextMoveTemplate { task: string; ask: string; output: string; fullSearch: boolean }

const NEXT_MOVE_TEMPLATE: Record<DisputeTypeKey, NextMoveTemplate> = {
  empirical: {
    task: 'The step: find a way to measure what the disagreement turns on.',
    ask: 'Plan the measurement. For each disagreement give: the quantity or comparison that would settle it; the data that already exists and where it is held; if none, the smallest study or pilot that would produce it (design, sample, time window); a decision rule fixed in advance; who could run it; and what each possible result would mean for the disagreement. Prefer a plan someone could start next month over an ideal study.',
    output: '(1) the measurable question per disagreement; (2) data that exists, with sources; (3) the proposed study if it does not; (4) decision rule; (5) cost and time in orders of magnitude; (6) risks and confounds; (7) what you could not determine. Do not invent sources or data.',
    fullSearch: true,
  },
  definitional: {
    task: 'The step: agree on what the key terms of the disagreement mean.',
    ask: 'For each disagreement list the key terms that people could use in different ways. For each term give the two or three definitions in use (law, standards bodies, research, industry), who uses which, and one concrete case where the definitions give different answers. Then propose one working definition per term and say what would become a factual question once it is adopted.',
    output: '(1) terms; (2) definitions in use, with sources; (3) a case that separates them; (4) proposed working definitions; (5) the factual questions that follow; (6) what you could not determine. Do not invent sources.',
    fullSearch: false,
  },
  values: {
    task: 'The step: name the trade-off the disagreement turns on. This is not a question data can settle, so do not look for a winner.',
    ask: 'For each disagreement name the values in tension, what would be given up on each side, who would bear the cost, and in which situations the balance would shift. Then give two or three real cases in which a law, institution or profession settled a comparable trade-off, how they did it, and what happened. Separate the facts that bear on the trade-off (which research can check) from the weighing itself (which it cannot).',
    output: '(1) the values in tension; (2) what is given up, by whom; (3) comparable cases, with sources; (4) the facts that would change how much each side weighs; (5) what remains a judgement. Do not recommend a side. Do not invent sources.',
    fullSearch: false,
  },
};

/** The first two sentences of a text (the shortened search line of the definitional and values plans). */
const firstTwoSentences = (s: string): string => s.split(/(?<=\.)\s+/).slice(0, 2).join(' ');

/** A next-move body is quoted only when it is a real sentence (not one of the resolvability labels). */
const bodySentence = (body: string | null | undefined): string | null => {
  const t = normalise(body ?? '');
  return countWords(t) >= NEXT_MOVE_BODY_MIN_WORDS ? t : null;
};

/** The plan for one next move: always a plan when the move has a context (the report builds one for every move it shows), else a note. */
export function buildNextMovePlan(view: SynthesisView, move: NextMoveView, camps?: CampSlice): ResearchPlanResult {
  const template = NEXT_MOVE_TEMPLATE[move.kind];
  if (!template || !move.context || normalise(move.context) === '') return { kind: 'note', text: 'This next step has no disagreement attached, so no research plan is offered.' };
  const points = view.disputes.filter(d => d.type?.key === move.kind).map(d => normalise(d.point)).filter(p => p !== '').slice(0, NEXT_MOVE_MAX_DISPUTES);
  const quoted = (points.length > 0 ? points : [normalise(move.context)]).map(p => `A disagreement this move bears on, in the debate's words: ${clipField(p)}`).join('\n');
  const body = bodySentence(move.body);
  const search = template.fullSearch ? HOW_TO_SEARCH : firstTwoSentences(HOW_TO_SEARCH);
  const plan = [
    nextMoveTask(camps),
    template.task,
    quoted,
    ...(body ? [`The synthesis suggested: ${clipField(body)}`] : []),
    template.ask,
    `Output format: ${template.output}`,
    `How to search: ${search}`,
    PROVENANCE,
  ].join('\n\n');
  return { kind: 'brief', text: plan, words: countWords(plan) };
}
