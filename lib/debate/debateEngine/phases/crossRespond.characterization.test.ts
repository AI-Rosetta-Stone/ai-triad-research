// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3273: what one cross-respond round does today, pinned before runCrossRespondRound is split up. The moderator's choice and the turn's result are scripted;
// everything the round builds from them, hands on, saves and logs is recorded. A snapshot that changes during that refactor is a behaviour change.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ log: [] as unknown[][], mod: {} as any, turn: {} as any, turnArgs: null as any, modArgs: null as any, overgen: null as any, lookahead: null as any, frames: null as any, card: null as any, hints: null as any, cite: null as any, cold: [] as unknown[], verdicts: [] as any[], diverse: false }));

vi.mock('../../orchestration.js', () => ({
  runModeratorSelection: vi.fn(async (input: unknown, callbacks: unknown) => { h.modArgs = { input, callbacks }; h.log.push(['runModeratorSelection']); return h.mod; }),
  executeTurnWithRetry: vi.fn(async (input: unknown, callbacks: unknown) => { h.turnArgs = { input, callbacks }; h.log.push(['executeTurnWithRetry', (input as any).round, (input as any).pipelineInput.phase]); return h.turn; }),
}));
vi.mock('../../turnPipeline.js', () => ({
  runTurnPipeline: vi.fn(async (...args: unknown[]) => { h.log.push(['runTurnPipeline', ...args]); return 'pipeline result'; }),
  assemblePipelineResult: vi.fn((...args: unknown[]) => { h.log.push(['assemblePipelineResult', ...args]); return 'assembled'; }),
}));
vi.mock('../taxonomyContext.js', () => ({
  enrichTaxonomyRefs: vi.fn((_e: unknown, refs: unknown) => { h.log.push(['enrichTaxonomyRefs', refs]); }),
  getRelevantTaxonomyContext: vi.fn(async (_e: unknown, pov: string, prior: string[], capture: object) => { Object.assign(capture, h.cite); h.log.push(['getRelevantTaxonomyContext', pov, prior]); return '<taxonomy>'; }),
  formatDebaterEdgeContext: vi.fn(() => ({ text: '<debater edges>', edges_used: [{ source: 'a', target: 'b', type: 'supports', confidence: 1 }] })),
  formatModeratorEdgeContext: vi.fn(() => ({ text: '<moderator edges>', edges_used: ['m'], other: 'dropped' })),
  routeTurnValidatorHints: vi.fn((_e: unknown, _v: unknown, id: string) => { h.log.push(['routeTurnValidatorHints', id]); }),
}));
vi.mock('../../overgenPipeline.js', () => ({ runOvergenPipeline: vi.fn(async (...args: unknown[]) => { h.log.push(['runOvergenPipeline', args[3]]); return h.overgen(...args); }) }));
vi.mock('../../talmudicReferences.js', async (orig) => ({ ...(await orig<object>()),
  retrieveTalmudicReference: vi.fn((input: unknown) => { h.log.push(['retrieveTalmudicReference', input]); return h.card; }), formatTalmudicSourceDirective: vi.fn(() => '<card directive>'),
  validateTalmudicReferenceResponse: vi.fn((raw: unknown) => ({ validated: raw })),
}));
vi.mock('../../strategicHints.js', async (orig) => { const real = await orig<any>(); return { ...real, computeStrategicHints: vi.fn((...args: unknown[]) => h.hints ?? real.computeStrategicHints(...args)) }; });
vi.mock('../adaptiveStaging.js', async (orig) => ({ ...(await orig<object>()), buildSignalContext: vi.fn((e: any, round: number) => ({ round, network: { nodeCount: e.session.argument_network.nodes.length } })), _rescoreSituations: vi.fn(() => { h.log.push(['_rescoreSituations']); }) }));
vi.mock('../../phaseTransitions.js', async (orig) => ({ ...(await orig<object>()),
  computeSaturationScore: vi.fn((_r: unknown, ctx: unknown, cold: boolean) => { h.cold.push(['saturation', ctx, cold]); return 0.3; }), computeConvergenceScore: vi.fn((ctx: unknown, cold: boolean) => { h.cold.push(['convergence', ctx, cold]); return 0.4; }),
  buildSignalTelemetry: vi.fn((state: any, ctx: unknown, signals: any[], result: any, progress: unknown, ms: unknown) => ({ phase: state.current_phase, rounds: state.rounds_in_phase, ctx, signals: signals.map((x) => x.id), action: result.action, progress, ms })),
  evaluatePhaseTransition: vi.fn((state: any, ctx: any, _s: unknown, _c: unknown, health: unknown) => { h.log.push(['evaluatePhaseTransition', state.current_phase, ctx.round, health]); return h.verdicts.shift(); }),
}));
vi.mock('../../lookaheadGate.js', async (orig) => ({ ...(await orig<object>()), evaluateLookahead: vi.fn((input: unknown) => { h.log.push(['evaluateLookahead', input]); return h.lookahead(); }) }));
vi.mock('../embedTexts.js', () => ({ embedTexts: vi.fn(async (_a: unknown, texts: string[]) => { h.log.push(['embedTexts', texts]); return h.frames(texts); }) }));
vi.mock('./narrativeVoicing.js', () => ({ updateNarrativeSimilarity: vi.fn(async (_e: unknown, entry: any) => { h.log.push(['updateNarrativeSimilarity', entry.id]); }) }));
vi.mock('../../moderator.js', async (orig) => { const real = await orig<typeof import('../../moderator.js')>(); return { ...real, updateModeratorState: vi.fn(real.updateModeratorState), updateCruxEngagement: vi.fn(real.updateCruxEngagement), computeDebateHealthScore: vi.fn((...args: unknown[]) => { h.log.push(['computeDebateHealthScore', ...args]); return { value: 0.5 }; }) }; });
vi.mock('../../networkGc.js', () => ({ needsGc: (n: number, at: number) => n >= at, pruneArgumentNetwork: vi.fn((nodes: unknown[], edges: unknown[], target: number) => { h.log.push(['pruneArgumentNetwork', nodes.length, target]); return { nodes: nodes.slice(0, 2), edges: edges.slice(0, 1), before: nodes.length, after: 2 }; }) }));
vi.mock('../perturbation.js', () => ({ injectPerturbation: vi.fn((_e: unknown, round: number) => { h.log.push(['injectPerturbation', round]); }) }));
vi.mock('./probingQuestions.js', () => ({ runProbingQuestions: vi.fn(async (_e: unknown, round: number) => { h.log.push(['runProbingQuestions', round]); }) }));
vi.mock('./diversityInjection.js', () => ({ shouldTriggerDiversityRound: vi.fn((_e: unknown, round: number, phase: string) => { h.log.push(['shouldTriggerDiversityRound', round, phase]); return h.diverse; }),
  runDiversityRound: vi.fn(async (_e: unknown, round: number) => { h.log.push(['runDiversityRound', round]); }), maybeRunDifferenceCheck: vi.fn(async (_e: unknown, round: number, phase: string) => { h.log.push(['maybeRunDifferenceCheck', round, phase]); }) }));
vi.mock('../../../flight-recorder/index.js', async (orig) => ({ ...(await orig<object>()), getGlobalRecorder: () => ({
  record: (r: any) => { h.log.push(['record', r.error?.stack ? { ...r, error: { ...r.error, stack: '<stack>' } } : r]); },
  setEventContext: (c: unknown) => { h.log.push(['setEventContext', c]); },
}) }));

import { updateModeratorState, updateCruxEngagement } from '../../moderator.js';
import { runCrossRespondRound, runFixedCrossRespond, runAdaptiveCrossRespond } from './crossRespond.js';
import { loadProvisionalWeights } from '../../phaseTransitions.js';
import { CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH } from '../../debateConfig.js';
import { createMinimalTaxonomy, createDefaultConfig } from '../../debateEngine.testHelpers.js';
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import { seatInfoFor } from '../../seatInfo.js';

// The topic is one fixed object; print a marker for it, so the snapshots show only what the round builds.
expect.addSnapshotSerializer({ test: (v) => v === BUILTIN_AI_CONTEXT, print: () => '<the debate\'s topic>' });

const VALIDATION = { outcome: 'accept', process_reward: 0.8, repairHints: [], clarifies_taxonomy: [] };
const ref = (node_id: string) => ({ node_id, relevance: 'r' });
const say = (id: string, speaker: string, content: string, over: object = {}) => ({ id, type: 'statement', speaker, content, taxonomy_refs: [], metadata: {}, ...over });
const claim = (id: string, speaker: string, strength: number, over: object = {}) => ({ id, speaker, text: `claim ${id}`, computed_strength: strength, base_strength: strength, taxonomy_refs: [], turn_number: 1, source_entry_id: 'e1', ...over });

