// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Joins listed problems that say the same thing, and marks those where a part cannot work as written (t/4009; spec
// t/4000#6, rules t/4000#8 and #9). Two calls after a part's list is made. Only that part is ever changed. The AI writes
// no text: code merges. Browser-safe.

import { hasAuthorWork } from './carryOver.js';
import { ActionableError } from '../errors.js';
import { parseAIJson } from '../helpers.js';
import { draftJoinPrompt, draftMarkPrompt, type DraftGroupProblem } from '../prompts/draftTest.js';
import { startCall, type RecordCall } from './callLog.js';
import { ATTEMPTS } from './runPart.js';
import type { DraftPart, DraftProblem, DraftTest } from './types.js';

export interface GroupDeps {
  /** One AI call, to the model that runs the debate. Throws on a failed call. */
  ask: (prompt: string, step: 'join' | 'mark') => Promise<string>;
  /** That model's id, saved as who joined and marked. */
  model: string;
  save: (test: DraftTest) => Promise<void>;
  signal?: AbortSignal;
  record?: RecordCall;
}

/** One problem of the draft, with where it is. */
interface Listed { part: DraftPart; number: number; problem: DraftProblem }

/** Every listed problem of the draft so far, part by part, in list order. A prompt numbers them from 1. */
const listed = (test: DraftTest): Listed[] =>
  test.parts.flatMap((part, i) => (part.problems ?? []).map(problem => ({ part, number: i + 1, problem })));

const shown = ({ number, problem }: Listed): DraftGroupProblem =>
  ({ part: number, fromWording: problem.from_wording === true, quote: problem.quote, what: problem.what });

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/** The groups of a reply, as positions from 0. A number in two groups stays in the first. Undefined: unreadable. */
export function readGroups(raw: string, count: number): number[][] | undefined {
  const same = parseAIJson<{ same?: unknown }>(raw, { privatePayload: true })?.same;
  if (!Array.isArray(same)) return undefined;
  const used = new Set<number>();
  return same.flatMap(group => {
    const members = [...new Set((Array.isArray(group) ? group : []).filter(whole))].filter(n => n >= 1 && n <= count && !used.has(n));
    for (const n of members) used.add(n);
    return members.length > 1 ? [members.map(n => n - 1).sort((a, b) => a - b)] : [];
  });
}

/** The positions marked "cannot work". Anything else sets nothing. Undefined: unreadable. */
export function readMarks(raw: string, count: number): number[] | undefined {
  const rows = parseAIJson<{ problems?: unknown }>(raw, { privatePayload: true })?.problems;
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap((row: { n?: unknown; effect?: unknown } | null) =>
    (row && whole(row.n) && row.n >= 1 && row.n <= count && row.effect === 'cannot work' ? [row.n - 1] : []));
}

const union = (lists: readonly (readonly string[] | undefined)[]): string[] => [...new Set(lists.flatMap(l => l ?? []))];

/** The one kept: one the author has worked on, else a debated one raised by more readers, then the earlier. A group of wording notes keeps the longest quote. */
function keptOf(members: readonly DraftProblem[]): DraftProblem {
  const worked = members.find(hasAuthorWork);
  if (worked) return worked;
  const debated = members.filter(p => !p.from_wording);
  if (debated.length === 0) return members.reduce((a, b) => (b.quote.length > a.quote.length ? b : a));
  return debated.reduce((a, b) => (b.raised_by.length > a.raised_by.length ? b : a));
}

/**
 * Each reader's saved answer on the joined problem: the one on a member it raised, else the kept one's. A reader that
 * raised a member with no saved answer has none, so it is asked.
 */
function answersOf(kept: DraftProblem, all: readonly DraftProblem[], debated: readonly DraftProblem[]): Pick<DraftProblem, 'why' | 'stand' | 'why_asked_again'> {
  const camps = union([...all.map(p => [...Object.keys(p.why ?? {}), ...Object.keys(p.stand ?? {})]), ...debated.map(p => p.raised_by)]);
  const why: NonNullable<DraftProblem['why']> = {};
  const stand: NonNullable<DraftProblem['stand']> = {};
  const again: string[] = [];
  for (const camp of camps) {
    const raised = debated.filter(p => p.raised_by.includes(camp));
    const from = raised.length > 0 ? raised.find(p => p.why?.[camp] !== undefined || p.stand?.[camp] !== undefined) : kept;
    if (from?.why?.[camp] !== undefined) why[camp] = from.why[camp];
    if (from?.stand?.[camp] !== undefined) stand[camp] = from.stand[camp];
    if (from?.why_asked_again?.includes(camp)) again.push(camp);
  }
  return {
    why: Object.keys(why).length > 0 ? why : undefined,
    stand: Object.keys(stand).length > 0 ? stand : undefined,
    why_asked_again: again.length > 0 ? again : undefined,
  };
}

