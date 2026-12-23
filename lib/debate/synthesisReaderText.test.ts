// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895: reader-facing synthesis text never carries claim ids or pipeline meta-text. The fixture is the real failure (debate 96b21e3b):
// Phase 1 came back cut off with no disagreements, and Phase 3 wrote its own fallback story into every dispute.
import { describe, it, expect, vi } from 'vitest';
import { cleanReaderText, sanitizeSynthesisReaderText } from './synthesisReaderText.js';
import { runSynthesisPhases, markMapDerivedPreferences } from './synthesisPhases.js';
import { synthEvaluatePrompt, READER_TEXT_RULES } from './prompts/synthesis.js';
import { buildSynthesisView } from './synthesisView.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const LEAKED = [
  'Should the legal trigger be the compute used in training or what the model can do? The disagreement list was empty, so this entry comes from an attack in the argument map: C9 attacks C3.',
  "Can a 'halt duty' (a duty to stop serving a dangerous model) placed on cloud hosts, importers, and sellers reach foreign labs? C11 narrows C10. The disagreement list was empty, so this entry comes from the argument map.",
  "Should the 'capability screen' narrow itself after three clean test cycles? C17 attacks C16. The disagreement list was empty, so this entry comes from the argument map.",
];
const IDS = /\b(?:[CD]|d)\d{1,4}\b/;
const META = /disagreement list|argument map|this entry comes|list was empty/i;

const CAMP: Record<string, string> = { C9: 'Safetyist', C3: 'Skeptic', C11: 'Accelerationist', C10: 'Safetyist', C17: 'Skeptic', C16: 'Accelerationist' };
const campOf = (id: string) => CAMP[id];

describe('cleanReaderText (TL ruling: ids become camp wording, only meta-text is dropped)', () => {
  it.each(LEAKED)('drops the meta sentences, replaces ids with camp wording and keeps the question: %s', (text) => {
    const c = cleanReaderText(text, campOf);
    expect(c.changed).toBe(true);
    expect(c.text).not.toMatch(IDS);
    expect(c.text).not.toMatch(META);
    expect(c.text).toContain(text.split('?')[0] + '?');
  });
  it('replaces ids with the claimant camp, capitalised at the start of a sentence, the same id with the same wording', () => {
    expect(cleanReaderText('C9 attacks C3. C9 is stronger than C3.', campOf).text).toBe("The Safetyist's claim attacks the Skeptic's claim. The Safetyist's claim is stronger than the Skeptic's claim.");
  });
  it('a second claim of the same camp reads another, a third a further; an unknown claim reads that claim; a disagreement id reads that dispute', () => {
    const map: Record<string, string> = { C1: 'Safetyist', C2: 'Safetyist', C4: 'Safetyist' };
    expect(cleanReaderText('C1 and C2 and C4 agree.', id => map[id]).text).toBe("The Safetyist's claim and another Safetyist claim and a further Safetyist claim agree.");
    expect(cleanReaderText('Then C99 fails, as in d3.', campOf).text).toBe('Then that claim fails, as in that dispute.');
  });
  it('without an argument map every id reads that claim', () => {
    expect(cleanReaderText('C9 attacks C3.').text).toBe('That claim attacks that claim.');
  });
  it('keeps a sentence that holds an id (its content stays), and drops only the meta sentence next to it', () => {
    const c = cleanReaderText('Evidence favours it. C9 cites a statute that C3 does not. The disagreement list was empty.', campOf);
    expect(c.text).toBe("Evidence favours it. The Safetyist's claim cites a statute that the Skeptic's claim does not.");
  });
  it('leaves clean text untouched, unchanged and not flagged', () => {
    const t = 'Should the trigger be compute or capability? The Safetyist says compute is a poor proxy. The Skeptic wants a dated harm first.';
    expect(cleanReaderText(t)).toEqual({ text: t, changed: false, reasons: [] });
  });
  it('does not split on abbreviations or initials, and does not flag ordinary words', () => {
    const t = 'The U.S. Congress and e.g. the EU weigh a 3D printing rule. Dr. Smith disagrees with the 10^26 threshold.';
    expect(cleanReaderText(t).changed).toBe(false);
  });
  it('reports which kind fired', () => {
    expect(cleanReaderText('A real question here? C2 rebuts C1.').reasons).toEqual(['claim id']);
    expect(cleanReaderText('A real question here? The argument map shows it.').reasons).toEqual(['meta phrase']);
    expect(cleanReaderText('A real question here? C2 rebuts C1 in the argument map.').reasons.sort()).toEqual(['claim id', 'meta phrase']);
  });
  it('never returns a blank field: when every sentence is meta-text the original is kept', () => {
    const c = cleanReaderText('The disagreement list was empty. This entry comes from the argument map.');
    expect(c.changed).toBe(true);
    expect(c.text.trim().length).toBeGreaterThan(0);
  });
  it('catches each meta phrase', () => {
    for (const p of ['The list was empty.', 'The disagreements list had nothing.', 'This entry comes from a rebuttal.', 'Built in Phase 3.', 'See the argument-map.', 'No disagreements were found.']) {
      expect(cleanReaderText(`A real question here? ${p}`).changed).toBe(true);
    }
  });
});

