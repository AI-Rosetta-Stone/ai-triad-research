// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2441 (CL template analyses/t2440/research-brief-template.md v1.1): the research brief of one crux is assembled by code from the crux's own fields and
// (template v1.3); a crux that is not an open empirical question gets a note and no plan.
import { describe, it, expect } from 'vitest';
import {
  buildResearchBrief, clipField, noteFor, lowerFirst, BRIEF_FIELD_MAX_WORDS,
  NOTE_VALUES, NOTE_DEFINITIONAL, NOTE_NO_TYPE, NOTE_RESOLVED, NOTE_NO_DECISION_RULE,
} from './researchBrief.js';
import type { SynthesisCrux } from './types/synthesis.js';

const crux = (over: Partial<SynthesisCrux> = {}): SynthesisCrux => ({
  question: 'Does licensing slow safety research?',
  if_yes: 'The accelerationist side weakens, since licensing then costs safety work.',
  if_no: 'The safetyist side weakens, since licensing then costs nothing.',
  type: 'EMPIRICAL',
  resolution_status: 'active',
  speakers: ['accelerationist', 'safetyist'],
  ...over,
});
describe('which cruxes get a brief', () => {
  it('an open empirical crux with both outcomes gets a brief', () => {
    expect(buildResearchBrief(crux()).kind).toBe('brief');
  });
  it.each([
    ['values', { type: 'VALUES' as const }, NOTE_VALUES],
    ['definitional', { type: 'DEFINITIONAL' as const }, NOTE_DEFINITIONAL],
    ['no type (an older debate)', { type: undefined }, NOTE_NO_TYPE],
    ['no yes outcome', { if_yes: '' }, NOTE_NO_DECISION_RULE],
    ['no no outcome', { if_no: undefined }, NOTE_NO_DECISION_RULE],
    ['no question', { question: '  ' }, NOTE_NO_DECISION_RULE],
  ])('%s: a note, no plan', (_n, over, note) => {
    expect(buildResearchBrief(crux(over))).toEqual({ kind: 'note', text: note });
  });
  it('a resolved crux says so and gives the evidence, clipped; none given: just the sentence', () => {
    expect(noteFor(crux({ resolution_status: 'resolved', resolution_evidence: 'The audit data settled it.' }))).toBe(`${NOTE_RESOLVED} The audit data settled it.`);
    expect(noteFor(crux({ resolution_status: 'resolved' }))).toBe(NOTE_RESOLVED);
  });
});

