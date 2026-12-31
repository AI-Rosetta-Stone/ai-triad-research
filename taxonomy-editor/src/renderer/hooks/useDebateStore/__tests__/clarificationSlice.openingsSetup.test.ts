// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of clarificationSlice's runOpeningStatements set-up before the slice is
// refactored: extractTopicScope (and buildTopicScopeFromJson) and the guards and prologue of _runOpeningStatementsLeased.
// Driven through the real store with the shared harness; the opening pipeline is the harness mock. Harness FIRST.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { setTopicScope } from '@lib/debate/prompts';
import { runOpeningPipelineWithRepair, assembleOpeningPipelineResult } from '@lib/debate/turnPipeline';
import { POVER_INFO } from '../../../types/debate';
import * as guards from '../shared/guards';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
// The record only, with a made-up model name; the draft model rule is draftModelGuard's test (t/3868).
vi.mock('../../../components/debate/draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }), setGlobalRecorder: vi.fn() }));

const s = () => useDebateStore.getState();
const rec = (msg: string) => records.find(r => r.message === msg);
const LONG = 'This is a sufficiently long opening statement that clears the 50-character minimum guard.';

function setActive(o: Record<string, unknown> = {}) {
  const session = makeSession({ active_povers: ['skeptic'], phase: 'opening', ...o });
  useDebateStore.setState({ activeDebate: session as never, activeDebateId: session.id, initialCrossRespondRounds: 0 });
}
function arrange(scopeReply?: string | Error) {
  mockApi.generateText.mockImplementation(async (prompt: string) => {
    if (prompt === 'mock-scope-prompt') {
      if (scopeReply instanceof Error) throw scopeReply;
      return { text: scopeReply ?? '{}' };
    }
    return { text: '{}' };
  });
  vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue({ stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {} } as never);
  vi.mocked(assembleOpeningPipelineResult).mockReturnValue({ statement: LONG, taxonomyRefs: [], meta: { policy_refs: [] } } as never);
}
const scopeCalls = () => mockApi.generateText.mock.calls.filter(c => c[0] === 'mock-scope-prompt');

beforeEach(() => { records.length = 0; });

describe('runOpeningStatements: topic scope extraction (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('a debate that already has a scope reuses it, asks the AI nothing about scope and does not save for it', async () => {
    arrange();
    const scope = { core_proposition: 'kept', relevant_disciplines: [] } as never;
    setActive({ topic: { original: 'AI governance', refined: null, final: 'AI governance', scope } });
    await s().runOpeningStatements();
    expect(scopeCalls()).toHaveLength(0);
    expect(vi.mocked(setTopicScope)).toHaveBeenCalledWith(scope);
    expect(rec('Topic scope extracted (inferred)')).toBeUndefined();
  });

  it('a debate without a scope asks for one, shows the activity while it waits, and stores the scope on the debate', async () => {
    arrange(JSON.stringify({
      core_proposition: 'Core', relevant_disciplines: ['econ', 7], on_scope_evidence: ['e'], key_tensions: ['t'], off_scope_topics: ['o1', 'o2'],
      drift_signatures: ['d'], example_ceiling: 'ceil', risk_level: 'high', domain: 'dom', product_type: 'pt', time_horizon: 'th',
      excluded_scenarios: ['x'], explicit_qualifiers: ['q'], constraint_confidence: 'explicit',
    }));
    let activityDuring: unknown;
    const base = mockApi.generateText.getMockImplementation()!;
    mockApi.generateText.mockImplementation(async (p: string, ...rest: unknown[]) => { if (p === 'mock-scope-prompt') activityDuring = s().debateActivity; return (base as (...a: unknown[]) => Promise<unknown>)(p, ...rest); });
    setActive();
    await s().runOpeningStatements();
    expect(activityDuring).toBe('Extracting topic scope...');
    expect(s().debateActivity).toBeNull();
    expect(scopeCalls()).toHaveLength(1);
    const scope = s().activeDebate!.topic.scope!;
    expect(scope).toEqual({
      core_proposition: 'Core', relevant_disciplines: ['econ'], on_scope_evidence: ['e'], key_tensions: ['t'], off_scope_topics: ['o1', 'o2'],
      drift_signatures: ['d'], example_ceiling: 'ceil', risk_level: 'high', domain: 'dom', product_type: 'pt', time_horizon: 'th',
      excluded_scenarios: ['x'], explicit_qualifiers: ['q'], constraint_confidence: 'explicit',
    });
    expect(vi.mocked(setTopicScope)).toHaveBeenCalledWith(scope);
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(rec('Topic scope extracted (explicit)')).toMatchObject({ type: 'topic_scope_extracted', debate_id: 'session-1', component: 'debate-store', level: 'info', data: { core_proposition: 'Core', risk_level: 'high', off_scope_count: 2 } });
  });

  it('keeps a draft debate\'s proposition out of the record (t/3809)', async () => {
    arrange(JSON.stringify({ core_proposition: 'My unpublished claim' }));
    setActive({ use: 'test_draft' });
    await s().runOpeningStatements();
    expect(s().activeDebate!.topic.scope!.core_proposition).toBe('My unpublished claim');
    expect(rec('Topic scope extracted (inferred)')!.data.core_proposition).toBe('Test my draft');
  });

  it('missing or mistyped fields get their defaults and any other confidence is inferred', async () => {
    arrange(JSON.stringify({ core_proposition: 5, relevant_disciplines: 'no', risk_level: 'bogus', domain: 3, product_type: 4, time_horizon: 5, example_ceiling: 6, constraint_confidence: 'maybe' }));
    setActive();
    await s().runOpeningStatements();
    expect(s().activeDebate!.topic.scope).toEqual({
      core_proposition: 'AI governance', relevant_disciplines: [], on_scope_evidence: [], key_tensions: [], off_scope_topics: [], drift_signatures: [],
      example_ceiling: '', risk_level: 'unspecified', domain: '', product_type: null, time_horizon: null, excluded_scenarios: [], explicit_qualifiers: [],
      constraint_confidence: 'inferred',
    });
    expect(rec('Topic scope extracted (inferred)')).toBeTruthy();
  });

  it.each(['low', 'medium', 'high', 'catastrophic', 'unspecified'])('risk level %s is kept', async (level) => {
    arrange(JSON.stringify({ risk_level: level }));
    setActive();
    await s().runOpeningStatements();
    expect(s().activeDebate!.topic.scope!.risk_level).toBe(level);
  });

  it('a reply that is not an object leaves the debate without a scope, records nothing and clears the activity', async () => {
    arrange('not json at all');
    setActive();
    await s().runOpeningStatements();
    expect(s().activeDebate!.topic.scope).toBeUndefined();
    expect(records.filter(r => r.type === 'topic_scope_extracted')).toEqual([]);
    expect(s().debateActivity).toBeNull();
    expect(vi.mocked(setTopicScope)).not.toHaveBeenCalled();
  });

  it('a failed extraction is a warning, clears the activity and the openings still run', async () => {
    arrange(new TypeError('scope down'));
    setActive();
    await s().runOpeningStatements();
    expect(rec('Topic scope extraction failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: scope down' } });
    expect(s().debateActivity).toBeNull();
    expect(vi.mocked(runOpeningPipelineWithRepair)).toHaveBeenCalled();
  });
});