describe('sanitizeSynthesisReaderText', () => {
  const warn = vi.fn();
  const data = () => ({
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'All three agree on a floor. C4 supports C2.', what_would_resolve_it: 'A test.' },
    preferences: LEAKED.map((conflict, i) => ({ conflict, disagreement_id: '', claim_ids: ['C9', 'C3'], prevails: 'C9', criterion: 'scope', rationale: i === 0 ? 'Evidence favours it. C9 is stronger than C3.' : 'Fine.', what_would_change_this: 'A trial.' })),
    policy_implications: [{ disagreement: 'Trigger design. The disagreement list was empty.', implication: 'Fine.', positions: [{ pover: 'skeptic', stance: 'Opposes. See C4.' }] }],
    areas_of_agreement: [{ point: 'A floor exists. D3 agrees.' }],
    areas_of_disagreement: [{ point: 'Compute or capability? C1 vs C2.' }],
    argument_map: [{ claim_id: 'C9', claimant: 'safetyist', claim: 'x', supported_by: [{ claim_id: 'C3' }] }, { claim_id: 'C3', claimant: 'skeptic', claim: 'y' }],
  });
  it('cleans every reader field, WARNs once per field, and never touches the structural id fields', () => {
    warn.mockClear();
    const d = data() as Record<string, any>;
    const n = sanitizeSynthesisReaderText(d, BUILTIN_AI_CONTEXT, warn);
    expect(n).toBeGreaterThanOrEqual(8);
    expect(warn).toHaveBeenCalledTimes(n);
    expect(String(warn.mock.calls[0][1])).toContain('topic_resolution.where_it_landed');
    for (const p of d.preferences) { expect(p.conflict).not.toMatch(IDS); expect(p.conflict).not.toMatch(META); expect(p.rationale).not.toMatch(IDS); }
    expect(d.preferences[0].claim_ids).toEqual(['C9', 'C3']);
    expect(d.preferences[0].prevails).toBe('C9');
    expect(d.argument_map[0].supported_by[0].claim_id).toBe('C3');
    expect(d.policy_implications[0].disagreement).not.toMatch(META);
    expect(d.policy_implications[0].positions[0].stance).not.toMatch(IDS);
    expect(d.areas_of_agreement[0].point).not.toMatch(IDS);
    expect(d.areas_of_disagreement[0].point).not.toMatch(IDS);
  });
  it('is a no-op on clean data (returns 0, no WARN)', () => {
    warn.mockClear();
    expect(sanitizeSynthesisReaderText({ preferences: [{ conflict: 'A clean question?', rationale: 'Good reasons.' }] }, BUILTIN_AI_CONTEXT, warn)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('an empty Phase 1 (the real failure): disputes carry no claim id and no meta phrase, and are marked map-derived', () => {
  const INPUT = { camps: BUILTIN_AI_CONTEXT, topic: 'Under what conditions could legal limits reduce risk?', transcript: 'ACC: ... SAF: ... SKP: ...' };
  // Phase 1 cut off inside the agreements, as in the debate: no disagreements, no cruxes.
  const truncatedPhase1 = '{"areas_of_agreement":[{"point":"All three camps back one federal statute."}],"areas_of_disagreement":[{"point":"Lawsuits to recover costs wait until the evaluator trace';
  const phase2 = JSON.stringify({ argument_map: [{ claim_id: 'C9', claim: 'x', supported_by: [] }] });
  const phase3 = JSON.stringify({ preferences: LEAKED.map(conflict => ({ conflict, claim_ids: ['C9', 'C3'], prevails: 'undecidable', criterion: 'scope', rationale: 'Both sides cite evidence.', what_would_change_this: 'A trial.' })) });

  it('through runSynthesisPhases: no C-id and no meta phrase in any reader field, claim_ids kept, derived_from set, WARNs raised', async () => {
    const generate = vi.fn().mockResolvedValueOnce(truncatedPhase1).mockResolvedValueOnce(phase2).mockResolvedValueOnce(phase3);
    const warn = vi.fn();
    const { data } = await runSynthesisPhases(INPUT as never, generate, undefined, warn);
    const prefs = data.preferences as Record<string, any>[];
    expect(prefs).toHaveLength(3);
    for (const p of prefs) {
      expect(p.conflict).not.toMatch(IDS);
      expect(p.conflict).not.toMatch(META);
      expect(p.derived_from).toBe('argument_map');
      expect(p.claim_ids).toEqual(['C9', 'C3']);
    }
    expect(JSON.stringify(prefs.map(p => [p.conflict, p.rationale, p.what_would_change_this]))).not.toMatch(IDS);
    const messages = warn.mock.calls.map(c => String(c[0]) + ' ' + String(c[1]));
    expect(messages.some(m => m.includes('Synthesis reader text'))).toBe(true);
    expect(messages.some(m => m.includes('derived_from: argument_map'))).toBe(true);
  });

  it('a normal Phase 1 marks nothing as map-derived', async () => {
    const phase1 = JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [{ point: 'Speed?' }], cruxes: [], unresolved_questions: [] });
    const generate = vi.fn().mockResolvedValueOnce(phase1).mockResolvedValueOnce(phase2).mockResolvedValueOnce(JSON.stringify({ preferences: [{ conflict: 'Speed?', claim_ids: [], prevails: 'x', criterion: 'scope', rationale: 'r' }] }));
    const { data } = await runSynthesisPhases(INPUT as never, generate);
    expect((data.preferences as Record<string, unknown>[])[0].derived_from).toBeUndefined();
  });

  it('markMapDerivedPreferences returns how many it marked and is silent with no preferences', () => {
    const warn = vi.fn();
    expect(markMapDerivedPreferences({ areas_of_disagreement: [], preferences: [{}, {}] }, warn)).toBe(2);
    expect(markMapDerivedPreferences({ areas_of_disagreement: [], preferences: [] }, warn)).toBe(0);
    expect(markMapDerivedPreferences({ areas_of_disagreement: [{ point: 'p' }], preferences: [{}] }, warn)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the evaluate prompt carries the reader-text rules', () => {
  it('has the rules once, naming ids, meta-text and the empty-list case', () => {
    const p = synthEvaluatePrompt(BUILTIN_AI_CONTEXT, 'T', '[]', '[]');
    expect(p).toContain(READER_TEXT_RULES);
    for (const phrase of ['Never write a claim id', 'Never mention lists, phases, the argument map', 'If the DISAGREEMENTS list is empty', 'Do not say that the list was empty']) expect(READER_TEXT_RULES).toContain(phrase);
  });
});

describe('a cut-off Phase 1 fails the synthesis, and Phase 3 never runs on the truncated-empty list (TL ruling, t/1895)', () => {
  const INPUT = { camps: BUILTIN_AI_CONTEXT, topic: 'Under what conditions could legal limits reduce risk?', transcript: 'ACC: ... SAF: ... SKP: ...', model: 'claude-opus-5-5', registry: { models: [{ id: 'claude-opus-5-5', backend: 'claude' }], modelCapabilities: { 'claude-opus-5-5': { maxOutputTokens: 32_000 } } } };
  const cut = { text: '{"areas_of_agreement":[{"point":"All three camps back one federal statute.', stopReason: 'max_tokens' };

  it('Phase 1 cut twice: the run throws after two calls; no Phase 2 or Phase 3 call is made', async () => {
    const generate = vi.fn(async () => cut);
    await expect(runSynthesisPhases(INPUT as never, generate as never)).rejects.toThrow(/cut off/);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls.map(c => c[2])).toEqual([24_576, 32_000]);
  });

  it('Phase 1 cut once, whole on the retry: the run goes on with the retried reply, the WARN is raised, and the stop reasons are recorded', async () => {
    const whole = { text: JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [{ point: 'Speed?' }], cruxes: [], unresolved_questions: [] }), stopReason: 'stop' };
    const generate = vi.fn()
      .mockResolvedValueOnce(cut).mockResolvedValueOnce(whole)
      .mockResolvedValueOnce({ text: JSON.stringify({ argument_map: [{ claim_id: 'C1', claim: 'x', supported_by: [] }] }), stopReason: 'stop' })
      .mockResolvedValueOnce({ text: JSON.stringify({ preferences: [{ conflict: 'Speed?', claim_ids: [], prevails: 'x', criterion: 'scope', rationale: 'r' }] }), stopReason: 'stop' });
    const warn = vi.fn();
    const result = await runSynthesisPhases(INPUT as never, generate as never, undefined, warn);
    expect(generate).toHaveBeenCalledTimes(4);
    expect((result.data.areas_of_disagreement as unknown[]).length).toBe(1);
    expect(result.stopReasons).toEqual({ 'synthesis.extract': 'stop', 'synthesis.map': 'stop', 'synthesis.evaluate': 'stop' });
    expect(warn.mock.calls.some(c => String(c[1]).includes('cut off at 24576'))).toBe(true);
  });

  it('a model whose ceiling is unknown sends no budget and, when cut, still fails the phase', async () => {
    const generate = vi.fn(async () => cut);
    await expect(runSynthesisPhases({ camps: BUILTIN_AI_CONTEXT, ...INPUT, model: 'groq-openai-gpt-oss-120b' } as never, generate as never)).rejects.toThrow(/cut off/);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][2]).toBeUndefined();
  });
});

