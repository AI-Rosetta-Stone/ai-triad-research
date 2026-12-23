// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2346: the difference check runs one tagged turn per camp, at the right round, and puts nothing into the argument network.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../taxonomyContext.js', () => ({
  getRelevantTaxonomyContext: vi.fn(async () => ''),
  enrichTaxonomyRefs: vi.fn(),
  formatDebaterEdgeContext: vi.fn(() => ({ text: '' })),
}));
vi.mock('../context.js', () => ({
  getCommitmentContext: vi.fn(() => ''),
  getEstablishedPointsContext: vi.fn(() => ''),
}));
const captured: { focusPoint: string; transcriptLen: number }[] = [];
vi.mock('../../orchestration.js', () => ({
  executeTurnWithRetry: vi.fn(async (input: { pipelineInput: { focusPoint: string; recentTranscript: string } }) => {
    captured.push({ focusPoint: input.pipelineInput.focusPoint, transcriptLen: input.pipelineInput.recentTranscript.length });
    return {
      statement: 'I would keep the licence requirement.',
      taxonomyRefs: [],
      meta: { policy_refs: [], move_types: [] },
      validation: { repairHints: [] },
      pipelineResult: { stage_diagnostics: [], degraded_turn: false },
    };
  }),
}));
vi.mock('../../turnPipeline.js', () => ({ runTurnPipeline: vi.fn(), assemblePipelineResult: vi.fn() }));

import { maybeRunDifferenceCheck } from './diversityInjection.js';
import { differenceCheckFocus } from '../../prompts/moderator.js';
import type { DebateEngineInternals } from '../internals.js';
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';

interface Entry { type: string; speaker: string; content: string; metadata?: Record<string, unknown> }

function makeEngine(over: { protocolId?: string; differenceCheck?: 'midpoint' | number; rounds?: number }) {
  const transcript: Entry[] = [
    { type: 'opening', speaker: 'accelerationist', content: 'Open A.' },
    { type: 'opening', speaker: 'safetyist', content: 'Open S.' },
  ];
  const extractClaims = vi.fn(async () => undefined);
  const info = (id: string) => ({ pov: id, label: id, personality: {}, soul: {} });
  const engine = {
    config: {
      protocolId: over.protocolId ?? 'deliberation',
      differenceCheck: over.differenceCheck,
      rounds: over.rounds ?? 4,
      activePovers: ['accelerationist', 'safetyist'],
    },
    topic: BUILTIN_AI_CONTEXT,
    session: { transcript, id: 'd1', run_id: 'r1', topic: { final: 'Licensing', background: '' }, context_summaries: [] },
    taxonomy: { accelerationist: { nodes: [] }, safetyist: { nodes: [] }, situations: { nodes: [] } },
    adapter: { lastProviderModel: undefined },
    _claimPipeline: { extractClaims },
    addEntry: vi.fn((e: Entry) => { const full = { ...e, id: `e${transcript.length}` }; transcript.push(full); return full; }),
    progress: vi.fn(),
    checkAborted: vi.fn(),
    emitSnapshot: vi.fn(),
    getSoulForSpeaker: vi.fn((id: string) => info(id)),
    getPolicyIds: vi.fn(() => []),
    getKnownNodeIds: vi.fn(() => []),
    updateHintStreaks: vi.fn(),
    stageGenerate: vi.fn(),
    executeWithModelFailover: vi.fn(async (_pov: string, fn: (m: string) => Promise<unknown>) => fn('m')),
    resolveModel: vi.fn(),
  } as unknown as DebateEngineInternals;
  return { engine, transcript, extractClaims };
}

const tagged = (t: Entry[]) => t.filter(e => e.metadata?.difference_check === true);

describe('maybeRunDifferenceCheck (t/2346)', () => {
  beforeEach(() => { captured.length = 0; });

  it('does nothing when the option is unset', async () => {
    const { engine, transcript } = makeEngine({});
    await maybeRunDifferenceCheck(engine, 2, 'argumentation');
    expect(tagged(transcript)).toHaveLength(0);
  });

  it('does nothing outside a consensus protocol', async () => {
    const { engine, transcript } = makeEngine({ protocolId: 'structured', differenceCheck: 'midpoint' });
    await maybeRunDifferenceCheck(engine, 2, 'argumentation');
    expect(tagged(transcript)).toHaveLength(0);
  });

  it('runs once at the midpoint, one tagged answer per camp, with the moderator question', async () => {
    const { engine, transcript } = makeEngine({ differenceCheck: 'midpoint', rounds: 4 });
    await maybeRunDifferenceCheck(engine, 1, 'argumentation');
    expect(tagged(transcript)).toHaveLength(0);
    await maybeRunDifferenceCheck(engine, 2, 'argumentation');
    const answers = tagged(transcript).filter(e => e.type === 'statement');
    expect(answers.map(e => e.speaker)).toEqual(['accelerationist', 'safetyist']);
    expect(captured.every(c => c.focusPoint === differenceCheckFocus())).toBe(true);
    await maybeRunDifferenceCheck(engine, 2, 'argumentation');
    expect(tagged(transcript).filter(e => e.type === 'statement')).toHaveLength(2);
  });

  it('feeds nothing to the argument network: no claim extraction for the answers', async () => {
    const { engine, extractClaims } = makeEngine({ differenceCheck: 'midpoint', rounds: 4 });
    await maybeRunDifferenceCheck(engine, 2, 'argumentation');
    expect(extractClaims).not.toHaveBeenCalled();
  });

  it('with a number N runs after every Nth round but not after the last', async () => {
    const { engine, transcript } = makeEngine({ differenceCheck: 2, rounds: 4 });
    for (const r of [1, 2, 3, 4]) await maybeRunDifferenceCheck(engine, r, 'argumentation');
    expect(tagged(transcript).filter(e => e.type === 'statement')).toHaveLength(2);
  });

  it('is not run outside the argumentation phase', async () => {
    const { engine, transcript } = makeEngine({ differenceCheck: 'midpoint', rounds: 4 });
    await maybeRunDifferenceCheck(engine, 2, 'opening');
    expect(tagged(transcript)).toHaveLength(0);
  });
});