/** The moderator picks the safety seat to answer the accelerationist one. */
function moderator(over: object = {}): any {
  return {
    responder: 'safetyist', focusPoint: 'the focus', addressing: 'accelerationist', agreementDetected: false, selectionResult: {}, intervention: undefined, engineValidation: undefined,
    interventionBriefInjection: '', healthScore: { value: 0.7 }, earlyReturn: false,
    modState: { interventions_fired: 0, budget_total: 4, budget_remaining: 3, rounds_since_last_intervention: 1, required_gap: 1, last_target: null, last_family: null, burden_per_debater: {}, avg_burden: 0, persona_trigger_counts: {}, health_history: [], consecutive_decline: 0, consecutive_rise: 0, trajectory_freeze_until: 0, sli_consecutive_breaches: {}, phase: 'argumentation', round: 1, total_rounds: 5, argumentation_rounds: 0, intervention_history: [] },
    diagnostics: { selectionPrompt: 'mod prompt', selectionResponse: 'mod response', selectionElapsed: 12, edgeContextLength: 1, anContextLength: 2, qbafContextLength: 3, edgesUsed: [], recentScheme: null, metaphorReframeOffered: null },
    ...over,
  };
}
function turn({ meta = {}, validation = {}, pipeline = {}, ...over }: any = {}): any {
  return {
    statement: 'First paragraph.\n\nSecond paragraph.', taxonomyRefs: [ref('saf-B-001')], attempts: [{ n: 1 }], aborted: false,
    meta: { move_types: ['DISTINGUISH'], disagreement_type: 'empirical', my_claims: [{ claim: 'c' }], policy_refs: ['pol-001'], ...meta },
    validation: { ...VALIDATION, ...validation },
    pipelineResult: { stage_diagnostics: [{ stage: 'draft', prompt: 'draft prompt', raw_response: 'draft raw' }], total_time_ms: 99, plan: {}, draft: {}, ...pipeline },
    ...over,
  };
}
function makeEngine({ config = {}, session = {}, ...over }: any = {}): any {
  let n = 0;
  const seat = (id: string) => ({ label: `Label ${id}`, pov: id, personality: `Personality ${id}` });
  const rec = (name: string, result?: unknown) => vi.fn((...args: unknown[]) => { h.log.push([name, ...args]); return result; });
  const later = (name: string) => vi.fn(async (...args: unknown[]) => { h.log.push([name, ...args]); });
  const engine: any = {
    config: createDefaultConfig(config), topic: BUILTIN_AI_CONTEXT, taxonomy: createMinimalTaxonomy(), adapter: { registry: { backends: [], models: [] }, lastProviderModel: 'provider-x' },
    session: {
      id: 'debate-1', run_id: 'run-1', topic: { final: 'The resolution', background: '' }, transcript: [say('o1', 'accelerationist', 'Opening A', { type: 'opening' }), say('o2', 'safetyist', 'Opening S', { type: 'opening' })],
      argument_network: { nodes: [claim('AN-1', 'accelerationist', 0.9), claim('AN-2', 'safetyist', 0.6)], edges: [] }, commitments: {}, convergence_signals: [],
      diagnostics: { overview: { move_type_counts: {}, disagreement_type_counts: {} }, entries: {} }, ...session,
    },
    apiCallCount: 0, totalResponseTimeMs: 0, lastApiCallTime: 0, _rateLimitBackoffMs: 0, _moderatorState: null, _insularityInterventions: [], _contextManifests: [], _pendingClaimVerifications: [], _peakTrackers: new Map(),
    _lastInjectionManifest: null, _lastRelevanceScores: null, _talmudicCorpus: null, _phaseState: null, _adaptiveConfig: null, _signalRegistry: null, _priorCruxContext: '', _explorationPriming: '',
    _topicPipeline: { computeTopicDriftState: () => 'drift state' },
    _claimPipeline: {
      extractClaims: vi.fn(async (...args: unknown[]) => { h.log.push(['extractClaims', ...args]); engine.session.argument_network.nodes.push(...(over.newClaims ?? [])); engine.session.argument_network.edges.push(...(over.newEdges ?? [])); }),
      validateSteelmans: later('validateSteelmans'), verifyPreciseClaims: later('verifyPreciseClaims'), trackPositionDrift: later('trackPositionDrift'), trackPerClaimDrift: later('trackPerClaimDrift'),
    },
    checkAborted: rec('checkAborted'), progress: rec('progress'), warn: rec('warn'), recordDiagnostic: rec('recordDiagnostic'), updateHintStreaks: rec('updateHintStreaks'), updateSituationCitations: rec('updateSituationCitations'),
    addEntry: vi.fn((e: any) => { const entry = { id: `new-${++n}`, ...e }; h.log.push(['addEntry', entry.id, e.type]); engine.session.transcript.push(entry); return entry; }),
    generateWithModel: vi.fn(async (...args: unknown[]) => { h.log.push(['generateWithModel', ...args]); return 'text'; }),
    stageGenerate: vi.fn(async (...args: unknown[]) => { h.log.push(['stageGenerate', ...args]); return '{"statement":"over draft"}'; }), throttle: later('throttle'), summarizeEntry: vi.fn(async (e: any) => { h.log.push(['summarizeEntry', e.id]); }),
    executeWithModelFailover: vi.fn(async (speaker: string, run: (m: string) => unknown) => { h.log.push(['executeWithModelFailover', speaker]); return run('failover-model'); }),
    getSoulForSpeaker: seat, getKnownNodeIds: () => new Set(['saf-B-001']), getPolicyIds: () => new Set(['pol-001']), getSuppressedHints: () => ['suppressed'], sourceEvidenceIndex: null, docTitles: undefined,
  };
  const { newClaims: _c, newEdges: _e, ...rest } = over;
  return Object.assign(engine, rest);
}
/** Runs a round and lets the work it doesn't wait for finish. */
async function run(engine: any, round = 2, phase: any = 'argumentation') {
  await runCrossRespondRound(engine, round, phase);
  await new Promise((r) => setImmediate(r));
  return engine;
}
const calls = (name: string) => h.log.filter((c) => c[0] === name).map((c) => c.slice(1));
const names = () => h.log.map((c) => c[0]);
const pipelineInput = () => h.turnArgs.input.pipelineInput;
const statement = (e: any) => e.session.transcript.find((t: any) => t.metadata?.cross_respond);
const trace = (e: any) => e.session.transcript.find((t: any) => t.metadata?.moderator_trace).metadata.moderator_trace;
/** What the round itself logs: the moderator module's own end-of-round line is left out. */
const records = () => calls('record').map(([r]) => r as any).filter((r) => r.component !== 'moderator');
const diagnosticOf = (id: string) => Object.assign({}, ...calls('recordDiagnostic').filter(([i]) => i === id).map(([, d]) => d as object));

beforeEach(() => {
  h.log.length = 0; h.cold.length = 0; h.mod = moderator(); h.turn = turn(); h.turnArgs = h.modArgs = h.hints = h.cite = null; h.verdicts = []; h.diverse = false;
  h.overgen = () => { throw new Error('not scripted'); }; h.lookahead = () => ({ pass: true, score: 1 }); h.frames = (t: string[]) => t.map(() => [1, 0]);
  vi.spyOn(Date, 'now').mockReturnValue(1_000); vi.spyOn(Math, 'random').mockReturnValue(0.4); vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a plain round', () => {
  it('does its steps in this order', async () => { await run(makeEngine({ newClaims: [claim('AN-3', 'safetyist', 0.5)] })); expect(names()).toMatchSnapshot(); });
  it('hands the moderator this input', async () => { await run(makeEngine()); const { poverInfo, ...input } = h.modArgs.input; expect(poverInfo).toEqual(seatInfoFor(BUILTIN_AI_CONTEXT)); expect(input).toMatchSnapshot(); });
  it('tells the moderator, and its entry, when there is no argument network', async () => {
    const e = makeEngine({ session: { argument_network: undefined } }); await run(e).catch(() => {}); expect(h.modArgs.input).toMatchObject({ argumentNetwork: undefined, claimTexts: undefined }); expect(trace(e).argument_network_snapshot).toBeNull();
  });
  it('lists as unaddressed only scored claims that nothing points at', async () => {
    const nodes = [claim('AN-1', 'skeptic', 0.9), claim('AN-2', 'skeptic', 0.2), claim('AN-3', 'skeptic', 0.8, { computed_strength: undefined })];
    const e = await run(makeEngine({ session: { argument_network: { nodes, edges: [{ id: 'e', source: 'AN-2', target: 'AN-1', type: 'attacks' }] } } }));
    expect(trace(e).argument_network_snapshot).toMatchObject({ total_claims: 3, unaddressed_claims: 2, strongest_unaddressed: [{ id: 'AN-2' }] }); expect(trace(e).argument_network_snapshot.strongest_unaddressed).toHaveLength(1);
  });
  it('hands the turn this input', async () => { await run(makeEngine()); expect(h.turnArgs.input).toMatchSnapshot(); });
  it('saves these entries and diagnostics', async () => {
    const e = await run(makeEngine());
    expect(e.session.transcript.slice(2)).toMatchSnapshot('entries');
    expect(calls('recordDiagnostic')).toMatchSnapshot('diagnostics');
    expect({ drift: e.session.drift_telemetry, validations: e.session.turn_validations, overview: e.session.diagnostics.overview, moderator: e.session.moderator_state }).toMatchSnapshot('session');
    expect(e.session.moderator_state).toBe(e._moderatorState);
  });
  it('uses the model the failover picked', async () => { await run(makeEngine()); expect([h.turnArgs.input.model, pipelineInput().model]).toEqual(['failover-model', 'failover-model']); });
  it('stops at once when the debate was aborted', async () => {
    const e = makeEngine({ checkAborted: vi.fn(() => { throw new Error('aborted'); }) });
    await expect(runCrossRespondRound(e, 2)).rejects.toThrow('aborted');
    expect(names()).toEqual([]);
  });
});