describe('survivors named by Quality on #6747 (p/132#297)', () => {
  const camp = (id: string) => ({ C1: 'Safetyist', C9: 'Skeptic', C1234: 'Skeptic' } as Record<string, string>)[id];

  it('ids: lowercase d3 is a disagreement id; C1234 is an id (4 digits); C12345 and xC9 are not ids; C9x is a sub-claim of C9 (t/1895 lettered ids)', () => {
    expect(cleanReaderText('See d3 for it.', camp).text).toBe('See that dispute for it.');
    expect(cleanReaderText('See D3 for it.', camp).text).toBe('See that dispute for it.');
    expect(cleanReaderText('Then C1234 wins.', camp).text).toBe("Then the Skeptic's claim wins.");
    for (const t of ['The C12345 label stays.', 'The xC9 label stays.']) expect(cleanReaderText(t, camp)).toEqual({ text: t, changed: false, reasons: [] });
    expect(cleanReaderText('Then C9x wins.', camp).text).toBe("Then the Skeptic's claim wins.");
  });

  it('meta phrases: "as an AI" and "this entry comes from ..." are dropped as sentences', () => {
    expect(cleanReaderText('A real question here? As an AI I cannot say.').text).toBe('A real question here?');
    expect(cleanReaderText('A real question here? This entry comes from a rebuttal.').text).toBe('A real question here?');
    expect(cleanReaderText('A real question here? As a language model I cannot say.').text).toBe('A real question here?');
  });

  it('splitting: abbreviations and initials do not end a sentence, and a sentence may begin with a quote or a digit', () => {
    expect(cleanReaderText('Dr. Smith argues the case. C9 disagrees.', camp).text).toBe("Dr. Smith argues the case. The Skeptic's claim disagrees.");
    expect(cleanReaderText('Compare e.g. the EU rule vs. the US rule. C9 disagrees.', camp).text).toBe("Compare e.g. the EU rule vs. the US rule. The Skeptic's claim disagrees.");
    expect(cleanReaderText('A question? "Quoted start" holds. 3 steps follow. The argument map shows it.').text).toBe('A question? "Quoted start" holds. 3 steps follow.');
  });

  it('never blank: when every sentence is meta-text the original is kept with its ids replaced, spacing intact', () => {
    const c = cleanReaderText('The disagreement list was empty. This entry comes from C9.', camp);
    expect(c.changed).toBe(true);
    expect(c.text).toBe("The disagreement list was empty. This entry comes from the Skeptic's claim.");
  });

  it('unchanged text comes back byte-identical, and an empty or non-string field is left alone', () => {
    const t = 'Two  spaces   and\na newline stay exactly as they were.';
    expect(cleanReaderText(t)).toEqual({ text: t, changed: false, reasons: [] });
    const d: Record<string, unknown> = { preferences: [{ conflict: '', rationale: 5, what_would_change_this: null }] };
    expect(sanitizeSynthesisReaderText(d, BUILTIN_AI_CONTEXT)).toBe(0);
    expect(d.preferences).toEqual([{ conflict: '', rationale: 5, what_would_change_this: null }]);
  });

  it('every reader field is cleaned, one id-bearing sentence per field', () => {
    const leak = 'Real content here. C9 attacks C1.';
    const d = {
      argument_map: [{ claim_id: 'C9', claimant: 'skeptic' }, { claim_id: 'C1', claimant: 'safetyist' }],
      topic_resolution: { restated_question: leak, where_it_landed: leak, what_would_resolve_it: leak },
      preferences: [{ conflict: leak, rationale: leak, what_would_change_this: leak }],
      policy_implications: [{ disagreement: leak, implication: leak, what_would_change_this: leak, positions: [{ pover: 'skeptic', stance: leak }] }],
      areas_of_agreement: [{ point: leak, original_disagreement: leak }],
      areas_of_disagreement: [{ point: leak }],
    } as Record<string, any>;
    const warn = vi.fn();
    const n = sanitizeSynthesisReaderText(d, BUILTIN_AI_CONTEXT, warn);
    expect(n).toBe(13);
    expect(warn).toHaveBeenCalledTimes(13);
    const clean = "Real content here. The Skeptic's claim attacks the Safetyist's claim.";
    const fields = [
      d.topic_resolution.restated_question, d.topic_resolution.where_it_landed, d.topic_resolution.what_would_resolve_it,
      d.preferences[0].conflict, d.preferences[0].rationale, d.preferences[0].what_would_change_this,
      d.policy_implications[0].disagreement, d.policy_implications[0].implication, d.policy_implications[0].what_would_change_this, d.policy_implications[0].positions[0].stance,
      d.areas_of_agreement[0].point, d.areas_of_agreement[0].original_disagreement, d.areas_of_disagreement[0].point,
    ];
    fields.forEach(f => expect(f).toBe(clean));
  });

  it('markMapDerivedPreferences with a missing or non-array areas_of_disagreement counts as no disagreements', () => {
    for (const bad of [undefined, {}, 'x', null]) {
      const data: Record<string, unknown> = { areas_of_disagreement: bad, preferences: [{}] };
      expect(markMapDerivedPreferences(data)).toBe(1);
      expect((data.preferences as Record<string, unknown>[])[0].derived_from).toBe('argument_map');
    }
  });
});

