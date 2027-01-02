// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TranscriptEntry } from '../types/session.js';
import { checkPart, type CheckDeps } from './check.js';
import { DRAFT_CHECK_CLAUDE_MODEL, DRAFT_CHECK_GEMINI_MODEL, draftCheckCompany, draftCheckModel } from './host.js';
import { loadModelRegistry } from '../../ai-client/index.js';
import type { PartTurn } from './listing.js';
import { splitDraft } from './parts.js';
import type { DraftProblem, DraftTest } from './types.js';

const transcript = ['skeptic', 'safetyist', 'accelerationist'].map((camp, i): TranscriptEntry => ({
  id: `e${i + 1}`, timestamp: 't', type: 'statement', speaker: camp as TranscriptEntry['speaker'], content: '', taxonomy_refs: [],
  metadata: { draft: { part: 'P1', round: 1, camp: camp as PartTurn['camp'], reply: { position: 'objection', problems: [{ quote: 'Fines apply.', what: `Fault seen by ${camp}.` }], fixes: camp === 'skeptic' ? [{ problem: 'N1', change: 'Cap the fine.' }] : [], verdicts: [], notes: [], own: [], taxonomy_ids: [] } } satisfies PartTurn },
}));

const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: id, quote: 'Fines apply.', what: `What ${id}`, raised_by: ['skeptic'], entry_ids: ['e1'], fixes: [], ...over });
const fix = { id: 'F', text: 'Cap the fine.', ai_drafted: false, entry_ids: ['e1'], cost: { text: 'Weaker.', entry_ids: ['e1'] }, objection: { by: 'safetyist', text: 'Gaming.', entry_ids: ['e2'] } };

/** Claims, in order: C1 problem, C2 fix, C3 cost, C4 objection, C5 the second problem. */
function draft(ai_companies?: DraftTest['ai_companies']): DraftTest {
  const part = {
    ...splitDraft('Fines apply.')[0], state: 'done' as const, entry_ids: ['e1', 'e2', 'e3'],
    problems: [problem('P1-1', { fixes: [fix] }), problem('P1-2', { from_wording: true }), problem('P1-3', { fixes: [fix], entry_ids: ['e2'] })],
  };
  return { parts: [part], agenda: ['P1'], ...(ai_companies ? { ai_companies } : {}) };
}