describe('the turn input, part by part', () => {
  const inputFor = async (engine: any, round = 2) => { await run(engine, round); return pipelineInput(); };

  it('carries the source document: its analysis when there is one, else the raw text cut to size', async () => {
    const analysed = await inputFor(makeEngine({ config: { sourceContent: 'raw' }, session: { document_analysis: { claims_summary: 'summary' }, source_content: 'content' } }));
    expect([h.modArgs.input.sourceDocSummary, analysed.sourceContent, analysed.documentAnalysis]).toEqual(['summary', undefined, { claims_summary: 'summary' }]);
    const raw = await inputFor(makeEngine({ config: { sourceContent: 'raw' }, session: { source_content: 'x'.repeat(100_000) } }));
    expect([h.modArgs.input.sourceDocSummary.length, raw.sourceContent]).toMatchSnapshot();
  });
  it('remembers this speaker\'s last two turns, moves and flagged hints, and nobody else\'s', async () => {
    const session = { transcript: [
      say('t0', 'safetyist', 'zero', { taxonomy_refs: [ref('saf-0')], metadata: { move_types: ['CONCEDE-AND-PIVOT'] } }), say('t1', 'safetyist', 'one', { taxonomy_refs: [ref('saf-1')], metadata: { move_types: ['REFRAME', { move: 'EXTEND' }] } }),
      say('x1', 'skeptic', 'other', { taxonomy_refs: [ref('skp-9')], metadata: { move_types: ['UNDERCUT'] } }), say('t2', 'safetyist', 'two', { taxonomy_refs: [ref('saf-2')], metadata: { move_types: ['DISTINGUISH'], ignored_evidence_doc_ids: ['doc-9'] } }), say('x2', 'accelerationist', 'last words'),
    ], turn_validations: { t2: { final: { outcome: 'accept_with_flag', repairHints: ['fix this'] } } } };
    const p = await inputFor(makeEngine({ session }));
    expect({ priorRefs: p.priorRefs, priorMoves: p.priorMoves, since: p.turnsSinceLastConcession, flagged: p.priorFlaggedHints, ignored: p.ignoredEvidenceDocIds, last: p.lastOpponentStatement, prior: h.turnArgs.input.priorTurns.map((t: any) => t.id), recent: h.turnArgs.input.recentTurns.map((t: any) => t.id) }).toEqual({
      priorRefs: ['saf-1', 'saf-2'], priorMoves: ['CONCEDE-AND-PIVOT', 'REFRAME', 'EXTEND', 'DISTINGUISH'], since: 2, flagged: ['fix this'], ignored: ['doc-9'], last: 'last words', prior: ['t1', 't2'], recent: ['t2', 'x2'] });
    expect(calls('getRelevantTaxonomyContext')[0]).toEqual(['safetyist', ['saf-1', 'saf-2']]);
  });
  it('drops the flagged hints when the last turn was accepted outright, or has none', async () => {
    const at = (final: object) => makeEngine({ session: { transcript: [say('t1', 'safetyist', 'one')], turn_validations: { t1: { final } } } });
    expect((await inputFor(at({ outcome: 'accept', repairHints: ['x'] }))).priorFlaggedHints).toBeUndefined();
    expect((await inputFor(at({ outcome: 'accept_with_flag', repairHints: [] }))).priorFlaggedHints).toBeUndefined();
  });
  it('offers other camps\' nodes from the round that asks for them, leaving out what was just cited', async () => {
    const session = () => ({ transcript: [say('t1', 'safetyist', 'one', { taxonomy_refs: [ref('skp-B-001')] })] });
    const seen = []; for (const round of [1, 2, 3, 4, 5, 6]) seen.push([round, (await inputFor(makeEngine({ session: session() }), round)).crossPovNodeIds?.toSorted()]);   // in any order: the shuffle isn't pinned
    expect(seen).toMatchSnapshot();
  });
  it('names the strong claims the speaker has neither attacked nor conceded', async () => {
    const nodes = [claim('AN-1', 'accelerationist', 0.7), claim('AN-2', 'skeptic', 0.95), claim('AN-3', 'accelerationist', 0.9), claim('AN-4', 'accelerationist', 0.85), claim('AN-5', 'accelerationist', 0.1), claim('AN-6', 'safetyist', 0.99), claim('AN-7', 'skeptic', 0.92), claim('AN-8', 'skeptic', 0.8)];
    const e = await run(makeEngine({ session: { argument_network: { nodes, edges: [{ id: 'e', source: 'AN-6', target: 'AN-3', type: 'attacks' }] }, commitments: { safetyist: { asserted: [], conceded: ['AN-2', 'claim AN-7'], challenged: [] } } } }));
    expect(pipelineInput().concessionHint).toMatchSnapshot();
    expect(statement(e).metadata.concession_candidates_offered).toEqual(['AN-4', 'AN-8']);
    expect(trace(e).argument_network_snapshot).toMatchSnapshot('what the moderator entry says about the network');
  });
  it('offers a claim exactly as strong as the minimum, and none just below it', async () => {
    const offered = async (strength: number) => statement(await run(makeEngine({ session: { argument_network: { nodes: [claim('AN-1', 'skeptic', 0.95), claim('AN-2', 'skeptic', strength)], edges: [] } } }))).metadata.concession_candidates_offered;
    expect(await offered(CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH)).toEqual(['AN-1', 'AN-2']); expect(await offered(CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH - 0.01)).toEqual(['AN-1']);
  });
  it('has no concession or strategic hints without an argument network', async () => {
    await run(makeEngine({ session: { argument_network: undefined } })).catch(() => {}); expect([pipelineInput().concessionHint, pipelineInput().strategicHints]).toEqual(['', undefined]);
  });
  it('carries the optional settings only when they are set', async () => {
    const p = await inputFor(makeEngine({ _priorCruxContext: 'prior crux', _explorationPriming: 'priming', config: { temperature: 0.3, salienceBeacon: true, useBackgroundPrompt: true, vocabulary: { standardizedTerms: [], colloquialTerms: [] }, statementLeadIn: true,
      stageModels: { brief: 'b', plan: 'p', draft: 'd', cite: 'c', moderator: 'm' }, speakerModels: { safetyist: 'seat-model' }, turnValidation: { skipPreCheck: true, preCheckModel: 'pre' } },
      session: { topic: { final: 'R', background: 'bg', scope: { s: 1 }, clauses: ['c'] }, crux_tracker: [{ id: 'crux-1', description: 'a crux', state: 'identified', support_polarity: 0.5, identified_turn: 1, history: [], speakers_involved: [], attacking_claim_ids: [], supporting_claim_ids: [] }] } }));
    const { opponentSouls: _o, camps: _c, soul: _s, ...shown } = p;
    expect(shown).toMatchSnapshot();
    expect(h.modArgs.input.model).toBe('m');
  });
  it('carries the phase context in an adaptive debate', async () => {
    for (const current_phase of ['confrontation', 'argumentation', 'concluding']) {
      const phaseState = { current_phase, rounds_in_phase: 1, total_rounds_elapsed: 2, argumentation_exit_threshold: 0.65, concluding_exit_threshold: 0.7, crux_count: 0, regression_count: 0, api_calls_used: 0 };
      expect((await inputFor(makeEngine({ _phaseState: phaseState, _adaptiveConfig: { useAdaptiveStaging: true, maxTotalRounds: 12, pacing: 'moderate', dialecticalStyle: 'deliberative' } }))).phaseContext).toMatchSnapshot(current_phase);
    }
  });
});

describe('a moderator intervention', () => {
  const step = (move: string, over: object = {}) => ({ family: 'elicitation', move, force: 'directive', burden: 1, target_debater: 'safetyist', text: 'revoiced words', original_claim_text: 'claim AN-1', trigger_reason: 'why', source_evidence: {}, ...over });

  it('reaches the turn, the moderator entry and the moderator state', async () => {
    const own = step('PIN');
    h.mod = moderator({ intervention: own, selectionResult: { intervene: true, drift_detected: true, trigger_reasoning: 'drifted' }, engineValidation: { validated_move: 'PIN' } });
    const e = await run(makeEngine());
    expect({ pending: pipelineInput().pendingIntervention, context: pipelineInput().taxonomyContext, retry: h.turnArgs.input.pendingIntervention === own, content: e.session.transcript[2].content, trace: trace(e), state: e.session.moderator_state }).toMatchSnapshot();
    h.mod = moderator({ intervention: step('CHALLENGE', { target_debater: 'skeptic' }) });
    await run(makeEngine());
    expect(pipelineInput().pendingIntervention.isTargeted).toBe(false);
  });
  it('that was recommended but neither made nor suppressed is logged as an error', async () => {
    h.mod = moderator({ selectionResult: { intervene: true, trigger_source: 'engine' } }); let e = await run(makeEngine());
    expect(records().filter((r) => r.level === 'error')).toMatchSnapshot();
    expect(trace(e).intervention_source).toBe('engine');
    h.log.length = 0; h.mod = moderator({ selectionResult: { intervene: true }, engineValidation: { validated_move: 'PIN', suppressed_reason: 'cooldown', suppression_explanation: 'too soon' } }); e = await run(makeEngine());
    expect(records()).toEqual([]);
    expect([trace(e).intervention_source, trace(e).intervention_move, trace(e).intervention_validated, trace(e).suppressed_reason, trace(e).suppression_explanation]).toEqual(['moderator', 'PIN', false, 'cooldown', 'too soon']);
  });
  it('REVOICE or CHECK links the revoiced claim, only when the speaker confirms it and the claim is known', async () => {
    const linked = async (move: string, accurate: unknown, over: object = {}) => {
      h.log.length = 0; h.mod = moderator({ intervention: step(move, over) }); h.turn = turn({ meta: { revoice_response: { accurate } } });
      const { nodes, edges } = (await run(makeEngine())).session.argument_network; return { nodes: nodes.slice(2), edges, said: records() };
    };
    expect(await linked('REVOICE', true)).toMatchSnapshot();
    expect((await linked('CHECK', true)).edges).toHaveLength(1);
    for (const none of [await linked('REVOICE', false), await linked('REVOICE', undefined), await linked('PIN', true), await linked('REVOICE', true, { original_claim_text: 'unknown' }), await linked('REVOICE', true, { original_claim_text: undefined }), await linked('REVOICE', true, { text: '' })]) expect(none).toEqual({ nodes: [], edges: [], said: [] });
  });
});

