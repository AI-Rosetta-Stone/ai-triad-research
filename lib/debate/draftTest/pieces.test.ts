import { describe, it, expect } from 'vitest';
import { matchPieces, queryPieces, PIECE_WORDS, type EmbedderSize } from './pieces.js';

const words = (t: string): number => t.split(/\s+/).filter(Boolean).length;
const size: EmbedderSize = { count: async t => words(t), limit: 200 };
const sentence = (i: number): string => `Sentence ${i} says that the agency shall publish a report on every covered system in use.`;
const body = Array.from({ length: 40 }, (_, i) => sentence(i)).join(' ');

describe('matchPieces', () => {
  it('leaves a text within the limit whole', async () => {
    expect(await matchPieces('SEC. 2. DEFINITIONS.\nA short one.', size)).toEqual(['SEC. 2. DEFINITIONS.\nA short one.']);
  });

  it('cuts a long one at sentence ends, each piece under the heading, losing no sentence', async () => {
    const pieces = await matchPieces(`SEC. 4. ASSESSMENT\nOF SYSTEMS.\n${body}`, size);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      expect(piece.startsWith('SEC. 4. ASSESSMENT OF SYSTEMS.\nSentence ')).toBe(true);
      expect(piece.endsWith('in use.')).toBe(true);
      expect(words(piece)).toBeLessThanOrEqual(PIECE_WORDS + 6);
    }
    const all = pieces.join('\n');
    for (let i = 0; i < 40; i++) expect(all.split(sentence(i))).toHaveLength(2);
  });

  it('does not cut at a line end inside a sentence', async () => {
    const wrapped = Array.from({ length: 40 }, (_, i) => sentence(i).replace(' shall ', ' shall\n')).join('\n');
    for (const piece of await matchPieces(wrapped, size)) expect(piece.endsWith('in use.')).toBe(true);
  });

  it('keeps each piece under the token limit when tokens run high', async () => {
    const heavy: EmbedderSize = { count: async t => words(t) * 3, limit: 200 };
    for (const piece of await matchPieces(body, heavy)) expect(words(piece) * 3).toBeLessThanOrEqual(200);
  });
});

describe('queryPieces', () => {
  it('matches 500 characters or fewer as a topic, and longer text whole while it fits', async () => {
    expect(await queryPieces('a'.repeat(500), size)).toBeUndefined();
    expect(await queryPieces('a'.repeat(501), size)).toEqual(['a'.repeat(501)]);
  });
});
