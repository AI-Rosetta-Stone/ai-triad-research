// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1560 (Quality p/57#471): the cross-respond pause sites for a billing failure (Gemini 402 'prepayment credits are depleted') that had no test:
// handleModeratorTerminalError (moderator selection) and handleTurnPipelineError (a debater's turn). Either pauses the debate with the ONE billing message
// (dailyLimitPaused), never retries, never writes the per-round failure marker, and never shows 'Cross-respond selection failed' over it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runModeratorSelection, executeTurnWithRetry } from '@lib/debate/orchestration';
import { releaseDebateDriver } from '../shared/guards';

const mockRecords: Array<Record<string, unknown>> = [];
const mockRecord = vi.fn((event: Record<string, unknown>) => { mockRecords.push(event); });
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

const makeModResult = (speaker: string) => ({
  responder: speaker, focusPoint: 'f', addressing: 'all', agreementDetected: false,
  selectionResult: {}, intervention: null, interventionBriefInjection: '',
  modState: { budget_remaining: 10, budget_total: 10, health_history: [], consecutive_decline: 0, round: 1, phase: 'debate', required_gap: 2, rounds_since_last_intervention: 5, burden_per_debater: {} },
  healthScore: { value: 0.8, trend: 0, components: {} }, earlyReturn: false,
  diagnostics: { selectionPrompt: '', selectionResponse: '' },
});
const makeTurnResult = (speaker: string) => ({
  statement: `${speaker} response`, taxonomyRefs: [], meta: { move_types: ['CHALLENGE'], policy_refs: [] },
  validation: { outcome: 'accept', score: 0.9, repairHints: [], clarifies_taxonomy: [] },
  attempts: [{ statement: `${speaker} response`, score: 0.9 }],
  pipelineResult: { draft: {}, total_time_ms: 100, stage_diagnostics: [{ stage: 'draft', prompt: 'p', raw_response: 'r' }], topicAlignmentResult: null },
  aborted: false,
});
const rateLimit = (message: string, httpStatus = 429) => Object.assign(new Error(message), { httpStatus });
const endedErrors = () => mockRecords.filter(r => r.message === 'debate.ended' && (r.data as Record<string, unknown> | undefined)?.reason === 'error');

function seedDebate() {
  releaseDebateDriver();
  useDebateStore.setState({
    debateGenerating: null, debateError: null, debateProgress: null,
    activeDebate: makeSession({
      phase: 'debate', active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [
        { id: 'o1', timestamp: 't', type: 'opening', speaker: 'accelerationist', content: 'Opening A', taxonomy_refs: [] },
        { id: 'o2', timestamp: 't', type: 'opening', speaker: 'safetyist', content: 'Opening S', taxonomy_refs: [] },
        { id: 'o3', timestamp: 't', type: 'opening', speaker: 'skeptic', content: 'Opening K', taxonomy_refs: [] },
      ],
    } as never),
  } as never);
  mockRecords.length = 0;
}

const GEMINI_402 = new Error('Gemini API error 402: Your prepayment credits are depleted. Please go to AI Studio to manage your project.');
const pausedState = () => useDebateStore.getState();

describe('crossRespond pauses on a billing failure (t/1560)', () => {
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  it('moderator selection: one call (no retry), paused with the billing message, no failure banner or retry action', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(GEMINI_402);
    seedDebate();
    await useDebateStore.getState().crossRespond();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    const s = pausedState();
    expect(s.dailyLimitPaused).toBe(true);
    expect(s.debateError).toMatch(/^Gemini credits are depleted/);
    expect(s.debateError).not.toMatch(/Cross-respond selection failed/);
    expect(s.debateRetryAction).toBeNull();
    expect(s.debateGenerating).toBeNull();
  });

  it('a debater turn: paused with the billing message and ONE system entry; no per-round turn_failure marker', async () => {
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist') as never);
    vi.mocked(executeTurnWithRetry).mockRejectedValue(GEMINI_402);
    seedDebate();
    await useDebateStore.getState().crossRespond();
    const s = pausedState();
    expect(s.dailyLimitPaused).toBe(true);
    expect(s.debateError).toMatch(/^Gemini credits are depleted/);
    const transcript = s.activeDebate!.transcript;
    const systems = transcript.filter(e => e.type === 'system');
    expect(systems).toHaveLength(1);
    expect(systems[0].content).toMatch(/^Gemini credits are depleted/);
    expect(transcript.some(e => (e.metadata as Record<string, unknown> | undefined)?.turn_failure === true)).toBe(false);
  });

  it('a non-billing 4xx still ends as a failure (the pause is only for billing and the daily limit)', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(Object.assign(new Error('Bad request'), { httpStatus: 400 }));
    seedDebate();
    await useDebateStore.getState().crossRespond();
    expect(pausedState().dailyLimitPaused).toBe(false);
    expect(pausedState().debateError).toMatch(/Cross-respond selection failed/);
  });
});
