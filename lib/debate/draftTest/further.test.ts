import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../types/session.js';
import { draftFurtherCounts } from './callCount.js';
import { draftPositions } from './positions.js';
import { carryOver } from './carryOver.js';
import { canDebateFurther, debateFurther } from './further.js';
import { runPart, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftProblem, DraftTest } from './types.js';

const soul = { value_hierarchy: [], epistemic_stance: [], boundaries: { hardcoded: [], softcoded: [] } } as never;
const draft = (): DraftTest => ({ parts: [{ id: 'P1', title: 't', text: 'Staff must log every use.', after: '', state: 'not_started', entry_ids: [] }], agenda: ['P1'] });

const none = { position: 'none', problems: [], taxonomy_ids: [] };
const opposed = { position: 'objection', problems: [{ quote: 'log every use', what_goes_wrong: 'Too much work.' }], fixes: [{ problem: 'N1', change: 'Log weekly.' }], taxonomy_ids: [] };

/** A stand-in debate: the safetyist objects and proposes a change; later rounds answer every listed change. */
function stage(answer: 'accept' | 'object', addsLater = false) {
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
      const added = addsLater && camp === 'skeptic' ? [{ problem: 'X1', change: `Another change number ${prompts.length}.` }] : [];
      const ids = [...new Set(prompt.match(/\bF\d+(?=\. Change)/g) ?? [])];
      const judged = camp === 'skeptic' ? ids.filter(id => !addsLater || id === 'F1') : addsLater ? ids : listed;
      return JSON.stringify({ verdicts: judged.map(fix => ({ fix, answer, reason: 'r' })), new_problems: [], new_fixes: added, own: [], taxonomy_ids: [] });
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
    expect(test.parts[0].list_stale).toBe(true);
    // Not offered again until the list has been rebuilt, so a second round is not paid for first.
    expect(canDebateFurther(test.parts[0], [...s.transcript])).toBe(false);
  });

  it('stops after the added round even when that round adds a change', async () => {
    const s = await debated('object');
    const adding = stage('object', true);
    const { test } = await debateFurther(s.test, 'P1', s.transcript, adding.deps);
    expect(adding.prompts).toHaveLength(3);
    expect(test.parts[0].state).toBe('done');
  });

  it('starts from the first round again when the text changed after a stopped added round', async () => {
    const s = await debated('object');
    s.fail(true);
    const stopped = (await debateFurther(s.test, 'P1', s.transcript, s.deps)).test;
    s.fail(false);
    const edited: DraftTest = { ...stopped, parts: [{ ...stopped.parts[0], text: 'Staff must log every use. Always.', list_stale: true }] };
    const { test, added } = await runPart(edited, 'P1', s.transcript, s.deps);
    expect((added[0].metadata!.draft as { round: number }).round).toBe(1);
    expect(added.length).toBeGreaterThan(3);
    expect(test.parts[0]).not.toHaveProperty('further_round');
    expect(test.parts[0]).not.toHaveProperty('list_stale');
  });

  it('keeps the list through a round nobody answers, and Continue finishes that round', async () => {
    const s = await debated('object');
    const listed: DraftProblem[] = [{ id: 'P1-1', title: 't', quote: 'log every use', what: 'w', raised_by: ['safetyist'], entry_ids: ['e1'], fixes: [] }];
    const withList: DraftTest = { ...s.test, parts: [{ ...s.test.parts[0], problems: listed }] };
    s.fail(true);
    const stopped = (await debateFurther(withList, 'P1', s.transcript, s.deps)).test;
    expect(stopped.parts[0]).toMatchObject({ state: 'stopped', problems: listed });
    expect(stopped.parts[0]).not.toHaveProperty('list_stale');
    const round = stopped.parts[0].further_round!;
    s.fail(false);
    const done = await runPart(stopped, 'P1', s.transcript, s.deps);
    expect(s.prompts).toHaveLength(3);
    expect(done.added.map(e => (e.metadata!.draft as { round: number }).round)).toEqual([round, round, round]);
    expect(done.test.parts[0]).toMatchObject({ state: 'done', problems: listed, list_stale: true });
    expect(done.test.parts[0]).not.toHaveProperty('earlier');
  });

  it('counts the round, the summary, the check and the reasons', () => {
    expect(draftFurtherCounts(3)).toEqual({ fewest: 4, most: 10, ceiling: 20 });
  });
});

