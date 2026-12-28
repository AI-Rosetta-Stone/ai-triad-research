// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3601 (D-305): a proposed rewrite of an idea as separate changes, and the text that results from the ticked ones.
 * What no ticked change touches stays character for character. No model calls, no file access; renderer-safe.
 * The word-overlap thresholds are stipulated.
 */

import { entryListRange, entrySpans, sameEntryText, type EntrySpan, type IdeaList } from './editWeighing.js';
import { testingDescriptionHash } from './testingFigures.js';

export type { IdeaList };

export interface IdeaText { label: string; description: string }

export interface IdeaChange {
  /** From the kind, the list and both texts, so a change to different text has a different id. */
  id: string;
  /** `list_replaced`: the entries can't be told apart safely, so the whole list is one change (t/3603). */
  kind: 'label' | 'first_sentence' | 'entry_added' | 'entry_removed' | 'entry_reworded' | 'list_replaced';
  list?: IdeaList;
  old: string | null;
  new: string | null;
  /** Label, first sentence and replaced list: runs of old words the new text no longer has. */
  dropped?: string[];
  /** Ids of a separate addition or removal that may be the same point. */
  may_be_same_as?: string[];
}

export type IdeaSplit =
  | { pickable: true; changes: IdeaChange[] }
  | { pickable: false; reason: 'current_form' | 'proposed_form'; changes: [] };

export type IdeaApplication =
  | { applied: true; text: IdeaText; left_out: IdeaChange[] }
  /** Ticked ids that no longer fit; nothing is applied. */
  | { applied: false; refused: string[] };

/** Word overlap at or above which a removal and an addition in one list are one reworded entry. */
const REWORDED_OVERLAP = 0.5;
/** Overlap at or above which they are shown apart, marked as possibly the same point. */
const MAYBE_SAME_OVERLAP = 0.2;

const LISTS: readonly IdeaList[] = ['Encompasses', 'Excludes'];

// ── The three-line form ─────────────────────────────────────────────────────

/** Everything before the first list. */
function firstSentence(description: string): string {
  const at = /\s*(?:Encompasses:|Excludes:)/i.exec(description);
  return at ? description.slice(0, at.index) : description;
}

/** A first sentence, an Encompasses list, an optional Excludes list, in that order, and nothing else. */
function isThreeLine(description: string): boolean {
  const enc = entryListRange(description, 'Encompasses');
  const exc = entryListRange(description, 'Excludes');
  if (!enc || entrySpans(description, 'Encompasses').length === 0 || !firstSentence(description).trim()) return false;
  if (exc && (exc.label < enc.label || description.slice(enc.end, exc.label).trim())) return false;
  return !description.slice((exc ?? enc).end).trim();
}

// ── Entries ─────────────────────────────────────────────────────────────────

/** A piece that opens like this continues the entry before it: its comma was not a separator (t/3601#7). */
const CONTINUES = /^(?:and\s+does|which|who|where|that|unlike|such\s+as|does\s+not)\b/i;

/** The entries as they can be ticked: `entrySpans`, with each continuing piece joined to the one before. */
function ideaEntries(description: string, list: IdeaList): EntrySpan[] {
  const joined: EntrySpan[] = [];
  for (const span of entrySpans(description, list)) {
    const last = joined.at(-1);
    if (last && CONTINUES.test(description.slice(last.end, span.end).replace(/^[\s,;.]+/, ''))) {
      joined[joined.length - 1] = { start: last.start, end: span.end, text: description.slice(last.start, span.end) };
    } else joined.push(span);
  }
  return joined;
}

/** An 'and' or 'or' before a piece that is not the last shows a series inside an entry, so the pieces are not entries. */
function hasInnerSeries(description: string, list: IdeaList): boolean {
  const spans = ideaEntries(description, list);
  return spans.slice(1, -1).some((span, i) => /(?:^|,\s*)(?:and|or)\s/i.test(description.slice(spans[i].end, span.end).replace(/^[\s;.]+/, '')));
}

/** What follows a list's label, without the surrounding space; null when there is no such list. */
function listText(description: string, list: IdeaList): string | null {
  const range = entryListRange(description, list);
  return range ? description.slice(range.start, range.end).trim() : null;
}

// ── Splitting ───────────────────────────────────────────────────────────────

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'its', 'are', 'not', 'into', 'over']);

const stems = (text: string): Set<string> => new Set(
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter(w => !STOP_WORDS.has(w))
    .map(w => w.replace(/(?:ing|ed|es|s)$/, '') || w),
);

