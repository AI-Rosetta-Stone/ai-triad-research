import { describe, it, expect } from 'vitest';
import { extractConflictCandidates } from './harvestUtils.js';
import type { DebateSession } from './types.js';

// t/1226: a multi-span quote must reach the harvest item as the array it is, and an empty one as none.
function debateWith(verbatim: unknown): DebateSession {
  return {
    transcript: [{
      type: 'concluding',
      speaker: 'system',
      taxonomy_refs: [],
      metadata: { synthesis: { areas_of_disagreement: [{ point: 'p', verbatim, positions: [] }] } },
    }],
  } as unknown as DebateSession;
}

describe('extractConflictCandidates verbatim', () => {
  it('keeps a plain string quote', () => {
    expect(extractConflictCandidates(debateWith('a quote'))[0].verbatim).toBe('a quote');
  });
  it('keeps a multi-span quote as the same array', () => {
    const spans = ['first span', 'second span'];
    expect(extractConflictCandidates(debateWith(spans))[0].verbatim).toEqual(spans);
  });
  it.each([[''], ['   '], [[]], [['', ' ']], [undefined]])('treats %j as no quote', (v) => {
    expect(extractConflictCandidates(debateWith(v))[0].verbatim).toBeUndefined();
  });
});
