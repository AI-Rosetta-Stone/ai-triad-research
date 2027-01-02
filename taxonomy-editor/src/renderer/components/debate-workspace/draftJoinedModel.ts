// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996#8 (Design t/3998): what a problem joined from several shows. Places are counted, not quotes: quotes that overlap
// are one marked stretch. The same point in two passages stays two problems that name each other. No rendering.

import { wordsIn } from '@lib/debate/draftTest/quote';
import type { DraftProblem } from '@lib/debate/draftTest/types';

export interface Place { from: number; to: number }

const plain = (words: string): string => words.replace(/\s+/g, ' ').trim();

/** The problem's quotes, without one that is only part of another: the same words are not quoted twice (t/4019). */
export function quotesOf(problem: DraftProblem): string[] {
  const all = [problem.quote, ...(problem.also_quotes ?? [])];
  return all.filter((quote, i) => !all.some((other, j) => j !== i && plain(other).includes(plain(quote)) && (plain(other) !== plain(quote) || j < i)));
}

/** The quote to show where there is room for one: the problem's own, or the longer one that holds it. */
export const mainQuote = (problem: DraftProblem): string => quotesOf(problem).find(q => plain(q).includes(plain(problem.quote))) ?? problem.quote;

/** Where `text` holds the problem's quotes, in draft order. A quote it no longer holds has no place. */
export function placesIn(text: string, problem: DraftProblem): Place[] {
  const found = quotesOf(problem).flatMap(quote => {
    const held = wordsIn(text, quote);
    return held ? [{ from: text.indexOf(held), to: text.indexOf(held) + held.length }] : [];
  }).sort((a, b) => a.from - b.from);
  return found.reduce<Place[]>((merged, place) => {
    const last = merged[merged.length - 1];
    if (!last || place.from > last.to) return [...merged, { ...place }];
    last.to = Math.max(last.to, place.to);
    return merged;
  }, []);
}

export function morePlaces(count: number): string {
  if (count < 2) return '';
  return `and ${count - 1} more ${count === 2 ? 'place' : 'places'}`;
}

export interface Segment { text: string; marked: boolean }

const BLANK_LINE = /\n[ \t]*\n/g;

/** The paragraphs holding the places, in draft order, places that share one in one block. `whole`: one block, all of it. */
export function blocksOf(text: string, places: readonly Place[], whole = false): Segment[][] {
  const breaks = [...text.matchAll(BLANK_LINE)];
  const bounds = (place: Place): Place => {
    if (whole) return { from: 0, to: text.length };
    const last = breaks.filter(b => b.index + b[0].length <= place.from).pop();
    const next = breaks.find(b => b.index >= place.to);
    return { from: last ? last.index + last[0].length : 0, to: next ? next.index : text.length };
  };
  const blocks: (Place & { places: Place[] })[] = [];
  for (const place of places) {
    const around = bounds(place);
    const last = blocks[blocks.length - 1];
    if (last && around.from <= last.to) {
      last.to = Math.max(last.to, around.to);
      last.places.push(place);
    } else {
      blocks.push({ ...around, places: [place] });
    }
  }
  return blocks.map(block => {
    const segments: Segment[] = [];
    let at = block.from;
    for (const place of block.places) {
      if (place.from > at) segments.push({ text: text.slice(at, place.from), marked: false });
      segments.push({ text: text.slice(place.from, place.to), marked: true });
      at = place.to;
    }
    if (block.to > at) segments.push({ text: text.slice(at, block.to), marked: false });
    return segments;
  });
}

interface Screen { part: { id: string }; problem: DraftProblem }

/** The places in `screens` of the problems making the same point in another passage. Only the later one saves the link. */
export function samePointAt(screens: readonly Screen[], problem: DraftProblem): number[] {
  return screens.flatMap((other, at) => (other.problem !== problem
    && (problem.same_point_as?.includes(other.problem.id) || other.problem.same_point_as?.includes(problem.id)) ? [at] : []));
}
