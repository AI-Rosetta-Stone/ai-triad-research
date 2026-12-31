// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Keeps what the author did when a part's list of problems is rebuilt (t/3808). A new problem is the old one when it
// quotes the same words and comes from at least one of the same statements. Nothing the author wrote is discarded: an
// old problem with no match goes to the part's earlier list. Browser-safe.

import type { DraftFix, DraftPart, DraftProblem } from './types.js';

type Fresh = Omit<DraftProblem, 'id'>;

const shared = (a: readonly string[], b: readonly string[]): number => a.filter(x => b.includes(x)).length;

/** Whether the author put anything on the problem. */
export const hasAuthorWork = (p: DraftProblem): boolean => !!(p.answer || p.priority || p.owner || p.who?.edited || p.kind?.edited);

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

/**
 * Numbers the new list, `P2-1` with fixes `P2-1-F1`. A problem that is one already listed keeps its id and what the
 * author put on it; the rest take numbers never used on this part.
 */
export function carryOver(part: DraftPart, fresh: readonly Fresh[]): DraftPart {
  const before = part.problems ?? [];
  const used = new Set([...before, ...(part.earlier ?? []).flatMap(e => e.problems)].map(p => p.id));
  const matched = new Set<string>();
  const lost: DraftProblem[] = [];
  let next = 0;
  const nextId = (): string => {
    do next += 1; while (used.has(`${part.id}-${next}`));
    return `${part.id}-${next}`;
  };
  const problems = fresh.map(p => {
    const [old] = before.filter(o => !matched.has(o.id) && o.quote === p.quote && shared(o.entry_ids, p.entry_ids) > 0)
      .sort((a, b) => shared(b.entry_ids, p.entry_ids) - shared(a.entry_ids, p.entry_ids));
    const id = old?.id ?? nextId();
    const numbered: DraftProblem = { ...p, id, fixes: p.fixes.map((f, j) => ({ ...f, id: `${id}-F${j + 1}` })) };
    if (!old) return numbered;
    matched.add(old.id);
    const kept = carried(old, numbered);
    // The old problem stays readable too, so the picked fix is not forgotten.
    if (kept.lost) lost.push(old);
    return kept.problem;
  });
  return { ...setEarlier(part, [...before.filter(o => !matched.has(o.id)), ...lost]), problems };
}