/** The members as one problem. Its id, title, quote and description stay; everything the others hold is added to it. */
export function merged(members: readonly DraftProblem[]): DraftProblem {
  const kept = keptOf(members);
  const all = [kept, ...members.filter(p => p !== kept)];
  const debated = all.filter(p => !p.from_wording);
  // Raised and noted stay apart: a reader who only noted the wording is not counted as having raised it.
  // Wording notes joined together name every reader who noted them.
  const raisedBy = union((debated.length > 0 ? debated : all).map(p => p.raised_by));
  const noted = union([...all.filter(p => p.from_wording && debated.length > 0).map(p => p.raised_by), ...all.map(p => p.noted_by)]).filter(c => !raisedBy.includes(c));
  const quotes = union([all.slice(1).map(p => p.quote), ...all.map(p => p.also_quotes)]).filter(q => q !== kept.quote);
  const fixes = all.flatMap(p => p.fixes).filter((f, i, every) => every.findIndex(g => g.text === f.text && g.revised === f.revised) === i);
  const joined: DraftProblem = {
    ...kept, ...answersOf(kept, all, debated), raised_by: raisedBy, entry_ids: union(all.map(p => p.entry_ids)), fixes,
    ...(quotes.length > 0 ? { also_quotes: quotes } : {}),
    ...(noted.length > 0 ? { noted_by: noted } : {}),
    joined_from: members.flatMap(p => p.joined_from ?? [p]),
  };
  // With one debated member it is a debated problem, so its readers are asked and it is not shown as only noted.
  if (debated.length > 0) delete joined.from_wording;
  for (const key of ['why', 'stand', 'why_asked_again'] as const) if (joined[key] === undefined) delete joined[key];
  return joined;
}

/** One group's effect on the part: members in it become one, and it points to members in earlier parts. */
function applyGroup(problems: DraftProblem[], group: readonly Listed[], partIndex: number): DraftProblem[] {
  const here = group.filter(l => l.number === partIndex).map(l => l.problem);
  if (here.length === 0) return problems;
  // Two answers cannot become one: those are left apart rather than lose what the author wrote.
  if (here.filter(hasAuthorWork).length > 1) {
    console.warn('[draftTest] WARN: problems the author has worked on were not joined');
    return problems;
  }
  const one = here.length > 1 ? merged(here) : here[0];
  const earlier = group.filter(l => l.number < partIndex).map(l => l.problem.id);
  const linked = earlier.length > 0 ? { ...one, same_point_as: union([one.same_point_as, earlier]) } : one;
  return problems.flatMap(p => {
    if (p.id === one.id) return [linked];
    return here.some(h => h.id === p.id) ? [] : [p];
  });
}

interface Step { deps: GroupDeps; part: DraftPart; step: 'join' | 'mark'; prompt: string }

/** The reply as read, asked once more when it cannot be read. */
async function askRead<T>({ deps, part, step, prompt }: Step, read: (raw: string) => T | undefined): Promise<T | undefined> {
  for (let attempt = 1; attempt <= ATTEMPTS && !deps.signal?.aborted; attempt++) {
    const ended = startCall(deps.record, { step, part_id: part.id, run: part.run ?? 0, try: attempt, prompt });
    let why = 'not the JSON object asked for';
    let raw: string | undefined;
    try {
      raw = await deps.ask(prompt, step);
      const parsed = read(raw);
      if (parsed !== undefined) {
        await ended({ answer: raw });
        return parsed;
      }
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    }
    console.warn(`[draftTest] WARN: ${part.id} ${step}, attempt ${attempt}: ${why}`);
    await ended({ ...(raw === undefined ? {} : { answer: raw }), unused: why });
  }
  return undefined;
}

/** The test with this part replaced, saved. */
async function saved(test: DraftTest, part: DraftPart, deps: GroupDeps): Promise<DraftTest> {
  const next = { ...test, parts: test.parts.map(p => (p.id === part.id ? part : p)) };
  await deps.save(next);
  return next;
}

async function join(test: DraftTest, part: DraftPart, deps: GroupDeps): Promise<DraftTest> {
  const all = listed(test);
  if (all.length < 2) return test;
  const prompt = draftJoinPrompt(all.map(shown));
  const groups = await askRead({ deps, part, step: 'join', prompt }, raw => readGroups(raw, all.length));
  if (!groups) return test;
  const number = test.parts.indexOf(part) + 1;
  const problems = groups.reduce((held, group) => applyGroup(held, group.map(i => all[i]), number), part.problems!);
  return saved(test, { ...part, problems, joined_by: deps.model }, deps);
}

async function mark(test: DraftTest, part: DraftPart, deps: GroupDeps): Promise<DraftTest> {
  const all = listed(test);
  const withProblems = test.parts.flatMap((p, i) => (p.problems?.length ? [{ part: i + 1, text: p.debated_text ?? p.text }] : []));
  const prompt = draftMarkPrompt(withProblems, all.map(shown));
  const marks = await askRead({ deps, part, step: 'mark', prompt }, raw => readMarks(raw, all.length));
  if (!marks) return test;
  const ids = new Set(marks.map(i => all[i].problem.id));
  const problems = part.problems!.map(p => (ids.has(p.id) ? { ...p, cannot_work: true as const } : p));
  return saved(test, { ...part, problems, marked_by: deps.model }, deps);
}

/**
 * Joins and marks the problems of one listed part. A call that has already succeeded is not made again, so calling again
 * is "try again". An unreadable reply leaves the list as it is.
 */
export async function groupProblems(test: DraftTest, partId: string, deps: GroupDeps): Promise<DraftTest> {
  let current = test;
  for (const [done, run] of [['joined_by', join], ['marked_by', mark]] as const) {
    const part = current.parts.find(p => p.id === partId);
    if (!part) throw new ActionableError({ goal: 'Join the problems of a part', problem: `There is no part ${partId}.`, location: 'lib/debate/draftTest/join.ts', nextSteps: ['Use an id from draft_test.parts.'] });
    if (!part.problems?.length || part.list_stale || deps.signal?.aborted) break;
    // A list still waiting for its second reading is not joined: the reading judges each problem as listed.
    // Wording notes alone have nothing to read.
    if (!part.checked_by && part.problems.some(p => !p.from_wording)) {
      console.warn(`[draftTest] WARN: ${partId} has had no second reading, so its list is not joined or marked yet`);
      break;
    }
    if (!part[done]) current = await run(current, part, deps);
  }
  return current;
}
