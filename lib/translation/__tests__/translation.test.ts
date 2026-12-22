import { describe, it, expect } from 'vitest';
import { tokenSortRatio, jaccardSimilarity, levenshteinRatio } from '../phraseMatch';

// The tests that need the real dictionary (locator, ensemble, fallback prompt, pipeline, lint constraints) are in translation.aipack.test.ts (t/2818).

// ── Phrase matching tests ───────────────────────────────

describe('tokenSortRatio', () => {
  it('returns 1.0 for identical strings', () => {
    expect(tokenSortRatio('alignment problem', 'alignment problem')).toBe(1.0);
  });

  it('handles word-order variation', () => {
    const score = tokenSortRatio('alignment problem', 'problem alignment');
    expect(score).toBe(1.0);
  });

  it('handles morphological variation', () => {
    const score = tokenSortRatio('alignment problems', 'alignment problem');
    expect(score).toBeGreaterThan(0.85);
  });

  it('returns low score for unrelated strings', () => {
    const score = tokenSortRatio('alignment problem', 'banana smoothie recipe');
    expect(score).toBeLessThan(0.3);
  });

  it('handles empty strings', () => {
    expect(tokenSortRatio('', '')).toBe(1.0);
    expect(tokenSortRatio('hello', '')).toBe(0.0);
  });
});

describe('jaccardSimilarity', () => {
  it('returns 1.0 for identical token sets', () => {
    expect(jaccardSimilarity('a b c', 'a b c')).toBe(1.0);
  });

  it('returns 0.5 for 50% overlap', () => {
    expect(jaccardSimilarity('a b', 'a c')).toBeCloseTo(1 / 3, 2);
  });
});

describe('levenshteinRatio', () => {
  it('returns 1.0 for identical strings', () => {
    expect(levenshteinRatio('hello', 'hello')).toBe(1.0);
  });

  it('handles single-char differences', () => {
    expect(levenshteinRatio('cat', 'bat')).toBeCloseTo(0.667, 2);
  });
});
