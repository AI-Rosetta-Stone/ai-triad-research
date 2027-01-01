// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Keeps what the author did when a part's list of problems is rebuilt (t/3808). A new problem is the old one when it
// quotes the same words and comes from at least one of the same statements. Nothing the author wrote is discarded: an
// old problem with no match goes to the part's earlier list. Browser-safe.

import type { DraftFix, DraftPart, DraftProblem } from './types.js';

// A rebuilt list never inherits reasons: they are asked again (t/3962).
type Fresh = Omit<DraftProblem, 'id' | 'why' | 'why_asked_again'>;

const shared = (a: readonly string[], b: readonly string[]): number => a.filter(x => b.includes(x)).length;

/** Whether the author put anything on the problem. */
export const hasAuthorWork = (p: DraftProblem): boolean => !!(p.answer || p.priority || p.owner || p.who?.edited || p.kind?.edited);

const authorWork = (p: DraftProblem): string => {
  const { fix_id: _fix, ...answer } = p.answer ?? { fix_id: undefined };
  return JSON.stringify([answer, p.priority, p.owner, p.who?.edited && p.who, p.kind?.edited && p.kind]);
};

/** Whether the earlier list already holds this problem with everything the author has put on it. */
export const keptEarlier = (part: DraftPart, p: DraftProblem): boolean =>
  (part.earlier ?? []).some(e => e.problems.some(q => q.id === p.id && authorWork(q) === authorWork(p)));

/** The part with these problems added to its earlier list, under the text they were about. */
export function setEarlier(part: DraftPart, problems: readonly DraftProblem[]): DraftPart {
  if (problems.length === 0) return part;
  return { ...part, earlier: [...(part.earlier ?? []), { text: part.debated_text ?? part.text, problems: [...problems] }] };
}

/** The old fix the author picked, found again among the new ones by its wording or its statements. */
function samePick(picked: DraftFix | undefined, fixes: readonly DraftFix[]): DraftFix | undefined {
  if (!picked) return undefined;
  return fixes.find(f => f.text === picked.text) ?? fixes.find(f => shared(f.entry_ids, picked.entry_ids) > 0 && f.ai_drafted === picked.ai_drafted);
}

/** The new problem carrying what the author put on the old one. `lost` is set when their picked fix is no longer listed. */
function carried(old: DraftProblem, fresh: DraftProblem): { problem: DraftProblem; lost: boolean } {
  const problem: DraftProblem = {
    ...fresh,
    ...(old.priority ? { priority: old.priority } : {}), ...(old.owner ? { owner: old.owner } : {}),
    ...(old.who?.edited ? { who: old.who } : {}), ...(old.kind?.edited ? { kind: old.kind } : {}),
  };
  if (!old.answer) return { problem, lost: false };
  const { fix_id, ...answer } = old.answer;
  const pick = samePick(old.fixes.find(f => f.id === fix_id), fresh.fixes);
  problem.answer = pick ? { ...answer, fix_id: pick.id } : answer;
  return { problem, lost: !!fix_id && !pick };
}

interface Pair { old: DraftProblem; fresh: number; score: number[] }

/** Higher is the closer match: shared statements first, then the same words for what goes wrong, then the same raisers. */
const better = (a: number[], b: number[]): number => b.map((v, i) => v - a[i]).find(d => d !== 0) ?? 0;

function candidates(before: readonly DraftProblem[], fresh: readonly Fresh[]): Pair[] {
  return fresh.flatMap((p, i) => before
    .filter(o => o.quote === p.quote && shared(o.entry_ids, p.entry_ids) > 0 && !!o.from_wording === !!p.from_wording)
    .map(old => ({
      old, fresh: i,
      score: [shared(old.entry_ids, p.entry_ids), Number(old.what === p.what), Number(shared(old.raised_by, p.raised_by) === old.raised_by.length && old.raised_by.length === p.raised_by.length)],
    })));
}

/** The pairs of one score that compete for a problem, grouped with everything they compete with. */
function contests(pairs: readonly Pair[]): Pair[][] {
  const groups: Pair[][] = [];
  for (const pair of pairs) {
    const touching = groups.filter(g => g.some(q => q.old === pair.old || q.fresh === pair.fresh));
    for (const g of touching) groups.splice(groups.indexOf(g), 1);
    groups.push([...touching.flat(), pair]);
  }
  return groups;
}

/**
 * Which new problem is which old one, decided over the whole list, closest matches first. Where two are equally close
 * and the author has worked on one of the old ones, nothing is guessed: those stay unmatched.
 */
function pairUp(before: readonly DraftProblem[], fresh: readonly Fresh[]): Map<number, DraftProblem> {
  const matched = new Map<number, DraftProblem>();
  let open = candidates(before, fresh).sort((a, b) => better(a.score, b.score) || a.fresh - b.fresh);
  while (open.length > 0) {
    const closest = open.filter(p => better(p.score, open[0].score) === 0);
    const settled: Pair[] = [];
    for (const group of contests(closest)) {
      if (group.length > 1 && group.some(p => hasAuthorWork(p.old))) {
        settled.push(...group);
        continue;
      }
      for (const p of group.sort((a, b) => a.fresh - b.fresh)) {
        if (matched.has(p.fresh) || [...matched.values()].includes(p.old)) continue;
        matched.set(p.fresh, p.old);
        settled.push(p);
      }
    }
    open = open.filter(p => !settled.some(q => q.old === p.old || q.fresh === p.fresh));
  }
  return matched;
}

/**
 * Numbers the new list, `P2-1` with fixes `P2-1-F1`. A problem that is one already listed keeps its id and what the
 * author put on it; the rest take numbers never used on this part.
 */
export function carryOver(part: DraftPart, fresh: readonly Fresh[]): DraftPart {
  const before = part.problems ?? [];
  const used = new Set([...before, ...(part.earlier ?? []).flatMap(e => e.problems)].map(p => p.id));
  const pairs = pairUp(before, fresh);
  const lost: DraftProblem[] = [];
  let next = 0;
  const nextId = (): string => {
    do next += 1; while (used.has(`${part.id}-${next}`));
    return `${part.id}-${next}`;
  };
  const problems = fresh.map((p, i) => {
    const old = pairs.get(i);
    const id = old?.id ?? nextId();
    const numbered: DraftProblem = { ...p, id, fixes: p.fixes.map((f, j) => ({ ...f, id: `${id}-F${j + 1}` })) };
    if (!old) return numbered;
    const kept = carried(old, numbered);
    // The old problem stays readable too, so the picked fix is not forgotten.
    if (kept.lost) lost.push(old);
    return kept.problem;
  });
  const unmatched = before.filter(o => ![...pairs.values()].includes(o));
  return { ...setEarlier(part, [...unmatched, ...lost]), problems };
}
