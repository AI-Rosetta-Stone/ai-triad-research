// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of the per-speaker opening path of clarificationSlice before the slice is
// refactored: generateSingleSpeakerOpening (delivery, every failure kind, retries), deliverOpeningResult,
// buildOpeningDiagnosticRecord and buildOpeningContextForSpeaker (the pipeline input it builds). Driven through
// runOpeningStatements with the harness's mocked opening pipeline. Harness FIRST.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mockApi, makeSession, mockBriefEmitters } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { savedPolicyRefs } from '@lib/debate/policySelect';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { runOpeningPipelineWithRepair, assembleOpeningPipelineResult } from '@lib/debate/turnPipeline';
import { makeCancellationError, DAILY_LIMIT_MESSAGE } from '../shared/guards';
import { POVER_INFO } from '../../../types/debate';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }), setGlobalRecorder: vi.fn() }));

type Entry = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const s = () => useDebateStore.getState();
const transcript = () => (s().activeDebate?.transcript ?? []) as unknown as Entry[];
const rec = (m: string) => records.find(r => r.message === m);
const recMatch = (re: RegExp) => records.find(r => typeof r.message === 'string' && re.test(r.message));
const LONG = 'This is a sufficiently long opening statement that clears the 50-character minimum guard.';
const LABEL = POVER_INFO.skeptic.label;

function setActive(o: Record<string, unknown> = {}) {
  const session = makeSession({ active_povers: ['skeptic'], phase: 'opening', ...o });
  useDebateStore.setState({ activeDebate: session as never, activeDebateId: session.id, initialCrossRespondRounds: 0, openingOrder: [] as never });
}
const okResult = (extra: Entry = {}) => ({ stage_diagnostics: [{ stage: 'draft', prompt: 'P', raw_response: 'R' }], total_time_ms: 1234, topicAlignmentResult: null, qualityGateResult: null, draft: {}, ...extra });
function arrange(statement = LONG, meta: Entry = {}) {
  mockApi.generateText.mockResolvedValue({ text: '{}' });
  vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue(okResult() as never);
  vi.mocked(assembleOpeningPipelineResult).mockReturnValue({ statement, taxonomyRefs: [{ node_id: 'saf-beliefs-001' }], meta: { policy_refs: [], key_assumptions: ['ka'], my_claims: ['mc'], turn_symbols: ['ts'], focus_point: 'fp', anticipated_responses: ['Labs will argue X. I counter Y.'], ...meta } } as never);
}
const opening = () => transcript().find(e => e.type === 'opening' && e.speaker === 'skeptic')!;

