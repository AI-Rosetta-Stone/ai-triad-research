import { describe, it, expect, vi } from 'vitest';
import { groupProblems, merged, readGroups, readMarks, type GroupDeps } from './join.js';
import type { DraftPart, DraftProblem, DraftTest } from './types.js';

const problem = (id: string, more: Partial<DraftProblem> = {}): DraftProblem => ({
  id, title: `title ${id}`, quote: `words  of\n${id}`, what: `what ${id}`, raised_by: ['safetyist'], entry_ids: [`e-${id}`],
  fixes: [{ id: `${id}-f`, text: `change ${id}`, ai_drafted: false, entry_ids: [`e-${id}`] }], ...more,
});
const part = (id: string, problems: DraftProblem[] | undefined, more: Partial<DraftPart> = {}): DraftPart =>
  ({ id, title: id, text: `text of ${id}`, after: '', state: 'done', entry_ids: [], checked_by: { model: 'm', same_family: true }, ...(problems ? { problems } : {}), ...more });
const test = (...parts: DraftPart[]): DraftTest => ({ parts } as DraftTest);
const note = (id: string): DraftProblem => problem(id, { from_wording: true, raised_by: ['skeptic'], fixes: [] });

function deps(replies: Partial<Record<'join' | 'mark', string[]>>): GroupDeps & { prompts: string[]; saves: DraftTest[] } {
  const prompts: string[] = [];
  const saves: DraftTest[] = [];
  return {
    prompts, saves, model: 'm', save: async t => { saves.push(t); },
    ask: vi.fn(async (prompt: string, step: 'join' | 'mark') => { prompts.push(prompt); return replies[step]?.shift() ?? 'no'; }),
  };
}
const NONE = '{"same":[]}';
const UNMARKED = '{"problems":[]}';

describe('reading the replies', () => {
  it('keeps a number in its first group and drops unknown numbers and groups of one', () => {
    expect(readGroups('{"same":[[2,1,9],[2,3],[4,5,4]]}', 5)).toEqual([[0, 1], [3, 4]]);
    expect(readGroups('{"groups":[]}', 5)).toBeUndefined();
  });

  it('marks only "cannot work"', () => {
    expect(readMarks('{"problems":[{"n":1,"effect":"cannot work"},{"n":2,"effect":"cost"},{"n":7,"effect":"cannot work"},null]}', 3)).toEqual([0]);
    expect(readMarks('[]', 3)).toBeUndefined();
  });
});

describe('merging', () => {
  it('keeps raised and noted apart, adds everything, and keeps the originals', () => {
    const debated = problem('P1-1', { raised_by: ['accelerationist'] });
    const both = note('P1-2');
    const one = merged([both, debated]);
    expect(one).toMatchObject({ id: 'P1-1', quote: debated.quote, what: debated.what, raised_by: ['accelerationist'], noted_by: ['skeptic'], also_quotes: [both.quote], entry_ids: ['e-P1-1', 'e-P1-2'] });
    expect(one.from_wording).toBeUndefined();
    expect(one.joined_from).toEqual([both, debated]);
  });

  it('stays a debated problem when the one kept is a note the author worked on, so its readers are asked', () => {
    const one = merged([note('P1-1'), problem('P1-2')].map((p, i) => (i === 0 ? { ...p, priority: 'high' } : p)));
    expect(one).toMatchObject({ id: 'P1-1', priority: 'high', raised_by: ['safetyist'], noted_by: ['skeptic'] });
    expect(one.from_wording).toBeUndefined();
  });

  it('names every reader who noted the wording when notes are joined', () => {
    const one = merged([note('P1-1'), { ...note('P1-2'), raised_by: ['safetyist'] }]);
    expect(one.raised_by).toEqual(['skeptic', 'safetyist']);
    expect(one.from_wording).toBe(true);
  });

  it('takes each reader\u2019s saved answer from a member it raised, else from the one kept', () => {
    const kept = problem('P1-1', { raised_by: ['accelerationist', 'safetyist'], stand: { accelerationist: 'objection', safetyist: 'condition', skeptic: 'none' }, why: { accelerationist: 'unread', safetyist: 'dropped' } });
    const other = problem('P1-2', { raised_by: ['skeptic'], stand: { skeptic: 'objection', safetyist: 'none' }, why: { skeptic: 'dropped' }, why_asked_again: ['skeptic'] });
    const one = merged([kept, other]);
    expect(one.stand).toEqual({ accelerationist: 'objection', safetyist: 'condition', skeptic: 'objection' });
    expect(one.why).toEqual({ accelerationist: 'unread', safetyist: 'dropped', skeptic: 'dropped' });
    expect(one.why_asked_again).toEqual(['skeptic']);
    // A reader that raised a member and has no answer on it keeps none from another, and is asked.
    expect(merged([kept, problem('P1-2', { raised_by: ['skeptic'] })]).stand).toEqual({ accelerationist: 'objection', safetyist: 'condition' });
  });

  it('counts a reader that both raised and noted a problem as raising it only', () => {
    const joined = merged([problem('P1-1', { raised_by: ['skeptic'] }), note('P1-2')]);
    expect(joined.raised_by).toEqual(['skeptic']);
    expect(joined.noted_by).toBeUndefined();
  });

  it('keeps the debated problem more readers raised, and drops only identical changes', () => {
    const fix = problem('x').fixes[0];
    const one = merged([problem('P1-1', { fixes: [fix] }), problem('P1-2', { raised_by: ['safetyist', 'skeptic'], fixes: [fix, { ...fix, id: 'g', text: 'another' }] })]);
    expect(one.id).toBe('P1-2');
    expect(one.raised_by).toEqual(['safetyist', 'skeptic']);
    expect(one.fixes.map(f => f.text)).toEqual(['change x', 'another']);
  });
});