function overlap(a: string, b: string): number {
  const x = stems(a);
  const y = stems(b);
  const shared = [...x].filter(w => y.has(w)).length;
  return shared === 0 ? 0 : shared / (x.size + y.size - shared);
}

/** Runs of words in `before` that are not part of the longest common sequence with `after`. */
function droppedRuns(before: string, after: string): string[] {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  const x = a.map(sameEntryText);
  const y = b.map(sameEntryText);
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const runs: string[][] = [[]];
  for (let i = 0, j = 0; i < a.length;) {
    if (j < b.length && x[i] === y[j]) { runs.push([]); i++; j++; }
    else if (j >= b.length || len[i + 1][j] >= len[i][j + 1]) runs.at(-1)!.push(a[i++]);
    else j++;
  }
  return runs.filter(r => r.length > 0).map(r => r.join(' '));
}

function change(kind: IdeaChange['kind'], before: string | null, after: string | null, list?: IdeaList): IdeaChange {
  const id = [kind, list ?? '', testingDescriptionHash(before ?? ''), testingDescriptionHash(after ?? '')].join('|');
  return { id, kind, ...(list ? { list } : {}), old: before, new: after };
}

/** The entries of `from` that `against` lacks, each once; case, spacing and end punctuation do not count. */
function missing(from: EntrySpan[], against: EntrySpan[]): string[] {
  const seen = new Set(against.map(e => sameEntryText(e.text)));
  return from.flatMap(({ text }) => {
    const key = sameEntryText(text);
    if (seen.has(key)) return [];
    seen.add(key);
    return [text];
  });
}

/** Removed and added entries that overlap strongly, best pairs first, each entry used once. */
function rewordedPairs(removed: string[], added: string[]): [string, string][] {
  const scored = removed.flatMap(r => added.map(a => ({ r, a, score: overlap(r, a) })))
    .filter(p => p.score >= REWORDED_OVERLAP)
    .sort((p, q) => q.score - p.score);
  const used = new Set<string>();
  const pairs: [string, string][] = [];
  for (const { r, a } of scored) {
    if (used.has(`-${r}`) || used.has(`+${a}`)) continue;
    used.add(`-${r}`).add(`+${a}`);
    pairs.push([r, a]);
  }
  return pairs;
}

function wholeList(current: string, proposed: string, list: IdeaList): IdeaChange[] {
  const before = listText(current, list);
  const after = listText(proposed, list);
  if (sameEntryText(before ?? '') === sameEntryText(after ?? '')) return [];
  return [{ ...change('list_replaced', before, after, list), dropped: droppedRuns(before ?? '', after ?? '') }];
}

function listChanges(current: string, proposed: string, list: IdeaList): IdeaChange[] {
  if (hasInnerSeries(current, list) || hasInnerSeries(proposed, list)) return wholeList(current, proposed, list);
  const before = ideaEntries(current, list);
  const after = ideaEntries(proposed, list);
  const removed = missing(before, after);
  const added = missing(after, before);
  const pairs = rewordedPairs(removed, added);
  const paired = new Set(pairs.flatMap(([r, a]) => [`-${r}`, `+${a}`]));
  return [
    ...pairs.map(([r, a]) => change('entry_reworded', r, a, list)),
    ...removed.filter(r => !paired.has(`-${r}`)).map(r => change('entry_removed', r, null, list)),
    ...added.filter(a => !paired.has(`+${a}`)).map(a => change('entry_added', null, a, list)),
  ];
}

/** Marks a separate removal and addition, in either list, that may be the same point. */
function markMaybeSame(changes: IdeaChange[]): void {
  const added = changes.filter(c => c.kind === 'entry_added');
  // A reworded pair too: part of its old wording may have moved to a separate addition (t/3601#7).
  for (const r of changes.filter(c => c.kind === 'entry_removed' || c.kind === 'entry_reworded')) {
    for (const a of added.filter(a => overlap(r.old!, a.new!) >= MAYBE_SAME_OVERLAP)) {
      r.may_be_same_as = [...(r.may_be_same_as ?? []), a.id];
      a.may_be_same_as = [...(a.may_be_same_as ?? []), r.id];
    }
  }
}

function textChange(kind: 'label' | 'first_sentence', before: string, after: string): IdeaChange[] {
  if (before.trim() === after.trim()) return [];
  return [{ ...change(kind, before.trim(), after.trim()), dropped: droppedRuns(before, after) }];
}