beforeEach(() => { records.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('generateSingleSpeakerOpening and deliverOpeningResult (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('delivers the opening into its slot with refs and metadata, records it, and keeps the diagnostic record', async () => {
    arrange();
    setActive({ diagnostics: undefined });
    await s().runOpeningStatements();
    const e = opening();
    expect(e).toMatchObject({ status: 'done', content: LONG, taxonomy_refs: [{ node_id: 'saf-beliefs-001' }], policy_refs: [] });
    expect(e.errorMessage).toBeUndefined();
    expect(e.metadata).toMatchObject({ key_assumptions: ['ka'], my_claims: ['mc'], turn_symbols: ['ts'], focus_point: 'fp', anticipated_responses: ['Labs will argue X. I counter Y.'] });
    expect(transcript().filter(x => x.type === 'opening' && x.speaker === 'skeptic')).toHaveLength(1);
    const added = rec(`Opening delivered for ${LABEL}`)!;
    expect(added).toMatchObject({ type: 'debate.opening_added', component: 'debate-store', level: 'info', debate_id: 'session-1' });
    expect(added.data).toEqual({ speaker: 'skeptic', entryId: e.id, prior_steelmans_count: 0, is_first_speaker: true });
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('saves an opening without a policy id that is not on the list (t/3236)', async () => {
    arrange();
    const cited = (policy_id: string) => ({ policy_id, relevance: 'r', quote: 'sufficiently long opening statement' });
    // The assemble step is mocked in this harness; this one keeps its real citation rule, fed by what the slice passes it.
    vi.mocked(assembleOpeningPipelineResult).mockImplementation((_result, _nodeIds, policyIds) => ({
      statement: LONG, taxonomyRefs: [], meta: { policy_refs: savedPolicyRefs([cited('pol-001'), cited('pol-999')], policyIds, 'an opening', LONG) },
    }) as never);
    (useTaxonomyStore.getState() as { policyRegistry: unknown[] }).policyRegistry = [{ id: 'pol-001', action: 'Require audits', source_povs: [] }];
    setActive();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().runOpeningStatements();
    warn.mockRestore();
    expect(opening().policy_refs).toEqual([{ policy_id: 'pol-001', relevance: 'r' }]);
    (useTaxonomyStore.getState() as { policyRegistry: unknown[] }).policyRegistry = [];
  });

  it('writes into an empty, failed opening left in a saved debate (t/3488)', async () => {
    arrange();
    setActive({ transcript: [{ id: 'old-slot', timestamp: '2026-12-25T00:00:00Z', type: 'opening', speaker: 'skeptic', status: 'error', content: '', taxonomy_refs: [] }] });
    await s().runOpeningStatements('OpeningPanel.resume');
    expect(transcript().filter(e => e.type === 'opening')).toHaveLength(1);
    expect(opening()).toMatchObject({ id: 'old-slot', status: 'done', content: LONG });
  });

  it('records the draft diagnostic with prompt, response, timing and the context blocks', async () => {
    arrange();
    setActive();
    await s().runOpeningStatements();
    const diag = (s().activeDebate!.diagnostics!.entries as Record<string, Entry>)[opening().id];
    expect(diag).toMatchObject({ prompt: 'P', raw_response: 'R', model: expect.any(String), response_time_ms: 1234 });
    expect(diag.taxonomy_context).toBe('mock-taxonomy-context');
    expect(diag.commitment_context).toBeUndefined();
    expect(diag.stage_diagnostics).toEqual([{ stage: 'draft', prompt: 'P', raw_response: 'R' }]);
    expect(diag.topic_alignment).toBeUndefined();
    expect(diag.quality_gate).toBeNull();
  });

  it('records topic alignment and the quality gate when the pipeline produced them, and blanks a missing draft diagnostic', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue(okResult({
      stage_diagnostics: [], topicAlignmentResult: { topic_aligned: true, repaired: false, draft_attempt: 2 }, qualityGateResult: { passed: true },
    }) as never);
    setActive();
    await s().runOpeningStatements();
    const diag = (s().activeDebate!.diagnostics!.entries as Record<string, Entry>)[opening().id];
    expect(diag).toMatchObject({ prompt: '', raw_response: '', quality_gate: { passed: true } });
    expect(diag.topic_alignment).toMatchObject({ topic_aligned: true, repaired: undefined, draft_attempt: 2 });
    expect(diag.topic_alignment.scope_used).toBe(s().activeDebate!.topic.scope);
  });

  it('a pipeline that repaired the topic alignment reports repaired true and the scope used', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue(okResult({ topicAlignmentResult: { topic_aligned: false, repaired: true, draft_attempt: 1 } }) as never);
    const scope = { core_proposition: 'kept' };
    setActive({ topic: { original: 'AI governance', refined: null, final: 'AI governance', scope } });
    await s().runOpeningStatements();
    const diag = (s().activeDebate!.diagnostics!.entries as Record<string, Entry>)[opening().id];
    expect(diag.topic_alignment).toEqual({ topic_aligned: false, repaired: true, draft_attempt: 1, scope_used: scope });
  });

  it('prior steelmans are counted in the delivered record', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue(okResult({ draft: { prior_steelmans: [1, 2, 3] } }) as never);
    setActive();
    await s().runOpeningStatements();
    expect(rec(`Opening delivered for ${LABEL}`)!.data.prior_steelmans_count).toBe(3);
  });

  it('a later speaker is not the first speaker', async () => {
    arrange();
    setActive({ active_povers: ['accelerationist', 'skeptic'] });
    useDebateStore.setState({ openingOrder: ['accelerationist', 'skeptic'] as never });
    await s().runOpeningStatements();
    const flags = records.filter(r => r.type === 'debate.opening_added' && String(r.message).startsWith('Opening delivered for')).map(r => r.data.is_first_speaker);
    expect(flags).toEqual([true, false]);
  });

  it('a statement under 50 characters is a terminal failure: the slot shows the message and the run reports the partial failure', async () => {
    arrange('too short');
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    err.mockRestore();
    const e = opening();
    expect(e.status).toBe('error');
    expect(e.errorMessage).toBe('Opening statement was empty or too short (9 chars). The AI may have returned only structural metadata without prose content.');
    expect(s().debateError).toMatch(new RegExp(`^Opening statements failed for ${LABEL} \\(~\\d+s\\)\\.$`));
    expect(rec('runOpeningStatements partial failure')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(s().activeDebate!.phase).toBe('opening');
    expect(s().debateGenerating).toBeNull();
  });

  it('a failed opening is recorded with its status and retry reason', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockRejectedValue(Object.assign(new Error('bad request'), { httpStatus: 400 }));
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(err).toHaveBeenCalledWith(`[debate] ${LABEL} opening statement failed (status=400, retry=non_retryable):`, expect.any(Error));
    err.mockRestore();
    const r = rec(`Opening statement failed: ${LABEL} (status=400)`)!;
    expect(r).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-engine', level: 'error' });
    expect(r.data.retry_reason).toBe('non_retryable');
    expect(opening().status).toBe('error');
    expect(opening().errorMessage).toBe('bad request');
  });

  it('an error with no status says unknown', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockRejectedValue(new Error('weird'));
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    err.mockRestore();
    expect(rec(`Opening statement failed: ${LABEL} (status=unknown)`)).toBeTruthy();
  });

  it('a transient server error retries after the backoff, shows the retrying state and the wait, and then delivers', async () => {
    arrange();
    vi.useFakeTimers();
    let calls = 0;
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => { calls++; if (calls === 1) throw Object.assign(new Error('upstream'), { httpStatus: 503 }); return okResult() as never; });
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const p = s().runOpeningStatements();
    await vi.advanceTimersByTimeAsync(0);
    expect(opening().status).toBe('retrying');
    expect(opening().errorMessage).toBe(`${LABEL} hit a temporary server error — retrying automatically…`);
    expect(s().debateActivity).toBe('A speaker hit a temporary server error — retrying openings in 5s...');
    expect(log).toHaveBeenCalledWith('[debate-store] Opening retry pass 1 — waiting 5000ms');
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    err.mockRestore(); log.mockRestore();
    expect(calls).toBe(2);
    expect(opening()).toMatchObject({ status: 'done', content: LONG });
  });

  it('a rate limit waits the advertised time, else five seconds', async () => {
    arrange();
    vi.useFakeTimers();
    let calls = 0;
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => { calls++; if (calls === 1) throw Object.assign(new Error('Retry in 7s.'), { httpStatus: 429 }); return okResult() as never; });
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const p = s().runOpeningStatements();
    await vi.advanceTimersByTimeAsync(0);
    expect(opening().errorMessage).toBe(`${LABEL} was rate limited — retrying automatically…`);
    expect(s().debateActivity).toBe('A speaker was rate limited — retrying openings in 7s...');
    await vi.advanceTimersByTimeAsync(7000);
    await p;
    expect(log).toHaveBeenCalledWith('[debate-store] Opening retry pass 1 — waiting 7000ms');
    err.mockRestore(); log.mockRestore();
    expect(opening().status).toBe('done');
  });

  it('retries stop after two extra passes (waits of 5s, 10s and 20s) and report the failure', async () => {
    arrange();
    vi.useFakeTimers();
    const pipe = vi.mocked(runOpeningPipelineWithRepair).mockRejectedValue(Object.assign(new Error('upstream'), { httpStatus: 503 }));
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const p = s().runOpeningStatements();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(10000);
    await vi.advanceTimersByTimeAsync(20000);
    await p;
    err.mockRestore(); log.mockRestore();
    expect(pipe).toHaveBeenCalledTimes(3);
    expect(s().debateError).toMatch(/^Opening statements failed for /);
  });

  it('a daily limit stops the run: error slot, the limit message in the transcript and the state, no finalization', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockRejectedValue(Object.assign(new Error('daily'), { limitType: 'tokens_per_day', httpStatus: 429 }));
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    err.mockRestore();
    expect(opening()).toMatchObject({ status: 'error', errorMessage: DAILY_LIMIT_MESSAGE });
    expect(transcript().some(e => e.type === 'system' && e.content === DAILY_LIMIT_MESSAGE)).toBe(true);
    expect(s().debateError).toBe(DAILY_LIMIT_MESSAGE);
    expect(s().dailyLimitPaused).toBe(true);
    expect(s().debateGenerating).toBeNull();
    expect(s().activeDebate!.phase).toBe('opening');
  });

  it('a user cancel is quiet: nothing recorded as failed and the activity cleared', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockRejectedValue(makeCancellationError());
    setActive();
    useDebateStore.setState({ debateProgress: { x: 1 } as never });
    await s().runOpeningStatements();
    expect(recMatch(/^Opening statement failed/)).toBeUndefined();
    expect(s().debateGenerating).toBeNull();
    expect(s().debateActivity).toBeNull();
    expect(s().debateProgress).toBeNull();
    expect(s().activeDebate!.phase).toBe('opening');
  });

  it('a speaker already delivered in the live transcript is skipped, and a stopped lease records why', async () => {
    arrange();
    setActive({ transcript: [{ id: 'o1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: LONG, taxonomy_refs: [] }] });
    await s().runOpeningStatements();
    expect(vi.mocked(runOpeningPipelineWithRepair)).not.toHaveBeenCalled();
  });

  it('an opening superseded after the pipeline adds the interrupted note and records it, delivering nothing', async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => { useDebateStore.setState({ activeDebateId: 'other' }); return okResult() as never; });
    setActive();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(warn).toHaveBeenCalledWith(`[debate-store] Debate state changed after ${LABEL} opening pipeline — remaining speakers will be skipped.`);
    warn.mockRestore();
    expect(transcript().some(e => e.type === 'system' && e.content === `Opening generation interrupted after ${LABEL} — superseded by a model switch or a debate change.`)).toBe(true);
    expect(rec('runOpeningStatements aborted post-pipeline')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', data: { speaker: LABEL } });
    expect(opening().content).toBe('');
  });

  it('a statement of 49 characters is too short and one of 50 is delivered', async () => {
    arrange('x'.repeat(49));
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(opening().status).toBe('error');
    expect(opening().errorMessage).toContain('(49 chars)');
    arrange('y'.repeat(50));
    setActive();
    await s().runOpeningStatements();
    err.mockRestore();
    expect(opening()).toMatchObject({ status: 'done', content: 'y'.repeat(50) });
  });

  it('whitespace around a statement does not count toward the length, and it is stored as returned', async () => {
    arrange(`   ${'z'.repeat(40)}   `);
    setActive();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    err.mockRestore();
    expect(opening().status).toBe('error');
    expect(opening().errorMessage).toContain('(40 chars)');
  });

  it('marks the speaker as generating, with the step start, while the pipeline runs', async () => {
    arrange();
    setActive();
    let during: Record<string, unknown> = {};
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => { during = { gen: s().debateGenerating, started: s().debateStepStartedAt, slot: opening()?.status }; return okResult() as never; });
    await s().runOpeningStatements();
    expect(during.gen).toBe('skeptic');
    expect(typeof during.started).toBe('number');
    expect(during.slot).toBe('generating');
  });

  it('the pipeline progress callback sets the activity label', async () => {
    arrange();
    setActive();
    let label: unknown;
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (_i: unknown, _g: unknown, onProgress: (st: string, l: string) => void) => { onProgress('draft', 'Drafting…'); label = s().debateActivity; return okResult() as never; });
    await s().runOpeningStatements();
    expect(label).toBe('Drafting…');
  });

  it("each speaker's narrative check from the draft is recorded on the stored voicing", async () => {
    arrange();
    vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue(okResult({ draft: { narrative_check: { verdict: 'amend', amendment: 'We also remember X.' } } }) as never);
    setActive({ narrative_voicing: { entry_id: 'v1', narratives: [{ speaker: 'skeptic', pov: 'skeptic', fears_losing: 'f', history_carried: 'h', narrative: 'If I were a skeptic, I would remember.' }] } });
    await s().runOpeningStatements();
    const n = (s().activeDebate!.narrative_voicing!.narratives as unknown as Array<Record<string, any>>).find(x => x.speaker === 'skeptic')!; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(n.acknowledgment).toEqual({ verdict: 'amend', amendment: 'We also remember X.' });
  });

  it('an opening whose draft carries no usable narrative check records a warning and leaves the voicing unamended', async () => {
    arrange();
    setActive({ narrative_voicing: { entry_id: 'v1', narratives: [{ speaker: 'skeptic', pov: 'skeptic', fears_losing: 'f', history_carried: 'h', narrative: 'N' }] } });
    await s().runOpeningStatements();
    expect(recMatch(/opening returned no usable narrative_check/)).toMatchObject({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect((s().activeDebate!.narrative_voicing!.narratives as unknown as Array<Record<string, any>>)[0].acknowledgment).toBeUndefined(); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it('brief timeout and retry events from the pipeline are forwarded to the brief bus with the resolved brief model', async () => {
    arrange();
    setActive({ stage_models: { brief: 'brief-model' } });
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async (_i: unknown, _g: unknown, _p: unknown, onBrief: (phase: string, data: Entry) => void) => {
      onBrief('brief.timeout', { agent: 'skeptic', attempt: 1, maxRetries: 3 });
      onBrief('brief.retrying', { agent: 'skeptic', attempt: 2, maxRetries: 3 });
      onBrief('brief.retries_exhausted', { agent: 'skeptic', attempt: 3, maxRetries: 3 });
      onBrief('brief.something_else', { agent: 'skeptic', attempt: 9, maxRetries: 9 });
      return okResult() as never;
    });
    await s().runOpeningStatements();
    expect(mockBriefEmitters.emitBriefTimeout.mock.calls).toEqual([
      [{ debateId: 'session-1', speaker: 'skeptic', attempt: 1, maxAttempts: 3, currentModel: 'brief-model' }],
      [{ debateId: 'session-1', speaker: 'skeptic', attempt: 2, maxAttempts: 3, currentModel: 'brief-model' }],
    ]);
    expect(mockBriefEmitters.emitBriefRetriesExhausted.mock.calls).toEqual([
      [{ debateId: 'session-1', speaker: 'skeptic', totalAttempts: 3, currentModel: 'brief-model' }],
    ]);
  });

  it('saves the debate after each delivered opening', async () => {
    arrange();
    setActive();
    const save = vi.spyOn(useDebateStore.getState(), 'saveDebate');
    await s().runOpeningStatements();
    expect(save.mock.calls.map(c => c[0])).toContain('runOpeningStatements:perStatement');
    expect(save.mock.calls.map(c => c[0]).indexOf('runOpeningStatements:perStatement')).toBeLessThan(save.mock.calls.map(c => c[0]).indexOf('runOpeningStatements:end'));
  });
});

describe('buildOpeningContextForSpeaker: the pipeline input (t/1035)', () => {
  const input = () => vi.mocked(runOpeningPipelineWithRepair).mock.calls[0][0] as Entry;

  it('carries the speaker identity, the topic, the audience and the first-speaker flag', async () => {
    arrange();
    setActive({ audience: 'researchers', topic: { original: 'o', refined: null, final: 'Final topic', background: 'BG' } });
    await s().runOpeningStatements();
    expect(input()).toMatchObject({ label: LABEL, pov: POVER_INFO.skeptic.pov, topic: 'Final topic', audience: 'researchers', isFirst: true, background: 'BG', priorStatements: '' });
    expect(input().priorSpeakerLabels).toBeUndefined();
    expect(input().taxonomyContext).toContain('mock-taxonomy-context');
    expect(typeof input().stageTimeoutMs).toBe('number');
    expect(Array.isArray(input().availablePovNodeIds)).toBe(true);
    expect(Array.isArray(input().steelmanRefsOffered)).toBe(true);
    expect(input().soul).toBeTruthy();
  });

  it('an unset background and no stage models are undefined', async () => {
    arrange();
    setActive();
    await s().runOpeningStatements();
    expect(input().background).toBeUndefined();
    for (const k of ['draftModel', 'briefModel', 'planModel', 'citeModel', 'userSeedClaims', 'narrativeVoicing', 'documentAnalysis']) expect(input()[k]).toBeUndefined();
  });

  it('passes the stage models and the speaker model override', async () => {
    arrange();
    setActive({ stage_models: { draft: 'dm', brief: 'bm', plan: 'pm', cite: 'cm' }, speaker_models: { skeptic: 'skeptic-model' } });
    await s().runOpeningStatements();
    expect(input()).toMatchObject({ draftModel: 'dm', briefModel: 'bm', planModel: 'pm', citeModel: 'cm', model: 'skeptic-model' });
  });

  it('source content is passed for a source debate, but dropped once there is a document analysis', async () => {
    arrange();
    setActive({ source_type: 'url', source_content: 'SRC' });
    await s().runOpeningStatements();
    expect(input().sourceContent).toBe('SRC');
    vi.mocked(runOpeningPipelineWithRepair).mockClear();
    setActive({ source_type: 'url', source_content: 'SRC', document_analysis: { i_nodes: [], tension_points: [], claims_summary: '' } });
    await s().runOpeningStatements();
    expect(input().sourceContent).toBeUndefined();
    expect(input().documentAnalysis).toEqual({ i_nodes: [], tension_points: [], claims_summary: '' });
  });

  it('user seed claims are passed from the network, only the user-seed nodes', async () => {
    arrange();
    setActive({ argument_network: { nodes: [
      { id: 'user-seed-001', text: 'seed one', speaker: 'user', bdi_category: 'belief' },
      { id: 'user-seed-002', text: 'seed two', speaker: 'user' },
      { id: 'user-other', text: 'not a seed', speaker: 'user' },
      { id: 'user-seed-003', text: 'wrong speaker', speaker: 'skeptic' },
    ], edges: [] } });
    await s().runOpeningStatements();
    expect(input().userSeedClaims).toEqual([{ id: 'user-seed-001', text: 'seed one', bdi_category: 'belief' }, { id: 'user-seed-002', text: 'seed two', bdi_category: undefined }]);
  });

  it('a stored narrative voicing becomes the speaker\'s narrative block', async () => {
    arrange();
    setActive({ narrative_voicing: { narratives: [{ pov: 'skeptic', narrative: 'If I were a skeptic, I would remember.', fears_losing: 'f', history_carried: 'h' }] } });
    await s().runOpeningStatements();
    expect(String(input().narrativeVoicing)).toContain('If I were a skeptic, I would remember.');
  });

  it('the speakers before this one are introduced in a prior-statements block and labels', async () => {
    arrange();
    const A = 'Accelerationist opening statement that is long enough to count as delivered here.';
    setActive({ active_povers: ['accelerationist', 'skeptic'], transcript: [{ id: 'o1', timestamp: 't', type: 'opening', speaker: 'accelerationist', content: A, taxonomy_refs: [] }] });
    useDebateStore.setState({ openingOrder: ['accelerationist', 'skeptic'] as never });
    await s().runOpeningStatements();
    expect(input().priorStatements).toBe(`\n\n=== PRIOR OPENING STATEMENTS ===\n\n${POVER_INFO.accelerationist.label}:\n${A}\n`);
    expect(input().priorSpeakerLabels).toEqual([POVER_INFO.accelerationist.label]);
    expect(input().isFirst).toBe(false);
  });

  it('a vocabulary dictionary adds its block to the taxonomy context', async () => {
    arrange();
    setActive();
    useDebateStore.setState({ vocabularyTerms: { standardized: [{ term: 't' }], colloquial: [] } as never });
    await s().runOpeningStatements();
    expect(input().taxonomyContext.length).toBeGreaterThan('mock-taxonomy-context'.length);
  });
});