describe('groupProblems', () => {
  const earlier = part('P1', [problem('P1-1'), problem('P1-2')]);

  it('joins and marks only the part just listed, and points back to earlier ones', async () => {
    const current = test(earlier, part('P2', [problem('P2-1'), problem('P2-2'), problem('P2-3')]));
    const d = deps({ join: ['{"same":[[2,3,4]]}'], mark: ['{"problems":[{"n":1,"effect":"cannot work"},{"n":4,"effect":"cannot work"}]}'] });
    const out = await groupProblems(current, 'P2', d);
    expect(out.parts[0]).toBe(current.parts[0]);
    // 2 is in the earlier part; 3 and 4 become one and point to it. The mark on number 1, an earlier part, is not set.
    expect(out.parts[1].problems!.map(p => [p.id, p.same_point_as, p.cannot_work])).toEqual([['P2-1', ['P1-2'], undefined], ['P2-3', undefined, true]]);
    expect(out.parts[1]).toMatchObject({ joined_by: 'm', marked_by: 'm' });
    expect(d.prompts[0]).toContain('[3] Part 2. Raised by a reader.\nWords: "words of P2-1"\nWhat goes wrong: what P2-1');
    expect(d.prompts[1]).toContain('=== PART 1 ===\ntext of P1\n\n=== PART 2 ===\ntext of P2\n\n=== PROBLEMS ===\n[1] Part 1.');
    expect(d.saves).toHaveLength(2);
  });

  it('points to two earlier problems and merges nothing when the part holds one of the group', async () => {
    const d = deps({ join: ['{"same":[[1,2,3]]}'], mark: [UNMARKED] });
    const out = await groupProblems(test(earlier, part('P2', [problem('P2-1')])), 'P2', d);
    expect(out.parts[1].problems).toEqual([{ ...problem('P2-1'), same_point_as: ['P1-1', 'P1-2'] }]);
  });

  it('leaves apart two problems the author has answered, rather than lose an answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answered = (id: string) => problem(id, { priority: 'high' as never });
    const d = deps({ join: ['{"same":[[1,2]]}'], mark: [UNMARKED] });
    const out = await groupProblems(test(part('P1', [answered('P1-1'), answered('P1-2')], { checked_by: { model: 'm', same_family: true } })), 'P1', d);
    expect(out.parts[0].problems!.map(p => p.id)).toEqual(['P1-1', 'P1-2']);
    expect(warn.mock.calls.flat().join(' ')).toContain('not joined');
    warn.mockRestore();
  });

  it('asks an unreadable reply once more, then leaves the list and says nothing was done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const current = test(part('P1', [problem('P1-1'), problem('P1-2')]));
    const d = deps({});
    const out = await groupProblems(current, 'P1', d);
    expect(d.prompts).toHaveLength(4);
    expect(out).toBe(current);
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  it('waits for the second reading, which wording notes alone do not need', async () => {
    const d = deps({ join: [NONE], mark: [UNMARKED] });
    const unread = test(part('P1', [problem('P1-1'), note('P1-2')], { checked_by: undefined }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await groupProblems(unread, 'P1', d)).toBe(unread);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(d.prompts).toHaveLength(0);
    await groupProblems(test(part('P1', [note('P1-1'), note('P1-2')], { checked_by: undefined })), 'P1', d);
    expect(d.prompts).toHaveLength(2);
  });

  it('does not repeat a call that succeeded', async () => {
    const d = deps({ mark: [UNMARKED] });
    await groupProblems(test(part('P1', [problem('P1-1'), problem('P1-2')], { joined_by: 'm' })), 'P1', d);
    expect(d.prompts).toHaveLength(1);
    await groupProblems(test(part('P1', [problem('P1-1')], { joined_by: 'm', marked_by: 'm' })), 'P1', d);
    expect(d.prompts).toHaveLength(1);
  });

  it('joins nothing when there is one problem, and calls nothing for a part with none', async () => {
    const d = deps({ join: [NONE], mark: [UNMARKED, UNMARKED] });
    await groupProblems(test(part('P1', [problem('P1-1')])), 'P1', d);
    expect(d.prompts).toHaveLength(1);
    await groupProblems(test(earlier, part('P2', [])), 'P2', d);
    expect(d.prompts).toHaveLength(1);
  });
});