describe('a disagreement id keeps the displayed dispute label (t/1907, Design p/308#160)', () => {
  const synth = () => ({
    // the model's ids (d1, D3) differ from the labels the tiles show: D{n} is the position among the disagreements that have a point
    areas_of_disagreement: [{ id: 'd1', point: 'First?' }, { id: 'x', point: '   ' }, { id: 'D3', point: 'Second?' }],
    preferences: [{ conflict: 'Second?', rationale: 'See D3, and d1, but not D9.', what_would_change_this: 'Nothing.' }],
  });
  it('writes "dispute D{n}" with the displayed label when the id maps to a row, and "that dispute" otherwise', () => {
    const s = synth();
    sanitizeSynthesisReaderText(s, BUILTIN_AI_CONTEXT);
    expect(s.preferences[0].rationale).toBe('See dispute D2, and dispute D1, but not that dispute.');
  });
  it('a second pass changes nothing, the label it wrote is not read as an id', () => {
    const s = synth();
    sanitizeSynthesisReaderText(s, BUILTIN_AI_CONTEXT);
    expect(sanitizeSynthesisReaderText(s, BUILTIN_AI_CONTEXT)).toBe(0);
  });
  it('leaves the structural ids alone', () => {
    const s = synth();
    sanitizeSynthesisReaderText(s, BUILTIN_AI_CONTEXT);
    expect(s.areas_of_disagreement.map(d => d.id)).toEqual(['d1', 'x', 'D3']);
  });
});