const verdicts = (no: string[], ids = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']): string =>
  JSON.stringify(ids.map(id => ({ id, supported: !no.includes(id), why: 'Secret words of the draft.' })));

function deps(...answers: string[]): { deps: CheckDeps; prompts: string[] } {
  const prompts: string[] = [];
  return { prompts, deps: { model: 'm', backend: 'gemini', sameFamily: true, save: async () => {}, ask: async p => { prompts.push(p); return answers[Math.min(prompts.length, answers.length) - 1]; } } };
}

describe('checkPart', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('asks one claim per item, cites only the named statements and leaves wording problems alone', async () => {
    const d = deps(verdicts([]));
    const part = (await checkPart(draft(), 'P1', transcript, d.deps)).parts[0];
    expect(d.prompts[0]).toContain('C1 (problem), statement S1: What P1-1');
    expect(d.prompts[0]).toContain('C4 (objection), statement S2: Change: Cap the fine. Objection: Gaming.');
    expect(d.prompts[0]).toContain('S1 (skeptic, round 1):');
    expect(d.prompts[0]).not.toContain('accelerationist');
    expect(d.prompts[0]).not.toContain('P1-2');
    expect(part.checked_by).toEqual({ model: 'm', same_family: true, dropped: {} });
    expect(part.problems).toHaveLength(3);
  });

  it('drops a rejected cost alone, and a rejected problem with its changes, and counts them', async () => {
    const part = (await checkPart(draft(), 'P1', transcript, deps(verdicts(['C3', 'C5'])).deps)).parts[0];
    expect(part.problems!.map(p => p.id)).toEqual(['P1-1', 'P1-2']);
    expect(part.problems![0].fixes[0]).not.toHaveProperty('cost');
    expect(part.problems![0].fixes[0].objection).toBeDefined();
    expect(part.checked_by!.dropped).toEqual({ cost: 1, problem: 1, fix: 1 });
    expect(warn.mock.calls.flat().join(' ')).not.toContain('Secret');
  });

  it('puts nothing on the earlier list for a rejected problem the author never touched', async () => {
    const part = (await checkPart(draft(), 'P1', transcript, deps(verdicts(['C1'])).deps)).parts[0];
    expect(part).not.toHaveProperty('earlier');
  });

  it('keeps one copy of a problem that was already put on the earlier list when the list was rebuilt', async () => {
    const test = draft();
    const [problem] = test.parts[0].problems!;
    problem.answer = { kind: 'changed', text: 'mine' };
    test.parts[0].earlier = [{ text: 'T', problems: [{ ...problem, answer: { ...problem.answer, fix_id: 'P1-1-F9' } }] }];
    const part = (await checkPart(test, 'P1', transcript, deps(verdicts(['C1'])).deps)).parts[0];
    expect(part.earlier!.flatMap(e => e.problems)).toHaveLength(1);
  });

  it('moves a rejected problem the author has worked on to the earlier list', async () => {
    const test = draft();
    test.parts[0].problems![0].owner = 'me';
    const rejected = test.parts[0].problems![0];
    const part = (await checkPart(test, 'P1', transcript, deps(verdicts(['C1'])).deps)).parts[0];
    expect(part.problems!.map(p => p.id)).not.toContain(rejected.id);
    expect(part.earlier![0].problems).toEqual([rejected]);
  });

  it('keeps the old problem when the second reader rejects the fix the author picked', async () => {
    const test = draft();
    const [problem] = test.parts[0].problems!;
    problem.answer = { kind: 'changed', fix_id: problem.fixes[0].id, text: 'mine' };
    const part = (await checkPart(test, 'P1', transcript, deps(verdicts(['C2'])).deps)).parts[0];
    expect(part.problems![0].fixes).toEqual([]);
    expect(part.problems![0].answer).toEqual({ kind: 'changed', text: 'mine' });
    expect(part.earlier![0].problems).toEqual([problem]);
  });

  it('records a viewpoint left with no listed problem after the rejections; a wording problem does not carry it', async () => {
    const part = (await checkPart(draft(), 'P1', transcript, deps(verdicts(['C1', 'C5'])).deps)).parts[0];
    expect(part.problems!.map(p => p.id)).toEqual(['P1-2']);
    expect(part.unlisted_opposition).toEqual(['skeptic', 'safetyist', 'accelerationist']);
  });

  it('gives a note its problem back when the debated problem on the same words is rejected', async () => {
    const test = draft();
    // The listed wording problem is about other words.
    test.parts[0].problems![1].quote = 'at once';
    test.parts[0].notes = [{ by: 'skeptic', quote: 'Fines', note: 'No one is named to set them.', kind: 'nobody_named', entry_ids: ['e1'] }];
    const claims = verdicts([]);
    // Nothing rejected: a list made before t/4020 stays as it is.
    const kept = await checkPart(test, 'P1', transcript, deps(claims).deps);
    expect(kept.parts[0].problems!.filter(p => p.quote === 'Fines')).toEqual([]);
    const all = test.parts[0].problems!.filter(p => !p.from_wording);
    const rejected = await checkPart(test, 'P1', transcript, deps(verdicts(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'])).deps);
    expect(rejected.parts[0].problems!.filter(p => !p.from_wording)).toEqual([]);
    const back = rejected.parts[0].problems!.find(p => p.quote === 'Fines')!;
    expect(back).toMatchObject({ from_wording: true, raised_by: ['skeptic'] });
    expect(all.map(p => p.id)).not.toContain(back.id);
  });

  it('does not list a note twice when the list already has it (t/4020)', async () => {
    const test = draft();
    const note = { by: 'skeptic', quote: 'Fines', note: 'No one is named to set them.', kind: 'nobody_named' as const, entry_ids: ['e1'] };
    test.parts[0].notes = [note];
    test.parts[0].problems!.push(problem('P1-9', { quote: 'Fines', what: note.note, from_wording: true, fixes: [] }));
    const rejected = await checkPart(test, 'P1', transcript, deps(verdicts(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'])).deps);
    expect(rejected.parts[0].problems!.filter(p => !p.from_wording)).toEqual([]);
    expect(rejected.parts[0].problems!.filter(p => p.quote === 'Fines').map(p => p.id)).toEqual(['P1-9']);
  });

  it('names on each claim only the statements that raise the problem or propose the change', async () => {
    const test = draft();
    // e2 and e3 are cited too: each raises a problem on these words, and neither proposes a change.
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1', 'e2', 'e9'], fixes: [{ ...fix, entry_ids: ['e1', 'e2'], cost: { text: 'Weaker.', entry_ids: ['e1', 'e2'] } }] })];
    const { deps: d, prompts } = deps(verdicts([]));
    await checkPart(test, 'P1', transcript, d);
    expect(prompts[0]).toContain('C1 (problem), statements S1, S2:');
    expect(prompts[0]).toContain('C2 (fix), statement S1:');
    expect(prompts[0]).toContain('C3 (cost), statement S1:');
    expect(prompts[0]).toContain('it is not supported when it joins details of two different problems');
  });

  /** The transcript with one statement's own problems replaced. */
  const raising = (id: string, quotes: string[]): TranscriptEntry[] => transcript.map(e => {
    if (e.id !== id) return e;
    const turn = e.metadata!.draft as PartTurn;
    return { ...e, metadata: { draft: { ...turn, reply: { ...turn.reply!, problems: quotes.map(quote => ({ quote, what: 'Said.' })) } } } };
  });

  it('does not name a statement that raises no problem on a problem claim', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1', 'e2'] })];
    const { deps: d, prompts } = deps(verdicts([]));
    await checkPart(test, 'P1', raising('e2', []), d);
    expect(prompts[0]).toContain('C1 (problem), statement S1:');
  });

  it('names those that raise a problem on these words, else those that raise one at all', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1', 'e2'] })];
    const same = deps(verdicts([]));
    await checkPart(test, 'P1', raising('e2', ['at once']), same.deps);
    expect(same.prompts[0]).toContain('C1 (problem), statement S1:');

    test.parts[0].problems = [problem('P1-1', { quote: 'at once', entry_ids: ['e1', 'e2'] })];
    const none = deps(verdicts([]));
    await checkPart(test, 'P1', raising('e2', []), none.deps);
    expect(none.prompts[0]).toContain('C1 (problem), statement S1:');
  });

  it('also names whoever raised this problem on other words, not one who raised another there (t/3878)', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { quote: 'at once', what: 'Fault seen by safetyist.', entry_ids: ['e1', 'e2'] })];
    const { deps: d, prompts } = deps(verdicts([]));
    await checkPart(test, 'P1', raising('e1', ['at once']), d);
    // e1 quotes these words for another fault; e2 raised this one on other words.
    expect(prompts[0]).toContain('C1 (problem), statements S1, S2:');
  });

  it('takes a problem in other words as the same from 0.6 of the words shared, and not below (t/3878)', async () => {
    const words = 'a b c d e f g h i j k l m n o p q r s t'.split(' ');
    const namedWith = async (shared: number): Promise<string> => {
      const test = draft();
      test.parts[0].problems = [problem('P1-1', { quote: 'at once', what: words.join(' '), entry_ids: ['e1', 'e2'] })];
      const own = transcript.map(e => {
        const turn = e.metadata!.draft as PartTurn;
        const raised = e.id === 'e1' ? { quote: 'at once', what: 'Said.' } : { quote: 'Fines apply.', what: words.slice(0, shared).join(' ') };
        return { ...e, metadata: { draft: { ...turn, reply: { ...turn.reply!, problems: [raised] } } } };
      });
      const { deps: d, prompts } = deps(verdicts([]));
      await checkPart(test, 'P1', own, d);
      return prompts[0];
    };
    expect(await namedWith(12)).toContain('C1 (problem), statements S1, S2:');
    expect(await namedWith(11)).toContain('C1 (problem), statement S1:');
  });

  /** The transcript with one statement's own change replaced. */
  const proposing = (id: string, change: string): TranscriptEntry[] => transcript.map(e => {
    if (e.id !== id) return e;
    const turn = e.metadata!.draft as PartTurn;
    return { ...e, metadata: { draft: { ...turn, reply: { ...turn.reply!, fixes: [{ problem: 'N1', change }] } } } };
  });

  it('names every statement that proposes the change in nearly the same words', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1'], fixes: [{ ...fix, entry_ids: ['e1', 'e2'] }] })];
    const { deps: d, prompts } = deps(verdicts([]));
    await checkPart(test, 'P1', proposing('e2', 'Cap the fine at turnover.'), d);
    expect(prompts[0]).toContain('C2 (fix), statements S1, S2:');
  });

  it('drops a change when the cited statement proposes a different one', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1'], fixes: [{ ...fix, entry_ids: ['e2'] }] })];
    const { deps: d, prompts } = deps(verdicts([]));
    const part = (await checkPart(test, 'P1', proposing('e2', 'Let an appeal stay the fine.'), d)).parts[0];
    expect(prompts[0]).not.toContain('(fix)');
    expect(part.problems![0].fixes).toEqual([]);
  });

  it('keeps a reworded change with the statement whose own change is closest', async () => {
    const test = draft();
    // Half the words are shared with e1's 'Cap the fine.': under the first limit, over the second.
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1'], fixes: [{ ...fix, text: 'Cap the total fine per year.', entry_ids: ['e1', 'e2'] }] })];
    const { deps: d, prompts } = deps(verdicts([]));
    const part = (await checkPart(test, 'P1', transcript, d)).parts[0];
    expect(prompts[0]).toContain('C2 (fix), statement S1:');
    expect(part.problems![0].fixes).toHaveLength(1);
  });

  it('gives a returning note a number the earlier list never used, and lists a note once', async () => {
    const test = draft();
    test.parts[0].problems![1].quote = 'at once';
    test.parts[0].notes = [
      { by: 'skeptic', quote: 'Fines', note: 'No one is named to set them.', kind: 'nobody_named', entry_ids: ['e1'] },
      { by: 'skeptic', quote: 'at once', note: 'No date is given.', kind: 'nobody_named', entry_ids: ['e1'] },
    ];
    test.parts[0].earlier = [{ text: 'T', problems: [problem('P1-4', { quote: 'old words' })] }];
    const part = (await checkPart(test, 'P1', transcript, deps(verdicts(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'])).deps)).parts[0];
    expect(part.problems!.map(p => [p.id, p.quote])).toEqual([['P1-2', 'at once'], ['P1-5', 'Fines']]);
  });

  it('leaves out a statement that proposes a different change on the same words', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1'], fixes: [{ ...fix, entry_ids: ['e1', 'e2'] }] })];
    const other = transcript.map(e => (e.id === 'e2'
      ? { ...e, metadata: { draft: { ...(e.metadata!.draft as PartTurn), reply: { ...(e.metadata!.draft as PartTurn).reply!, fixes: [{ problem: 'N1', change: 'Let an appeal stay every fine until it is heard.' }] } } } }
      : e));
    const { deps: d, prompts } = deps(verdicts([]));
    await checkPart(test, 'P1', other, d);
    expect(prompts[0]).toContain('C2 (fix), statement S1:');
  });

  it('drops a change that none of its statements proposes, and counts it', async () => {
    const test = draft();
    test.parts[0].problems = [problem('P1-1', { entry_ids: ['e1'], fixes: [{ ...fix, entry_ids: ['e2'] }] })];
    const { deps: d, prompts } = deps(verdicts([]));
    const part = (await checkPart(test, 'P1', transcript, d)).parts[0];
    expect(prompts[0]).not.toContain('(fix)');
    expect(part.problems![0].fixes).toEqual([]);
    expect(part.checked_by!.dropped).toEqual({ fix: 1 });
  });

  it('asks once more for missing ids and takes them', async () => {
    const d = deps(verdicts(['C1'], ['C1', 'C2', 'C3', 'C4']), verdicts([]));
    const part = (await checkPart(draft(), 'P1', transcript, d.deps)).parts[0];
    expect(d.prompts).toHaveLength(2);
    expect(part.problems!.map(p => p.id)).toEqual(['P1-2', 'P1-3']);
  });

  it('leaves the part unchecked, with nothing dropped, when an id never gets an answer', async () => {
    const test = draft();
    const d = deps(verdicts(['C1', 'C2'], ['C1', 'C2', 'C99']));
    expect(await checkPart(test, 'P1', transcript, d.deps)).toBe(test);
    expect(d.prompts).toHaveLength(2);
  });

  it('with no record of what the author kept, checks only with the debate\'s own company', async () => {
    const d = deps(verdicts([]));
    await expect(checkPart(draft(), 'P1', transcript, { ...d.deps, backend: 'claude', sameFamily: false })).rejects.toThrow(/did not keep/);
    expect(d.prompts).toHaveLength(0);
  });

  it('never logs a failed call by its message, which can quote the draft', async () => {
    const test = draft();
    const d = deps('unused');
    d.deps.ask = async () => { throw new Error('rejected request: Fines apply.'); };
    expect(await checkPart(test, 'P1', transcript, d.deps)).toBe(test);
    expect(warn.mock.calls.flat().join(' ')).toContain('the AI call failed (Error)');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('Fines apply');
  });

  it('refuses a company the author did not keep, and allows the kept second one', async () => {
    const d = deps(verdicts([]));
    await expect(checkPart(draft({ run: 'claude' }), 'P1', transcript, d.deps)).rejects.toThrow(/did not keep/);
    expect(d.prompts).toHaveLength(0);
    expect((await checkPart(draft({ run: 'claude', check: 'gemini' }), 'P1', transcript, d.deps)).parts[0].checked_by).toBeDefined();
  });
});

describe('the checking model', () => {
  const registry = {
    models: [{ id: 'gemini-3.8-flash' }, { id: 'claude-sonnet-5-6' }],
    debateTiers: { basic: { claude: 'small-claude', gemini: 'small-gemini' } },
  } as never;
  const run = { model: 'big-gemini', backend: 'gemini' as const };
  const claude = { model: 'big-claude', backend: 'claude' as const };

  it('is the measured model of the other company, whatever the basic tier names', () => {
    expect(draftCheckModel(claude, 'gemini', registry)).toEqual({ model: 'gemini-3.8-flash', backend: 'gemini', sameFamily: false });
    expect(draftCheckModel(run, 'claude', registry)).toEqual({ model: 'claude-sonnet-5-6', backend: 'claude', sameFamily: false });
  });

  it('is the debate model when no second company is kept', () => {
    for (const kept of [undefined, 'gemini' as const]) expect(draftCheckModel(run, kept, registry)).toEqual({ ...run, sameFamily: true });
  });

  it('is none, with a warning, when the registry no longer lists the measured model', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = { models: [], debateTiers: { basic: { claude: 'small-claude', gemini: 'small-gemini' } } } as never;
    expect(draftCheckModel(claude, 'gemini', empty)).toBeUndefined();
    expect(draftCheckModel(run, 'claude', empty)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WARN: gemini-3.8-flash is not in the model registry'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WARN: claude-sonnet-5-6 is not in the model registry'));
    warn.mockRestore();
  });

  it('is listed in the shipped registry', () => {
    const ids = loadModelRegistry(process.cwd() + '/..').models.map(m => m.id);
    expect(ids).toContain(DRAFT_CHECK_GEMINI_MODEL);
    expect(ids).toContain(DRAFT_CHECK_CLAUDE_MODEL);
  });

  it('offers only another company the author has a key for', () => {
    expect(draftCheckCompany('gemini', ['gemini', 'claude'])).toBe('claude');
    expect(draftCheckCompany('claude', ['gemini', 'claude'])).toBe('gemini');
    expect(draftCheckCompany('gemini', ['gemini'])).toBeUndefined();
  });
});
