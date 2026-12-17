// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2441 (CL template analyses/t2440/research-brief-template.md v1.1): the research brief of one crux is assembled by code from the crux's own fields and
// the checked mind-change quotes; a crux that is not an open empirical question gets a note and no plan.
import { describe, it, expect, vi } from 'vitest';
import {
  buildResearchBrief, clipField, noteFor, lowerFirst, BRIEF_FIELD_MAX_WORDS,
  NOTE_VALUES, NOTE_DEFINITIONAL, NOTE_NO_TYPE, NOTE_RESOLVED, NOTE_NO_DECISION_RULE, type BriefEntry,
} from './researchBrief.js';
import type { SynthesisCrux } from './types/synthesis.js';

const entries: BriefEntry[] = [
  { id: 'e-a', speaker: 'accelerationist', content: 'I would change my view if audits showed that licensing slows safety research.' },
  { id: 'e-b', speaker: 'safetyist', content: 'What would change my mind: evidence that licensing does not slow safety research.' },
];
const crux = (over: Partial<SynthesisCrux> = {}): SynthesisCrux => ({
  question: 'Does licensing slow safety research?',
  if_yes: 'The accelerationist side weakens, since licensing then costs safety work.',
  if_no: 'The safetyist side weakens, since licensing then costs nothing.',
  type: 'EMPIRICAL',
  resolution_status: 'active',
  speakers: ['accelerationist', 'safetyist'],
  ...over,
});
const camp = (pov: string, needs: 'true' | 'false', quote: string, entry_id: string) => ({ pov, needs, quote, entry_id });
const shared = { status: 'shared' as const, camps: [camp('accelerationist', 'true', 'audits showed that licensing slows safety research', 'e-a'), camp('safetyist', 'false', 'evidence that licensing does not slow safety research', 'e-b')] };

describe('which cruxes get a brief', () => {
  it('an open empirical crux with both outcomes gets a brief', () => {
    expect(buildResearchBrief(crux(), entries).kind).toBe('brief');
  });
  it.each([
    ['values', { type: 'VALUES' as const }, NOTE_VALUES],
    ['definitional', { type: 'DEFINITIONAL' as const }, NOTE_DEFINITIONAL],
    ['no type (an older debate)', { type: undefined }, NOTE_NO_TYPE],
    ['no yes outcome', { if_yes: '' }, NOTE_NO_DECISION_RULE],
    ['no no outcome', { if_no: undefined }, NOTE_NO_DECISION_RULE],
    ['no question', { question: '  ' }, NOTE_NO_DECISION_RULE],
  ])('%s: a note, no plan', (_n, over, note) => {
    expect(buildResearchBrief(crux(over), entries)).toEqual({ kind: 'note', text: note });
  });
  it('a resolved crux says so and gives the evidence, clipped; none given: just the sentence', () => {
    expect(noteFor(crux({ resolution_status: 'resolved', resolution_evidence: 'The audit data settled it.' }))).toBe(`${NOTE_RESOLVED} The audit data settled it.`);
    expect(noteFor(crux({ resolution_status: 'resolved' }))).toBe(NOTE_RESOLVED);
  });
});

describe('the brief text', () => {
  const brief = (over: Partial<SynthesisCrux> = {}, warn?: ReturnType<typeof vi.fn>) => {
    const r = buildResearchBrief(crux(over), entries, warn);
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
    expect(text).toContain("The debate's own framing of what each answer would mean for the positions:");
    expect(text).toContain('These describe which position gains or loses, not what the evidence would show.');
    expect(text).toContain('define ONE measurable test for yes and ONE for no');
    expect(text).not.toContain('What counts as an answer');
    expect(text).not.toContain('summarised this as');
  });

  it('tells an either/or question to be restated as yes/no for the first option (v1.2)', () => {
    expect(brief().text).toContain('(if the question is either/or, restate it as yes/no for the first option)');
  });

  it('leaves out the whole Why-it-is-disputed section when the crux has no camps, quotes or note', () => {
    const { text } = brief({ speakers: undefined, resolution_status: 'undecided' });
    expect(text).not.toContain('Why it is disputed');
    expect(text.indexOf('The question:')).toBeLessThan(text.indexOf('What turns on the answer:'));
  });

  it('adds the checked mind-change quotes with the camp and the yes/no it needs; an absent part is omitted, not padded', () => {
    const withQuotes = brief({ shared_condition: shared }).text;
    expect(withQuotes).toContain('- accelerationist said it would change its view if the answer is yes: "audits showed that licensing slows safety research"');
    expect(withQuotes).toContain('- safetyist said it would change its view if the answer is no: "evidence that licensing does not slow safety research"');
    expect(brief().text).not.toContain('would change their view');
    expect(brief({ speakers: undefined }).text).not.toContain('Camps involved');
  });

  it('adds the synthesis note only for an irreducible or active crux', () => {
    expect(brief({ resolution_status: 'irreducible', resolution_evidence: 'Both sides cite different data.' }).text).toContain('The synthesis also noted: Both sides cite different data.');
    expect(brief({ resolution_status: 'active', resolution_evidence: 'Still open.' }).text).toContain('The synthesis also noted: Still open.');
    expect(brief({ resolution_status: 'undecided', resolution_evidence: 'Never raised.' }).text).not.toContain('The synthesis also noted');
  });

  it('drops a quote that fails its check, with one WARN each, and keeps the rest', () => {
    const warn = vi.fn();
    const bad = { status: 'shared' as const, camps: [camp('accelerationist', 'true', 'audits showed that licensing slows safety research', 'e-a'), camp('safetyist', 'false', 'invented words', 'e-b'), camp('skeptic', 'true', 'x', 'e-zz'), camp('skeptic', 'true', 'audits showed', 'e-a')] };
    const { text } = brief({ shared_condition: bad }, warn);
    expect(text).toContain('accelerationist said it would change');
    expect(text).not.toContain('invented words');
    expect(warn).toHaveBeenCalledTimes(3);
    const reasons = warn.mock.calls.map(c => String(c[1]));
    expect(reasons).toEqual(expect.arrayContaining([expect.stringContaining('the quote is not in its statement'), expect.stringContaining('its statement is not in this debate'), expect.stringContaining('its statement is by accelerationist')]));
    expect(warn.mock.calls.every(c => c[0] === 'Research brief quote')).toBe(true);
  });

  it('a none or absent shared condition adds no quotes', () => {
    expect(brief({ shared_condition: { status: 'none', camps: [] } }).text).not.toContain('would change their view');
  });

  it('holds no id, model name or diagnostics, whatever the crux carries', () => {
    const { text } = brief({ shared_condition: shared, disagreement_id: 'd1', resolution_evidence: 'Fine.', counterfactual_type: 'interventional', speakers: ['accelerationist', 'safetyist', 'user'] });
    expect(text).not.toMatch(/\b(acc|saf|skp|cc|AN|sit|pol)-[\w-]+/);
    expect(text).not.toContain('d1');
    expect(text).not.toContain('interventional');
    expect(text).not.toContain('e-a');
    expect(text).not.toContain('user');
  });

  it('is 600 words or fewer for a typical crux with every optional part, and reports its word count', () => {
    const r = brief({ shared_condition: shared, resolution_status: 'irreducible', resolution_evidence: 'The two camps rely on different audits.' });
    expect(r.words).toBe(r.text.replace(/\s+/g, ' ').trim().split(' ').length);
    expect(r.words).toBeLessThanOrEqual(600);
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