describe('the insularity intervention', () => {
  const cited = (n: number) => ({ transcript: [say('t1', 'safetyist', 'one', { taxonomy_refs: Array.from({ length: n }, () => ref('saf-B-001')) })] });
  const go = async (over: any = {}, round = 5) => { h.log.length = 0; const e = await run(makeEngine({ config: { enableInsularityIntervention: true, ...over.config }, session: cited(over.cites ?? 12), ...over.engine }), round); const context = pipelineInput().taxonomyContext; const on = context.includes('CROSS-CAMP'); if (!on) expect(context).toBe('<taxonomy>'); return { e, on }; };

  it('offers a node of another camp to a speaker who cites only their own', async () => {
    const { e } = await go();
    expect({ context: pipelineInput().taxonomyContext, made: e._insularityInterventions, nodes: pipelineInput().availablePovNodeIds, logged: records() }).toMatchSnapshot();
  });
  it('stays quiet when off, with few citations, during the cooldown, and at the cap', async () => {
    const past = (...rounds: number[]) => ({ engine: { _insularityInterventions: rounds.map((round) => ({ speaker: 'safetyist', round })) } });
    expect((await go({ config: { enableInsularityIntervention: false } })).on).toBe(false);
    expect((await go({ cites: 1 })).on).toBe(false);
    expect((await go(past(4))).on).toBe(false);
    expect((await go(past(3))).on).toBe(true);
    expect((await go(past(1, 2))).on).toBe(false);
    expect((await go({ engine: { _insularityInterventions: [{ speaker: 'skeptic', round: 4 }, { speaker: 'skeptic', round: 3 }] } })).on).toBe(true);
  });
  it('stays quiet when no other camp has a node to offer', async () => {
    const taxonomy: any = createMinimalTaxonomy(); taxonomy.accelerationist.nodes = []; taxonomy.skeptic.nodes = [];
    const { e, on } = await go({ engine: { taxonomy } }); expect([on, e._insularityInterventions]).toEqual([false, []]);
  });
  it('counts only citations of a camp\'s own nodes, and none from an opening', async () => {
    const on = async (type: string, ...ids: string[]) => (await go({ engine: { session: { transcript: [say('t1', 'safetyist', 'one', { type, taxonomy_refs: ids.map(ref) })] } } })).on;
    const own = (n: number) => Array.from({ length: n }, () => 'saf-B-001');
    expect([await on('statement', ...own(4)), await on('opening', ...own(4)), await on('statement', ...own(3), 'sit-001'), await on('statement', ...own(3), 'conflict-001'), await on('statement', ...own(3), 'unknown-001')]).toEqual([true, false, false, false, false]);
  });
  it('is in the text used to check citations, after the moderator\'s intervention', async () => {
    h.cite = { render: () => '', candidates: [] };
    h.mod = moderator({ intervention: { family: 'elicitation', move: 'PIN', force: 'directive', burden: 1, target_debater: 'safetyist', text: 'words', trigger_reason: 'why', source_evidence: {} } }); await go();
    const { citeTaxonomy, taxonomyContext } = pipelineInput(); expect(citeTaxonomy.original).toBe(taxonomyContext); expect(citeTaxonomy.variableSuffix).toMatchSnapshot();
  });
});

describe('the Talmudic source card', () => {
  const dialectical = { focused_crux: 'crux', disagreement_type: 'causal', premise_under_examination: 'premise', distinction_or_analogy_tested: 'd', unresolved_outcome: 'u' };
  const go = async (card: unknown, over: any = {}) => {
    h.log.length = 0; h.card = card; h.mod = moderator({ selectionResult: { dialectical_diagnostic: dialectical } }); h.turn = turn({ pipeline: { draft: { talmudic_reference_response: 'raw answer' } } });
    return run(makeEngine({ _talmudicCorpus: 'corpus', session: { dialectical_diagnostics: [{ reference_selection: { selected_card: { id: 'used' } } }, {}] }, ...over }));
  };
  it('is offered, answered and recorded', async () => {
    const e = await go({ selected_card: { id: 'tm-1' } }, { config: { talmudicReferences: { minScore: 0.4 }, moderatorMode: 'socratic' } });
    expect({ asked: calls('retrieveTalmudicReference'), directive: pipelineInput().talmudicReferenceDirective, id: pipelineInput().talmudicReferenceCardId, record: e.session.dialectical_diagnostics.at(-1), answer: statement(e).metadata.talmudic_reference_response, traced: trace(e).dialectical_diagnostic, order: names().filter((n) => /addEntry|Talmudic/.test(n)) }).toMatchSnapshot();
  });
  it('is recorded as absent when none fits, and left out when there is no corpus or no diagnosis', async () => {
    expect((await go({})).session.dialectical_diagnostics.at(-1).reference_selection).toEqual({ selected_card: undefined });
    const none = await go({ selected_card: { id: 'x' } }, { _talmudicCorpus: null });
    expect([none.session.dialectical_diagnostics.at(-1).reference_selection, none.session.dialectical_diagnostics.at(-1).moderator_mode, calls('retrieveTalmudicReference')]).toEqual([undefined, 'talmudic', []]);
    h.mod = moderator(); expect((await run(makeEngine({ _talmudicCorpus: 'corpus' }))).session.dialectical_diagnostics).toBeUndefined();
  });
});

describe('over-generation', () => {
  const on = { config: { experiment_overgen_select_rewrite: true, embedFn: async () => [], temperature: 0.2, stageModels: { draft: 'draft-model' } } };
  const result = (over: object = {}) => ({ diagnostics: { claims_pooled: 9, claims_after_dedup: 6, claims_selected: 3 }, coherence_gate_miss: false, draft: { statement: 'rewritten' }, ...over });
  it('replaces the statement and is recorded', async () => {
    let drafted: unknown, rewritten: unknown;
    h.overgen = async (draft: any, rewrite: any) => { drafted = await draft(); rewritten = await rewrite('rewrite this'); return result({ coherence_gate_miss: true }); };
    const e = await run(makeEngine(on));
    expect({ drafted, rewritten, input: calls('runOvergenPipeline'), made: calls('stageGenerate'), said: records(), miss: e._overgenCoherenceGateMiss, saved: statement(e).content, diag: diagnosticOf(statement(e).id).overgen }).toMatchSnapshot();
  });
  it('keeps the first draft, and warns, when it fails', async () => {
    h.overgen = () => { throw new TypeError('no luck'); };
    const e = await run(makeEngine(on));
    expect(statement(e).content).toBe('First paragraph.\n\nSecond paragraph.');
    expect(records()).toMatchSnapshot();
  });
  it('does not run when it is off, has no embedder, or has no draft prompt', async () => {
    await run(makeEngine({ config: { ...on.config, experiment_overgen_select_rewrite: false } })); await run(makeEngine({ config: { ...on.config, embedFn: undefined } }));
    h.turn = turn({ pipeline: { stage_diagnostics: [] } }); const e = await run(makeEngine(on));
    expect(calls('runOvergenPipeline')).toEqual([]); expect(e._overgenCoherenceGateMiss).toBeUndefined();
  });
});