describe('the synthesis view cleans stored text at read time (t/1922)', () => {
  const stored = () => ({
    argument_map: [{ claim_id: 'C9', claimant: 'safetyist' }, { claim_id: 'C3', claimant: 'skeptic' }],
    areas_of_disagreement: [],
    preferences: [{ conflict: LEAKED[0], rationale: 'C9 is stronger than C3.', what_would_change_this: 'A dated harm.' }],
  });
  const view = (synthesis: unknown) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters: ['safetyist', 'skeptic'] });
  const text = (v: ReturnType<typeof buildSynthesisView>) => JSON.stringify(v.disputes.map(({ n: _n, ...d }) => d)); // the card's own D1 label is not stored text

  it('a stored synthesis with claim ids and meta-text reads clean in the view, and the stored object is not changed', () => {
    const s = stored();
    const before = JSON.stringify(s);
    const v = view(s);
    expect(text(v)).not.toMatch(IDS);
    expect(text(v)).not.toMatch(META);
    expect(JSON.stringify(s)).toBe(before);
  });
  it('is memoised per stored object: one WARN however many times it is viewed, and the same copy is read', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      const s = stored();
      view(s); view(s); view(s);
      expect(record.mock.calls.filter(c => c[0].level === 'warn' && /read time/.test(c[0].message))).toHaveLength(1);
    } finally { clearGlobalRecorder(); }
  });
  it('clean text is shown as it is and logs nothing', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      view({ areas_of_disagreement: [{ point: 'Compute or capability?' }], preferences: [] });
      expect(record).not.toHaveBeenCalled();
    } finally { clearGlobalRecorder(); }
  });
  it('a view of the stored synthesis equals a view of the already cleaned one (idempotent)', () => {
    const once = stored();
    sanitizeSynthesisReaderText(once as never, BUILTIN_AI_CONTEXT);
    expect(text(view(stored()))).toBe(text(view(once)));
  });
});

