// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2360 (t/2330, Debate Engine t/2444): the renderer builds a cross-respond turn's input itself, so it must pass `opponentNodeIds` (the nodes the opponent's last statement rests on)
// the way the engine does, or the desktop app reads 0 for the t/2330 metric.
import { describe, it, expect } from 'vitest';
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { buildTurnPipelineContext } from '../slices/debatePhaseSlice';

const entry = (id: string, speaker: string, refs: string[]) => ({ id, timestamp: 't', type: 'statement', speaker, content: `${speaker} says ${id}`, taxonomy_refs: refs.map(node_id => ({ node_id, relevance: 'high' })) });

async function inputFor(transcript: unknown[]) {
  const debate = makeSession({ transcript, active_povers: ['accelerationist', 'safetyist'] });
  useDebateStore.setState({ activeDebate: debate as never });
  const ctx = await buildTurnPipelineContext('safetyist' as never, debate as never, 'topic', 'm', undefined as never, '' as never, undefined as never, undefined as never, 'debate' as never, useDebateStore.getState as never, useDebateStore.setState as never);
  return ctx.pipelineInput;
}

describe('buildTurnPipelineContext passes opponentNodeIds (t/2360)', () => {
  it('the ids are the node refs of the opponent\'s last statement', async () => {
    const input = await inputFor([entry('e1', 'accelerationist', ['acc-beliefs-001', 'acc-desires-004'])]);
    expect(input.opponentNodeIds).toEqual(['acc-beliefs-001', 'acc-desires-004']);
    expect(input.lastOpponentStatement).toContain('accelerationist says e1');
  });

  it('only the LAST opponent entry counts, and the responder\'s own refs never do', async () => {
    const input = await inputFor([
      entry('e1', 'accelerationist', ['acc-beliefs-001']),
      entry('e2', 'safetyist', ['saf-beliefs-009']),
      entry('e3', 'accelerationist', ['acc-intentions-002']),
    ]);
    expect(input.opponentNodeIds).toEqual(['acc-intentions-002']);
  });

  it('an opponent statement with no refs, or no opponent yet, leaves the field out', async () => {
    expect((await inputFor([entry('e1', 'accelerationist', [])])).opponentNodeIds).toBeUndefined();
    expect((await inputFor([])).opponentNodeIds).toBeUndefined();
  });
});