describe('caveats and the scope check', () => {
  const adapter = (vector: unknown) => ({ registry: { backends: [], models: [] }, computeQueryEmbedding: vi.fn(async () => { if (vector instanceof Error) throw vector; return { vector }; }) });
  const go = async (vector: unknown, exclusion_vector?: number[]) => { h.log.length = 0; const e = makeEngine({ adapter: adapter(vector) }); e.taxonomy.embeddings = { 'saf-B-001': { vector: [0, 1], ...(exclusion_vector ? { exclusion_vector } : {}) } }; await run(e); return e; };
  it('lists the validator\'s hints, then the ungrounded claims', async () => {
    h.turn = turn({ validation: { repairHints: ['hint'], clarifies_taxonomy: ['x'], outcome: 'accept_with_flag' }, pipeline: { stage_diagnostics: [{ stage: 'evidence', work_product: { ungrounded_claims: [{ claim: 'c1', reason: 'r' }, { claim: 'c2', reason: 'r' }] } }] } });
    const e = await run(makeEngine());
    expect([statement(e).caveats, statement(e).metadata.turn_validation_flagged, calls('updateHintStreaks'), calls('routeTurnValidatorHints')]).toEqual([['hint', '[Ungrounded] c1', '[Ungrounded] c2'], true, [['safetyist', ['hint']]], [[statement(e).id]]]);
    expect(diagnosticOf(statement(e).id)).toMatchObject({ prompt: '', raw_response: '' });
  });
  it('warns about a draft that strays into excluded scope', async () => {
    const e = await go([1, 0], [1, 0]);
    expect({ caveats: statement(e).caveats, check: diagnosticOf(statement(e).id).scope_drift_check, warnings: diagnosticOf(statement(e).id).scope_drift_warnings, said: records() }).toMatchSnapshot();
  });
  it('records a clean check, and nothing when there is no vector or it fails', async () => {
    const clean = await go([1, 0]); expect([statement(clean).caveats, diagnosticOf(statement(clean).id).scope_drift_check]).toMatchSnapshot();
    for (const v of [[], new Error('down')]) { const e = await go(v, [1, 0]); expect([statement(e).caveats, diagnosticOf(statement(e).id).scope_drift_check, records()]).toEqual([undefined, undefined, []]); }
  });
  it('logs no warning for a clean check, and does not check an empty statement', async () => {
    const clean = await go([1, 0]); expect([diagnosticOf(statement(clean).id).scope_drift_warnings, records()]).toEqual([undefined, []]);
    h.turn = turn({ statement: '' }); const empty = await go([1, 0], [1, 0]);
    expect([empty.adapter.computeQueryEmbedding.mock.calls, diagnosticOf(statement(empty).id).scope_drift_check]).toEqual([[], undefined]);
  });
});

describe('what is saved with the turn', () => {
  it('keeps the optional facts of the turn', async () => {
    h.turn = turn({ meta: { key_assumptions: ['k'], relations: ['rel'], turn_symbols: ['s'], position_update: 'moved', concession_considered: 'yes' }, pipeline: { plan: { anticipated_responses: ['a'] }, ignoredEvidenceDocIds: ['doc-1'], degraded_turn: true, topicAlignmentResult: { topic_aligned: false, repaired: true, draft_attempt: 2 } } });
    const e = await run(makeEngine({ config: { speakerModels: { safetyist: 'seat-model' } }, session: { topic: { final: 'R', scope: { s: 1 } } }, _lastInjectionManifest: { povNodeIds: ['p'], situationNodeIds: ['s'], povPrimaryIds: ['q'] } }));
    expect({ entry: statement(e), aligned: diagnosticOf(statement(e).id).topic_alignment, manifests: e._contextManifests, drift: e.session.drift_telemetry }).toMatchSnapshot();
  });
  it('names the quality outcome, the tokens and the crux use for telemetry', async () => {
    const drift = async (pipeline: object, session: object = {}) => { h.turn = turn({ pipeline }); const [d] = (await run(makeEngine({ session }))).session.drift_telemetry; return [d.quality_action, d.tokens_total, d.crux_engaged]; };
    expect(await drift({ qualityGateResult: {} })).toEqual(['accepted', null, null]);
    for (const [repair_outcome, name] of [['fixed', 'repair_fixed'], ['partial', 'repair_partial'], ['worse', 'repair_unchanged']]) expect((await drift({ qualityGateResult: { post_repair: {}, repair_outcome } }))[0]).toBe(name);
    const signal = { crux_engagement_rate: { used_this_turn: true } };
    expect(await drift({ stage_diagnostics: [{ stage: 'a', input_tokens: 3 }, { stage: 'b', output_tokens: 4 }, { stage: 'c' }, { stage: 'd', input_tokens: 0, output_tokens: 5 }] }, { convergence_signals: [{ crux_engagement_rate: { used_this_turn: false } }, signal] })).toEqual(['no_gate', 12, true]);
  });
  it('counts the tokens of a turn whose stages report only one side', async () => {
    const tokens = async (stage: object) => { h.turn = turn({ pipeline: { stage_diagnostics: [{ stage: 'a', ...stage }] } }); return (await run(makeEngine())).session.drift_telemetry[0].tokens_total; };
    expect([await tokens({ input_tokens: 3 }), await tokens({ output_tokens: 4 }), await tokens({ input_tokens: '3' })]).toEqual([3, 4, null]);
  });
  it('counts moves and disagreement types, adding to what is there', async () => {
    h.turn = turn({ meta: { move_types: ['EXTEND', { move: 'EXTEND' }, 'REFRAME'] } });
    const at = (o: object) => makeEngine({ session: { diagnostics: { entries: {}, overview: o } } });
    expect((await run(at({ move_type_counts: { EXTEND: 1 }, disagreement_type_counts: { empirical: 4 } }))).session.diagnostics.overview).toEqual({ move_type_counts: { EXTEND: 3, REFRAME: 1 }, disagreement_type_counts: { empirical: 5 } });
    h.turn = turn({ meta: { move_types: undefined, disagreement_type: undefined } });
    expect((await run(at({ move_type_counts: {}, disagreement_type_counts: {} }))).session.diagnostics.overview).toEqual({ move_type_counts: {}, disagreement_type_counts: {} });
  });
  it('scores each opening frame against the turn\'s paragraphs', async () => {
    const frames = (...embedding: number[][]) => ({ frame_embeddings: { skeptic: { frames: embedding.map((v, i) => ({ frame: `f${i}`, embedding: v })) } } });
    h.frames = () => [[1, 0], [3, 4], [0, 0]];
    const e = await run(makeEngine({ session: frames([0, 1], [1, 0], [1, 2, 3]) }));
    expect([calls('embedTexts'), e.session.frame_similarity_series]).toMatchSnapshot();
    h.log.length = 0; h.turn = turn({ statement: ' ' }); expect((await run(makeEngine({ session: frames([0, 1]) }))).session.frame_similarity_series).toEqual({ skeptic: [{ frame: 'f0', sims: {} }] });
    expect(calls('embedTexts')).toEqual([]);
    h.turn = turn(); h.frames = () => { throw new Error('no model'); }; await run(makeEngine({ session: frames([0, 1]) })); expect(records()).toMatchSnapshot('when it fails');
    h.log.length = 0; await run(makeEngine({ session: { frame_embeddings: {} } })); expect(calls('embedTexts')).toEqual([]);
  });
});

describe('after the claims are extracted', () => {
  const newClaims = [claim('AN-3', 'safetyist', 0.5), claim('AN-4', 'safetyist', 0.4, { base_strength: undefined })];
  it('judges the new claims against the network as it was', async () => {
    const e = await run(makeEngine({ newClaims, newEdges: [{ id: 'n', source: 'AN-3', target: 'AN-1', type: 'attacks' }, { id: 'm', source: 'AN-2', target: 'AN-4', type: 'supports' }], session: { argument_network: { nodes: [claim('AN-1', 'accelerationist', 0.9), claim('AN-2', 'safetyist', 0.6)], edges: [{ id: 'old', source: 'AN-2', target: 'AN-1', type: 'attacks' }] } } }));
    expect([calls('evaluateLookahead'), diagnosticOf(statement(e).id).lookahead]).toMatchSnapshot();
    expect(calls('verifyPreciseClaims')[0][0]).toHaveLength(2); expect(e._pendingClaimVerifications).toHaveLength(1);
  });
  it('skips those steps when nothing new was extracted', async () => {
    const e = await run(makeEngine());
    for (const n of ['evaluateLookahead', 'validateSteelmans', 'verifyPreciseClaims']) expect(calls(n)).toEqual([]);
    expect(e._pendingClaimVerifications).toEqual([]);
  });
  it('warns and goes on when any of the later steps fails', async () => {
    h.lookahead = () => { throw new RangeError('bad gate'); };
    const e = makeEngine({ newClaims }); const fail = (m: string) => vi.fn(async () => { throw new Error(m); });
    Object.assign(e._claimPipeline, { validateSteelmans: fail('steel'), verifyPreciseClaims: fail('precise'), trackPositionDrift: fail('position'), trackPerClaimDrift: fail('per-claim') }); e.summarizeEntry = fail('summary');
    await run(e);
    expect([calls('warn'), records()]).toMatchSnapshot();
    expect(e.session.moderator_state).toBe(e._moderatorState);
  });
  it('finishes a round whose argument network was only made during the turn', async () => {
    const e = makeEngine({ session: { argument_network: undefined, crux_tracker: undefined } }); e.updateHintStreaks = vi.fn(() => { e.session.argument_network = { nodes: [], edges: [] }; });
    await run(e); expect(e.session.moderator_state).toBe(e._moderatorState);
  });
  it('tells the moderator state which move was made, or that none was', async () => {
    const told = async () => { const e = await run(makeEngine({ session: { crux_tracker: [] } }), 3); const c = vi.mocked(updateModeratorState).mock.lastCall!; expect(c[0]).toBe(e._moderatorState); return c.slice(1); };
    vi.mocked(updateCruxEngagement).mockClear();
    const made = { family: 'procedural', move: 'REDIRECT', force: 'directive', burden: 1, target_debater: 'skeptic', text: 't', original_claim_text: 'c', trigger_reason: 'why', source_evidence: {} };
    h.mod = moderator({ intervention: made });
    expect(await told()).toEqual([made, { proceed: true, validated_move: 'REDIRECT', validated_family: 'procedural', validated_target: 'skeptic' }, 3, 'argumentation']);
    h.mod = moderator({});
    expect(await told()).toEqual([undefined, { proceed: false, validated_move: 'PIN', validated_family: 'elicitation', validated_target: 'safetyist' }, 3, 'argumentation']);
    expect(updateCruxEngagement).not.toHaveBeenCalled();
  });
  it('updates which cruxes were engaged', async () => {
    const crux = { id: 'crux-1', description: 'a crux', state: 'identified', support_polarity: 0.5, identified_turn: 1, history: [], speakers_involved: ['safetyist'], attacking_claim_ids: ['AN-1'], supporting_claim_ids: [] };
    expect((await run(makeEngine({ session: { crux_tracker: [crux] } }))).session.moderator_state).toMatchSnapshot();
  });
});

