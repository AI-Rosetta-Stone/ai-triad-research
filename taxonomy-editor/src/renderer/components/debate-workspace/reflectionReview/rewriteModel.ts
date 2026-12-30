// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600 (PI D-305; words in docs/ux/reflection-review.md): what a rewrite card shows and what it may save. The splitting and the
// applying are the library's (lib/debate/ideaChanges); this adds the card's rules. Pure.

import { entrySpans } from '@lib/debate/editWeighing';
import { applyIdeaChanges, splitIdeaEdit, type IdeaChange, type IdeaSplit, type IdeaText } from '@lib/debate/ideaChanges';
import { readTestingFigures } from '@lib/debate/testingFigures';
import type { PovNode } from '@lib/debate/taxonomyTypes';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';

/** A change to an idea that exists: picked change by change, never approved whole or in bulk. */
// t/3826: the type is whatever the model wrote (a local model wrote `QUALIFY`). Anything on an existing idea that is not an
// addition or a retirement counts as a rewrite, so an unexpected word can never fall back to replacing the whole text.
export const isRewrite = (edit: ReflectionEdit): boolean => !!edit.node_id && !['add', 'deprecate'].includes(String(edit.edit_type).trim().toLowerCase());

export const proposedText = (edit: ReflectionEdit): IdeaText => ({ label: edit.proposed_label, description: edit.proposed_description });

const isThreeLine = (text: IdeaText): boolean => splitIdeaEdit(text, text).pickable;
const count = (description: string, list: 'Encompasses' | 'Excludes'): number => entrySpans(description, list).length;

/** Why this text must not be saved over `current`; null when it may. An idea never in the three-line form stays editable. */
export function blockReason(current: IdeaText, next: IdeaText): string | null {
  if (!isThreeLine(current)) return null;
  for (const list of ['Encompasses', 'Excludes'] as const) {
    if (count(current.description, list) > 0 && count(next.description, list) === 0) return `This would leave ${list} empty. Keep at least one entry.`;
  }
  return isThreeLine(next) ? null : 'The text needs its three lines: the idea, Encompasses, Excludes.';
}

/** Why the proposed rewrite, or the person's version of it, can't yet be added as its own item; null when it can. */
export function newItemBlock(currentLabel: string, proposed: IdeaText, next: IdeaText): string | null {
  const title = next.label.trim().toLowerCase();
  if (!title || title === currentLabel.trim().toLowerCase()) return 'Give the new item a title of its own.';
  return blockReason(proposed, next) ? 'The text needs its three lines: the idea, Encompasses, Excludes.' : null;
}

export interface SaveState {
  split: IdeaSplit;
  /** The text that would be saved. */
  text: IdeaText;
  /** The changes that text takes and leaves; empty for hand-edited text. */
  taken: IdeaChange[];
  leftOut: IdeaChange[];
  label: string;
  /** Why the button is off; null when it is on. */
  offReason: string | null;
}

const same = (a: IdeaText, b: IdeaText): boolean => a.label === b.label && a.description === b.description;

/** `edited` is the person's own text, which replaces the ticks until they reset it. */
export function saveState(current: IdeaText, proposed: IdeaText, ticked: ReadonlySet<string>, edited: IdeaText | null): SaveState {
  const split = splitIdeaEdit(current, proposed);
  if (edited || !split.pickable) {
    const text = edited ?? current;
    const offReason = same(text, current) ? 'Edit the text to apply it.' : blockReason(current, text);
    return { split, text, taken: [], leftOut: [], label: 'Apply edited text', offReason };
  }
  const ids = split.changes.filter(c => ticked.has(c.id)).map(c => c.id);
  const applied = applyIdeaChanges(current, proposed, ids);
  // Every id came from this split, so it can't be refused.
  const text = applied.applied ? applied.text : current;
  const taken = split.changes.filter(c => ticked.has(c.id));
  const label = ids.length === 0 ? 'Apply changes' : `Apply ${ids.length} change${ids.length === 1 ? '' : 's'}`;
  const offReason = ids.length === 0 ? 'Tick a change, or edit the text.' : blockReason(current, text);
  return { split, text, taken, leftOut: split.changes.filter(c => !ticked.has(c.id)), label, offReason };
}

/** The words of one change's checkbox. */
export function changeWords(change: IdeaChange): string {
  switch (change.kind) {
    case 'label': return 'Change the title';
    case 'first_sentence': return 'Change the first sentence';
    case 'entry_added': return `+ Add “${change.new}”`;
    case 'entry_removed': return `− Remove “${change.old}”`;
    case 'entry_reworded': return `~ Change “${change.old}” to “${change.new}”`;
    case 'list_replaced': return `Replace the ${change.list} list`;
  }
}

/** The new text would drop most of what the idea covers. */
export function dropsMost(current: IdeaText, split: IdeaSplit): boolean {
  const removed = split.changes.filter(c => c.kind === 'entry_removed' && c.list === 'Encompasses').length;
  return removed * 2 > count(current.description, 'Encompasses');
}

const day = (date: string): string => new Date(`${date.slice(0, 10)}T12:00:00Z`)
  .toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

/** `Used in 12 debates · challenged in 4 · last rewritten Dec 11, 2026`; a missing figure drops out, none means no line. */
export function factsLine(node: PovNode, now: Date): string {
  // An idea with no debate record at all has nothing to count, which is not the same as zero.
  const figures = node.graph_attributes?.debate_tested ? readTestingFigures(node, now).whole_life : undefined;
  const rewrites = (node.description_history ?? []).filter(h => h.previous !== undefined && h.date).map(h => h.date).sort();
  const last = rewrites.at(-1);
  const used = figures ? figures.used_unchallenged + figures.challenged + figures.weakened : undefined;
  const line = [
    used === undefined ? '' : `Used in ${used} debate${used === 1 ? '' : 's'}`,
    figures ? `challenged in ${figures.challenged + figures.weakened}` : '',
    last ? `last rewritten ${day(last)}` : '',
  ].filter(Boolean).join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}