describe('what counts as open', () => {
  const part: DraftPart = { id: 'P1', title: 't', text: 'T', debated_text: 'T', after: '', state: 'done', entry_ids: [] };
  type Verdict = [camp: string, round: number, agrees: boolean];
  /** The safetyist's change in round 1, then these answers to it. */
  const offered = (verdicts: Verdict[], over: Partial<DraftPart> = {}): boolean => {
    const reply = { problems: [], fixes: [], verdicts: [], notes: [], own: [], taxonomy_ids: [] };
    const turns = [
      { part: 'P1', round: 1, camp: 'safetyist', reply: { ...reply, problems: [{ quote: 'T', what: 'w' }], fixes: [{ problem: 'N1', change: 'c' }] } },
      ...verdicts.map(([camp, round, agrees]) => ({ part: 'P1', round, camp, reply: { ...reply, verdicts: [{ on: 'F1', agrees }] } })),
    ];
    const transcript = turns.map((draft, i) => ({ id: `t${i}`, metadata: { draft } })) as unknown as TranscriptEntry[];
    return canDebateFurther({ ...part, entry_ids: transcript.map(e => e.id), ...over }, transcript);
  };

  it('offers a change nobody has answered', () => {
    expect(offered([])).toBe(true);
  });

  it('goes by each viewpoint\'s latest answer', () => {
    expect(offered([['skeptic', 2, false], ['skeptic', 3, true]])).toBe(false);
    expect(offered([['skeptic', 2, true], ['skeptic', 3, false]])).toBe(true);
  });

  it('does not count the proposer\'s answer to their own change', () => {
    expect(offered([['skeptic', 2, true], ['safetyist', 2, false]])).toBe(false);
  });

  it('is not offered for a part last debated as one that cannot change', () => {
    expect(offered([], { debated_fixed: true })).toBe(false);
  });
});