describe('read-time cleaner survivors (Quality pins 1, 2, 4 and the unknown claimant, #6706)', () => {
  const one = () => ({
    argument_map: [{ claim_id: 'C9', claimant: 'safetyist' }, { claim_id: 'C3', claimant: 'skeptic' }],
    areas_of_disagreement: [],
    // exactly ONE leaking field: the rationale
    preferences: [{ conflict: 'Should the trigger be compute or capability?', rationale: 'C9 is stronger than C3.', what_would_change_this: 'A dated harm.' }],
  });
  const disputesText = (s: unknown) => JSON.stringify(buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: ['safetyist', 'skeptic'] }).disputes);

  it('pin 1: a stored synthesis with exactly one leaking field is cleaned', () => {
    const t = disputesText(one());
    expect(t).not.toMatch(/\bC\d/);
    expect(t).toContain("The Safetyist's claim is stronger than the Skeptic's claim.");
  });
  it('pin 2: with no recorder installed the cleaning is still applied', () => {
    clearGlobalRecorder();
    const t = disputesText(one());
    expect(t).not.toMatch(/\bC\d/);
    expect(t).toContain("The Safetyist's claim is stronger");
  });
  it('pin 4: the recorded WARN carries the number of cleaned fields', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      const s = {
        argument_map: [{ claim_id: 'C9', claimant: 'safetyist' }, { claim_id: 'C3', claimant: 'skeptic' }],
        areas_of_disagreement: [],
        preferences: [{ conflict: LEAKED[0], rationale: 'C9 is stronger than C3.', what_would_change_this: 'If C3 holds.' }],
      };
      const expected = sanitizeSynthesisReaderText(structuredClone(s) as never, BUILTIN_AI_CONTEXT);
      expect(expected).toBe(3);
      buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: ['safetyist', 'skeptic'] });
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0].data).toEqual({ fields: expected });
      expect(warns[0].message).toContain(`${expected} stored field(s)`);
    } finally { clearGlobalRecorder(); }
  });
  it('a claimant that is not a known camp reads as its raw id in the cleaned wording', () => {
    const s = { argument_map: [{ claim_id: 'C9', claimant: 'mystery-camp' }], areas_of_disagreement: [], preferences: [{ conflict: 'Q?', rationale: 'C9 holds.', what_would_change_this: 'x' }] };
    expect(sanitizeSynthesisReaderText(s as never, BUILTIN_AI_CONTEXT)).toBe(1);
    expect((s.preferences[0] as { rationale: string }).rationale).toBe("The mystery-camp's claim holds.");
  });
});

