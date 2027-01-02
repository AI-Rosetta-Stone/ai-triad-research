// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019 (Design): what the author changed in a passage, item by item, with the new words marked. No rendering.

import { isHardWrapped, itemsOf, joinWrapped } from './draftReflow';

export interface ChangeSegment { text: string; added: boolean }

/** A list item or a line of the passage as it reads now. With no segments, it only marks a place words were taken from. */
export interface NowItem { level: number; segments: ChangeSegment[]; changed: boolean; removed: boolean }
export interface WasItem { level: number; from: number; to: number; changed: boolean }

export interface PassageChange { now: NowItem[]; was: WasItem[] }

interface Unit { level: number; from: number; to: number; words: string }

/** A wrapped passage by its items, any other by its lines. */
function unitsOf(text: string, wrapped: boolean): Unit[] {
  if (wrapped) return itemsOf(text).map(i => ({ ...i, words: joinWrapped(text.slice(i.from, i.to)) }));
  let offset = 0;
  return text.split('\n').flatMap(line => {
    const words = line.trim();
    const from = offset + line.length - line.trimStart().length;
    offset += line.length + 1;
    return words ? [{ level: 0, from, to: from + words.length, words }] : [];
  });
}

/** Which entries of each side belong to their longest common run, as index pairs. */
function common(a: readonly string[], b: readonly string[]): [number, number][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

const split = (words: string) => words.split(/\s+/).filter(Boolean);

function segmentsOf(words: readonly string[], kept: (i: number) => boolean): ChangeSegment[] {
  const out: ChangeSegment[] = [];
  words.forEach((word, i) => {
    const added = !kept(i);
    const last = out[out.length - 1];
    if (last && last.added === added) last.text += ` ${word}`;
    else out.push({ text: word, added });
  });
  return out;
}

/** One stretch that differs: which of the new words are new, and whether old words went without any taking their place. */
function hunk(was: readonly Unit[], now: readonly Unit[]): NowItem[] {
  const before = was.flatMap(u => split(u.words));
  const pairs = common(before, now.flatMap(u => split(u.words)));
  const kept = new Set(pairs.map(p => p[1]));
  let offset = 0;
  const items = now.map((unit): NowItem => {
    const words = split(unit.words);
    const start = offset;
    offset += words.length;
    return { level: unit.level, segments: segmentsOf(words, i => kept.has(start + i)), changed: true, removed: false };
  });
  const removedOnly = pairs.length < before.length && !items.some(i => i.segments.some(s => s.added));
  if (!removedOnly) return items;
  if (items.length === 0) return [{ level: was[0].level, segments: [], changed: true, removed: true }];
  return items.map((item, i) => (i === items.length - 1 ? { ...item, removed: true } : item));
}

export function passageChange(before: string, after: string): PassageChange {
  const wrapped = isHardWrapped(before) || isHardWrapped(after);
  const old = unitsOf(before, wrapped);
  const cur = unitsOf(after, wrapped);
  const pairs = common(old.map(u => u.words), cur.map(u => u.words));
  const same = new Set(pairs.map(p => p[0]));
  const now: NowItem[] = [];
  let from: [number, number] = [0, 0];
  for (const [i, j] of [...pairs, [old.length, cur.length] as [number, number]]) {
    if (i > from[0] || j > from[1]) now.push(...hunk(old.slice(from[0], i), cur.slice(from[1], j)));
    if (j < cur.length) now.push({ level: cur[j].level, segments: [{ text: cur[j].words, added: false }], changed: false, removed: false });
    from = [i + 1, j + 1];
  }
  return { now, was: old.map(({ level, from, to }, i) => ({ level, from, to, changed: !same.has(i) })) };
}