describe('the callbacks the round hands on', () => {
  it('the moderator\'s', async () => {
    const e = await run(makeEngine({ config: { stageModels: { moderator: 'mod-model' } } })); const cb = h.modArgs.callbacks; h.log.length = 0;
    await cb.generate('p', 'ignored', { timeoutMs: 5 }, 'label'); await cb.generate('p', 'ignored', undefined, 'label');
    expect([cb.addEntry({ type: 'system' }), cb.formatEdgeContext(), cb.computeEmbedding]).toEqual([expect.stringMatching(/^new-/), { text: '<moderator edges>', edges_used: ['m'] }, undefined]);
    cb.progress('ph', 's', 'm'); cb.warn('c', 'err', 'r');
    expect(h.log).toMatchSnapshot();
    e.adapter.computeQueryEmbedding = async (t: string) => ({ vector: [t.length] }); await run(e); expect(await h.modArgs.callbacks.computeEmbedding('four')).toEqual([4]);
  });
  it('the turn\'s: pipeline, assembly and judges', async () => {
    const go = async (turnValidation: object) => { const e = await run(makeEngine({ config: { turnValidation } })); h.log.length = 0; return [e, h.turnArgs.callbacks]; };
    const [, cb] = await go({ judgeModel: 'judge' });
    await cb.runPipeline('input'); const [, stage, tick, envelope, pre] = calls('runTurnPipeline')[0] as any[]; tick('draft', 'drafting'); await stage('p', 'm', {}, 'l');
    expect([envelope, typeof pre]).toEqual([undefined, 'function']);
    cb.assembleResult('r'); await cb.callJudge('jp', 'jl'); await cb.callJudgeFallback('jp', 'jl');
    expect(h.log.slice(1)).toMatchSnapshot();
    const [e2, same] = await go({ judgeModel: 'gemini-2.0-flash', skipPreCheck: true }); await same.runPipeline('input');
    expect([same.callJudgeFallback, calls('runTurnPipeline')[0][4], e2.config.model]).toEqual([undefined, undefined, 'gemini-2.0-flash']);
  });
  it('the turn\'s: a direct request counts calls and time, and backs off only on a rate limit', async () => {
    const generate = vi.fn(async () => 'answer'); const e = await run(makeEngine({ adapter: { registry: { backends: [], models: [] }, generate } })); await h.turnArgs.callbacks.runPipeline('input');
    const send = calls('runTurnPipeline')[0][3] as (r: unknown, l: string) => Promise<unknown>; h.log.length = 0;
    vi.mocked(Date.now).mockReturnValueOnce(1_000).mockReturnValue(1_250); e._rateLimitBackoffMs = 15_000;
    expect([await send('req', 'label'), e.apiCallCount, e.totalResponseTimeMs, e.lastApiCallTime, e._rateLimitBackoffMs, h.log]).toMatchSnapshot();
    e.lastApiCallTime = 0; generate.mockRejectedValueOnce(new Error('plain')); await expect(send('req', 'l')).rejects.toThrow('plain'); expect([e.apiCallCount, e.lastApiCallTime, e._rateLimitBackoffMs]).toMatchSnapshot('after a plain failure');
    generate.mockRejectedValueOnce(new Error('429 rate limit exceeded')); await expect(send('req', 'l')).rejects.toThrow('429'); expect(e._rateLimitBackoffMs).toBeGreaterThanOrEqual(15_000);
  });
});

describe('the smaller rules', () => {
  const opening = (id: string, node: string) => say(id, 'safetyist', id, { type: 'opening', taxonomy_refs: [ref(node)], metadata: { move_types: ['CONCEDE'] } });
  const inputFor = async (engine: any, round = 2) => { await run(engine, round); return pipelineInput(); };

  it('an opening is not a prior turn: its citations and flags do not count, but its moves do', async () => {
    const p = await inputFor(makeEngine({ config: { enableInsularityIntervention: true }, session: { transcript: [say('u', 'user', 'a user'), opening('o', 'saf-0'), say('t', 'safetyist', 'one', { metadata: { move_types: ['EXTEND'] } }), say('t2', 'safetyist', 'two'), opening('late', 'saf-9'), say('late-user', 'user', 'asks')], turn_validations: { late: { final: { outcome: 'accept_with_flag', repairHints: ['no'] } } } } }));
    expect([p.priorRefs, p.priorFlaggedHints, p.priorMoves, p.turnsSinceLastConcession, p.lastOpponentStatement, h.turnArgs.input.priorTurns.map((t: any) => t.id), h.turnArgs.input.recentTurns.map((t: any) => t.id)]).toEqual([[], undefined, ['CONCEDE', 'EXTEND', 'CONCEDE'], 0, undefined, ['t', 't2'], ['t2', 'late']]);
  });
  it('counts turns since the last concession from the end', async () => {
    const t = (id: string, move: string) => say(id, 'safetyist', id, { metadata: { move_types: [move] } });
    expect((await inputFor(makeEngine({ session: { transcript: [t('a', 'X'), t('b', 'CONCEDE'), t('c', 'X'), t('d', 'X')] } }))).turnsSinceLastConcession).toBe(2);
  });
  it('gives souls for the other debaters only, never the user', async () => { expect(Object.keys((await inputFor(makeEngine({ config: { activePovers: ['accelerationist', 'safetyist', 'skeptic', 'user'] } }))).opponentSouls)).toEqual(['accelerationist', 'skeptic']); });
  it('announces the speaker', async () => { await run(makeEngine()); expect(calls('progress')).toEqual([['debate', 'safetyist', 'Label safetyist responding (round 2)']]); });
  it('records the last scheme and its critical questions', async () => {
    for (const recentScheme of ['ARGUMENT_FROM_ANALOGY', 'not a scheme']) { h.mod = moderator(); h.mod.diagnostics.recentScheme = recentScheme; const t = trace(await run(makeEngine())); expect([t.recent_scheme, t.critical_questions]).toMatchSnapshot(recentScheme); }
  });
  it('hands on strategic hints, and says how many were dropped', async () => {
    h.hints = { hints: ['a hint'], dropped: 2 }; expect((await inputFor(makeEngine())).strategicHints).toEqual(['a hint']);
    expect(vi.mocked(console.log).mock.calls).toEqual([['[strategic-hints] Dropped 2 hint(s) due to char budget']]);
    h.hints = { hints: [], dropped: 0 }; expect((await inputFor(makeEngine())).strategicHints).toBeUndefined();
    expect((await inputFor(makeEngine({ session: { commitments: undefined } }))).strategicHints).toBeUndefined();
    expect(vi.mocked(console.log)).toHaveBeenCalledTimes(1);
  });
  it('scores the phase from the signals, cold until the phase has run long enough', async () => {
    const at = async (current_phase: string, rounds_in_phase: number) => { h.cold.length = 0; const p = await inputFor(makeEngine({ _signalRegistry: ['s'], _adaptiveConfig: { maxTotalRounds: 12, pacing: 'moderate' }, _phaseState: { current_phase, rounds_in_phase, total_rounds_elapsed: 2, argumentation_exit_threshold: 0.65, concluding_exit_threshold: 0.7 } })); return [p.phaseContext, ...h.cold]; };
    const seen: unknown[] = []; for (const phase of ['confrontation', 'argumentation', 'concluding']) for (const n of [0, 1, 2, 3, 4]) seen.push([phase, n, (await at(phase, n)).slice(1).map((c: any) => c[2])]);
    expect(seen).toMatchSnapshot('cold start by phase and round');
    expect(await at('argumentation', 3)).toMatchSnapshot('context and calls');
    expect((await inputFor(makeEngine({ _phaseState: { current_phase: 'argumentation' } }))).phaseContext).toBeUndefined();
  });
  it('reads an over-generated draft\'s lists, and names the cruxes to the pipeline', async () => {
    let drafted: unknown; h.overgen = async (draft: any) => { drafted = await draft(); return { diagnostics: {}, coherence_gate_miss: false, draft: { statement: 'x' } }; };
    const e = makeEngine({ config: { experiment_overgen_select_rewrite: true, embedFn: async () => [] }, session: { crux_tracker: [{ id: 'c1', description: 'one', state: 'identified', support_polarity: 0, history: [], speakers_involved: [], attacking_claim_ids: [] }, { id: 'c2', description: 'two', state: 'engaged', support_polarity: 0, history: [], speakers_involved: [], attacking_claim_ids: [] }] } });
    e.stageGenerate = async () => '{"statement":"s","turn_symbols":["t"],"claim_sketches":["c"],"key_assumptions":["k"],"disagreement_type":"causal"}'; await run(e);
    expect(drafted).toEqual({ statement: 's', turn_symbols: ['t'], claim_sketches: ['c'], key_assumptions: ['k'], disagreement_type: 'causal' });
    expect((calls('runOvergenPipeline')[0][0] as any).currentCruxContext).toBe('- one [identified]\n- two [engaged]');
  });
  it('names a thrown value that is not an Error "Error" in the log', async () => {
    const thrown = () => { throw { message: 'odd' }; }; h.overgen = h.lookahead = h.frames = thrown;
    await run(makeEngine({ newClaims: [claim('AN-3', 'safetyist', 0.5)], config: { experiment_overgen_select_rewrite: true, embedFn: async () => [] }, session: { frame_embeddings: { skeptic: { frames: [{ frame: 'f', embedding: [1] }] } } } }));
    expect(records().map((r) => [r.message, r.error.name])).toEqual([['Over-gen pipeline failed \u2014 using original draft', 'Error'], ['Frame similarity series update failed', 'Error'], ['Lookahead gate failed', 'Error']]);
  });
  it('leaves empty lists out of the saved entry', async () => {
    h.turn = turn({ meta: { key_assumptions: [] }, pipeline: { plan: { anticipated_responses: [] } } }); const m = statement(await run(makeEngine({ session: { argument_network: { nodes: [], edges: [] } } }))).metadata;
    expect([m.key_assumptions, m.anticipated_responses, m.concession_candidates_offered]).toEqual([undefined, undefined, undefined]);
  });
  it('trims the session and the moderator state at the end', async () => {
    const e = makeEngine({ session: { convergence_signals: Array.from({ length: 5_000 }, () => ({ crux_engagement_rate: {} })) } }); h.mod.modState.health_history = Array.from({ length: 5_000 }, () => ({ value: 1 })); await run(e);
    expect([e.session.convergence_signals.length, e.session.moderator_state.health_history.length]).toMatchSnapshot();
  });
  it('defaults to the argumentation phase', async () => { await runCrossRespondRound(makeEngine(), 2); expect([h.modArgs.input.phase, pipelineInput().phase]).toEqual(['argumentation', 'argumentation']); });
  it('saves the Talmudic card as a system entry', async () => {
    h.card = { selected_card: { id: 'tm-1' } }; h.mod = moderator({ selectionResult: { dialectical_diagnostic: {} } }); const e = await run(makeEngine({ _talmudicCorpus: 'corpus' }));
    expect(e.session.transcript.find((t: any) => t.content === '<card directive>')).toEqual({ id: 'new-2', type: 'system', speaker: 'system', content: '<card directive>', taxonomy_refs: [] });
  });
});

