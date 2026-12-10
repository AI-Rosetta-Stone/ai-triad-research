// t/1849: deriveProxiedModeratorTrace: a system entry borrows the trace of the next speaker's turn, and only that.
import { describe, it, expect } from 'vitest';
import type { DebateSession } from '../../../types/debate';
import { deriveProxiedModeratorTrace } from './entryDerivations';

const T = '2026-01-01T00:00:00.000Z';
const trace = { selected: 'safetyist' };
type E = { id: string; type: string; speaker: string; metadata?: Record<string, unknown> };
const debateOf = (entries: E[]) => ({ transcript: entries.map(e => ({ timestamp: T, content: '', taxonomy_refs: [], ...e })) } as unknown as DebateSession);
const derive = (d: DebateSession, id: string) => deriveProxiedModeratorTrace(d.transcript.find(e => e.id === id), d);

describe('deriveProxiedModeratorTrace', () => {
  it('a system entry takes the trace of the next entry that has one', () => {
    const d = debateOf([
      { id: 's1', type: 'system', speaker: 'system' },
      { id: 'i1', type: 'intervention', speaker: 'moderator' },
      { id: 'e1', type: 'statement', speaker: 'safetyist', metadata: { moderator_trace: trace } },
    ]);
    expect(derive(d, 's1')).toBe(trace);
  });

  it('it stops at the next statement or opening, even if a later entry has a trace', () => {
    for (const type of ['statement', 'opening']) {
      const d = debateOf([
        { id: 's1', type: 'system', speaker: 'system' },
        { id: 'x', type, speaker: 'skeptic' },
        { id: 'e2', type: 'statement', speaker: 'safetyist', metadata: { moderator_trace: trace } },
      ]);
      expect(derive(d, 's1')).toBeNull();
    }
  });

  it('a non-system entry gets null, and so does a system entry that has its own trace', () => {
    const d = debateOf([
      { id: 'e0', type: 'statement', speaker: 'skeptic' },
      { id: 'e1', type: 'statement', speaker: 'safetyist', metadata: { moderator_trace: trace } },
      { id: 's1', type: 'system', speaker: 'system', metadata: { moderator_trace: { selected: 'own' } } },
      { id: 'e2', type: 'statement', speaker: 'skeptic', metadata: { moderator_trace: trace } },
    ]);
    expect(derive(d, 'e0')).toBeNull();
    expect(derive(d, 's1')).toBeNull();
  });

  it('null, an unknown entry or a debate without a transcript gives null', () => {
    expect(deriveProxiedModeratorTrace(null, null)).toBeNull();
    expect(deriveProxiedModeratorTrace({ id: 'zz', type: 'system', speaker: 'system' } as never, debateOf([]))).toBeNull();
    expect(deriveProxiedModeratorTrace({ id: 's1', type: 'system', speaker: 'system' } as never, {} as DebateSession)).toBeNull();
  });
});
