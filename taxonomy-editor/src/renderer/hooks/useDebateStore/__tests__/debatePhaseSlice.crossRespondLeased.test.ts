// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterization of _crossRespondLeased (t/1574): written against the ORIGINAL function, before
// its complexity refactor, so the refactor is checked against recorded behaviour. Everything is
// observed through the store, the mocked moderator/turn orchestration and the flight recorder.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runModeratorSelection, executeTurnWithRetry } from '@lib/debate/orchestration';
import { updateModeratorState } from '@lib/debate/moderator';
import { claimDebateDriver, releaseDebateDriver } from '../shared/guards';
import { makeCancellationError } from '../../../bridge/cancellation';

let denyClaim = false;
let releaseCount = 0;
vi.mock('../shared/guards', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, claimDebateDriver: () => (denyClaim ? false : (actual.claimDebateDriver as () => boolean)()), releaseDebateDriver: () => { releaseCount++; (actual.releaseDebateDriver as () => void)(); } };
});
const TOTAL_ROUNDS = 9;
const mockRecords: Array<Record<string, unknown>> = [];
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (e: Record<string, unknown>) => { mockRecords.push(e); } }) }));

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

const messages = () => mockRecords.map(r => r.message as string);
const recordWith = (re: RegExp) => mockRecords.find(r => re.test(r.message as string));