/** An engine for the loops: the round's own steps, plus the mid-debate ones. */
function makeLoopEngine({ config = {}, session = {}, ...over }: any = {}): any {
  const e = makeEngine({ config: { gapInjectionRound: 0, ...config }, session, emitSnapshot: vi.fn((w: string) => { h.log.push(['emitSnapshot', w]); }), _midpointEvalDone: false, ...over });
  Object.assign(e._claimPipeline, { gapInjectionCount: over.gapInjectionCount ?? 0, runGapInjection: vi.fn(async (...a: unknown[]) => { h.log.push(['runGapInjection', ...a]); }), runResponsiveGapCheck: vi.fn(async (...a: unknown[]) => { h.log.push(['runResponsiveGapCheck', ...a]); }) });
  e._synthesisPipeline = { runNeutralCheckpoint: vi.fn(async (w: string) => { h.log.push(['runNeutralCheckpoint', w]); }), compressContext: vi.fn(async () => { h.log.push(['compressContext', e.session.transcript.length]); }) };
  return e;
}
/** The loop's own steps, in order; the round itself shows as its turn. */
const LOOP = new Set(['executeTurnWithRetry', 'injectPerturbation', 'pruneArgumentNetwork', 'runGapInjection', 'runResponsiveGapCheck', 'runNeutralCheckpoint', 'runProbingQuestions', 'compressContext', 'emitSnapshot', 'shouldTriggerDiversityRound', 'runDiversityRound', 'maybeRunDifferenceCheck', 'evaluatePhaseTransition', '_rescoreSituations']);
const steps = () => h.log.filter((c) => LOOP.has(c[0] as string)).map((c) => c.filter((a) => typeof a !== 'object').join(' '));
const loopProgress = () => calls('progress').filter(([, speaker]) => speaker === undefined).map((c) => c.filter((a) => a !== undefined).join(' | '));
const many = (n: number) => Array.from({ length: n }, (_, i) => claim(`AN-${i}`, 'skeptic', 0.1));
/** Aborts once the named step has run (or from the start), so a test can see which of the loop's own checks stopped it. */
const abortAfter = (e: any, step?: string) => { e.checkAborted = () => { if (!step || calls(step).length > 0) throw new Error('aborted'); }; return e; };
const GC_AT = loadProvisionalWeights().network.gc_trigger;

describe('the fixed loop', () => {
  const go = async (over: any = {}) => { h.log.length = 0; const e = makeLoopEngine(over); await runFixedCrossRespond(e); return e; };
  it('runs every round, with the mid-debate steps where they fall', async () => {
    h.diverse = true; const e = await go({ config: { rounds: 4, gapInjectionRound: 3, enableProbing: true, probingInterval: 2, perturbation: { inject_at_turn: 2 } } });
    expect({ steps: steps(), progress: loopProgress(), done: e.session.fixed_rounds_diagnostics, midpoint: e._midpointEvalDone }).toMatchSnapshot();
  });
  it('checks for gaps from the default round, or never when that is switched off', async () => {
    await go({ config: { rounds: 5, gapInjectionRound: undefined } }); expect(steps().filter((s) => /Gap/.test(s))).toMatchSnapshot();
    await go({ config: { rounds: 5, gapInjectionRound: undefined }, gapInjectionCount: 1 }); expect(steps().filter((s) => /runGapInjection/.test(s))).toEqual([]);
    await go({ config: { rounds: 5, gapInjectionRound: 0 } }); expect(steps().filter((s) => /Gap/.test(s))).toEqual([]);
  });
  it('evaluates the midpoint once: half way, but no later than the cap, and not when it was done already', async () => {
    const at = async (rounds: number, over: object = {}) => { await go({ config: { rounds }, ...over }); const all = steps(); return all.slice(0, all.indexOf('runNeutralCheckpoint midpoint') + 1).filter((s) => s.startsWith('executeTurn')).length; };
    expect([await at(2), await at(4), await at(5), await at(10), await at(4, { _midpointEvalDone: true })]).toEqual([1, 2, 3, 3, 0]);
  });
  it('probes only when that is on with an interval, and not after the last round', async () => {
    const probes = async (config: object) => { await go({ config: { rounds: 4, ...config } }); return steps().filter((s) => s.startsWith('runProbing')); };
    expect([await probes({ enableProbing: true, probingInterval: 1 }), await probes({ enableProbing: true }), await probes({ probingInterval: 1 })]).toEqual([['runProbingQuestions 1', 'runProbingQuestions 2', 'runProbingQuestions 3'], [], []]);
  });
  it('prunes a large network once, and compresses a long transcript', async () => {
    const e = await go({ config: { rounds: 2 }, newClaims: many(3), session: { argument_network: { nodes: many(GC_AT), edges: [{ id: 'a' }, { id: 'b' }] } } });
    expect([calls('pruneArgumentNetwork'), e.session.argument_network.nodes.length, e.session.argument_network.edges.length, loopProgress().filter((m) => m.includes('GC'))]).toMatchSnapshot();
    await go({ config: { rounds: 1 }, session: { argument_network: { nodes: many(GC_AT - 1), edges: [] } } }); expect(calls('pruneArgumentNetwork')).toEqual([]);
    const lines = (n: number) => ({ transcript: Array.from({ length: n }, (_, i) => say(`s${i}`, 'skeptic', 'x')) });
    await go({ config: { rounds: 1 }, session: lines(9) }); expect(calls('compressContext')).toEqual([]);
    await go({ config: { rounds: 1 }, session: lines(10) }); expect(calls('compressContext')).toEqual([[12]]);
  });
  it('stops when the debate is aborted between rounds', async () => {
    const e = makeLoopEngine({ config: { rounds: 3 } }); let n = 0; e.emitSnapshot = () => { n++; }; e.checkAborted = () => { if (n === 1) throw new Error('aborted'); };
    await expect(runFixedCrossRespond(e)).rejects.toThrow('aborted'); expect(calls('executeTurnWithRetry')).toHaveLength(1); expect(e.session.fixed_rounds_diagnostics).toBeUndefined();
  });
  it('checks for an abort before it announces a round, and again before the gap check', async () => {
    await expect(runFixedCrossRespond(abortAfter(makeLoopEngine({ config: { rounds: 2 } })))).rejects.toThrow('aborted'); expect(h.log).toEqual([]);
    await expect(runFixedCrossRespond(abortAfter(makeLoopEngine({ config: { rounds: 2, gapInjectionRound: 2, perturbation: { inject_at_turn: 1 } } }), 'injectPerturbation'))).rejects.toThrow('aborted');
    expect(steps()).toEqual(['executeTurnWithRetry 1 confrontation', 'injectPerturbation 1']);
  });
});