describe('dispute label idempotency and registry guards (Quality pins on #6787)', () => {
  it('pin 1: text that already says "dispute D2" is unchanged on a second pass, with no WARN', () => {
    const c = cleanReaderText('See dispute D2 for the details.');
    expect(c).toEqual({ text: 'See dispute D2 for the details.', changed: false, reasons: [] });
    const warn = vi.fn();
    const s = { areas_of_disagreement: [{ id: 'd1', point: 'First?' }], preferences: [{ conflict: 'First?', rationale: 'See dispute D1.', what_would_change_this: 'x' }] };
    expect(sanitizeSynthesisReaderText(s as never, BUILTIN_AI_CONTEXT, warn)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });
  it('pin 2: only the exact "dispute " prefix protects a label: "disputes D2" and "dispute  D2" are still ids', () => {
    expect(cleanReaderText('dispute D2 stays.').changed).toBe(false);
    expect(cleanReaderText('disputes D2 changes.').text).toBe('disputes that dispute changes.');
    expect(cleanReaderText('dispute  D2 changes.').text).toBe('dispute  that dispute changes.');
  });
  it('pin 4: a disagreement whose point is not a string (null, a number) is skipped, not thrown on, and does not shift the labels', () => {
    const s = {
      areas_of_disagreement: [{ id: 'd1', point: null }, { id: 'd2', point: 5 }, { id: 'd3', point: 'Real?' }],
      preferences: [{ conflict: 'Real?', rationale: 'See d3 and d1.', what_would_change_this: 'x' }],
    };
    expect(() => sanitizeSynthesisReaderText(s as never, BUILTIN_AI_CONTEXT)).not.toThrow();
    expect((s.preferences[0] as { rationale: string }).rationale).toBe('See dispute D1 and that dispute.');
  });
});