describe('_crossRespondLeased characterization (t/1574)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecords.length = 0;
    denyClaim = false;
    releaseDebateDriver();
    releaseCount = 0;
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist') as never);
    vi.mocked(executeTurnWithRetry).mockResolvedValue(makeTurnResult('accelerationist') as never);
  });

  it('no active debate: warns and returns without touching the moderator or the driver', async () => {
    useDebateStore.setState({ activeDebate: null } as never);
    await useDebateStore.getState()._crossRespondLeased();
    expect(mockRecords).toHaveLength(1);
    expect(mockRecords[0]).toMatchObject({ type: 'debate.lifecycle', level: 'warn', message: 'crossRespond called with no activeDebate — exiting' });
    expect(runModeratorSelection).not.toHaveBeenCalled();
    expect(claimDebateDriver()).toBe(true);
  });

  it('driver already claimed: sets the error, records a warn and runs nothing', async () => {
    seed();
    denyClaim = true;
    await useDebateStore.getState()._crossRespondLeased();
    denyClaim = false;
    expect(useDebateStore.getState().debateError).toBe('Another window is already running this debate.');
    expect(mockRecords).toHaveLength(1);
    expect(mockRecords[0]).toMatchObject({ type: 'lifecycle', component: 'debate-store', level: 'warn', debate_id: 'dbg-1', message: 'Debate driver claim denied — another window owns it' });
    expect(runModeratorSelection).not.toHaveBeenCalled();
  });

  it('fewer than two AI debaters: releases the driver, sets the error and records the count', async () => {
    seed({ active_povers: ['accelerationist'] });
    await useDebateStore.getState()._crossRespondLeased();
    expect(useDebateStore.getState().debateError).toBe('Need at least 2 AI debaters for cross-response');
    expect(recordWith(/fewer than 2 AI debaters/)).toMatchObject({ component: 'debate-store', message: 'crossRespond exiting — fewer than 2 AI debaters', level: 'warn', debate_id: 'dbg-1', data: { aiPovers: 1 } });
    expect(runModeratorSelection).not.toHaveBeenCalled();
    expect(claimDebateDriver()).toBe(true);
  });

  it('entry record carries protocol, phase, transcript length and adaptive phase', async () => {
    seed({ protocol_id: 'p-1', adaptive_staging: { enabled: false, pacing: 'moderate', phase_state: { current_phase: 'confrontation' } } });
    await useDebateStore.getState()._crossRespondLeased();
    expect(mockRecords[0]).toMatchObject({
      type: 'debate.round', component: 'debate-store', level: 'debug', debate_id: 'dbg-1', message: 'crossRespond entered',
      data: { protocol_id: 'p-1', phase: 'debate', transcript_length: 3, adaptive_phase: 'confrontation' },
    });
  });

  it('hands the moderator its selection input (round, povers, total rounds, source summary)', async () => {
    seed({ audience: 'general', document_analysis: { claims_summary: 'claims-summary' }, source_content: 'ignored source' });
    await useDebateStore.getState()._crossRespondLeased();
    const input = vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(input.activePovers).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(input.audience).toBe('general');
    expect(input.sourceDocSummary).toBe('claims-summary');
    expect(input.round).toBe(1);
    expect(input.phase).toBeTruthy();
    expect((input.totalRounds as number) % 3).toBe(0);
    expect((input.transcript as unknown[]).length).toBe(3);
  });

  it('source summary falls back to the first 2000 characters of the source, then to undefined', async () => {
    seed({ source_content: 'x'.repeat(2500) });
    await useDebateStore.getState()._crossRespondLeased();
    expect((vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as { sourceDocSummary?: string }).sourceDocSummary).toBe('x'.repeat(2000));
    releaseDebateDriver();
    vi.mocked(runModeratorSelection).mockClear();
    seed({});
    await useDebateStore.getState()._crossRespondLeased();
    expect((vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as { sourceDocSummary?: string }).sourceDocSummary).toBeUndefined();
  });

  it('starts by clearing the error and warnings and marking the moderator step', async () => {
    seed();
    let during: Record<string, unknown> | null = null;
    vi.mocked(runModeratorSelection).mockImplementation(async () => {
      const s = useDebateStore.getState();
      during = { err: s.debateError, warn: s.debateWarnings, gen: s.debateGenerating, act: s.debateActivity };
      return makeModResult('accelerationist') as never;
    });
    await useDebateStore.getState()._crossRespondLeased();
    expect(during).toEqual({ err: null, warn: [], gen: 'system', act: 'Moderator selection...' });
  });

  it('happy path: adds the statement, records the round milestones in order, saves and releases', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const st = useDebateStore.getState();
    const stmt = st.activeDebate!.transcript.find(e => e.type === 'statement' && e.speaker === 'accelerationist');
    expect(stmt).toMatchObject({ content: 'accelerationist response', addressing: 'all' });
    expect((stmt!.metadata as Record<string, unknown>).round).toBe(1);
    const ms = messages();
    const order = ['crossRespond entered', 'Moderator selected: accelerationist', 'Cross-respond turn complete, entering post-processing', 'Cross-respond round 1 end'];
    order.forEach(m => expect(ms).toContain(m));
    expect(order.map(m => ms.indexOf(m))).toEqual([...order.map(m => ms.indexOf(m))].sort((a, b) => a - b));
    expect(st.debateGenerating).toBeNull();
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(claimDebateDriver()).toBe(true);
  });

  it('records the moderator decision with its budget and health', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/^Moderator selected/)).toMatchObject({
      type: 'debate.moderate', component: 'moderator', level: 'info', debate_id: 'dbg-1',
      data: { responder: 'accelerationist', intervention_move: null, budget_remaining: 7, health_score: 0.8, health_trend: 0 },
    });
  });

  it('an intervention changes the record text and move, and validates the proposed move', async () => {
    const intervention = { move: 'PIN', family: 'elicitation', target_debater: 'safetyist' };
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist', { intervention }) as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/^Moderator intervention: PIN/)).toMatchObject({ data: { intervention_move: 'PIN' } });
    const call = vi.mocked(updateModeratorState).mock.calls[0];
    expect(call[1]).toEqual(intervention);
    expect(call[2]).toEqual({ proceed: true, validated_move: 'PIN', validated_family: 'elicitation', validated_target: 'safetyist' });
    expect(call[3]).toBe(1);
  });

  it('without an intervention the engine validation does not proceed and defaults the move to PIN on the responder', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const call = vi.mocked(updateModeratorState).mock.calls[0];
    expect(call[2]).toEqual({ proceed: false, validated_move: 'PIN', validated_family: 'elicitation', validated_target: 'accelerationist' });
  });

  it('a suggested move from the selection result is used when there is no intervention', async () => {
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist', { selectionResult: { suggested_move: 'CHALLENGE' } }) as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(vi.mocked(updateModeratorState).mock.calls[0][2]).toMatchObject({ proceed: false, validated_move: 'CHALLENGE' });
  });

  it('an engine validation from the moderator wins over the derived one', async () => {
    const engineValidation = { proceed: true, validated_move: 'X', validated_family: 'f', validated_target: 'skeptic' };
    vi.mocked(runModeratorSelection).mockResolvedValue(makeModResult('accelerationist', { engineValidation }) as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(vi.mocked(updateModeratorState).mock.calls[0][2]).toBe(engineValidation);
  });

  it('the turn retry input names the responder, the last two own non-opening turns and the last two debate turns', async () => {
    seed({
      transcript: [
        entry('o1', 'accelerationist', 'opening'), entry('o2', 'safetyist', 'opening'), entry('o3', 'skeptic', 'opening'),
        entry('a1', 'accelerationist', 'statement'), entry('s1', 'safetyist', 'statement'), entry('a2', 'accelerationist', 'statement'),
        entry('sys', 'system', 'system'), entry('u1', 'user', 'statement'), entry('a3', 'accelerationist', 'statement'),
      ],
    });
    await useDebateStore.getState()._crossRespondLeased();
    const input = vi.mocked(executeTurnWithRetry).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(input.speaker).toBe('accelerationist');
    expect(input.round).toBe(6);
    expect((input.priorTurns as Array<{ id: string }>).map(e => e.id)).toEqual(['a2', 'a3']);
    expect((input.recentTurns as Array<{ id: string }>).map(e => e.id)).toEqual(['a2', 'a3']);
    expect(input.pendingIntervention).toBeNull();
    expect('knownNodeIds' in input && 'policyIds' in input).toBe(true);
  });

  it('recent turns skip system and user entries but keep other speakers', async () => {
    seed({
      transcript: [
        entry('o1', 'accelerationist', 'opening'), entry('o2', 'safetyist', 'opening'), entry('o3', 'skeptic', 'opening'),
        entry('s1', 'safetyist', 'statement'), entry('k1', 'skeptic', 'statement'), entry('sys', 'system', 'system'), entry('u1', 'user', 'statement'),
      ],
    });
    await useDebateStore.getState()._crossRespondLeased();
    const input = vi.mocked(executeTurnWithRetry).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect((input.recentTurns as Array<{ id: string }>).map(e => e.id)).toEqual(['s1', 'k1']);
    expect((input.priorTurns as Array<{ id: string }>)).toEqual([]);
  });

  it('a turn aborted after the pipeline records it, releases the driver and adds no statement or end record', async () => {
    vi.mocked(executeTurnWithRetry).mockResolvedValue({ ...makeTurnResult('accelerationist'), aborted: true } as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/aborted post-turn/)).toMatchObject({ type: 'debate.lifecycle', level: 'info', debate_id: 'dbg-1', data: { round: 1, speaker: 'accelerationist' } });
    expect(useDebateStore.getState().activeDebate!.transcript.filter(e => e.type === 'statement')).toHaveLength(0);
    expect(messages().some(m => /turn complete|round 1 end/.test(m))).toBe(false);
    expect(claimDebateDriver()).toBe(true);
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('a cancellation error bails quietly: no error record, no failure entry, state cleared', async () => {
    vi.mocked(executeTurnWithRetry).mockRejectedValue(makeCancellationError());
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const st = useDebateStore.getState();
    expect(mockRecords.some(r => /pipeline catch/.test(r.message as string))).toBe(false);
    expect(st.debateGenerating).toBeNull();
    expect(st.debateActivity).toBeNull();
    expect(st.activeDebate!.transcript.some(e => e.type === 'system')).toBe(false);
    expect(messages().some(m => /turn complete|round 1 end/.test(m))).toBe(false);
    expect(claimDebateDriver()).toBe(true);
  });

  it('a pipeline error records a system.error, adds the failure entry and still finishes the round', async () => {
    vi.mocked(executeTurnWithRetry).mockRejectedValue(new Error('pipeline boom'));
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const err = mockRecords.find(r => r.type === 'system.error' && /pipeline catch/.test(r.message as string));
    expect(err).toMatchObject({ component: 'debate-store', level: 'error', debate_id: 'dbg-1', message: '_crossRespondLeased pipeline catch R1' });
    expect((err!.error as Record<string, unknown>).name).toBe('Error');
    expect(String((err!.error as Record<string, unknown>).message)).toContain('pipeline boom');
    expect(typeof (err!.error as Record<string, unknown>).stack).toBe('string');
    const st = useDebateStore.getState();
    expect(st.activeDebate!.transcript.some(e => e.type === 'system' && /failed to cross-respond/i.test(e.content))).toBe(true);
    expect(messages()).toContain('Cross-respond turn complete, entering post-processing');
    expect(messages()).toContain('Cross-respond round 1 end');
    expect(st.debateGenerating).toBeNull();
  });

  it('the turn-complete record carries the round, speaker and transcript length', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/entering post-processing/)).toMatchObject({
      type: 'debate.round', level: 'debug', debate_id: 'dbg-1',
      data: { round: 1, speaker: 'accelerationist', transcript_length: expect.any(Number) },
    });
    expect(recordWith(/round 1 end/)).toMatchObject({ type: 'debate.round', level: 'info', data: { round: 1 } });
  });

  it('a moderator that is cancelled ends the turn without the round milestones', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(makeCancellationError());
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(executeTurnWithRetry).not.toHaveBeenCalled();
    expect(messages().some(m => /turn complete|round 1 end/.test(m))).toBe(false);
    expect(claimDebateDriver()).toBe(true);
  });

  it('releases the driver exactly once on a finished round, an aborted turn, a cancelled turn and too few debaters', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(releaseCount).toBe(1);
    releaseCount = 0; mockRecords.length = 0;
    vi.mocked(executeTurnWithRetry).mockResolvedValue({ ...makeTurnResult('accelerationist'), aborted: true } as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(releaseCount).toBe(1);
    releaseCount = 0;
    vi.mocked(executeTurnWithRetry).mockRejectedValue(makeCancellationError());
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(releaseCount).toBe(1);
    releaseCount = 0;
    seed({ active_povers: ['accelerationist'] });
    await useDebateStore.getState()._crossRespondLeased();
    expect(releaseCount).toBe(1);
  });

  it('the round milestone, abort and exit records carry their type, component and level', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/entering post-processing/)).toMatchObject({ type: 'debate.round', component: 'debate-store', level: 'debug' });
    expect(recordWith(/round 1 end/)).toMatchObject({ type: 'debate.round', component: 'debate-store', level: 'info' });
    mockRecords.length = 0;
    vi.mocked(executeTurnWithRetry).mockResolvedValue({ ...makeTurnResult('accelerationist'), aborted: true } as never);
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/aborted post-turn/)).toMatchObject({ component: 'debate-store', message: 'crossRespond aborted post-turn — debate terminated during pipeline' });
    mockRecords.length = 0;
    seed({ active_povers: ['accelerationist'] });
    await useDebateStore.getState()._crossRespondLeased();
    expect(recordWith(/fewer than 2/)).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store' });
    mockRecords.length = 0;
    useDebateStore.setState({ activeDebate: null } as never);
    await useDebateStore.getState()._crossRespondLeased();
    expect(mockRecords[0]).toMatchObject({ component: 'debate-store' });
  });

  it('the moderator callbacks: progress sets the activity text (null when none) and isAborted follows the debate guard', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const cb = vi.mocked(runModeratorSelection).mock.calls[0][1] as unknown as { progress: (a: string, b: string, m?: string) => void; isAborted: () => boolean };
    cb.progress('p', 's', 'picking');
    expect(useDebateStore.getState().debateActivity).toBe('picking');
    cb.progress('p', 's');
    expect(useDebateStore.getState().debateActivity).toBeNull();
    expect(cb.isAborted()).toBe(false);
    useDebateStore.setState({ activeDebateId: 'someone-else' } as never);
    expect(cb.isAborted()).toBe(true);
  });

  it('the retry callbacks: isAborted follows the debate guard', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const cb = vi.mocked(executeTurnWithRetry).mock.calls[0][1] as unknown as { isAborted: () => boolean };
    expect(cb.isAborted()).toBe(false);
    useDebateStore.setState({ activeDebateId: 'someone-else' } as never);
    expect(cb.isAborted()).toBe(true);
  });

  it('the argument network passes through, or undefined when the session has none', async () => {
    const net = { nodes: [], edges: [] };
    seed({ argument_network: net });
    await useDebateStore.getState()._crossRespondLeased();
    expect((vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as { argumentNetwork?: unknown }).argumentNetwork).toBe(net);
    releaseDebateDriver();
    vi.mocked(runModeratorSelection).mockClear();
    seed({ argument_network: null });
    await useDebateStore.getState()._crossRespondLeased();
    expect((vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as { argumentNetwork?: unknown }).argumentNetwork).toBeUndefined();
  });

  it('the moderator total rounds are three times the phase total', async () => {
    seed();
    await useDebateStore.getState()._crossRespondLeased();
    const total = (vi.mocked(runModeratorSelection).mock.calls[0][0] as unknown as { totalRounds: number }).totalRounds;
    expect(total).toBe(TOTAL_ROUNDS);
  });
});
