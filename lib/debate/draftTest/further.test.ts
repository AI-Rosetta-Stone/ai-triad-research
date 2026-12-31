import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../types/session.js';
import { draftFurtherCounts } from './callCount.js';
import { carryOver } from './carryOver.js';
import { canDebateFurther, debateFurther } from './further.js';
import { runPart, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftProblem, DraftTest } from './types.js';

const soul = { value_hierarchy: [], epistemic_stance: [], boundaries: { hardcoded: [], softcoded: [] } } as never;
const draft = (): DraftTest => ({ parts: [{ id: 'P1', title: 't', text: 'Staff must log every use.', after: '', state: 'not_started', entry_ids: [] }], agenda: ['P1'] });

const none = { position: 'none', problems: [], taxonomy_ids: [] };
const opposed = { position: 'objection', problems: [{ quote: 'log every use', what_goes_wrong: 'Too much work.' }], fixes: [{ problem: 'N1', change: 'Log weekly.' }], taxonomy_ids: [] };

/** A stand-in debate: the safetyist objects and proposes a change; later rounds answer every listed change. */
function stage(answer: 'accept' | 'object') {
  const transcript: TranscriptEntry[] = [];
  const prompts: { camp: string; prompt: string }[] = [];
  let down = false;
  let n = 0;
  const deps: RunPartDeps = {
    camps: (['accelerationist', 'safetyist', 'skeptic'] as const).map(id => ({ id, viewpoint: `You are ${id}.`, soul })),
    grounding: async () => '', taxonomy: false, matchAgainst: 'part', knownTaxonomyId: () => true,
    newId: () => `e${++n}`, now: () => 'now',
    save: async (_test, added) => { if (added) transcript.push(added); },
    ask: async (prompt, camp) => {
      if (down) throw new Error('down');
      prompts.push({ camp, prompt });
      if (!prompt.includes('LATER ROUND')) return JSON.stringify(camp === 'safetyist' ? opposed : none);
      const listed = camp === 'safetyist' ? [] : ['F1'];
      return JSON.stringify({ verdicts: listed.map(fix => ({ fix, answer, reason: 'r' })), new_problems: [], new_fixes: [], own: [], taxonomy_ids: [] });
    },
  };
  return { deps, transcript, prompts, fail: (v: boolean) => { down = v; } };
}

async function debated(answer: 'accept' | 'object') {
  const s = stage(answer);
  const { test } = await runPart(draft(), 'P1', [], s.deps);
  s.prompts.length = 0;
  return { ...s, test };
}

describe('debate this further', () => {
  it('is offered while a change has an objection, not once every change is accepted', async () => {
    const open = await debated('object');
    expect(canDebateFurther(open.test.parts[0], open.transcript)).toBe(true);
    const closed = await debated('accept');
    expect(canDebateFurther(closed.test.parts[0], closed.transcript)).toBe(false);
    const part = open.test.parts[0];
    expect(canDebateFurther({ ...part, fixed: true }, open.transcript)).toBe(false);
    expect(canDebateFurther({ ...part, text: 'Edited.' }, open.transcript)).toBe(false);
    expect(canDebateFurther({ ...part, state: 'stopped' }, open.transcript)).toBe(false);
    await expect(debateFurther(closed.test, 'P1', closed.transcript, closed.deps)).rejects.toThrow('anything left open');
  });

  it('runs exactly one more later round each press, numbered after the last', async () => {
    const s = await debated('object');
    const before = s.test.parts[0].entry_ids.length;
    const rounds = Math.max(...s.transcript.map(e => (e.metadata!.draft as { round: number }).round));
    const { test, added } = await debateFurther(s.test, 'P1', s.transcript, s.deps);
    expect(s.prompts).toHaveLength(3);
    expect(s.prompts.every(p => p.prompt.includes('LATER ROUND') && p.prompt.includes('Log weekly.'))).toBe(true);
    expect(added.map(e => (e.metadata!.draft as { round: number }).round)).toEqual([rounds + 1, rounds + 1, rounds + 1]);
    expect(test.parts[0]).toMatchObject({ state: 'done' });
    expect(test.parts[0]).not.toHaveProperty('further_round');
    expect(test.parts[0].entry_ids).toHaveLength(before + 3);
  });

  it('keeps the list through a round nobody answers, and Continue finishes that round', async () => {
    const s = await debated('object');
    const listed: DraftProblem[] = [{ id: 'P1-1', title: 't', quote: 'log every use', what: 'w', raised_by: ['safetyist'], entry_ids: ['e1'], fixes: [] }];
    const withList: DraftTest = { ...s.test, parts: [{ ...s.test.parts[0], problems: listed }] };
    s.fail(true);
    const stopped = (await debateFurther(withList, 'P1', s.transcript, s.deps)).test;
    expect(stopped.parts[0]).toMatchObject({ state: 'stopped', problems: listed });
    const round = stopped.parts[0].further_round!;
    s.fail(false);
    const done = await runPart(stopped, 'P1', s.transcript, s.deps);
    expect(s.prompts).toHaveLength(3);
    expect(done.added.map(e => (e.metadata!.draft as { round: number }).round)).toEqual([round, round, round]);
    expect(done.test.parts[0]).toMatchObject({ state: 'done', problems: listed });
    expect(done.test.parts[0]).not.toHaveProperty('earlier');
  });

  it('counts the round, the summary and the check', () => {
    expect(draftFurtherCounts(3)).toEqual({ fewest: 4, most: 5, ceiling: 10 });
  });
});

