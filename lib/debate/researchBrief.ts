// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2441 (Research brief, parent t/2439; Comp-Linguist's template analyses/t2440/research-brief-template.md v1.3; v1.4 text per t/2561, stipulated, not to be switched on for users before CL's paired read): the research plan for ONE synthesis crux,
 * assembled by code. No model call, now or at click time. Pure: it reads the crux and returns either a brief or a
 * note (a crux that is not an open empirical question gets a note, never a plan). Nothing calls it yet: the button is DebateWorkspace's (t/2442), and the
 * option is off until that wiring exists.
 *
 * What it quotes (section 2): the question; `if_yes` and `if_no` labelled as the synthesis's words; the camps; `resolution_evidence` for a
 * crux that is irreducible or active. Each quoted field is whitespace-normalised and cut to 60 words at a sentence end, with an ellipsis, when longer.
 * v1.2 (CL, 2026-12-17): section 4 is "What turns on the answer" (if_yes and if_no say which POSITION gains or loses, not what evidence shows; shown once, not in section 3).
 * v1.3 (CL, 2026-12-17): the mind-change quotes (`shared_condition`, option closed t/2430#12) are no longer quoted, so the brief takes the crux alone: no transcript, no warn.
 * What it never includes: ids, model names, diagnostics, the source document, taxonomy text, fact-check entries (a fact check is keyed to a statement, not a crux).
 */

import type { CampSlice } from './campSlice.js';
import { isBuiltinTopic } from './seatInfo.js';
import { PRODUCT_NAME } from '../electron-shared/productName.js';
import type { SynthesisCrux } from './types/synthesis.js';

export type ResearchBriefResult = { kind: 'brief'; text: string; words: number } | { kind: 'note'; text: string };

export const BRIEF_FIELD_MAX_WORDS = 60;

export const NOTE_VALUES = 'This question turns on values (what should matter most), not on a fact that data can settle. Research can inform it, but it cannot decide it, so no research brief is offered.';
export const NOTE_DEFINITIONAL = 'This disagreement is about what a word or category means. Agree on the definition first; some parts may then become factual questions you can research. No research brief is offered for the disagreement as it stands.';
export const NOTE_NO_TYPE = 'This debate did not record what kind of question this is, so no research brief is offered.';
export const NOTE_RESOLVED = 'The debate resolved this question.';
export const NOTE_NO_DECISION_RULE = 'This question does not have both a yes outcome and a no outcome recorded, so no research brief is offered.';

export const between = (camps?: CampSlice): string => `between ${!camps || isBuiltinTopic(camps) ? 'AI-policy ' : ''}positions`;
const task = (camps?: CampSlice): string => `You are helping me research one factual disagreement that came out of a debate ${between(camps)}. Work only on the question below. Do not argue a side.`;
const YES_NO = 'Treat it as a yes/no question. If it is not exactly yes/no, restate it first as one yes/no proposition (if the question is either/or, restate it as yes/no for the first option) and show me your restatement before you continue. Then, before any search, write operational definitions of the key terms in the question: what would count as an instance of the phenomenon and what would not. Say whether you are treating the question as a historical claim, a present-tense claim or a forward-looking prediction.';
// v1.2: if_yes and if_no say which POSITION gains or loses, not what the evidence shows, so they are framed as that and the researcher is asked for the measurable tests.
// v1.4 (CL, stipulated, t/2561): they stay as context only ("do not weigh them"); the researcher states the empirical implication of yes and no without naming a camp,
// and each test carries its metric, comparison, decision rule fixed in advance, time window, existing-data note and an analogical label with disanalogies.
const TURNS_ON = "The debate's own framing of what each answer would mean for the positions, given as context only:";
const MEASURABLE_TESTS = 'These describe which position gains or loses, not what the evidence would show, so do not weigh them. State the empirical implication of a yes and of a no without naming any camp. Then, before searching, define ONE measurable test for yes and ONE for no, and write them down first. Each test gives: the outcome metric; the comparison or counterfactual; a decision rule fixed in advance (a threshold or a criterion); the time window; and whether data that already exists could settle it. If only analogous evidence is available, mark the test analogical and list the main disanalogies.';
export const HOW_TO_SEARCH = 'Prefer primary sources: original studies, datasets, official statistics, court filings, the text of the law. For claims about AI systems, model cards, technical reports with reproducible evaluations, dated leaderboard snapshots (give the date) and official regulatory or legislative texts also count as primary. For each source give author or body, year, what it measured, a link, and whether it is direct, analogous or theoretical evidence for the question as you framed it. Search for evidence on BOTH sides. Say when a source is a press release, a company announcement, a blog or an advocacy paper.';
export const PITFALLS = 'Watch for: a different definition of the key terms than the one in the question; a result from a different population, country or time; correlation presented as cause; one study doing the work of many; numbers quoted without their denominator.';
const OUTPUT_FORMAT = 'Reply with: (1) your restatement of the question; (1b) the scope, definitions and time framing you used, in 2 to 4 sentences; (2) findings, one block per source; (3) the strongest case for yes and the strongest case for no, each in at most 3 sentences; (4) your verdict: yes, no, or cannot tell, with a confidence of high, medium or low (use \'cannot tell: not yet empirically tractable\' only when the question is purely about the future, no relevant analogy exists, and no type of source (a study, dataset, pilot, working prototype or legal text) could settle it; then say which analogies and source types you searched for and why none applies); (5) what is still unknown and what would change your verdict. If you cannot find evidence, say so. Do not guess, and do not invent sources.';
// D-232 (t/2831): the line names the product. It is text for a person to copy out, not a model's input inside the product, so it follows PRODUCT_NAME.
export const PROVENANCE = `This brief was generated from a debate on ${PRODUCT_NAME}. The quoted statements come from that debate; they are not verified facts.`;

export const normalise = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const countWords = (s: string): number => (normalise(s) === '' ? 0 : normalise(s).split(' ').length);
const SENTENCE_END = /[.!?]["')\]]*$/;

/** The field, whitespace-normalised, and cut to {@link BRIEF_FIELD_MAX_WORDS} words at a sentence end (an ellipsis marks a cut). */
export function clipField(raw: string): string {
  const words = normalise(raw).split(' ').filter(w => w !== '');
  if (words.length <= BRIEF_FIELD_MAX_WORDS) return words.join(' ');
  const head = words.slice(0, BRIEF_FIELD_MAX_WORDS);
  let end = head.length;
  while (end > 0 && !SENTENCE_END.test(head[end - 1])) end--;
  return `${head.slice(0, end > 0 ? end : head.length).join(' ')} …`;
}

/** A clipped field as a sentence of its own: a full stop unless it already ends in one (or in the cut mark). */
const endSentence = (s: string): string => (/[.!?…]["')\]]*$/.test(s) ? s : `${s}.`);

const text = (v: unknown): string => (typeof v === 'string' ? normalise(v) : '');

/** A note for a crux that does not get a brief, or null when it qualifies. */
export function noteFor(crux: SynthesisCrux): string | null {
  if (crux.type === undefined) return NOTE_NO_TYPE;
  if (crux.type === 'VALUES') return NOTE_VALUES;
  if (crux.type === 'DEFINITIONAL') return NOTE_DEFINITIONAL;
  if (crux.resolution_status === 'resolved') {
    const why = text(crux.resolution_evidence);
    return why ? `${NOTE_RESOLVED} ${clipField(why)}` : NOTE_RESOLVED;
  }
  if (text(crux.question) === '' || text(crux.if_yes) === '' || text(crux.if_no) === '') return NOTE_NO_DECISION_RULE;
  return null;
}

/** Section 3, "Why it is disputed": only the parts the crux has; absent parts are omitted. */
function whyDisputed(crux: SynthesisCrux): string {
  const parts: string[] = [];
  const camps = (crux.speakers ?? []).filter(s => s !== 'user');
  if (camps.length > 0) parts.push(`Camps involved: ${camps.join(', ')}.`);
  // v1.2: if_yes and if_no are shown once, in section 4 (turnsOn), not here.
  const note = text(crux.resolution_evidence);
  if (note && (crux.resolution_status === 'irreducible' || crux.resolution_status === 'active')) parts.push(`The synthesis also noted: ${clipField(note)}`);
  return parts.join('\n');
}

/** A clipped field without its closing full stop, so it can sit before a semicolon (an ellipsis cut keeps its mark). */
const withoutStop = (s: string): string => s.replace(/[.!?]+$/, '');

/** Section 4, "What turns on the answer" (v1.2): the synthesis's yes/no framing, once, labelled as which position gains or loses. */
function turnsOn(crux: SynthesisCrux): string {
  const yes = withoutStop(lowerFirst(clipField(crux.if_yes ?? '')));
  const no = endSentence(lowerFirst(clipField(crux.if_no ?? '')));
  return `What turns on the answer: ${TURNS_ON} if yes, ${yes}; if no, ${no} ${MEASURABLE_TESTS}`;
}

/** The first letter of the first word in lower case, so the field reads on after "if yes,"; a word that is an acronym, a single capital such as "I", or has another capital inside is left as written. */
export function lowerFirst(s: string): string {
  const first = /^(\S+)/.exec(s)?.[1] ?? '';
  const letters = first.replace(/[^A-Za-z]/g, '');
  const plainCapital = /^[A-Z][a-z]+$/.test(letters);
  return plainCapital ? first[0].toLowerCase() + s.slice(1) : s;
}

/**
 * The brief for one crux, or the note that says why there is none.
 */
export function buildResearchBrief(crux: SynthesisCrux, camps?: CampSlice): ResearchBriefResult {
  const note = noteFor(crux);
  if (note !== null) return { kind: 'note', text: note };
  const why = whyDisputed(crux);
  const brief = [
    task(camps),
    `The question: ${clipField(crux.question)}\n${YES_NO}`,
    ...(why === '' ? [] : [`Why it is disputed:\n${why}`]),
    turnsOn(crux),
    `How to search: ${HOW_TO_SEARCH}`,
    `Pitfalls: ${PITFALLS}`,
    `Output format: ${OUTPUT_FORMAT}`,
    PROVENANCE,
  ].join('\n\n');
  return { kind: 'brief', text: brief, words: countWords(brief) };
}