describe('the brief text', () => {
  const brief = (over: Partial<SynthesisCrux> = {}) => {
    const r = buildResearchBrief(crux(over));
    if (r.kind !== 'brief') throw new Error('expected a brief');
    return r;
  };

  it('has the eight sections in order, fixed text plus the crux fields', () => {
    const { text } = brief();
    const at = ['You are helping me research', 'The question: Does licensing slow safety research?', 'Treat it as a yes/no question', 'Why it is disputed:', 'What turns on the answer:', 'How to search:', 'Pitfalls:', 'Output format:', 'This brief was generated from a debate'].map(s => text.indexOf(s));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(text).toContain('if yes, the accelerationist side weakens, since licensing then costs safety work;');
    expect(text).toContain('if no, the safetyist side weakens, since licensing then costs nothing.');
    expect(text).toContain('Camps involved: accelerationist, safetyist.');
    expect(text.trimEnd().endsWith('they are not verified facts.')).toBe(true);
  });

  it('shows if_yes and if_no ONCE, framed as which position gains or loses, and asks for one measurable test each (v1.2)', () => {
    const { text } = brief();
    expect(text.split('ccelerationist side weakens').length - 1).toBe(1);
    expect(text.split('afetyist side weakens').length - 1).toBe(1);
    expect(text).toContain("The debate's own framing of what each answer would mean for the positions, given as context only:");
    expect(text).toContain('These describe which position gains or loses, not what the evidence would show, so do not weigh them.');
    expect(text).toContain('define ONE measurable test for yes and ONE for no');
    expect(text).not.toContain('What counts as an answer');
    expect(text).not.toContain('summarised this as');
  });

  // v1.4 (t/2561, CL's exact strings, analyses/t2440/research-brief-template-v1.4-draft.md section 3): fixed text only.
  it('v1.4: asks for operational definitions and a time framing before any search', () => {
    const { text } = brief();
    expect(text).toContain('Then, before any search, write operational definitions of the key terms in the question: what would count as an instance of the phenomenon and what would not.');
    expect(text).toContain('Say whether you are treating the question as a historical claim, a present-tense claim or a forward-looking prediction.');
  });

  it('v1.4: the empirical implication of yes and no is asked for without naming a camp, and each test carries its six parts', () => {
    const { text } = brief();
    expect(text).toContain('State the empirical implication of a yes and of a no without naming any camp.');
    expect(text).toContain('Each test gives: the outcome metric; the comparison or counterfactual; a decision rule fixed in advance (a threshold or a criterion); the time window; and whether data that already exists could settle it.');
    expect(text).toContain('If only analogous evidence is available, mark the test analogical and list the main disanalogies.');
  });

  it('v1.4: AI primary sources, a dated leaderboard and a direct/analogous/theoretical label per source', () => {
    const { text } = brief();
    expect(text).toContain('model cards, technical reports with reproducible evaluations, dated leaderboard snapshots (give the date) and official regulatory or legislative texts also count as primary.');
    expect(text).toContain('whether it is direct, analogous or theoretical evidence for the question as you framed it.');
    expect(text).toContain('a press release, a company announcement, a blog or an advocacy paper.');
  });

  it('v1.4: the output has a scope line (1b) and a guarded not-tractable verdict', () => {
    const { text } = brief();
    expect(text).toContain('(1b) the scope, definitions and time framing you used, in 2 to 4 sentences;');
    expect(text).toContain("(use 'cannot tell: not yet empirically tractable' only when the question is purely about the future, no relevant analogy exists, and no type of source (a study, dataset, pilot, working prototype or legal text) could settle it; then say which analogies and source types you searched for and why none applies)");
  });

  it('v1.4: the instructions to the researcher name no camp (camps appear only in the camps line and the quoted fields)', () => {
    const { text } = brief({ speakers: undefined, if_yes: 'Costs rise.', if_no: 'Costs stay flat.', resolution_status: 'undecided' });
    expect(text).not.toMatch(/accelerationist|safetyist|skeptic/i);
  });

  it('tells an either/or question to be restated as yes/no for the first option (v1.2)', () => {
    expect(brief().text).toContain('(if the question is either/or, restate it as yes/no for the first option)');
  });

  it('leaves out the whole Why-it-is-disputed section when the crux has no camps, quotes or note', () => {
    const { text } = brief({ speakers: undefined, resolution_status: 'undecided' });
    expect(text).not.toContain('Why it is disputed');
    expect(text.indexOf('The question:')).toBeLessThan(text.indexOf('What turns on the answer:'));
  });

  it('adds the synthesis note only for an irreducible or active crux', () => {
    expect(brief({ resolution_status: 'irreducible', resolution_evidence: 'Both sides cite different data.' }).text).toContain('The synthesis also noted: Both sides cite different data.');
    expect(brief({ resolution_status: 'active', resolution_evidence: 'Still open.' }).text).toContain('The synthesis also noted: Still open.');
    expect(brief({ resolution_status: 'undecided', resolution_evidence: 'Never raised.' }).text).not.toContain('The synthesis also noted');
  });

  it('omits Camps involved when the crux has no camps, and never adds mind-change lines', () => {
    expect(brief().text).toContain('Camps involved');
    expect(brief({ speakers: undefined }).text).not.toContain('Camps involved');
    expect(brief().text).not.toContain('would change their view');
  });

  it('holds no id, model name or diagnostics, whatever the crux carries', () => {
    const { text } = brief({ disagreement_id: 'd1', resolution_evidence: 'Fine.', counterfactual_type: 'interventional', speakers: ['accelerationist', 'safetyist', 'user'] });
    expect(text).not.toMatch(/\b(acc|saf|skp|cc|AN|sit|pol)-[\w-]+/);
    expect(text).not.toContain('d1');
    expect(text).not.toContain('interventional');
    expect(text).not.toContain('e-a');
    expect(text).not.toContain('user');
  });

  it('is 760 words or fewer for a typical crux with every optional part, and reports its word count (v1.4; v1.3 was 600)', () => {
    const r = brief({ resolution_status: 'irreducible', resolution_evidence: 'The two camps rely on different audits.' });
    expect(r.words).toBe(r.text.replace(/\s+/g, ' ').trim().split(' ').length);
    expect(r.words).toBeLessThanOrEqual(760);
  });
});

