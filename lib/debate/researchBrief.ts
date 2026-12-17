// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2441 (Research brief, parent t/2439; Comp-Linguist's template analyses/t2440/research-brief-template.md v1.1): the research plan for ONE synthesis crux,
 * assembled by code. No model call, now or at click time. Pure: it reads the crux and the transcript entries it quotes from and returns either a brief or a
 * note (a crux that is not an open empirical question gets a note, never a plan). Nothing calls it yet: the button is DebateWorkspace's (t/2442), and the
 * option is off until that wiring exists.
 *
 * What it quotes (section 2): the question; `if_yes` and `if_no` labelled as the synthesis's words; the camps; the mind-change quotes of t/2430
 * (`shared_condition`), each re-checked here against its transcript entry (a failing quote is DROPPED with a WARN, never kept); `resolution_evidence` for a
 * crux that is irreducible or active. Each quoted field is whitespace-normalised and cut to 60 words at a sentence end, with an ellipsis, when longer.
 * What it never includes: ids, model names, diagnostics, the source document, taxonomy text, fact-check entries (a fact check is keyed to a statement, not a crux).
 */

import type { SynthesisCrux } from './types/synthesis.js';

type Warn = (operation: string, problem: string, recovery: string) => void;

/** A transcript entry as the quote check needs it. */
export interface BriefEntry { id: string; speaker: string; content: string }

export type ResearchBriefResult = { kind: 'brief'; text: string; words: number } | { kind: 'note'; text: string };

export const BRIEF_FIELD_MAX_WORDS = 60;

export const NOTE_VALUES = 'This question turns on values (what should matter most), not on a fact that data can settle. Research can inform it, but it cannot decide it, so no research brief is offered.';
export const NOTE_DEFINITIONAL = 'This disagreement is about what a word or category means. Agree on the definition first; some parts may then become factual questions you can research. No research brief is offered for the disagreement as it stands.';
export const NOTE_NO_TYPE = 'This debate did not record what kind of question this is, so no research brief is offered.';
export const NOTE_RESOLVED = 'The debate resolved this question.';
export const NOTE_NO_DECISION_RULE = 'This question does not have both a yes outcome and a no outcome recorded, so no research brief is offered.';

const TASK = 'You are helping me research one factual disagreement that came out of a debate between AI-policy positions. Work only on the question below. Do not argue a side.';
const YES_NO = 'Treat it as a yes/no question. If it is not exactly yes/no, restate it first as one yes/no proposition and show me your restatement before you continue.';
const EVIDENCE_FIRST = 'Before searching, list the kinds of evidence that would settle the question and, for each, say what result would count as yes and what result as no. Write these down first.';
const HOW_TO_SEARCH = 'Prefer primary sources: original studies, datasets, official statistics, court filings, the text of the law. For each source give author or body, year, what it measured, and a link. Search for evidence on BOTH sides. Say when a source is a press release, a blog or an advocacy paper.';
const PITFALLS = 'Watch for: a different definition of the key terms than the one in the question; a result from a different population, country or time; correlation presented as cause; one study doing the work of many; numbers quoted without their denominator.';
const OUTPUT_FORMAT = 'Reply with: (1) your restatement of the question; (2) findings, one block per source; (3) the strongest case for yes and the strongest case for no, each in at most 3 sentences; (4) your verdict: yes, no, or cannot tell, with a confidence of high, medium or low; (5) what is still unknown and what would change your verdict. If you cannot find evidence, say so. Do not guess, and do not invent sources.';
const PROVENANCE = 'This brief was generated from a debate on the AI Triad Research platform. The quoted statements come from that debate; they are not verified facts.';

const normalise = (s: string): string => s.replace(/\s+/g, ' ').trim();
const countWords = (s: string): number => (normalise(s) === '' ? 0 : normalise(s).split(' ').length);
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

/** The mind-change quotes that still pass: the entry exists, is by that camp, and holds the quote. A failing one is dropped with a WARN. */
function checkedMindChanges(crux: SynthesisCrux, entries: readonly BriefEntry[], warn?: Warn): string[] {
  const sc = crux.shared_condition;
  if (!sc || sc.status === 'none') return [];
  const lines: string[] = [];
  for (const camp of sc.camps) {
    const entry = entries.find(e => e.id === camp.entry_id);
    const why = !entry ? 'its statement is not in this debate'
      : entry.speaker.toLowerCase() !== camp.pov.toLowerCase() ? `its statement is by ${entry.speaker}`
        : !normalise(entry.content).includes(normalise(camp.quote)) ? 'the quote is not in its statement' : '';
    if (why) {
      warn?.('Research brief quote', `${camp.pov}: ${why}`, 'Dropped this quote from the brief; the rest of the brief is unaffected');
      continue;
    }
    lines.push(`- ${camp.pov} said it would change its view if the answer is ${camp.needs === 'true' ? 'yes' : 'no'}: "${clipField(camp.quote)}"`);
  }
  return lines;
}

/** Section 3, "Why it is disputed": only the parts the crux has; absent parts are omitted. */
function whyDisputed(crux: SynthesisCrux, mind: string[]): string {
  const parts: string[] = [];
  const camps = (crux.speakers ?? []).filter(s => s !== 'user');
  if (camps.length > 0) parts.push(`Camps involved: ${camps.join(', ')}.`);
  parts.push(`The debate synthesis summarised this as: if the answer is yes, ${clipField(crux.if_yes ?? '')}; if the answer is no, ${clipField(crux.if_no ?? '')}`);
  if (mind.length > 0) parts.push(`What debaters said would change their view:\n${mind.join('\n')}`);
  const note = text(crux.resolution_evidence);
  if (note && (crux.resolution_status === 'irreducible' || crux.resolution_status === 'active')) parts.push(`The synthesis also noted: ${clipField(note)}`);
  return parts.join('\n');
}

/**
 * The brief for one crux, or the note that says why there is none. `entries` is the debate's transcript (for the quote check); `warn` hears each dropped quote.
 */
export function buildResearchBrief(crux: SynthesisCrux, entries: readonly BriefEntry[], warn?: Warn): ResearchBriefResult {
  const note = noteFor(crux);
  if (note !== null) return { kind: 'note', text: note };
  const brief = [
    TASK,
    `The question: ${clipField(crux.question)}\n${YES_NO}`,
    `Why it is disputed:\n${whyDisputed(crux, checkedMindChanges(crux, entries, warn))}`,
    `What counts as an answer: If the answer is yes: ${endSentence(clipField(crux.if_yes ?? ''))} If the answer is no: ${endSentence(clipField(crux.if_no ?? ''))} ${EVIDENCE_FIRST}`,
    `How to search: ${HOW_TO_SEARCH}`,
    `Pitfalls: ${PITFALLS}`,
    `Output format: ${OUTPUT_FORMAT}`,
    PROVENANCE,
  ].join('\n\n');
  return { kind: 'brief', text: brief, words: countWords(brief) };
}