describe('each reader\'s answer', () => {
  const entry = (id: string, camp: string, round: number, position?: string): TranscriptEntry =>
    ({ id, timestamp: '', type: 'statement', speaker: camp, content: '', taxonomy_refs: [], metadata: { draft: { part: 'P1', round, camp, reply: { ...(position ? { position } : {}) } } } }) as unknown as TranscriptEntry;

  it('comes from the first reading and the saved list, so a round the list lacks changes nothing', () => {
    const problem = { id: 'P1-1', title: '', quote: 'q', what: 'w', raised_by: ['skeptic'], entry_ids: [], fixes: [] };
    const part: DraftPart = { id: 'P1', title: 't', text: 'T', after: '', state: 'done', entry_ids: ['a', 'b', 'c'], problems: [problem, { ...problem, id: 'P1-2', raised_by: ['accelerationist'], from_wording: true }] };
    const transcript = [entry('a', 'skeptic', 1, 'none'), entry('b', 'accelerationist', 1, 'none'), entry('c', 'skeptic', 2)];
    expect(draftPositions(part, transcript)).toEqual({ skeptic: 'objection', accelerationist: 'none' });
    expect(draftPositions(part, transcript.slice(0, 2))).toEqual(draftPositions(part, transcript));
  });

  it('does not count a problem its reader has since said they do not hold', () => {
    const problem = { id: 'P1-1', title: '', quote: 'q', what: 'w', raised_by: ['skeptic', 'safetyist'], entry_ids: [], fixes: [], why: { skeptic: 'dropped' as const, safetyist: 'unread' as const } };
    const part: DraftPart = { id: 'P1', title: 't', text: 'T', after: '', state: 'done', entry_ids: ['a', 'b'], problems: [problem] };
    const transcript = [entry('a', 'skeptic', 1, 'none'), entry('b', 'safetyist', 1, 'none')];
    expect(draftPositions(part, transcript)).toEqual({ skeptic: 'none', safetyist: 'objection' });
    // One they still hold counts, whatever they dropped.
    const held = { ...problem, id: 'P1-2', why: undefined };
    expect(draftPositions({ ...part, problems: [problem, held] }, transcript)).toEqual({ skeptic: 'objection', safetyist: 'objection' });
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
    // Reasons belong to the list they were given for: a rebuilt one is asked again (t/3962).
    expect(carryOver({ ...part, problems: old.map(p => ({ ...p, why: { skeptic: 'dropped' as const } })) }, [fresh({})]).problems![0]).not.toHaveProperty('why');
    expect(next.earlier).toEqual([{ text: 'T', problems: [old[1]] }]);
    // What a rebuilt list drops is not a result: the screens never show it as one.
    expect(next.earlier![0]).not.toHaveProperty('result');
  });

  it('keeps the who and kind the author edited', () => {
    const edited: DraftPart = { ...part, problems: [{ ...old[1], who: { text: 'unions', edited: true }, kind: { text: 'Legal', edited: true } }] };
    const next = carryOver(edited, [fresh({ quote: 'q2', entry_ids: ['e2'], who: { text: 'model' }, kind: { text: 'model' } })]);
    expect(next.problems![0]).toMatchObject({ who: { text: 'unions', edited: true }, kind: { text: 'Legal', edited: true } });
  });

  it('gives an old id to one new problem only', () => {
    const untouched = { ...part, problems: [{ ...old[0], answer: undefined, owner: undefined }] };
    const next = carryOver(untouched, [fresh({}), fresh({})]);
    expect(next.problems!.map(p => p.id)).toEqual(['P1-1', 'P1-2']);
  });

  const same = (id: string, what: string, over: Partial<DraftProblem> = {}): DraftProblem =>
    ({ id, title: what, quote: 'q1', what, raised_by: ['safetyist'], entry_ids: ['e1'], fixes: [], ...over });
  const two = (first: Partial<DraftProblem>, second: Partial<DraftProblem> = {}): DraftPart =>
    ({ ...part, problems: [same('P1-1', 'costs', first), same('P1-2', 'privacy', second)] });

  it('keeps each answer with its own problem when two share the words and the statement and come back swapped', () => {
    const next = carryOver(two({ answer: { kind: 'kept', reply: 'cost is fine' } }), [fresh({ what: 'privacy' }), fresh({ what: 'costs' })]);
    expect(next.problems!.map(p => [p.id, p.what, p.answer?.reply])).toEqual([['P1-2', 'privacy', undefined], ['P1-1', 'costs', 'cost is fine']]);
    expect(next).not.toHaveProperty('earlier');
  });

  it('does not guess between two equally close problems when the author has worked on one', () => {
    const before = two({ answer: { kind: 'kept', reply: 'cost is fine' } });
    const next = carryOver(before, [fresh({ what: 'said differently' }), fresh({ what: 'also differently' })]);
    expect(next.problems!.map(p => [p.id, p.answer])).toEqual([['P1-3', undefined], ['P1-4', undefined]]);
    expect(next.earlier![0].problems).toEqual(before.problems);
  });

  it('tells two equally worded problems apart by who raised them', () => {
    const before = two({ answer: { kind: 'kept', reply: 'cost is fine' } }, { raised_by: ['skeptic'] });
    const next = carryOver(before, [fresh({ what: 'said differently', raised_by: ['skeptic'] }), fresh({ what: 'also differently' })]);
    expect(next.problems!.map(p => [p.id, p.answer?.reply])).toEqual([['P1-2', undefined], ['P1-1', 'cost is fine']]);
  });

  it('gives the old problem to the new one that shares more of its statements, whatever the order', () => {
    const before = { ...part, problems: [same('P1-1', 'costs', { entry_ids: ['e1', 'e2'], owner: 'me' })] };
    const next = carryOver(before, [fresh({ entry_ids: ['e1'] }), fresh({ entry_ids: ['e1', 'e2'] })]);
    expect(next.problems!.map(p => [p.id, p.owner])).toEqual([['P1-2', undefined], ['P1-1', 'me']]);
  });

  it('never matches a problem found in the wording with one the debate raised', () => {
    const next = carryOver({ ...part, problems: [same('P1-1', 'costs', { from_wording: true, owner: 'me' })] }, [fresh({ what: 'costs' })]);
    expect(next.problems![0]).not.toHaveProperty('owner');
    expect(next.earlier![0].problems).toHaveLength(1);
  });

  it('never reuses the number of a problem on the earlier list', () => {
    const next = carryOver({ ...part, problems: [], earlier: [{ text: 'T', problems: [old[0]] }] }, [fresh({})]);
    expect(next.problems![0].id).toBe('P1-2');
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