describe('worst-case length (v1.4.1, t/2562)', () => {
  it('every optional part at the 60-word cap, three camps: 820 words or fewer (CL\'s worst-case bar)', () => {
    const f = `${Array.from({ length: 59 }, (_, i) => `w${i}`).join(' ')}.`;
    const r = buildResearchBrief(crux({ question: f, if_yes: f, if_no: f, resolution_status: 'irreducible', resolution_evidence: f, speakers: ['accelerationist', 'safetyist', 'skeptic'] }));
    if (r.kind !== 'brief') throw new Error('expected a brief');
    expect(r.words).toBeLessThanOrEqual(820);
  });
});

describe('clipField', () => {
  const sentence = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  it('leaves a field of at most 60 words alone, whitespace-normalised', () => {
    expect(clipField('  one   two\nthree ')).toBe('one two three');
    expect(clipField(sentence(BRIEF_FIELD_MAX_WORDS))).toBe(sentence(BRIEF_FIELD_MAX_WORDS));
  });
  it('cuts a longer field at the last sentence end inside 60 words and marks the cut', () => {
    const text = `${sentence(20)}. ${sentence(50)}`;
    expect(clipField(text)).toBe(`${sentence(20)}. …`);
  });
  it('with no sentence end inside 60 words cuts at 60 and marks the cut', () => {
    const out = clipField(sentence(80));
    expect(out.endsWith(' …')).toBe(true);
    expect(out.split(' ').length).toBe(BRIEF_FIELD_MAX_WORDS + 1);
  });
});

describe('lowerFirst (so a field reads on after "if yes,")', () => {
  it('lower-cases an ordinary capitalised first word', () => {
    expect(lowerFirst('If losing the case costs more')).toBe('if losing the case costs more');
    expect(lowerFirst('The side weakens')).toBe('the side weakens');
  });
  it('leaves an acronym, a single capital, a mixed-case word, a quote and an empty field as written', () => {
    expect(lowerFirst('AI labs would exit')).toBe('AI labs would exit');
    expect(lowerFirst("I would change my view")).toBe("I would change my view");
    expect(lowerFirst('OpenAI would exit')).toBe('OpenAI would exit');
    expect(lowerFirst('"Quoted" opening')).toBe('"Quoted" opening');
    expect(lowerFirst('')).toBe('');
  });
});

describe('PROVENANCE names the product (D-232, t/2831)', () => {
  it('reads PRODUCT_NAME and keeps the rest of the sentence', async () => {
    const { PROVENANCE } = await import('./researchBrief.js');
    const { PRODUCT_NAME } = await import('../electron-shared/productName.js');
    expect(PROVENANCE).toBe(`This brief was generated from a debate on ${PRODUCT_NAME}. The quoted statements come from that debate; they are not verified facts.`);
    expect(PROVENANCE).not.toContain('AI Triad');
  });
});
