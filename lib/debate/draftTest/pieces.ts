// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Cuts a long part into pieces for matching it to the taxonomy (t/3983). The embedding model reads only its first 256
// tokens, so a long bill section is matched piece by piece. Values: metric-provenance register, section 30.

import { openingHeading } from './parts.js';

/** About this many words a piece, under the section heading. */
export const PIECE_WORDS = 150;

/** A sentence or clause that ends: what a piece may be cut after. A printed bill wraps its lines mid-sentence. */
const ENDS = /(?:(?<=[.?!]["'”’)]?)\s+(?=["'“‘(]?[A-Z0-9])|(?<=[;:])\s+|(?<=—|--)[ \t]*\n\s*|\n[ \t\r]*\n\s*|(?<=[.?!;:]["'”’)]?(?:[ \t]+(?:and|or))?)[ \t\r]*\n\s*)/;

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** The tokens the embedder would count for a text, and the most it reads. */
export interface EmbedderSize {
  count: (text: string) => Promise<number>;
  limit: number;
}

/**
 * The texts a match text is matched as. Within the embedder's limit it is one, whole. Longer, it is cut at sentence ends
 * into pieces of about {@link PIECE_WORDS} words, each under the section heading. A single sentence over the limit is not
 * cut inside. After the pieces come the bridges: the second half of one and the first half of the next, so that no passage
 * is only ever seen cut in two.
 */
export async function matchPieces(text: string, size: EmbedderSize): Promise<string[]> {
  if (await size.count(text) <= size.limit) return [text];
  const heading = openingHeading(text);
  const under = (body: string): string => (heading === undefined ? body : `${heading}\n${body}`);
  const bodies: string[] = [];
  let held = '';
  for (const unit of bodyOf(text, heading).split(ENDS)) {
    const longer = held ? `${held}\n${unit}` : unit;
    if (held && (words(longer) > PIECE_WORDS || await size.count(under(longer)) > size.limit)) {
      bodies.push(held);
      held = unit;
    } else held = longer;
  }
  if (held.trim()) bodies.push(held);
  const pieces = bodies.map(under);
  for (let i = 1; i < bodies.length; i++) pieces.push(await bridge(bodies[i - 1], bodies[i], under, size));
  return pieces;
}

/** The second half of one body and the first half of the next, by words, trimmed at both ends to what the embedder reads. */
async function bridge(before: string, after: string, under: (body: string) => string, size: EmbedderSize): Promise<string> {
  const split = (text: string): string[] => text.split(/\s+/).filter(Boolean);
  const [a, b] = [split(before), split(after)];
  let [tail, head] = [a.slice(Math.floor(a.length / 2)), b.slice(0, Math.ceil(b.length / 2))];
  const joined = (): string => under([...tail, ...head].join(' '));
  while (tail.length + head.length > 2 && await size.count(joined()) > size.limit) {
    if (tail.length > head.length) tail = tail.slice(1);
    else head = head.slice(0, -1);
  }
  return joined();
}

/** What the topic query is cut at ({@link buildRelevanceQuery}). A shorter match text is matched as it always was. */
const QUERY_CHARS = 500;

/**
 * The pieces to match a draft's text by, or undefined to match it as a topic. A draft is read past the 500 characters a
 * topic query keeps (t/3983, ruling B).
 */
export async function queryPieces(matchText: string, size: EmbedderSize): Promise<string[] | undefined> {
  return matchText.length > QUERY_CHARS ? matchPieces(matchText, size) : undefined;
}

/** The text after its heading, which is put on every piece. The heading may be on one line or several. */
function bodyOf(text: string, heading: string | undefined): string {
  const trimmed = text.trim();
  if (heading === undefined) return trimmed;
  const rest = heading.split(/\s+/).reduce((left, word) => left.trimStart().slice(word.length), trimmed);
  return rest.trim();
}
