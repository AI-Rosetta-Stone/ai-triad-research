// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitDraft } from './parts.js';
import { runPart } from './runPart.js';
import { askReasons, type ReasonsDeps } from './why.js';
import type { TranscriptEntry } from '../types/session.js';
import type { SpeakerId } from '../types/phase.js';
import type { DraftProblem, DraftTest } from './types.js';

const SOUL = { value_hierarchy: ['Observed over projected — what is measured now outweighs a forecast.'], epistemic_stance: ['Separate demonstration from deployment.'], boundaries: { hardcoded: ['Neither utopia nor apocalypse is inevitable'], softcoded: ['AI is not exceptional without measured data'] } };
const IDEAS = '[skp-beliefs-001] A belief.\n[skp-desires-002] A desire.\n[skp-intentions-003] An intention.\n[pol-001] A policy.';
const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem => ({ id, title: 't', quote: `ZZQUOTE ${id}`, what: 'ZZWHAT', raised_by: ['skeptic'], entry_ids: ['e1'], fixes: [], ...over });

const draft = (problems: DraftProblem[]): DraftTest => ({
  parts: [{ id: 'P1', title: 't', text: 'The new words.', debated_text: 'The old words.', after: '', state: 'done', entry_ids: ['e1', 'e2'], problems }],
  agenda: ['P1'],
});
const entry = (id: string, camp: string, round: number, content: string): TranscriptEntry =>
  ({ id, timestamp: '', type: 'statement', speaker: camp, content, taxonomy_refs: [], metadata: { draft: { part: 'P1', round, camp, reply: {} } } }) as unknown as TranscriptEntry;
const TRANSCRIPT = [entry('e1', 'skeptic', 1, 'ZZFIRST'), entry('e2', 'safetyist', 1, 'ZZOTHER')];

const slot = (text = '', id = '') => ({ text, id });
const answer = (label: string, over: object = {}) => ({ problem: label, stand: 'objection', belief: slot('b', 'skp-beliefs-001'), desire: slot(), intention: slot(), words_take_for_granted: 'w', must_achieve: 'm', ...over });
const reply = (...why: object[]) => JSON.stringify({ why });

function setup(answers: string[], camps: string[] = ['skeptic'], signal?: AbortSignal) {
  let latest: DraftTest | undefined;
  const prompts: string[] = [];
  const deps: ReasonsDeps = {
    camps: camps.map(id => ({ id: id as SpeakerId, viewpoint: `You are ${id}.`, soul: SOUL })),
    taxonomy: true,
    matchAgainst: 'part',
    grounding: async () => IDEAS,
    ask: async prompt => { prompts.push(prompt); const next = answers.shift(); if (next === undefined) throw new Error('down'); return next; },
    save: async change => (latest = change(latest!)),
    signal,
  };
  const run = (test: DraftTest) => { latest = test; return askReasons(test, 'P1', TRANSCRIPT, deps); };
  return { run, prompts, deps, edit: (change: (t: DraftTest) => DraftTest) => { latest = change(latest!); } };
}
const whyOf = (test: DraftTest, at = 0) => test.parts[0].problems![at].why?.skeptic;

const ideasIn = (prompt: string): string => /=== TAXONOMY CONTEXT ===\n([\s\S]*?)\n=== END TAXONOMY CONTEXT ===/.exec(prompt)![1];

afterEach(() => vi.restoreAllMocks());

