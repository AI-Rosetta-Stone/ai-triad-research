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
    // n pieces, then the n - 1 bridges between neighbours.
    const own = pieces.slice(0, (pieces.length + 1) / 2);
    for (const piece of own) {
      expect(piece.startsWith('SEC. 4. ASSESSMENT OF SYSTEMS.\nSentence ')).toBe(true);
      expect(piece.endsWith('in use.')).toBe(true);
      expect(words(piece)).toBeLessThanOrEqual(PIECE_WORDS + 6);
    }
    const all = own.join('\n');
    for (let i = 0; i < 40; i++) expect(all.split(sentence(i))).toHaveLength(2);
  });

  it('does not cut at a line end inside a sentence', async () => {
    const wrapped = Array.from({ length: 40 }, (_, i) => sentence(i).replace(' shall ', ' shall\n')).join('\n');
    const pieces = await matchPieces(wrapped, size);
    for (const piece of pieces.slice(0, (pieces.length + 1) / 2)) expect(piece.endsWith('in use.')).toBe(true);
  });

  it('bridges each pair of neighbours with the end of one and the start of the next, under the heading', async () => {
    const pieces = await matchPieces(`SEC. 4. ASSESSMENT.\n${body}`, size);
    const count = (pieces.length + 1) / 2;
    expect(Number.isInteger(count)).toBe(true);
    const text = (piece: string): string => piece.split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
    for (let i = 0; i < count - 1; i++) {
      const [before, after, between] = [text(pieces[i]), text(pieces[i + 1]), text(pieces[count + i])];
      expect(pieces[count + i].startsWith('SEC. 4. ASSESSMENT.\n')).toBe(true);
      expect(`${before} ${after}`).toContain(between);
      expect(before).not.toContain(between);
      expect(after).not.toContain(between);
    }
  });

  it('trims a bridge that would be over the limit, keeping words from both sides of the cut', async () => {
    // Two sentences that each just fit, with their costly words next to the cut: the untrimmed bridge is half as long again.
    const dense: EmbedderSize = { count: async t => t.split(/\s+/).filter(Boolean).reduce((n, w) => n + (w.startsWith('costly') ? 3 : 1), 0), limit: 200 };
    const run = (word: string): string => Array.from({ length: 50 }, (_, i) => `${word}${i}`).join(' ');
    const pieces = await matchPieces(`Alpha ${run('plain')} ${run('costlyA').slice(0, -8)}. Beta ${run('costlyB').slice(0, -8)} ${run('later')}.`, dense);
    expect(pieces).toHaveLength(3);
    expect(await dense.count(pieces[2])).toBeLessThanOrEqual(dense.limit);
    expect(pieces[2]).toContain('costlyA48');
    expect(pieces[2]).toContain('costlyB0');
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