describe('rebuilding a list the author has worked on', () => {
  const fix = (id: string, text: string, entry_ids: string[]) => ({ id, text, ai_drafted: false, entry_ids });
  const old: DraftProblem[] = [
    { id: 'P1-1', title: 'a', quote: 'q1', what: 'w', raised_by: ['safetyist'], entry_ids: ['e1'], fixes: [fix('P1-1-F1', 'Log weekly.', ['e1'])], answer: { kind: 'changed', fix_id: 'P1-1-F1', text: 'mine' }, owner: 'me' },
    { id: 'P1-2', title: 'b', quote: 'q2', what: 'w', raised_by: ['skeptic'], entry_ids: ['e2'], fixes: [], answer: { kind: 'kept', reply: 'why' } },
  ];
  const part: DraftPart = { id: 'P1', title: 't', text: 'T', debated_text: 'T', after: '', state: 'done', entry_ids: [], problems: old };
  const fresh = (p: Partial<DraftProblem>) => ({ title: 'n', quote: 'q1', what: 'w2', raised_by: ['safetyist'], entry_ids: ['e1', 'e9'], fixes: [] as DraftProblem['fixes'], ...p });

  it('keeps the id, the answer and the picked fix on a problem it can match', () => {
    const next = carryOver(part, [fresh({ quote: 'new words', entry_ids: ['e7'] }), fresh({ fixes: [fix('', 'Other.', ['e9']), fix('', 'Log weekly.', ['e9'])] })]);
    expect(next.problems!.map(p => p.id)).toEqual(['P1-3', 'P1-1']);
    expect(next.problems![1]).toMatchObject({ owner: 'me', answer: { kind: 'changed', fix_id: 'P1-1-F2', text: 'mine' } });
    expect(next.earlier).toEqual([{ text: 'T', problems: [old[1]] }]);
  });

  it('needs both the quote and a shared statement to match', () => {
    const next = carryOver(part, [fresh({ entry_ids: ['e9'] }), fresh({ quote: 'q3', entry_ids: ['e2'] })]);
    expect(next.problems!.every(p => !p.answer)).toBe(true);
    expect(next.earlier![0].problems).toEqual(old);
  });

  it('keeps the old problem readable when the picked fix is gone', () => {
    const next = carryOver(part, [fresh({}), fresh({ quote: 'q2', entry_ids: ['e2'] })]);
    expect(next.problems![0].answer).toEqual({ kind: 'changed', text: 'mine' });
    expect(next.earlier![0].problems).toEqual([old[0]]);
  });
});