describe('askReasons', () => {
  it.each(['part', 'draft'] as const)('shows each reader the ideas its debate prompt held (matched against the %s)', async matchAgainst => {
    const camps = (['accelerationist', 'safetyist', 'skeptic'] as const).map(id => ({ id, viewpoint: `You are ${id}.`, soul: SOUL }));
    // The block depends on who asks and on what it is matched against, as the real selection does.
    const grounding = async (camp: SpeakerId, matchText: string) => `[skp-beliefs-001] ${camp}: ${matchText}`;
    const transcript: TranscriptEntry[] = [];
    const debated = new Map<string, string>();
    let n = 0;
    const base = { camps, grounding, taxonomy: true, matchAgainst };
    const ran = await runPart({ parts: splitDraft('A caseworker reviews every refusal.\n\nThe vendor keeps records.'), agenda: ['P1', 'P2'] }, 'P1', [], {
      ...base, rounds: 1, newId: () => `e${++n}`, now: () => '',
      ask: async (prompt, camp) => { debated.set(camp, ideasIn(prompt)); return '{"position":"none","problems":[],"taxonomy_ids":[]}'; },
      save: async (_saved, added) => { if (added) transcript.push(added); },
    });
    const problems = [problem('P1-1', { raised_by: camps.map(c => c.id) })];
    // The author edits the part after the debate: the selection still goes by the words that were debated.
    let latest: DraftTest = { ...ran.test, parts: ran.test.parts.map(p => (p.id === 'P1' ? { ...p, state: 'done' as const, problems, debated_text: p.text, text: 'Other words.' } : p)) };
    const asked = new Map<string, string>();
    await askReasons(latest, 'P1', transcript, {
      ...base,
      ask: async (prompt, camp) => { asked.set(camp, ideasIn(prompt)); return reply(answer('L1')); },
      save: async change => (latest = change(latest)),
    });
    expect(asked.size).toBe(3);
    expect(asked).toEqual(debated);
  });

  it('shows the reader the debated words, its own statements and every debated problem, its own marked', async () => {
    const s = setup([reply(answer('L1'), answer('L2'))]);
    await s.run(draft([problem('P1-1', { fixes: [{ id: 'f', text: 'ZZFIX', ai_drafted: false, entry_ids: [] }], answer: { kind: 'kept', reply: 'ZZAUTHOR' } }), problem('P1-2', { raised_by: ['safetyist'] }), problem('P1-3', { from_wording: true, quote: 'ZZNOTE' })]));
    expect(s.prompts).toHaveLength(1);
    const [prompt] = s.prompts;
    expect(prompt).toContain('=== THE PART ===\nThe old words.\n=== END THE PART ===');
    expect(prompt).not.toContain('The new words.');
    expect(prompt).toContain('Round 1:\nZZFIRST');
    expect(prompt).toContain('L1 (yours). On "ZZQUOTE P1-1": ZZWHAT\nL2. On "ZZQUOTE P1-2": ZZWHAT\n=== END LISTED PROBLEMS ===');
    for (const not of ['ZZOTHER', 'ZZFIX', 'ZZAUTHOR', 'ZZNOTE', 'EARLIER PARTS']) expect(prompt).not.toContain(not);
  });

  it('keeps a reason only when it rests on an offered idea of its kind or a copied line', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup([reply(
      answer('L1', { desire: slot('d', '[skp-desires-002]'), intention: slot('i', '4. observed over projected — what is measured now') }),
      answer('L2', { belief: slot('b', 'skp-beliefs-999'), desire: slot('d', 'skp-beliefs-001'), intention: slot('i', 'pol-001') }),
      answer('L3', { belief: slot('b', 'Neither utopia nor apocalypse is inevitable.'), desire: slot('d', 'too short'), intention: slot('no id') }),
    )]);
    const test = await s.run(draft([problem('P1-1'), problem('P1-2'), problem('P1-3')]));
    // The line copied under the wrong list number is not a copy of any line.
    expect(whyOf(test)).toEqual({ belief: { text: 'b', idea: 'skp-beliefs-001' }, desire: { text: 'd', idea: 'skp-desires-002' }, takes_for_granted: 'w', must_achieve: 'm' });
    expect(whyOf(test, 1)).toEqual({ takes_for_granted: 'w', must_achieve: 'm' });
    expect(whyOf(test, 2)).toEqual({ belief: { text: 'b', line: 'Neither utopia nor apocalypse is inevitable.' }, takes_for_granted: 'w', must_achieve: 'm' });
  });

  it('tells a dropped problem from one with no usable reason', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = { stand: 'none', belief: slot(), desire: slot(), intention: slot(), words_take_for_granted: '', must_achieve: '' };
    const s = setup([reply(answer('L1', empty), answer('L2', { ...empty, stand: 'condition', belief: slot('b', 'nonsense') }))]);
    const test = await s.run(draft([problem('P1-1'), problem('P1-2')]));
    expect(whyOf(test)).toBe('dropped');
    expect(whyOf(test, 1)).toEqual({});
  });

  it('asks again for a problem left out, keeps what was answered, and marks the rest unread', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup([reply(answer('L2', { must_achieve: 'first' })), reply(answer('L2', { must_achieve: 'second' }))]);
    const test = await s.run(draft([problem('P1-1'), problem('P1-2')]));
    expect(s.prompts).toHaveLength(2);
    expect(whyOf(test)).toBe('unread');
    expect(whyOf(test, 1)).toMatchObject({ must_achieve: 'first' });
    expect(warn.mock.calls.join(' ')).not.toContain('ZZ');
  });

  it('asks only where there is no answer or it was unreadable, and not at all for a list that is out of date', async () => {
    const s = setup([reply(answer('L1'))]);
    const test = await s.run(draft([problem('P1-1', { why: { skeptic: 'dropped' } }), problem('P1-2', { why: { skeptic: 'unread' } })]));
    expect(s.prompts[0]).toContain('L1 (yours). On "ZZQUOTE P1-2"');
    expect(s.prompts[0]).not.toContain('ZZQUOTE P1-1');
    expect(whyOf(test)).toBe('dropped');
    const stale = draft([problem('P1-1')]);
    stale.parts[0].list_stale = true;
    const none = setup([]);
    expect(await none.run(stale)).toBe(stale);
    expect(none.prompts).toHaveLength(0);
  });

  it('marks reasons from asking again, and not those from the call after the debate', async () => {
    const first = await setup([reply(answer('L1'))]).run(draft([problem('P1-1')]));
    expect(first.parts[0].problems![0].why_asked_again).toBeUndefined();

    const unread = await setup([reply(answer('L1'))]).run(draft([problem('P1-1', { why: { skeptic: 'unread' } })]));
    expect(unread.parts[0].problems![0].why_asked_again).toEqual(['skeptic']);

    // The first call was stopped, so nothing was saved: only the host knows this one comes later.
    const s = setup([reply(answer('L1'))]);
    s.deps.again = true;
    const later = await s.run(draft([problem('P1-1')]));
    expect(later.parts[0].problems![0].why_asked_again).toEqual(['skeptic']);
  });

  it.each(['objection', 'condition'] as const)('saves a reader who joins a problem it did not raise as %s, apart from raised_by', async stand => {
    const s = setup([reply(answer('L1', { stand }))]);
    const [saved] = (await s.run(draft([problem('P1-1', { raised_by: ['safetyist'] })]))).parts[0].problems!;
    expect(s.prompts[0]).toContain('L1. On "ZZQUOTE P1-1"');
    expect(saved.raised_by).toEqual(['safetyist']);
    expect(saved.stand).toEqual({ skeptic: stand });
    expect(saved.why!.skeptic).toMatchObject({ must_achieve: 'm' });
  });

  it('saves a none, and a joiner with no reason, as none without reasons, and does not ask again', async () => {
    const bare = { belief: slot(), desire: slot(), intention: slot(), words_take_for_granted: '', must_achieve: '' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup([reply(answer('L1', { ...bare, stand: 'none' }), answer('L2', bare))]);
    const other = { raised_by: ['safetyist'] };
    const test = await s.run(draft([problem('P1-1', other), problem('P1-2', other)]));
    for (const saved of test.parts[0].problems!) {
      expect(saved.stand).toEqual({ skeptic: 'none' });
      expect(saved.why).toEqual({});
    }
    await s.run(test);
    expect(s.prompts).toHaveLength(1);
    // Only the agreement with nothing behind it is counted, and no draft words are logged.
    expect(warn.mock.calls.join(' ')).toContain('1 agreement(s)');
    expect(warn.mock.calls.join(' ')).not.toContain('ZZ');
  });

  it('saves a reader whose reply was lost twice as unread, never as none', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup(['not json', reply({ ...answer('L1'), stand: 'maybe' })]);
    const [saved] = (await s.run(draft([problem('P1-1', { raised_by: ['safetyist'] })]))).parts[0].problems!;
    expect(s.prompts).toHaveLength(2);
    expect(saved.why!.skeptic).toBe('unread');
    expect(saved.stand).toBeUndefined();
  });

  it('drops the lost mark when the reader is asked again and answers none', async () => {
    const s = setup([reply(answer('L1', { stand: 'none' }))]);
    const [saved] = (await s.run(draft([problem('P1-1', { raised_by: ['safetyist'], why: { skeptic: 'unread' } })]))).parts[0].problems!;
    expect(saved.stand).toEqual({ skeptic: 'none' });
    expect(saved.why).toEqual({});
  });

  it('leaves a run saved without stand as it is', async () => {
    const s = setup([]);
    const old = draft([problem('P1-1', { why: { skeptic: { must_achieve: 'then' } } })]);
    expect(await s.run(old)).toBe(old);
    expect(s.prompts).toHaveLength(0);
  });

  it('keeps what the author did during the call', async () => {
    const s = setup([]);
    s.deps.ask = async () => {
      s.edit(t => ({ ...t, parts: t.parts.map(p => ({ ...p, text: 'Typed meanwhile.', problems: p.problems!.map(q => ({ ...q, answer: { kind: 'kept' as const } })) })) }));
      return reply(answer('L1'));
    };
    const test = await s.run(draft([problem('P1-1')]));
    expect(test.parts[0].text).toBe('Typed meanwhile.');
    expect(test.parts[0].problems![0].answer).toEqual({ kind: 'kept' });
    expect(whyOf(test)).toMatchObject({ must_achieve: 'm' });
  });

  it('saves nothing for a reader whose call was stopped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = new AbortController();
    const s = setup([], ['skeptic'], stop.signal);
    s.deps.ask = async () => { stop.abort(); throw new Error('aborted'); };
    const test = await s.run(draft([problem('P1-1')]));
    expect(test.parts[0].problems![0]).not.toHaveProperty('why');
  });
});
