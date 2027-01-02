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
 * cut inside.
 */
export async function matchPieces(text: string, size: EmbedderSize): Promise<string[]> {
  if (await size.count(text) <= size.limit) return [text];
  const heading = openingHeading(text);
  const under = (body: string): string => (heading === undefined ? body : `${heading}\n${body}`);
  const pieces: string[] = [];
  let held = '';
  for (const unit of bodyOf(text, heading).split(ENDS)) {
    const longer = held ? `${held}\n${unit}` : unit;
    if (held && (words(longer) > PIECE_WORDS || await size.count(under(longer)) > size.limit)) {
      pieces.push(under(held));
      held = unit;
    } else held = longer;
  }
  if (held.trim()) pieces.push(under(held));
  return pieces;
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