export function splitIdeaEdit(current: IdeaText, proposed: IdeaText): IdeaSplit {
  if (!isThreeLine(current.description)) return { pickable: false, reason: 'current_form', changes: [] };
  if (!isThreeLine(proposed.description)) return { pickable: false, reason: 'proposed_form', changes: [] };
  const changes = [
    ...textChange('label', current.label, proposed.label),
    ...textChange('first_sentence', firstSentence(current.description), firstSentence(proposed.description)),
    ...LISTS.flatMap(list => listChanges(current.description, proposed.description, list)),
  ];
  markMaybeSame(changes);
  return { pickable: true, changes };
}

// ── Applying ────────────────────────────────────────────────────────────────

const splice = (text: string, from: number, to: number, with_: string): string => text.slice(0, from) + with_ + text.slice(to);

const find = (spans: EntrySpan[], entry: string): number => spans.findIndex(e => sameEntryText(e.text) === sameEntryText(entry));

function reword(description: string, { list, old, new: next }: IdeaChange): string {
  const spans = ideaEntries(description, list!);
  const span = spans[find(spans, old!)];
  return splice(description, span.start, span.end, next!);
}

function add(description: string, { list, new: entry }: IdeaChange): string {
  const spans = ideaEntries(description, list!);
  const last = spans.at(-1);
  if (!last) return addList(description, list!, `${entry}.`);
  const range = entryListRange(description, list!)!;
  const separator = description.slice(range.start, range.end).includes(';') ? '; ' : ', ';
  return splice(description, last.end, last.end, `${separator}${entry}`);
}

/** Removes a list with its label; what followed on the same line stays apart from what preceded (t/3602). */
function removeList(description: string, list: IdeaList): string {
  const range = entryListRange(description, list)!;
  const head = description.slice(0, range.label).replace(/\s+$/, '');
  const rest = description.slice(range.end);
  return rest && !/^\s/.test(rest) ? `${head} ${rest}` : head + rest;
}

function addList(description: string, list: IdeaList, text: string): string {
  const gap = description.includes('\n') ? '\n' : ' ';
  return `${description.trimEnd()}${gap}${list}: ${text}`;
}

function replaceList(description: string, { list, new: next }: IdeaChange): string {
  if (next === null) return removeList(description, list!);
  const range = entryListRange(description, list!);
  if (!range) return addList(description, list!, next);
  const segment = description.slice(range.start, range.end);
  return splice(description, range.start + segment.length - segment.trimStart().length, range.start + segment.trimEnd().length, next);
}

/** Cuts an entry with the separator before it, or after it for the first; a list left empty goes with its label. */
function remove(description: string, { list, old }: IdeaChange): string {
  const spans = ideaEntries(description, list!);
  const at = find(spans, old!);
  if (spans.length === 1) return removeList(description, list!);
  const [from, to] = at > 0 ? [spans[at - 1].end, spans[at].end] : [spans[0].start, spans[1].start];
  return splice(description, from, to, '');
}

function newDescription(current: string, ticked: IdeaChange[]): string {
  const of = (kind: IdeaChange['kind']) => ticked.filter(c => c.kind === kind);
  // Additions before removals, so a list whose old entries all go is not dropped and rebuilt.
  let description = of('entry_reworded').reduce(reword, current);
  description = of('entry_added').reduce(add, description);
  description = of('entry_removed').reduce(remove, description);
  description = of('list_replaced').reduce(replaceList, description);
  const [sentence] = of('first_sentence');
  return sentence ? sentence.new! + description.slice(firstSentence(description).length) : description;
}

/** Splits again from the idea as it is now, so a ticked change that no longer fits is refused. */
export function applyIdeaChanges(current: IdeaText, proposed: IdeaText, ticked: readonly string[]): IdeaApplication {
  const { changes } = splitIdeaEdit(current, proposed);
  const known = new Set(changes.map(c => c.id));
  const refused = ticked.filter(id => !known.has(id));
  if (refused.length > 0) return { applied: false, refused };
  const chosen = new Set(ticked);
  const picked = changes.filter(c => chosen.has(c.id));
  return {
    applied: true,
    text: {
      label: picked.find(c => c.kind === 'label')?.new ?? current.label,
      description: newDescription(current.description, picked),
    },
    left_out: changes.filter(c => !chosen.has(c.id)),
  };
}