describe('the adaptive loop', () => {
  const verdict = (action: string, over: object = {}) => ({ action, reason: `because ${action}`, veto_active: false, force_active: false, confidence_deferred: false, components: {}, ...over });
  const phaseState = (over: object = {}) => ({ current_phase: 'confrontation', rounds_in_phase: 0, total_rounds_elapsed: 0, argumentation_exit_threshold: 0.65, concluding_exit_threshold: 0.7, regression_count: 0, veto_history: [], prior_crux_clusters: [], gc_ran_this_phase: false, api_calls_used: 0, ...over });
  const diagnostics = () => ({ total_predicate_evaluations: 0, confidence_deferrals: 0, vetoes_fired: 0, forces_fired: 0, network_size_peak: 0, signal_telemetry: [], phases: [], regressions: [], gc_events: [] });
  const go = async (verdicts: any[], { state = {}, adaptive = {}, ...over }: any = {}) => {
    h.log.length = 0; h.cold.length = 0; h.verdicts = [...verdicts];
    const e = makeLoopEngine({ _adaptiveConfig: { useAdaptiveStaging: true, maxTotalRounds: 12, pacing: 'moderate', ...adaptive }, _signalRegistry: over.signals ?? [], _adaptiveDiagnostics: diagnostics(), _phaseState: phaseState(state), _signalHistory: new Map(), apiCallCount: 7, ...over });
    await runAdaptiveCrossRespond(e); return e;
  };
  const added = (e: any) => e.session.transcript.filter((t: any) => t.metadata && Object.keys(t.metadata).some((k) => k.startsWith('adaptive_')));

  it('moves through the phases until it is told to stop', async () => {
    h.diverse = true;
    const e = await go([verdict('stay', { confidence_deferred: true }), verdict('transition', { new_phase: 'argumentation', veto_active: true }), verdict('stay', { confidence_deferred: true }), verdict('force_transition', { new_phase: 'concluding', force_active: true }), verdict('regress', { components: { other: 1, crux_7: 1, novel_cruxes: 1 } }), verdict('terminate', { force_active: true })],
      { session: { adaptive_staging: {} }, config: { gapInjectionRound: 4, enableProbing: true, probingInterval: 2, perturbation: { inject_at_turn: 3 } } });
    expect({ steps: steps(), progress: loopProgress(), entries: added(e), diagnostics: { ...e.session.adaptive_staging_diagnostics, signal_telemetry: undefined }, state: e._phaseState, midpoint: e._midpointEvalDone }).toMatchSnapshot();
    expect(e.session.adaptive_staging.phase_state).toEqual(e._phaseState); expect(e.session.adaptive_staging_diagnostics.signal_telemetry).toHaveLength(6);
  });
  it('names an unknown crux when a regression gives none, and needs no saved staging', async () => {
    const e = await go([verdict('regress'), verdict('terminate')]); expect(e._adaptiveDiagnostics.regressions).toMatchSnapshot(); expect(e.session.adaptive_staging).toBeUndefined();
  });
  it('records peaks, scores and signals for each round', async () => {
    const signals = [{ id: 'high', enabled: true, compute: () => 9 }, { id: 'low', enabled: true, compute: () => -9 }, { id: 'mid', enabled: true, compute: (c: any) => c.round / 10 }, { id: 'off', enabled: false, compute: () => 1 }, { id: 'bad', enabled: true, compute: () => { throw new Error('x'); } }];
    const round1 = (round: number, n?: number) => say(`p${round}${n}`, 'skeptic', 'x', { metadata: { round, ...(n === undefined ? {} : { extracted_claims_accepted: n }) } });
    const e = await go([verdict('stay'), verdict('terminate')], { signals, session: { convergence_signals: [{ dialectical_engagement: { ratio: 0.9 }, crux_engagement_rate: {} }, { dialectical_engagement: { ratio: 0.6 }, crux_engagement_rate: {} }], transcript: [round1(1, 4), round1(1, 1), round1(1), round1(2, 2), say('m', 'skeptic', 'x', { type: 'system', metadata: { round: 1, extracted_claims_accepted: 50 } })] } });
    expect(Object.fromEntries(e._signalHistory)).toMatchSnapshot();
    expect(e.session.adaptive_staging_diagnostics.signal_telemetry).toMatchSnapshot('telemetry');
  });
  it('scores health from the last signals, turn counts and recent citations', async () => {
    const refs = (id: string, speaker: string, ...nodes: string[]) => say(id, speaker, 'x', { taxonomy_refs: nodes.map(ref) });
    await go([verdict('terminate')], { session: { transcript: [refs('a', 'skeptic', 'old-1'), refs('b', 'skeptic', 'n1'), refs('c', 'accelerationist', 'n1', 'n2'), refs('d', 'system', 'n3'), refs('e', 'moderator'), refs('f', 'guest')] } });
    expect(calls('computeDebateHealthScore')).toEqual([[[], { accelerationist: 1, safetyist: 1, skeptic: 2, guest: 1 }, 4, expect.any(Number)]]); expect(calls('evaluatePhaseTransition')[0][2]).toEqual({ value: 0.5 });
    const signals = Array.from({ length: 5 }, (_, n) => ({ n, dialectical_engagement: { ratio: 0 }, crux_engagement_rate: {} })); await go([verdict('terminate')], { session: { convergence_signals: signals } }); expect((calls('computeDebateHealthScore')[0][0] as any[]).map((x) => x.n)).toEqual([2, 3, 4]);
  });
  it('is cold until each phase has run its minimum', async () => {
    const seen: unknown[] = [];
    for (const current_phase of ['confrontation', 'argumentation', 'concluding']) for (const rounds_in_phase of [0, 1, 2, 3]) { await go([verdict('terminate')], { state: { current_phase, rounds_in_phase } }); seen.push([current_phase, rounds_in_phase, h.cold.slice(-2).map((c: any) => c[2])]); }
    expect(seen).toMatchSnapshot();
  });
  it('prunes a large network once per phase', async () => {
    const big = () => ({ argument_network: { nodes: many(GC_AT), edges: [{ id: 'a' }] } }); const grow = many(GC_AT);
    const e = await go([verdict('stay'), verdict('stay'), verdict('transition', { new_phase: 'argumentation' }), verdict('terminate')], { session: big(), newClaims: grow });
    expect([e._adaptiveDiagnostics.gc_events, e._adaptiveDiagnostics.network_size_peak, loopProgress().filter((m) => m.includes('GC'))]).toMatchSnapshot();
    expect((await go([verdict('terminate')], { session: big(), state: { gc_ran_this_phase: true } }))._adaptiveDiagnostics.gc_events).toEqual([]);
  });
  it('checks for gaps, the midpoint, probes and length by the adaptive length of the debate', async () => {
    const stays = (n: number) => [...Array.from({ length: n - 1 }, () => verdict('stay')), verdict('terminate')]; const only = (re: RegExp) => steps().filter((s) => re.test(s));
    await go(stays(5), { config: { gapInjectionRound: undefined }, adaptive: { maxTotalRounds: 4 } }); expect(only(/Gap|Neutral|executeTurn|compress/)).toMatchSnapshot();
    await go(stays(3), { config: { gapInjectionRound: 2 }, gapInjectionCount: 1, _midpointEvalDone: true }); expect(only(/runGapInjection|Neutral/)).toEqual([]);
    await go(stays(2)); expect(only(/Gap/)).toEqual([]);
    await go(stays(3), { config: { enableProbing: true, probingInterval: 1 } }); expect(only(/Probing/)).toEqual(['runProbingQuestions 1', 'runProbingQuestions 2']);
    for (const config of [{ enableProbing: true }, { probingInterval: 1 }]) { await go(stays(2), { config }); expect(only(/Probing/)).toEqual([]); }
  });
  it('stops when the debate is aborted, before a round or after one', async () => {
    for (const [allowed, turns] of [[0, 0], [3, 1]]) {
      let n = 0; h.log.length = 0; h.verdicts = [verdict('stay')];
      const e = makeLoopEngine({ _adaptiveConfig: { maxTotalRounds: 12, pacing: 'moderate' }, _signalRegistry: [], _adaptiveDiagnostics: diagnostics(), _phaseState: phaseState(), _signalHistory: new Map() });
      e.checkAborted = () => { if (n++ > allowed) throw new Error('aborted'); };
      await expect(runAdaptiveCrossRespond(e)).rejects.toThrow('aborted'); expect(calls('executeTurnWithRetry')).toHaveLength(turns); expect(e.session.adaptive_staging_diagnostics).toBeUndefined();
    }
  });
  it('checks for an abort before it announces a round, and again before the gap check', async () => {
    const start = (config: object, step?: string) => { h.log.length = 0; h.verdicts = [verdict('stay')]; return runAdaptiveCrossRespond(abortAfter(makeLoopEngine({ config, _adaptiveConfig: { maxTotalRounds: 12, pacing: 'moderate' }, _signalRegistry: [], _adaptiveDiagnostics: diagnostics(), _phaseState: phaseState(), _signalHistory: new Map() }), step)); };
    await expect(start({})).rejects.toThrow('aborted'); expect(h.log).toEqual([]);
    await expect(start({ gapInjectionRound: 2 }, 'evaluatePhaseTransition')).rejects.toThrow('aborted'); expect(steps()).toEqual(['executeTurnWithRetry 1 confrontation', 'evaluatePhaseTransition confrontation 1']);
  });
  it('lists every round of the last phase when it stops', async () => {
    const e = await go([verdict('transition', { new_phase: 'argumentation' }), verdict('stay'), verdict('stay'), verdict('terminate')]); expect(e._adaptiveDiagnostics.phases.map((p: any) => p.rounds)).toEqual([[1], [2, 3, 4]]);
  });
});