describe('runOpeningStatements: guards and prologue (t/1035)', () => {
  it('without an active debate it records the warning with the caller and does nothing', async () => {
    arrange();
    await s().runOpeningStatements('menu');
    expect(rec('runOpeningStatements called with no activeDebate')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', data: { caller: 'menu' } });
    await s().runOpeningStatements();
    expect(records.filter(r => r.message === 'runOpeningStatements called with no activeDebate').at(-1)!.data).toEqual({ caller: 'unspecified' });
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('while generation is already running it records the skip and generates nothing', async () => {
    arrange();
    setActive();
    useDebateStore.setState({ debateGenerating: 'skeptic' as never });
    await s().runOpeningStatements();
    expect(rec('runOpeningStatements skipped — already generating')).toMatchObject({ type: 'debate.lifecycle', level: 'warn', debate_id: 'session-1' });
    expect(vi.mocked(runOpeningPipelineWithRepair)).not.toHaveBeenCalled();
    expect(s().debateGenerating).toBe('skeptic');
  });

  it('a normal run clears an earlier error and warnings, delivers the opening and leaves nothing generating', async () => {
    arrange();
    setActive();
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never });
    await s().runOpeningStatements();
    expect(s().debateError).toBeNull();
    expect(s().debateWarnings).not.toContain('w');
    expect(s().debateGenerating).toBeNull();
    expect(s().activeDebate!.transcript.some(e => e.type === 'opening' && e.speaker === 'skeptic' && e.content === LONG)).toBe(true);
  });

  it('a speaker that already has a delivered opening is not asked again', async () => {
    arrange();
    setActive({ transcript: [{ id: 'o1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: LONG, taxonomy_refs: [] }] });
    await s().runOpeningStatements();
    expect(vi.mocked(runOpeningPipelineWithRepair)).not.toHaveBeenCalled();
  });

  it('openings follow the saved opening order when no order is set in the store, and the active povers only', async () => {
    arrange();
    const calls: string[] = [];
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (input: { pov: string }) => { calls.push(input.pov); return { stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {} } as never; });
    setActive({ active_povers: ['accelerationist', 'safetyist', 'skeptic'], opening_order: ['skeptic', 'accelerationist'] });
    useDebateStore.setState({ openingOrder: [] });
    await s().runOpeningStatements();
    expect(calls).toEqual(['skeptic', 'accelerationist']);
  });

  it('the store opening order wins over the debate order', async () => {
    arrange();
    const calls: string[] = [];
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (input: { pov: string }) => { calls.push(input.pov); return { stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {} } as never; });
    setActive({ active_povers: ['accelerationist', 'safetyist', 'skeptic'], opening_order: ['skeptic', 'accelerationist'] });
    useDebateStore.setState({ openingOrder: ['safetyist', 'skeptic'] as never });
    await s().runOpeningStatements();
    expect(calls).toEqual(['safetyist', 'skeptic']);
  });

  it('with no order anywhere the openings run in the default camp order', async () => {
    arrange();
    const calls: string[] = [];
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (input: { pov: string }) => { calls.push(input.pov); return { stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {} } as never; });
    setActive({ active_povers: ['skeptic', 'accelerationist'] });
    useDebateStore.setState({ openingOrder: [] });
    await s().runOpeningStatements();
    expect(calls).toEqual(['accelerationist', 'skeptic']);
  });
});

describe('runOpeningStatements: finalization and hand-offs (t/1035)', () => {
  const pipelineInputs: Array<Record<string, any>> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const capture = () => vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (input: Record<string, any>) => { pipelineInputs.push(input); return { stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {} } as never; }); // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeEach(() => { pipelineInputs.length = 0; });

  it('after the openings it moves to the debate phase and adds the floor-is-open entry', async () => {
    arrange();
    setActive();
    await s().runOpeningStatements();
    const t = s().activeDebate!.transcript;
    expect(s().activeDebate!.phase).toBe('debate');
    expect(t.find(e => e.content === 'Opening statements complete. The floor is open.')).toMatchObject({ type: 'system', speaker: 'system', content: 'Opening statements complete. The floor is open.', taxonomy_refs: [] });
    expect(rec('runOpeningStatements partial failure')).toBeUndefined();
  });

  it('a debate where the user is a participant keeps the phase and adds no floor-is-open entry', async () => {
    arrange();
    setActive({ user_is_pover: true });
    await s().runOpeningStatements();
    expect(s().activeDebate!.phase).toBe('opening');
    expect(s().activeDebate!.transcript.some(e => e.content === 'Opening statements complete. The floor is open.')).toBe(false);
  });

  it('a daily-limit pause skips the finalization entirely', async () => {
    arrange();
    setActive();
    useDebateStore.setState({ dailyLimitPaused: true });
    await s().runOpeningStatements();
    expect(s().activeDebate!.phase).toBe('opening');
    expect(s().activeDebate!.transcript.some(e => e.content === 'Opening statements complete. The floor is open.')).toBe(false);
    expect(s().debateGenerating).toBeNull();
  });

  it('a speaker who comes after one with a delivered opening is told who spoke before', async () => {
    arrange();
    capture();
    setActive({
      active_povers: ['accelerationist', 'skeptic'],
      transcript: [{ id: 'o1', timestamp: 't', type: 'opening', speaker: 'accelerationist', content: LONG, taxonomy_refs: [] }],
    });
    useDebateStore.setState({ openingOrder: ['accelerationist', 'skeptic'] as never });
    await s().runOpeningStatements();
    expect(pipelineInputs).toHaveLength(1);
    expect(pipelineInputs[0].pov).toBe('skeptic');
    expect(pipelineInputs[0].isFirst).toBe(false);
    expect(pipelineInputs[0].priorSpeakerLabels).toHaveLength(1);
    expect(pipelineInputs[0].priorStatements).toContain(LONG);
  });

  it('the first speaker is marked first and has no prior speakers', async () => {
    arrange();
    capture();
    setActive();
    await s().runOpeningStatements();
    expect(pipelineInputs[0].isFirst).toBe(true);
    expect(pipelineInputs[0].priorSpeakerLabels).toBeUndefined();
  });

  it('a run superseded during narrative voicing stops before any opening and records why', async () => {
    arrange();
    mockApi.generateText.mockImplementation(async (prompt: string) => {
      if (prompt === 'mock-narrative-voicing-prompt') useDebateStore.setState({ activeDebateId: 'someone-else' });
      return { text: '{}' };
    });
    setActive({ narrative_voicing_enabled: true });
    await s().runOpeningStatements();
    expect(rec('runOpeningStatements aborted after narrative voicing')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: 'session-1' });
    expect(pipelineInputs).toHaveLength(0);
  });

  it('with no narrative voicing the voicing prompt is never sent', async () => {
    arrange();
    setActive();
    await s().runOpeningStatements();
    expect(mockApi.generateText.mock.calls.some(c => c[0] === 'mock-narrative-voicing-prompt')).toBe(false);
  });

  it('each prior speaker is introduced with their own label and their own statement', async () => {
    arrange();
    capture();
    const A = 'Accelerationist opening statement that is long enough to count as delivered here.';
    const S = 'Safetyist opening statement that is long enough to count as delivered here too.';
    setActive({
      active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [
        { id: 'o1', timestamp: 't', type: 'opening', speaker: 'accelerationist', content: A, taxonomy_refs: [] },
        { id: 'o2', timestamp: 't', type: 'opening', speaker: 'safetyist', content: S, taxonomy_refs: [] },
      ],
    });
    useDebateStore.setState({ openingOrder: ['accelerationist', 'safetyist', 'skeptic'] as never });
    await s().runOpeningStatements();
    expect(pipelineInputs).toHaveLength(1);
    expect(pipelineInputs[0].priorSpeakerLabels).toEqual([POVER_INFO.accelerationist.label, POVER_INFO.safetyist.label]);
    expect(pipelineInputs[0].priorStatements).toContain(`${POVER_INFO.accelerationist.label}:
${A}`);
    expect(pipelineInputs[0].priorStatements).toContain(`${POVER_INFO.safetyist.label}:
${S}`);
  });

  it('a run starts a fresh abort controller', async () => {
    arrange();
    setActive();
    guards.cancelAndResetAbort();
    const before = guards._abortController;
    await s().runOpeningStatements();
    expect(guards._abortController).not.toBeNull();
    expect(guards._abortController).not.toBe(before);
  });

  it('called directly with no active debate or while generating, it records and returns', async () => {
    arrange();
    const lease = {} as never;
    await s()._runOpeningStatementsLeased(lease);
    expect(rec('runOpeningStatements called with no activeDebate')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn' });
    expect(rec('runOpeningStatements called with no activeDebate')!.data).toBeUndefined();
    setActive();
    useDebateStore.setState({ debateGenerating: 'skeptic' as never });
    await s()._runOpeningStatementsLeased(lease);
    expect(rec('runOpeningStatements skipped — already generating')).toMatchObject({ component: 'debate-store', level: 'warn' });
  });
});
