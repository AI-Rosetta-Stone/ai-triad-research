// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2586 (CL's templates v1.0): the research plans of an open question and of a next move, assembled by code from the view the report shows.
import { describe, it, expect } from 'vitest';
import { buildOpenQuestionPlan, buildNextMovePlan, NOTE_OQ_UNLINKED, NOTE_OQ_UNTYPED, THEME_MAX_WORDS } from './researchPlans.js';
import { NOTE_VALUES, NOTE_DEFINITIONAL, HOW_TO_SEARCH, PITFALLS, PROVENANCE } from './researchBrief.js';
import type { SynthesisView, DisputeCardView, NextMoveView, OpenQuestionView } from './synthesisView.js';

const dispute = (n: string, key: 'empirical' | 'values' | 'definitional' | null, point: string): DisputeCardView => ({
  n, point, type: key ? { label: key, raw: key, known: true, key } : null,
  about: null, verdict: {} as never, why: null, rationale: null, whatWouldChange: null, resolvability: null, positions: [], unmatched: false,
});
const view = (over: { disputes?: DisputeCardView[]; groups?: SynthesisView['openQuestionGroups'] } = {}): SynthesisView => ({
  disputes: over.disputes ?? [
    dispute('D1', 'empirical', 'Does mandatory auditing slow frontier model releases?'),
    dispute('D2', 'values', 'Should safety outrank speed of deployment?'),
    dispute('D3', 'definitional', 'What counts as a frontier model?'),
  ],
  openQuestionGroups: over.groups ?? [{ theme: 'Audit costs', questions: [{ id: 'Q1', text: 'How large are audit costs for small labs?', disputeN: 'D1' }] }],
}) as unknown as SynthesisView;
const q = (over: Partial<OpenQuestionView> = {}): OpenQuestionView => ({ id: 'Q1', text: 'How large are audit costs for small labs?', disputeN: 'D1', ...over });

describe('open question plan', () => {
  it('an open question tied to an EMPIRICAL disagreement gets a plan: its text, the disagreement in the debate words and the topic label', () => {
    const r = buildOpenQuestionPlan(view(), q());
    if (r.kind !== 'brief') throw new Error('expected a plan');
    expect(r.text).toContain('The question: How large are audit costs for small labs?');
    expect(r.text).toContain("The disagreement this question belongs to, in the debate's words: Does mandatory auditing slow frontier model releases?");
    expect(r.text).toContain('Topic label: Audit costs.');
    expect(r.text).toContain('Say first what a good answer would consist of');
    expect(r.text).toContain(HOW_TO_SEARCH);
    expect(r.text).toContain(PITFALLS);
    expect(r.text.trimEnd().endsWith(PROVENANCE)).toBe(true);
    expect(r.words).toBe(r.text.replace(/\s+/g, ' ').trim().split(' ').length);
  });

  it('is not a yes/no brief, and names no id, no camp', () => {
    const r = buildOpenQuestionPlan(view(), q());
    if (r.kind !== 'brief') throw new Error('expected a plan');
    expect(r.text).toContain('This is an open question, not necessarily a yes/no question.');
    expect(r.text).not.toContain('Treat it as a yes/no question');
    expect(r.text).not.toMatch(/\b[DCQ]\d+\b/);
    expect(r.text).not.toMatch(/accelerationist|safetyist|skeptic/i);
  });

  it.each([
    ['tied to a VALUES disagreement', { disputeN: 'D2' }, NOTE_VALUES],
    ['tied to a DEFINITIONAL one', { disputeN: 'D3' }, NOTE_DEFINITIONAL],
    ['tied to none', { disputeN: undefined }, NOTE_OQ_UNLINKED],
    ['tied to a dispute the report does not have', { disputeN: 'D9' }, NOTE_OQ_UNLINKED],
    ['an empty question', { text: '  ' }, NOTE_OQ_UNLINKED],
  ])('%s: a note, no plan', (_n, over, note) => {
    expect(buildOpenQuestionPlan(view(), q(over))).toEqual({ kind: 'note', text: note });
  });

  it('a question tied to a dispute with no recorded type gets its own note, not the unlinked one (t/2600)', () => {
    expect(buildOpenQuestionPlan(view({ disputes: [dispute('D1', null, 'Something?')] }), q())).toEqual({ kind: 'note', text: NOTE_OQ_UNTYPED });
    expect(NOTE_OQ_UNTYPED).not.toBe(NOTE_OQ_UNLINKED);
    expect(NOTE_OQ_UNTYPED).toContain('has no recorded type');
  });

  it('a long topic label is cut to 12 words; no label means no label line', () => {
    const long = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ');
    const r = buildOpenQuestionPlan(view({ groups: [{ theme: long, questions: [q()] }] }), q());
    if (r.kind !== 'brief') throw new Error('expected a plan');
    expect(r.text).toContain(`Topic label: ${long.split(' ').slice(0, THEME_MAX_WORDS).join(' ')}.`);
    expect(r.text).not.toContain(`w${THEME_MAX_WORDS}`);
    const none = buildOpenQuestionPlan(view({ groups: [{ theme: null, questions: [q()] }] }), q());
    if (none.kind !== 'brief') throw new Error('expected a plan');
    expect(none.text).not.toContain('Topic label');
  });

  it('is 650 words or fewer with every quoted field at the 60-word cap', () => {
    const f = `${Array.from({ length: 59 }, (_, i) => `w${i}`).join(' ')}.`;
    const r = buildOpenQuestionPlan(view({ disputes: [dispute('D1', 'empirical', f)], groups: [{ theme: 'a b c d e f g h i j k l', questions: [q({ text: f })] }] }), q({ text: f }));
    if (r.kind !== 'brief') throw new Error('expected a plan');
    expect(r.words).toBeLessThanOrEqual(650);
  });
});

