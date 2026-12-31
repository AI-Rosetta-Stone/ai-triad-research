// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: in a debate on the author's draft, the reply judge and the pre-check use the debate's own model.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runModeratorSelection, executeTurnWithRetry } from '@lib/debate/orchestration';
import { releaseDebateDriver } from '../shared/guards';
import { resolveTurnValidationConfig } from '@lib/debate/turnValidator';
import registry from '../../../../../../ai-models.json';

const CLAUDE = registry.models.find(m => m.backend === 'claude')!.id;

const makeTurnResult = (speaker: string) => ({
  statement: `${speaker} response`,
  taxonomyRefs: [],
  meta: { move_types: ['CHALLENGE'], policy_refs: [] },
  validation: { outcome: 'accept', score: 0.9, repairHints: [], clarifies_taxonomy: [] },
  attempts: [{ statement: `${speaker} response`, score: 0.9 }],
  pipelineResult: { draft: {}, total_time_ms: 100, stage_diagnostics: [{ stage: 'draft', prompt: 'p', raw_response: 'r' }], topicAlignmentResult: null },
  aborted: false,
});

const makeModResult = (speaker: string, over: Record<string, unknown> = {}) => ({
  responder: speaker,
  focusPoint: 'test focus',
  addressing: 'all',
  agreementDetected: false,
  selectionResult: {},
  intervention: null,
  interventionBriefInjection: '',
  modState: {
    budget_remaining: 7, budget_total: 10, health_history: [], consecutive_decline: 0, round: 1, phase: 'debate',
    required_gap: 2, rounds_since_last_intervention: 5, burden_per_debater: {},
  },
  healthScore: { value: 0.8, trend: 0, components: {} },
  earlyReturn: false,
  diagnostics: { selectionPrompt: '', selectionResponse: '' },
  ...over,
});

const entry = (id: string, speaker: string, type: string, content = id) => ({ id, timestamp: 't', type, speaker, content, taxonomy_refs: [] });

function seed(over: Record<string, unknown> = {}) {
  useDebateStore.setState({
    debateGenerating: null, debateError: 'stale', debateWarnings: ['stale'],
    activeDebate: makeSession({
      id: 'dbg-1', phase: 'debate', topic: { final: 'The topic' },
      active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [
        entry('o1', 'accelerationist', 'opening'), entry('o2', 'safetyist', 'opening'), entry('o3', 'skeptic', 'opening'),
      ],
      ...over,
    } as never),
  } as never);
}

type Turn = { pipelineInput: { preCheckModel?: string } };
type Callbacks = { callJudge: (prompt: string, label: string) => Promise<string> };

/** Run one cross-respond turn; return the pre-check model and the model the judge was asked with. */
async function turnModels(over: Record<string, unknown>) {
  const seen: { preCheck?: string; judge?: unknown } = {};
  vi.mocked(executeTurnWithRetry).mockImplementation((async (input: Turn, callbacks: Callbacks) => {
    seen.preCheck = input.pipelineInput.preCheckModel;
    mockApi.generateText.mockClear();
    await callbacks.callJudge('judge this', 'Checking');
    seen.judge = mockApi.generateText.mock.calls[0][1];
    return makeTurnResult('accelerationist');
  }) as never);
  seed(over);
  await useDebateStore.getState()._crossRespondLeased();
  return seen;
}

describe('the judge and pre-check on a draft debate (t/3823)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseDebateDriver();
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist') as never);
  });

  it('uses the debate model for both on a draft', async () => {
    expect(await turnModels({ use: 'test_draft', debate_model: CLAUDE })).toEqual({ preCheck: CLAUDE, judge: CLAUDE });
  });

  it('leaves an ordinary debate on the usual helpers', async () => {
    const usual = resolveTurnValidationConfig(undefined);
    expect(await turnModels({ debate_model: CLAUDE })).toEqual({ preCheck: usual.preCheckModel, judge: usual.judgeModel });
  });
});
