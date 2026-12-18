// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2360 (t/2330, Debate Engine t/2444): the renderer builds a cross-respond turn's input itself, so it must pass `opponentNodeIds` (the nodes the opponent's last statement rests on)
// the way the engine does, or the desktop app reads 0 for the t/2330 metric.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { draftQualityCheckPrompt } from '@lib/debate/prompts';
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { buildTurnPipelineContext, buildPostTerminationPipelineInput } from '../slices/debatePhaseSlice';
import { POVER_INFO } from '../../../types/debate';

const entry = (id: string, speaker: string, refs: string[]) => ({ id, timestamp: 't', type: 'statement', speaker, content: `${speaker} says ${id}`, taxonomy_refs: refs.map(node_id => ({ node_id, relevance: 'high' })) });

async function inputFor(transcript: unknown[], round?: number) {
  const debate = makeSession({ transcript, active_povers: ['accelerationist', 'safetyist'] });
  useDebateStore.setState({ activeDebate: debate as never });
  const ctx = await buildTurnPipelineContext('safetyist' as never, debate as never, 'topic', 'm', undefined as never, '' as never, undefined as never, undefined as never, 'debate' as never, useDebateStore.getState as never, useDebateStore.setState as never, round);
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

// t/2577 (t/2575): the renderer builds the turn's input itself, so it must pass the REAL round: the draft-quality check prompts show it (a caller with none gets round 3).
describe('the renderer passes the debate round into the turn input (t/2577)', () => {
  it.each([1, 4, 6])('the input carries round %i, and the check prompt built from it shows that round', async (round) => {
    const input = await inputFor([entry('e1', 'accelerationist', ['acc-beliefs-001'])], round);
    expect(input.round).toBe(round);
    const prompt = draftQualityCheckPrompt('A drafted statement.', input.lastOpponentStatement, input.label, input.pov, input.phase, input.round ?? 3, undefined);
    expect(prompt).toContain(`Round: ${round}`);
  });

  it('a caller with no round leaves the input without one (the check prompt then defaults to round 3, as before)', async () => {
    expect((await inputFor([entry('e1', 'accelerationist', [])])).round).toBeUndefined();
  });

  // t/2583 (Quality's surviving mutant on #7897): the post-termination builder is exercised directly, so a dropped `round` in ITS input fails here, not only its call site.
  it.each([1, 4, 6])('the post-termination input carries round %i', async (round) => {
    const debate = makeSession({ transcript: [entry('e1', 'accelerationist', ['acc-beliefs-001'])], active_povers: ['accelerationist', 'safetyist'] });
    useDebateStore.setState({ activeDebate: debate as never });
    const out = await buildPostTerminationPipelineInput(debate as never, 'safetyist' as never, POVER_INFO.safetyist as never, 'topic', 'm', 'recent', '' as never, 'debate' as never, 'focus', 'addr', useDebateStore.getState as never, round);
    expect(out.pipelineInput.round).toBe(round);
  });

  // Source pin (as eventHub.test.ts does for its wiring): the two call sites that have the round in scope must pass it. The builders cannot know it themselves.
  it('both call sites pass crossRespondRound to the builder that makes the turn input', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'slices', 'debatePhaseSlice.ts'), 'utf-8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    expect(src).toMatch(/buildTurnPipelineContext\([^\n]*, get, set, crossRespondRound\);/);
    expect(src).toMatch(/buildPostTerminationPipelineInput\([^\n]*, get, crossRespondRound\);/);
  });
});