describe('next move plan', () => {
  const move = (kind: NextMoveView['kind'], over: Partial<NextMoveView> = {}): NextMoveView => ({ kind, title: 'T', chip: 'Bears on D1', body: null, context: 'ctx question?', ...over });
  const plan = (v: SynthesisView, m: NextMoveView) => {
    const r = buildNextMovePlan(v, m);
    if (r.kind !== 'brief') throw new Error('expected a plan');
    return r;
  };

  it.each([
    ['empirical', 'The step: find a way to measure what the disagreement turns on.', 'Plan the measurement.', 'Does mandatory auditing slow frontier model releases?'],
    ['definitional', 'The step: agree on what the key terms of the disagreement mean.', 'list the key terms that people could use in different ways', 'What counts as a frontier model?'],
    ['values', 'The step: name the trade-off the disagreement turns on. This is not a question data can settle, so do not look for a winner.', 'name the values in tension', 'Should safety outrank speed of deployment?'],
  ] as const)('%s: its task, its disagreements quoted by their own words, and the common first sentence', (kind, task, ask, point) => {
    const r = plan(view(), move(kind));
    expect(r.text.startsWith('You are helping me plan one next step for a debate between AI-policy positions')).toBe(true);
    expect(r.text).toContain(task);
    expect(r.text).toContain(ask);
    expect(r.text).toContain(`A disagreement this move bears on, in the debate's words: ${point}`);
    expect(r.text.trimEnd().endsWith(PROVENANCE)).toBe(true);
  });

  it('never quotes a D number or a chip, and names no camp', () => {
    for (const kind of ['empirical', 'definitional', 'values'] as const) {
      const r = plan(view(), move(kind, { chip: 'Settles D1, D2' }));
      expect(r.text).not.toMatch(/\bD\d+\b/);
      expect(r.text).not.toContain('Settles');
      expect(r.text).not.toMatch(/accelerationist|safetyist|skeptic/i);
    }
  });

  it('quotes at most three disagreements of the move type, in order', () => {
    const many = [1, 2, 3, 4, 5].map(i => dispute(`D${i}`, 'empirical', `Question number ${i}?`));
    const r = plan(view({ disputes: many }), move('empirical'));
    expect(r.text.split("A disagreement this move bears on").length - 1).toBe(3);
    expect(r.text).toContain('Question number 3?');
    expect(r.text).not.toContain('Question number 4?');
  });

  it('the body is quoted only when it is a real sentence, never a resolvability label', () => {
    for (const label of ['resolvable by evidence', 'negotiable via tradeoffs', 'requires term clarification', null]) {
      expect(plan(view(), move('empirical', { body: label })).text).not.toContain('The synthesis suggested');
    }
    const sentence = 'A pilot audit across five labs would show the real cost.';
    expect(plan(view(), move('empirical', { body: sentence })).text).toContain(`The synthesis suggested: ${sentence}`);
  });

  it('the values plan decides nothing; the definitional and values plans carry the shortened search line, the empirical one the full line', () => {
    expect(plan(view(), move('values')).text).toContain('Do not recommend a side.');
    for (const kind of ['definitional', 'values'] as const) expect(plan(view(), move(kind)).text).not.toContain('Search for evidence on BOTH sides');
    expect(plan(view(), move('empirical')).text).toContain(HOW_TO_SEARCH);
    expect(plan(view(), move('values')).text).toContain('Prefer primary sources: original studies');
  });

  it('a move with no context has no plan, only a note; no dispute of its type still quotes the context', () => {
    expect(buildNextMovePlan(view(), move('empirical', { context: null })).kind).toBe('note');
    expect(plan(view({ disputes: [] }), move('empirical', { context: 'Fallback question?' })).text).toContain("in the debate's words: Fallback question?");
  });

  it('is 600 words or fewer with three disagreements and a body at the 60-word cap', () => {
    const f = `${Array.from({ length: 59 }, (_, i) => `w${i}`).join(' ')}.`;
    const ds = [1, 2, 3].map(i => dispute(`D${i}`, 'empirical', f));
    for (const kind of ['empirical', 'definitional', 'values'] as const) {
      const v = view({ disputes: ds.map(d => ({ ...d, type: { ...d.type!, key: kind } })) });
      expect(plan(v, move(kind, { body: f })).words).toBeLessThanOrEqual(600);
    }
  });

  // Quality's three pins on #7912 (p/132#476).
  it("a plan quotes only the disagreements of its OWN type: the values plan never quotes an empirical or definitional point, and so on", () => {
    const others: Record<string, string[]> = {
      empirical: ['Should safety outrank speed of deployment?', 'What counts as a frontier model?'],
      definitional: ['Does mandatory auditing slow frontier model releases?', 'Should safety outrank speed of deployment?'],
      values: ['Does mandatory auditing slow frontier model releases?', 'What counts as a frontier model?'],
    };
    for (const kind of ['empirical', 'definitional', 'values'] as const) {
      const r = plan(view(), move(kind));
      for (const other of others[kind]) expect(r.text).not.toContain(other);
    }
  });

  it('every quoted field is clipped to 60 words at a sentence end, with an ellipsis (the question, the disagreement, the body)', () => {
    const sentence = (tag: string, n: number) => `${Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ')}.`;
    const long = `${sentence('a', 30)} ${sentence('b', 40)}`; // 70 words: the cut is after the first sentence (30 words)
    const clipped = `${sentence('a', 30)} …`;
    const v = view({ disputes: [dispute('D1', 'empirical', long)] });
    const oq = buildOpenQuestionPlan(v, q({ text: long }));
    if (oq.kind !== 'brief') throw new Error('expected a plan');
    expect(oq.text).toContain(`The question: ${clipped}`);
    expect(oq.text).toContain(`in the debate's words: ${clipped}`);
    expect(oq.text).not.toContain('b0');
    const nm = plan(v, move('empirical', { body: long }));
    expect(nm.text).toContain(`A disagreement this move bears on, in the debate's words: ${clipped}`);
    expect(nm.text).toContain(`The synthesis suggested: ${clipped}`);
    expect(nm.text).not.toContain('b0');
  });

  it("the definitional and values plans carry exactly the first two sentences of the search line", () => {
    const firstTwo = 'Prefer primary sources: original studies, datasets, official statistics, court filings, the text of the law. For claims about AI systems, model cards, technical reports with reproducible evaluations, dated leaderboard snapshots (give the date) and official regulatory or legislative texts also count as primary.';
    expect(HOW_TO_SEARCH.startsWith(firstTwo)).toBe(true);
    for (const kind of ['definitional', 'values'] as const) {
      const text = plan(view(), move(kind)).text;
      expect(text).toContain(`How to search: ${firstTwo}\n\n${PROVENANCE}`);
    }
  });
});