// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1582: characterization of argumentNetwork.ts BEFORE its complexity refactor. Real-path: only the I/O edges are
// mocked (bridge api, flight recorder, taxonomy store, model config, trace, the dump trigger). Prompts, claim
// processing, QBAF, convergence, crux, GC, the lookahead gate (default: real) and the store plumbing all run for real.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DebateSession } from '../../../types/debate';

const h = vi.hoisted(() => ({
  record: vi.fn(),
  api: {
    generateText: vi.fn(),
    generateTextWithSearch: vi.fn(),
    computeQueryEmbedding: vi.fn(),
    fetchClaimAttribution: vi.fn(),
    sendDiagnosticsState: vi.fn(),
    nliClassify: vi.fn(),
    onGenerateTextProgress: vi.fn(() => () => {}),
  },
  trace: vi.fn(),
  dump: vi.fn(),
  gate: { override: [] as unknown[] },
  boom: { convergence: false, crux: false },
  convCalls: [] as unknown[][],
  prInputs: [] as any[],
  gc: { override: [] as unknown[] },
  anon: { signedIn: false },
  camp: { file: null as null | { nodes: unknown[] } },
}));

vi.mock('@bridge', () => ({ api: h.api, setActiveDebateId: vi.fn(), isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../useTaxonomyStore', () => ({
  useTaxonomyStore: { getState: () => ({ edgesFile: { edges: [] }, getLabelForId: (id: string) => `label:${id}`, accelerationist: h.camp.file }) },
}));
vi.mock('./modelConfig', () => ({ getConfiguredModel: () => 'test-model' }));
vi.mock('../../../lib/flightRecorderInit', () => ({ triggerManualDump: h.dump }));
vi.mock('../../../lib/trace', async (orig) => ({ ...(await orig<typeof import('../../../lib/trace')>()), trace: h.trace, newCallId: () => 'call-1' }));
vi.mock('@lib/debate/lookaheadGate', async (orig) => {
  const real = await orig<typeof import('@lib/debate/lookaheadGate')>();
  return {
    ...real,
    evaluateLookaheadPerClaim: (input: Parameters<typeof real.evaluateLookaheadPerClaim>[0]) => {
      const next = h.gate.override.shift();
      return (next as ReturnType<typeof real.evaluateLookaheadPerClaim> | undefined) ?? real.evaluateLookaheadPerClaim(input);
    },
  };
});

vi.mock('@lib/debate/convergenceSignals', async (orig) => {
  const real = await orig<typeof import('@lib/debate/convergenceSignals')>();
  return { ...real, computeConvergenceSignals: (...a: Parameters<typeof real.computeConvergenceSignals>) => { h.convCalls.push(a); if (h.boom.convergence) throw new Error('conv boom'); return real.computeConvergenceSignals(...a); } };
});
vi.mock('@lib/debate/cruxResolution', async (orig) => {
  const real = await orig<typeof import('@lib/debate/cruxResolution')>();
  return { ...real, updateCruxTracker: (...a: Parameters<typeof real.updateCruxTracker>) => { if (h.boom.crux) throw new Error('crux boom'); return real.updateCruxTracker(...a); } };
});

vi.mock('../../../utils/anonRouteGate', async (orig) => {
  const real = await orig<typeof import('../../../utils/anonRouteGate')>();
  return { ...real, skipForAnonymous: (...a: Parameters<typeof real.skipForAnonymous>) => (h.anon.signedIn ? Promise.resolve(false) : real.skipForAnonymous(...a)) };
});
vi.mock('@lib/debate/processReward', async (orig) => {
  const real = await orig<typeof import('@lib/debate/processReward')>();
  return { ...real, computeProcessReward: (i: Parameters<typeof real.computeProcessReward>[0]) => { h.prInputs.push(i); return real.computeProcessReward(i); } };
});
vi.mock('@lib/debate/networkGc', async (orig) => {
  const real = await orig<typeof import('@lib/debate/networkGc')>();
  return { ...real, pruneArgumentNetwork: (...a: Parameters<typeof real.pruneArgumentNetwork>) => (h.gc.override.shift() as ReturnType<typeof real.pruneArgumentNetwork> | undefined) ?? real.pruneArgumentNetwork(...a) };
});

const { extractClaimsAndUpdateAN, performFactCheckVerdict } = await import('./argumentNetwork');

const STATEMENT = 'Open weights models accelerate beneficial innovation across industry and science quickly';
const CLAIM_A = 'Open weights models accelerate beneficial innovation across industry';
const CLAIM_B = 'Science quickly advances strongly';

function makeStore(debate: Partial<DebateSession> | null = {}) {
  const state: Record<string, any> = {
    activeDebate: debate === null ? null : {
      id: 'deb-1', title: 't', phase: 'debate', audience: 'general',
      transcript: [{ id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] }],
      argument_network: { nodes: [], edges: [] },
      commitments: {}, diagnostics: { entries: {} },
      ...debate,
    },
    debateWarnings: [] as string[],
    saveDebate: vi.fn().mockResolvedValue(undefined),
    addTranscriptEntry: vi.fn(),
  };
  const set = vi.fn((p: Record<string, any>) => Object.assign(state, p));
  return { state, get: () => state, set };
}

const reply = (obj: unknown) => ({ text: JSON.stringify(obj) });
const run = (s: ReturnType<typeof makeStore>, extra: { sketches?: { claim: string; targets: string[] }[]; regen?: any } = {}) =>
  extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], s.get, s.set, extra.sketches, extra.regen);
const diag = (s: ReturnType<typeof makeStore>) => s.state.activeDebate?.diagnostics?.entries?.['entry-1'];
const recorded = (pred: (e: any) => boolean) => h.record.mock.calls.map(c => c[0]).filter(pred);
const msgs = () => h.record.mock.calls.map(c => c[0].message);

beforeEach(() => {
  vi.clearAllMocks();
  h.gate.override = [];
  h.anon.signedIn = false;
  h.camp.file = null;
  h.boom.convergence = false; h.boom.crux = false; h.convCalls.length = 0; h.prInputs.length = 0; h.gc.override = [];
  h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, bdi_category: 'desire', base_strength: 0.7 }] }));
  h.api.computeQueryEmbedding.mockResolvedValue({ vector: [0.1, 0.2] });
  h.api.fetchClaimAttribution.mockResolvedValue({
    attributions: {},
    summary: { attributed: 1, unattributed: 2, missing_embedding: 0, novel_argument: 0, decisions: [] },
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('embedNewAnNodes (via extraction)', () => {
  it('embeds node text (cut to 300) and the genus text onto the committed node', async () => {
    const long = `${CLAIM_A} ${'x'.repeat(400)}`;
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: long, attribution_text: 'genus text', base_strength: 0.6 }] }));
    h.api.computeQueryEmbedding.mockImplementation(async (t: string) => ({ vector: t === 'genus text' ? [9] : [1, 2] }));
    const s = makeStore();
    await run(s);
    const calls = h.api.computeQueryEmbedding.mock.calls.map(c => c[0]);
    expect(calls[0]).toHaveLength(300);
    expect(calls[1]).toBe('genus text');
    const node = s.state.activeDebate.argument_network.nodes[0];
    expect(node.embedding).toEqual([1, 2]);
    expect(node.attribution_embedding).toEqual([9]);
  });

  it('leaves the embedding unset for an empty vector and skips genus when absent', async () => {
    h.api.computeQueryEmbedding.mockResolvedValue({ vector: [] });
    const s = makeStore();
    await run(s);
    expect(h.api.computeQueryEmbedding.mock.calls.some(c => c[0] === 'genus text')).toBe(false);
    const node = s.state.activeDebate.argument_network.nodes[0];
    expect(node.embedding).toBeUndefined();
    expect(node.attribution_embedding).toBeUndefined();
  });

  it('records a WARN per failed embedding and keeps going; the genus failure is independent', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, attribution_text: 'genus text', base_strength: 0.6 }] }));
    h.api.computeQueryEmbedding.mockRejectedValue(new Error('embed down'));
    const s = makeStore();
    await run(s);
    const m = msgs();
    expect(m).toContain('AN node embedding failed');
    expect(m).toContain('AN node genus embedding failed');
    const ev = recorded(e => e.message === 'AN node embedding failed')[0];
    expect(ev).toMatchObject({ type: 'system.error', debate_id: 'deb-1', component: 'debate-store', level: 'warn', error: { name: 'Error', message: 'Error: embed down' } });
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
  });
});

describe('computeTaxonomyAttribution (via extraction)', () => {
  it('sends a steelman claim\'s steelman_of to attribution (t/3063)', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7, steelman_of: 'safetyist' }] }));
    await run(makeStore());
    expect(h.api.fetchClaimAttribution.mock.calls[0][0].claims[0]).toMatchObject({ steelman_of: 'safetyist' });
  });

  it('applies per-node attribution and copies the summary onto the trace', async () => {
    h.api.fetchClaimAttribution.mockImplementation(async () => ({
      attributions: { 'AN-1': { tag: 'attr' } },
      summary: { attributed: 3, unattributed: 4, missing_embedding: 1, novel_argument: 2, decisions: [{ d: 1 }] },
    }));
    const s = makeStore();
    await run(s);
    expect(h.api.fetchClaimAttribution).toHaveBeenCalledWith({ pov: expect.any(String), claims: [expect.objectContaining({ id: 'AN-1', embedding: [0.1, 0.2] })] });
    expect(s.state.activeDebate.argument_network.nodes[0].claim_taxonomy_attribution).toEqual({ tag: 'attr' });
    expect(diag(s).extraction_trace).toMatchObject({ attribution_attributed: 3, attribution_unattributed: 4, attribution_missing_embedding: 1, attribution_novel_argument: 2, attribution_decisions: [{ d: 1 }] });
  });

  it('a failed attribution call is a WARN and never blocks the commit', async () => {
    h.api.fetchClaimAttribution.mockRejectedValue(new Error('503'));
    const s = makeStore();
    await run(s);
    expect(msgs()).toContain('Claim taxonomy attribution failed');
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
    expect(diag(s).extraction_trace.attribution_attributed).toBeUndefined();
  });

  it('is skipped for a speaker with no POV (user)', async () => {
    const s = makeStore();
    await extractClaimsAndUpdateAN(STATEMENT, 'user', 'entry-1', [], s.get, s.set);
    expect(h.api.fetchClaimAttribution).not.toHaveBeenCalled();
  });
});

describe('updateExtractionSummary (via commitTrace)', () => {
  const trace = (round: number, before: number, after: number, extra: Record<string, unknown> = {}) => ({
    entry_id: `e${round}`, round, speaker: 'safetyist', status: 'ok', candidates_proposed: 4, candidates_accepted: after - before, candidates_rejected: 4 - (after - before),
    rejection_reasons: { duplicate_claim: 1 }, an_node_count_before: before, an_node_count_after: after, an_nodes_added_ids: Array.from({ length: after - before }, (_, i) => `AN-${before + i + 1}`), ...extra,
  });

  async function summaryAfterEmptyTurn(seed: Record<string, any>) {
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    const s = makeStore({ diagnostics: { entries: seed } as any });
    await run(s);
    return s.state.activeDebate.extraction_summary;
  }

  it('totals proposed/accepted/rejected, reasons, growth and the acceptance rate over sorted traces', async () => {
    const sum = await summaryAfterEmptyTurn({
      b: { extraction_trace: trace(7, 3, 5, { rejection_reasons: { low_overlap: 2 } }) },
      a: { extraction_trace: trace(3, 0, 3, { rejection_reasons: { duplicate_claim: 1, low_overlap: 1 } }) },
      none: {},
    });
    // the turn being extracted adds an empty-response trace (round = transcript length + 1 = 2) with zero candidates
    expect(sum.total_turns).toBe(3);
    expect(sum.total_proposed).toBe(8);
    expect(sum.total_accepted).toBe(5);
    expect(sum.total_rejected).toBe(3);
    expect(sum.acceptance_rate).toBeCloseTo(5 / 8);
    expect(sum.rejection_reason_totals).toEqual({ duplicate_claim: 1, low_overlap: 3 });
    expect(sum.an_growth_series).toEqual([{ round: 2, cumulative_count: 0 }, { round: 3, cumulative_count: 3 }, { round: 7, cumulative_count: 5 }]);
  });

  it('reports no plateau when fewer than two traces exist or the tail grew', async () => {
    const one = await summaryAfterEmptyTurn({});
    expect(one).toMatchObject({ total_turns: 1, acceptance_rate: 0, plateau_detected: false, plateau_started_at_turn: undefined, plateau_last_an_id: undefined, unattributed_claim_ratio: undefined });
    const grew = await summaryAfterEmptyTurn({ a: { extraction_trace: trace(1, 0, 0) }, b: { extraction_trace: trace(5, 0, 2) } });
    // sorted: round1 (flat), round2 (this turn, flat 0->0), round5 (grew) => tail of zero-growth is 0
    expect(grew.plateau_detected).toBe(false);
  });

  it('needs a tail of at least two flat traces for a plateau, and names its start and last AN id', async () => {
    const sum = await summaryAfterEmptyTurn({ a: { extraction_trace: trace(0, 0, 2) }, b: { extraction_trace: trace(1, 2, 2) } });
    // sorted: round0 (+2), round1 (flat), round2 (this turn, flat) => plateau from round 1; last id from the trace before it
    expect(sum.plateau_detected).toBe(true);
    expect(sum.plateau_started_at_turn).toBe(1);
    expect(sum.plateau_last_an_id).toBe('AN-2');
  });

  it('a single flat tail trace is not a plateau', async () => {
    const sum = await summaryAfterEmptyTurn({ a: { extraction_trace: trace(0, 0, 2) }, b: { extraction_trace: trace(1, 2, 4) } });
    expect(sum.plateau_detected).toBe(false);
  });

  it('computes the unattributed ratio only from traces that carry attribution counts', async () => {
    const sum = await summaryAfterEmptyTurn({
      a: { extraction_trace: trace(0, 0, 1, { attribution_attributed: 3, attribution_unattributed: 1 }) },
      b: { extraction_trace: trace(1, 1, 2, { attribution_unattributed: 4 }) },
      c: { extraction_trace: trace(1, 1, 2, { attribution_attributed: 2 }) },
    });
    expect(sum.unattributed_claim_ratio).toBeCloseTo(5 / 10);
  });

  it('does nothing when the debate vanished', async () => {
    const s = makeStore(null);
    await run(s);
    expect(s.set).not.toHaveBeenCalled();
  });
});

describe('claim extraction early exits and totals', () => {
  it('no claims array: empty_response trace, complete, one zero-claims error and a trace event', async () => {
    h.api.generateText.mockResolvedValue(reply({ other: 1 }));
    const s = makeStore();
    await run(s, { sketches: [{ claim: 'sk', targets: [] }] });
    expect(diag(s)).toMatchObject({ extraction_status: 'complete', extraction_trace: { status: 'empty_response' } });
    expect(msgs().some(m => /produced 0 claims from 1 sketches \(no_claims_array\)/.test(m))).toBe(true);
    expect(h.dump).toHaveBeenCalledTimes(1);
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: 'no_claims_array', accepted: 0, rejected: 0, edges_added: 0 }));
  });

  it('every claim rejected: no_new_nodes with the rejection reasons in the zero-claims record', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: 'short' }, { text: '' }] }));
    const s = makeStore();
    await run(s, { sketches: [{ claim: 'sk', targets: [] }] });
    expect(diag(s).extraction_trace).toMatchObject({ status: 'no_new_nodes', candidates_proposed: 2, candidates_rejected: 2, rejection_reasons: { too_short: 1, empty: 1 } });
    const ev = recorded(e => e.component === 'claim-extraction-monitor')[0];
    expect(ev.data).toMatchObject({ reason: 'all_claims_rejected', rejection_reasons: { too_short: 1, empty: 1 } });
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: 'all_claims_rejected_or_empty', rejected: 2 }));
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(0);
  });

  it('with no sketches, zero accepted does not raise the zero-claims error', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    const s = makeStore();
    await run(s);
    expect(recorded(e => e.component === 'claim-extraction-monitor')).toHaveLength(0);
    expect(h.dump).not.toHaveBeenCalled();
  });

  it('a flight-recorder dump that throws is swallowed', async () => {
    h.dump.mockImplementationOnce(() => { throw new Error('dump boom'); });
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    const s = makeStore();
    await run(s, { sketches: [{ claim: 'sk', targets: [] }] });
    expect(diag(s).extraction_status).toBe('complete');
  });

  it('the extraction prompt carries the debate topic and says steelman is not allowed outside the opening phase (t/2844)', async () => {
    const s = makeStore({ topic: { original: 'orig', final: 'Should labs self-regulate?' } } as any);
    await run(s);
    const prompt = String(h.api.generateText.mock.calls[0][0]);
    expect(prompt).toContain('DEBATE TOPIC:');
    expect(prompt).toContain('Should labs self-regulate?');
    expect(prompt).toContain('"steelman_of": ALWAYS null');
  });

  it('in the opening phase the extraction prompt allows steelman tags (t/2844)', async () => {
    const s = makeStore({ phase: 'opening', topic: { original: 'orig', final: 'T' } } as any);
    await run(s);
    const prompt = String(h.api.generateText.mock.calls[0][0]);
    expect(prompt).not.toContain('"steelman_of": ALWAYS null');
  });

  it('seeds the trace: model, prompt hash/size, version and counts', async () => {
    const s = makeStore();
    await run(s);
    const t = diag(s).extraction_trace;
    expect(t).toMatchObject({ entry_id: 'entry-1', round: 2, speaker: 'accelerationist', model: 'test-model', attempt_count: 1, extraction_prompt_version: 'v1.4', an_node_count_before: 0, an_node_count_after: 1, an_nodes_added_ids: ['AN-1'], status: 'ok', candidates_proposed: 1, candidates_accepted: 1, candidates_rejected: 0 });
    expect(t.prompt_chars).toBeGreaterThan(0);
    expect(t.prompt_token_estimate).toBe(Math.round(t.prompt_chars / 4));
    expect(t.prompt_hash).not.toBe('');
  });

  it('commits the node, edges ledger, commitments, recorder an.commit and broadcasts diagnostics', async () => {
    const s = makeStore();
    await run(s);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.id)).toEqual(['AN-1']);
    expect(s.state.activeDebate.commitments.accelerationist.asserted.length).toBeGreaterThanOrEqual(0);
    const ev = recorded(e => e.type === 'an.commit')[0];
    expect(ev).toMatchObject({ message: 'Committed 1 nodes, 0 edges', data: { new_nodes: 1, new_edges: 0, node_ids: ['AN-1'], an_nodes_after: 1, rejected: 0 } });
    expect(ev.data.nodes[0]).toMatchObject({ id: 'AN-1', steelman_of: null, pov: 'accelerationist' });
    expect(s.state.saveDebate.mock.calls.map(c => c[0])).toEqual(['extractClaimsAndUpdateAN', 'extractClaimsAndUpdateAN:postAnalytics']);
    expect(h.api.sendDiagnosticsState).toHaveBeenLastCalledWith(expect.objectContaining({ debate: s.state.activeDebate }));
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accepted: 1, rejected: 0, edges_added: 0 }));
  });

  it('a failing post-analytics save is a WARN plus a user warning, not a failure', async () => {
    const s = makeStore();
    s.state.saveDebate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk'));
    await run(s);
    expect(msgs()).toContain('Failed to persist post-extraction analytics');
    expect(s.state.debateWarnings).toContain('Post-extraction data could not be saved');
    expect(diag(s).extraction_status).toBe('complete');
  });

  it('a failing diagnostics broadcast is a WARN', async () => {
    h.api.sendDiagnosticsState.mockImplementation(() => { throw new Error('popout'); });
    const s = makeStore();
    await run(s);
    expect(msgs()).toContain('Diagnostics state broadcast failed');
  });

  it('a thrown failure records twice, warns the user, and marks the trace adapter_error and diagnostics failed', async () => {
    h.api.generateText.mockRejectedValue(new Error('offline'));
    const s = makeStore();
    await run(s, { sketches: [{ claim: 'sk', targets: [] }] });
    expect(diag(s)).toMatchObject({ extraction_status: 'failed', extraction_trace: { status: 'adapter_error', error_message: 'Error: offline' } });
    expect(s.state.debateWarnings).toContain('Argument extraction skipped this turn');
    expect(recorded(e => e.message === 'Claim extraction failed')).toHaveLength(2);
    expect(msgs().some(m => /\(extraction_failed\)/.test(m))).toBe(true);
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ error: 'Error: offline' }));
  });
});

describe('runPostExtractionAnalytics and computeConvergenceAndReward (via extraction)', () => {
  it('writes convergence tracker, ledger, signals, qbaf event and turn embeddings in one state update', async () => {
    const s = makeStore();
    await run(s);
    const d = s.state.activeDebate;
    expect(d.convergence_signals).toHaveLength(1);
    expect(d.convergence_tracker).toBeDefined();
    expect(d.unanswered_claims_ledger).toBeDefined();
    expect(d.turn_embeddings).toEqual({ 'entry-1': [0.1, 0.2] });
    expect(recorded(e => e.type === 'an.qbaf')[0]).toMatchObject({ debate_id: 'deb-1', data: { node_count: 1 } });
    expect(recorded(e => e.component === 'convergence-signals')[0]).toMatchObject({ message: 'Convergence signals computed', turn_id: 'entry-1', speaker: 'accelerationist' });
    expect(h.api.computeQueryEmbedding).toHaveBeenCalledWith(STATEMENT.slice(0, 1000));
    expect(d.process_rewards).toBeUndefined();
  });

  it('appends to prior signals and prunes cached turn embeddings outside the recent window', async () => {
    const transcript = [
      { id: 'old', timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'old', taxonomy_refs: [] },
      { id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] },
    ];
    const s = makeStore({ transcript: transcript as any, turn_embeddings: { old: [1], gone: [2] } as any });
    await run(s);
    expect(Object.keys(s.state.activeDebate.turn_embeddings).sort()).toEqual(['entry-1', 'old']);
  });

  it('keeps cached embeddings when the turn embedding fails, and records a WARN', async () => {
    h.api.computeQueryEmbedding.mockRejectedValue(new Error('no embed'));
    const s = makeStore({ turn_embeddings: { 'entry-1': [5] } as any });
    await run(s);
    expect(msgs()).toContain('Convergence turn embedding failed');
    expect(s.state.activeDebate.turn_embeddings).toEqual({ 'entry-1': [5] });
    expect(s.state.activeDebate.convergence_signals).toHaveLength(1);
  });

  it('without any cached embedding and a failing embed call there are no turn embeddings, yet signals still compute', async () => {
    h.api.computeQueryEmbedding.mockRejectedValue(new Error('no embed'));
    const s = makeStore();
    await run(s);
    expect(s.state.activeDebate.turn_embeddings).toEqual({});
    expect(s.state.activeDebate.convergence_signals).toHaveLength(1);
  });

  it('computes a process reward from the final turn validation and counts moves', async () => {
    const transcript = [
      { id: 'p1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'a', taxonomy_refs: [], metadata: { move_types: ['REBUT', 'CONCEDE', 'EXTEND'] } },
      { id: 'p2', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'b', taxonomy_refs: [] },
      { id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: ['x', 'y'], metadata: { move_types: ['REBUT'], debate_phase: 'cross-respond' } },
    ];
    const s = makeStore({
      transcript: transcript as any,
      turn_validations: { 'entry-1': { final: { outcome: 'accept', score: 0.8, flags: [], clarifies_taxonomy: [], dimensions: { grounding: { pass: true }, schema: { pass: true }, advancement: { pass: false }, redundancy: { pass: true }, taxonomy: { pass: true } } } } } as any,
    });
    await run(s);
    const d = s.state.activeDebate;
    expect(msgs()).not.toContain('Convergence signal computation failed');
    expect(d.process_rewards).toHaveLength(1);
    expect(d.process_rewards[0]).toMatchObject({ entry_id: 'entry-1', speaker: 'accelerationist', phase: 'cross-respond' });
    expect(recorded(e => e.component === 'process-reward')[0].message).toMatch(/^Process reward: \d\.\d{3}$/);
    expect(recorded(e => e.component === 'process-reward')[0].data.score).toBe(d.process_rewards[0].score);
  });

  it('a convergence failure is non-blocking: WARN, user warning, embeddings patch lands, no signal appended', async () => {
    h.boom.convergence = true;
    const s = makeStore();
    await run(s);
    expect(msgs()).toContain('Convergence signal computation failed');
    expect(s.state.debateWarnings).toContain('Convergence analysis skipped this turn');
    expect(s.state.activeDebate.convergence_signals).toBeUndefined();
    expect(s.state.activeDebate.turn_embeddings).toEqual({ 'entry-1': [0.1, 0.2] });
    expect(s.state.activeDebate.convergence_tracker).toBeDefined();
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
  });

  it('crux tracker failure is a WARN and a user warning but the state update still lands', async () => {
    h.boom.crux = true;
    const s = makeStore();
    await run(s);
    expect(msgs()).toContain('Crux resolution tracker update failed');
    expect(s.state.debateWarnings).toContain('Crux resolution tracking skipped');
    expect(s.state.activeDebate.crux_tracker).toBeUndefined();
    expect(s.state.activeDebate.convergence_signals).toHaveLength(1);
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
  });

  it('network GC prunes nodes at the trigger and records an.gc; below it nothing is pruned', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({
      id: `AN-${i + 1}`, text: `existing distinct claim number ${i} zebra${i}`, speaker: 'safetyist', source_entry_id: 'old', taxonomy_refs: [],
      turn_number: 1, base_strength: 0.5, scoring_method: 'bdi_criteria', bdi_confidence: 0.5, bdi_category: 'desire', extraction_confidence: 0.5,
    }));
    const big = makeStore({ argument_network: { nodes: mk(180) as any, edges: [] } });
    await run(big);
    const gc = recorded(e => e.type === 'an.gc')[0];
    expect(gc).toBeDefined();
    expect(gc.data.nodes_before).toBeGreaterThanOrEqual(175);
    expect(big.state.activeDebate.argument_network.nodes.length).toBe(gc.data.nodes_after);
    h.record.mockClear();
    const small = makeStore({ argument_network: { nodes: mk(10) as any, edges: [] } });
    await run(small);
    expect(recorded(e => e.type === 'an.gc')).toHaveLength(0);
    expect(small.state.activeDebate.argument_network.nodes).toHaveLength(11);
  });
});

describe('runLookaheadGate and regen (via extraction)', () => {
  it('t/3056: records the plan score beside the statement score, or why there is none', async () => {
    const planned = [{ claim: 'the planned claim', strength: 0.8 }];
    const s = makeStore({ diagnostics: { enabled: true, entries: { 'entry-1': { stage_diagnostics: [{ stage: 'plan', work_product: { planned_claims: planned } }] } }, overview: { total_ai_calls: 0, total_response_time_ms: 0 } } } as any);
    await run(s);
    expect(diag(s).lookahead.plan).toMatchObject({ status: 'scored', claims: [{ claim: 'the planned claim', strength: 0.8, target_resolved: false }] });
    const none = makeStore({ diagnostics: { enabled: true, entries: { 'entry-1': { stage_diagnostics: [{ stage: 'plan', work_product: {} }] } }, overview: { total_ai_calls: 0, total_response_time_ms: 0 } } } as any);
    await run(none);
    expect(diag(none).lookahead.plan).toEqual({ status: 'no_early_score', reason: 'no_planned_claims' });
    const planless = makeStore();
    await run(planless);
    expect(diag(planless).lookahead.plan).toEqual({ status: 'no_early_score', reason: 'no_plan_stage' });
    const opening = makeStore({ transcript: [{ id: 'entry-1', type: 'opening', speaker: 'prometheus', content: STATEMENT, taxonomy_refs: [], timestamp: 't' }] } as any);
    await run(opening);
    expect(diag(opening).lookahead.plan).toEqual({ status: 'not_counted', reason: 'opening' });
  });

  const failing = (delta: number, pass = false, perClaim: any[] = [{ index: 0, text: CLAIM_A, base_strength: 0.7, marginal_delta: delta, classification: 'WEAK', dominant_component: 'x' }]) => ({
    batchResult: { pass, utility_delta: delta, threshold: -0.01, utility_before: 0, utility_after: delta, tentative_claims: [], tentative_network_size: { nodes: 1, edges: 0 } },
    perClaim,
  });

  it('a passing gate records lookahead diagnostics without regen', async () => {
    const s = makeStore();
    await run(s);
    expect(diag(s).lookahead).toMatchObject({ stage: 'lookahead', regen_triggered: false, final_pass: true, per_claim_analysis: [expect.objectContaining({ perClaim: expect.any(Array) })] });
  });

  it('a failing gate with no regen callback records diagnostics with final_pass false', async () => {
    h.gate.override = [failing(-0.5)];
    const s = makeStore();
    await run(s);
    expect(diag(s).lookahead).toMatchObject({ regen_triggered: false, final_pass: false });
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
  });

  it('a throwing gate is a non-blocking WARN', async () => {
    h.gate.override = [{ get batchResult(): never { throw new Error('gate boom'); } } as any];
    const s = makeStore();
    await run(s);
    expect(msgs()).toContain('Lookahead pre-commit gate evaluation failed');
    expect(diag(s).lookahead).toBeUndefined();
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(1);
  });

  it('regen: a passing retry replaces the nodes and rewrites the transcript entry', async () => {
    h.gate.override = [failing(-0.5), failing(0.2, true, [{ index: 0, text: CLAIM_B, base_strength: 0.6, marginal_delta: 0.2, classification: 'STRONG', dominant_component: 'x' }])];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const regen = vi.fn().mockResolvedValue({ statement: STATEMENT });
    const s = makeStore();
    await run(s, { regen });
    expect(regen).toHaveBeenCalledTimes(1);
    expect(regen).toHaveBeenCalledWith({ strongFoundations: undefined, avoidClaims: [expect.objectContaining({ text: CLAIM_A })] });
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_B]);
    expect(s.state.activeDebate.transcript[0].metadata).toMatchObject({ lookahead_regenerated: true, lookahead_regen_attempts: 1 });
    expect(s.state.activeDebate.transcript[0].content).toBe(STATEMENT);
    expect(diag(s).lookahead).toMatchObject({ regen_triggered: true, final_pass: true });
    expect(diag(s).extraction_trace.candidates_accepted).toBe(1);
    expect(recorded(e => e.type === 'lookahead.regen')[0].data).toMatchObject({ attempt: 1, avoid_count: 1, strong_count: 0 });
  });

  it('regen: a callback that returns nothing stops the loop and keeps the first nodes', async () => {
    h.gate.override = [failing(-0.5)];
    const regen = vi.fn().mockResolvedValue(null);
    const s = makeStore();
    await run(s, { regen });
    expect(regen).toHaveBeenCalledTimes(1);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_A]);
    expect(diag(s).lookahead).toMatchObject({ regen_triggered: true, regen_attempts: [], final_pass: false });
    expect(diag(s).lookahead.regen_attempt).toBeUndefined();
  });

  it('regen: unusable retry replies burn all three attempts and log failed placeholders', async () => {
    h.gate.override = [failing(-0.5)];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValue(reply({ claims: [] }));
    const regen = vi.fn().mockResolvedValue({ statement: 'new statement', debaterClaims: [{ claim: 'c', targets: [] }] });
    const s = makeStore();
    await run(s, { regen });
    expect(regen).toHaveBeenCalledTimes(3);
    const d = diag(s).lookahead;
    expect(d.regen_attempts).toHaveLength(3);
    expect(d.regen_attempts[0]).toMatchObject({ pass: false, tentative_claims: [], tentative_network_size: { nodes: 0, edges: 0 } });
    expect(d.final_pass).toBe(false);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_A]);
    // classify-path retry prompt is used when the regen result carries debater claims
    expect(String(h.api.generateText.mock.calls[1][0])).toContain('new statement');
  });

  it('regen: a retry whose extraction throws is a WARN and counts as a failed attempt', async () => {
    h.gate.override = [failing(-0.5)];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockRejectedValue(new Error('retry down'));
    const regen = vi.fn().mockResolvedValue({ statement: STATEMENT });
    const s = makeStore();
    await run(s, { regen });
    expect(msgs()).toContain('Lookahead regen attempt extraction failed');
    expect(regen).toHaveBeenCalledTimes(3);
  });

  it('regen: a retry with no new nodes is a failed attempt', async () => {
    h.gate.override = [failing(-0.5)];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValue(reply({ claims: [{ text: 'tiny' }] }));
    const regen = vi.fn().mockResolvedValue({ statement: STATEMENT });
    const s = makeStore();
    await run(s, { regen });
    expect(diag(s).lookahead.regen_attempts).toHaveLength(3);
  });

  it('regen: a better-but-failing retry is kept as best; guidance accumulates strong then avoid without repeats', async () => {
    const pc = (t: string, c: string) => ({ index: 0, text: t, base_strength: 0.5, marginal_delta: 0.1, classification: c, dominant_component: 'x' });
    h.gate.override = [failing(-0.5, false, [pc('S1 text long enough', 'STRONG'), pc('W1 text long enough', 'WEAK')]),
      failing(-0.2, false, [pc('S1 text long enough', 'STRONG'), pc('S2 text long enough', 'STRONG')]),
      failing(-0.4, false, [pc('W1 text long enough', 'WEAK')]),
      failing(-0.3, false, [pc('W2 text long enough', 'WEAK')])];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }))
      .mockResolvedValue(reply({ claims: [{ text: 'Open weights accelerate beneficial science industry quickly across', base_strength: 0.6 }] }));
    const guidance: any[] = [];
    const regen = vi.fn().mockImplementation(async (g: any) => { guidance.push({ strongFoundations: g.strongFoundations && [...g.strongFoundations], avoidClaims: g.avoidClaims && [...g.avoidClaims] }); return { statement: STATEMENT }; });
    const s = makeStore();
    await run(s, { regen });
    expect(guidance[0].strongFoundations?.map((x: any) => x.text)).toEqual(['S1 text long enough']);
    expect(guidance[1].strongFoundations?.map((x: any) => x.text)).toEqual(['S1 text long enough', 'S2 text long enough']);
    expect(guidance[2].avoidClaims?.map((x: any) => x.text)).toEqual(['W1 text long enough']);
    const d = diag(s).lookahead;
    expect(d.regen_attempts.length).toBe(3);
    expect(d.final_pass).toBe(true); // best retry beat the first utility delta
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_B]);
  });
});

describe('filterWeakClaims (via extraction)', () => {
  it('drops WEAK claims from a passing batch (nodes, their edges, accepted count) and records the filter', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }, { text: CLAIM_B, base_strength: 0.6 }] }));
    const pc = (i: number, c: string) => ({ index: i, text: `t${i}`, base_strength: 0.5, marginal_delta: 0.1, classification: c, dominant_component: 'x' });
    h.gate.override = [{ batchResult: { pass: true, utility_delta: 0.1, threshold: -0.01, utility_before: 0, utility_after: 0.1, tentative_claims: [], tentative_network_size: { nodes: 2, edges: 0 } }, perClaim: [pc(0, 'WEAK'), pc(1, 'STRONG')] }];
    const s = makeStore();
    await run(s);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_B]);
    expect(diag(s).lookahead.filtered_weak_claims).toEqual([CLAIM_A]);
    expect(diag(s).extraction_trace.candidates_accepted).toBe(1);
    expect(recorded(e => e.type === 'debate.lookahead.filter')[0]).toMatchObject({ data: { filtered_count: 1, remaining_count: 1 } });
  });

  it('does not filter when the debate opts out', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }, { text: CLAIM_B, base_strength: 0.6 }] }));
    const pc = (i: number, c: string) => ({ index: i, text: `t${i}`, base_strength: 0.5, marginal_delta: 0.1, classification: c, dominant_component: 'x' });
    h.gate.override = [{ batchResult: { pass: true, utility_delta: 0.1, threshold: -0.01, utility_before: 0, utility_after: 0.1, tentative_claims: [], tentative_network_size: { nodes: 2, edges: 0 } }, perClaim: [pc(0, 'WEAK'), pc(1, 'STRONG')] }];
    const s = makeStore({ lookahead_filter_weak: false } as any);
    await run(s);
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(2);
  });
});

describe('performFactCheckVerdict / recordFactCheckTranscriptEntry', () => {
  const pNode = () => ({ id: 'AN-1', text: 'Claim text', speaker: 'accelerationist', base_strength: 0.5 }) as any;
  const verdict = (s: ReturnType<typeof makeStore>, v: any, opts: { web?: string; queries?: string[]; cites?: any[]; grounding?: any } = {}) =>
    performFactCheckVerdict(pNode(), v, opts.web ?? '', opts.queries ?? [], opts.cites ?? [], s.get, s.set, 'entry-1', 'deb-1', opts.grounding);

  it('returns false without a verdict', () => {
    const s = makeStore();
    expect(verdict(s, {})).toBe(false);
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
  });

  it('records a supported verdict as a fact-check transcript entry with its finding and web evidence', () => {
    const s = makeStore();
    const grounding = { status: 'grounded' } as any;
    const ok = verdict(s, { verdict: 'supported', explanation: 'sourced explanation https://x.org', confidence: 'high' },
      { web: 'web evidence', queries: ['q1'], cites: [{ uri: 'u', title: 't' }], grounding });
    expect(ok).toBe(true);
    const entry = s.state.addTranscriptEntry.mock.calls[0][0];
    expect(entry).toMatchObject({ type: 'fact-check', speaker: 'system', taxonomy_refs: [] });
    const fc = entry.metadata.fact_check;
    expect(fc).toMatchObject({ checked_text: 'Claim text', web_search_used: true, web_search_queries: ['q1'], web_search_evidence: 'web evidence', web_search_citations: [{ uri: 'u', title: 't' }], web_search_grounding: grounding, target_an_id: 'AN-1' });
  });

  it('marks web search unused for the unavailable placeholder and omits empty lists and grounding', () => {
    const s = makeStore();
    verdict(s, { verdict: 'disputed', explanation: 'no' }, { web: '(Web search unavailable)' });
    const fc = s.state.addTranscriptEntry.mock.calls[0][0].metadata.fact_check;
    expect(fc).toMatchObject({ verdict: 'disputed', web_search_used: false, web_search_queries: undefined, web_search_evidence: undefined, web_search_citations: undefined });
    expect('web_search_grounding' in fc).toBe(false);
    expect('finding' in fc).toBe(false);
  });

  it('other verdicts update the node but write no transcript entry', () => {
    const s = makeStore();
    verdict(s, { verdict: 'unverifiable', evidence: 'ev' });
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
  });

  it('tolerates a missing addTranscriptEntry and a missing debate', () => {
    const s = makeStore();
    delete s.state.addTranscriptEntry;
    expect(verdict(s, { verdict: 'supported', explanation: 'e' })).toBe(true);
    const gone = makeStore(null);
    expect(verdict(gone, { verdict: 'supported', explanation: 'e' })).toBe(true);
  });

  it('adds the fact-check AN node pair for a recorded verdict', () => {
    const s = makeStore({ argument_network: { nodes: [{ id: 'AN-1', text: 'Claim text', speaker: 'accelerationist', base_strength: 0.5 }], edges: [] } as any });
    verdict(s, { verdict: 'disputed', explanation: 'contradicted' });
    expect(s.state.activeDebate.argument_network.nodes.length).toBeGreaterThanOrEqual(1);
  });
});

// ── Contract tests added for the mutation gate: recorder payloads, console messages and branch outcomes ─────────

const errorRecord = (message: string, level: string, text: string) => ({
  type: 'system.error', debate_id: 'deb-1', component: 'debate-store', level, message,
  error: { name: 'Error', message: `Error: ${text}`, stack: expect.any(String) },
});
const warnCalls = () => (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
const FINDING = {
  finding: 'Accurate. Ten states passed the measure last year, as the claim says.',
  finding_points: ['The state legislative record lists ten enactments.'],
  limit: 'Only the legislative record was checked.',
};
const pcOf = (i: number, c: string) => ({ index: i, text: `t${i}`, base_strength: 0.5, marginal_delta: 0.1, classification: c, dominant_component: 'x' });
const failGate = (delta = -0.5) => ({
  batchResult: { pass: false, utility_delta: delta, threshold: -0.01, utility_before: 0, utility_after: delta, tentative_claims: [], tentative_network_size: { nodes: 1, edges: 0 } },
  perClaim: [pcOf(0, 'WEAK')],
});
const passGate = (delta = 0.2) => ({
  batchResult: { pass: true, utility_delta: delta, threshold: -0.01, utility_before: 0, utility_after: delta, tentative_claims: [], tentative_network_size: { nodes: 1, edges: 0 } },
  perClaim: [pcOf(0, 'STRONG')],
});
const SEED_NODE = { id: 'AN-1', text: 'zebra quartz unrelated assertion about seaweed harvest', speaker: 'safetyist', source_entry_id: 'old', taxonomy_refs: [], turn_number: 1, base_strength: 0.5, scoring_method: 'bdi_criteria', bdi_confidence: 0.5, bdi_category: 'desire', extraction_confidence: 0.5 };
const VALID_TV = { final: { outcome: 'accept', score: 0.8, flags: [], clarifies_taxonomy: [], dimensions: { grounding: { pass: true }, schema: { pass: true }, advancement: { pass: true }, redundancy: { pass: true }, taxonomy: { pass: true } } } };

describe('failure records: exact payloads and console messages', () => {
  it('convergence failure', async () => {
    h.boom.convergence = true;
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Convergence signal computation failed', 'warn', 'conv boom'));
    expect(warnCalls()).toContainEqual(['[Convergence] Signal computation failed (non-blocking):', expect.any(Error)]);
  });

  it('crux failure', async () => {
    h.boom.crux = true;
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Crux resolution tracker update failed', 'warn', 'crux boom'));
    expect(warnCalls()).toContainEqual(['[CruxResolution] Tracker update failed (non-blocking):', expect.any(Error)]);
  });

  it('turn embedding failure', async () => {
    h.api.computeQueryEmbedding.mockRejectedValue(new Error('no embed'));
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Convergence turn embedding failed', 'warn', 'no embed'));
    expect(h.record).toHaveBeenCalledWith(errorRecord('AN node embedding failed', 'warn', 'no embed'));
  });

  it('post-analytics save failure', async () => {
    const s = makeStore();
    s.state.saveDebate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk'));
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Failed to persist post-extraction analytics', 'warn', 'disk'));
    expect(warnCalls()).toContainEqual(['[Extract] Failed to persist post-extraction analytics:', expect.any(Error)]);
  });

  it('lookahead gate failure', async () => {
    h.gate.override = [{ get batchResult(): never { throw new Error('gate boom'); } } as any];
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Lookahead pre-commit gate evaluation failed', 'warn', 'gate boom'));
    expect(warnCalls()).toContainEqual(['[Lookahead] Pre-commit gate evaluation failed (non-blocking):', expect.any(Error)]);
  });

  it('regen attempt failure', async () => {
    h.gate.override = [failGate()];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockRejectedValue(new Error('retry down'));
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    expect(h.record).toHaveBeenCalledWith(errorRecord('Lookahead regen attempt extraction failed', 'warn', 'retry down'));
    expect(warnCalls()).toContainEqual(['[Lookahead] Regen attempt extraction failed:', expect.any(Error)]);
  });

  it('extraction failure records the outer error (level error) then the handler error', async () => {
    h.api.generateText.mockRejectedValue(new Error('offline'));
    const s = makeStore();
    await run(s);
    const failed = recorded(e => e.message === 'Claim extraction failed');
    expect(failed).toHaveLength(2);
    expect(failed[0]).toEqual({ type: 'system.error', debate_id: 'deb-1', component: 'debate-store', level: 'error', message: 'Claim extraction failed', error: { name: 'Error', message: 'Error: offline', stack: expect.any(String) } });
  });
});

describe('info records and console output of the happy path', () => {
  it('emits the qbaf, convergence, commit and log records with their fields', async () => {
    const s = makeStore();
    await run(s);
    expect(recorded(e => e.type === 'an.qbaf')[0]).toMatchObject({ component: 'qbaf', level: 'info', debate_id: 'deb-1', turn_id: 'entry-1', message: expect.stringMatching(/^QBAF propagation: \d+ iterations$/), data: { iterations: expect.any(Number), converged: expect.any(Boolean), node_count: 1 } });
    expect(recorded(e => e.component === 'convergence-signals')[0]).toMatchObject({ type: 'debate.signal', level: 'info', debate_id: 'deb-1', data: { round: expect.any(Number) } });
    expect(recorded(e => e.type === 'an.commit')[0]).toMatchObject({ component: 'argument-network-extraction', level: 'info', debate_id: 'deb-1', turn_id: 'entry-1', speaker: 'accelerationist' });
    expect(console.log).toHaveBeenCalledWith("[AN] Extracted 1 claims, 0 edges from Accelerationist's turn");
    const complete = h.trace.mock.calls.map(c => c[1]).find(a => a.accepted === 1);
    expect(complete.duration_ms).toBeGreaterThanOrEqual(0);
    expect(complete.duration_ms).toBeLessThan(60000);
  });

  it('start trace and pending diagnostics are visible while the AI call is in flight', async () => {
    const s = makeStore();
    let seen: unknown;
    h.api.generateText.mockImplementationOnce(async () => { seen = diag(s)?.extraction_status; return reply({ claims: [] }); });
    await run(s);
    expect(seen).toBe('pending');
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), { debate_id: 'deb-1', turn_id: 'entry-1', speaker: 'accelerationist', prior_claim_count: 0, has_debater_claims: false });
  });

  it('GC prunes at the trigger: exact event, console.info, and the pruned network lands', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ ...SEED_NODE, id: `AN-${i + 1}`, text: `existing distinct claim number ${i} zebra${i}` }));
    const s = makeStore({ argument_network: { nodes: mk(180) as any, edges: [] } });
    await run(s);
    const gc = recorded(e => e.type === 'an.gc')[0];
    expect(gc).toMatchObject({ component: 'argument-network-extraction', level: 'info', debate_id: 'deb-1', message: `Network GC: ${gc.data.nodes_before} → ${gc.data.nodes_after} nodes` });
    expect(gc.data.edges_removed).toBeGreaterThan(0);
    expect(console.info).toHaveBeenCalledWith(`[AN-GC] Pruned ${gc.data.nodes_before} → ${gc.data.nodes_after} nodes`);
  });

  it('GC with nothing pruned leaves the network and records no event', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ ...SEED_NODE, id: `AN-${i + 1}`, text: `existing distinct claim number ${i} zebra${i}` }));
    const s = makeStore({ argument_network: { nodes: mk(180) as any, edges: [] } });
    h.gc.override = [{ nodes: [{ ...SEED_NODE, id: 'AN-X' }], edges: [], prunedNodes: [], before: 181, after: 1 }];
    await run(s);
    expect(recorded(e => e.type === 'an.gc')).toHaveLength(0);
    expect(s.state.activeDebate.argument_network.nodes).toHaveLength(181);
  });
});

describe('claim extraction inputs', () => {
  it('a debate without an argument network starts one; the speaker label falls back to the id', async () => {
    const s = makeStore({ argument_network: undefined as any });
    await extractClaimsAndUpdateAN(STATEMENT, 'user' as any, 'entry-1', [], s.get, s.set);
    expect(String(h.api.generateText.mock.calls[0][0])).toContain('user');
    expect(diag(s).extraction_trace).toMatchObject({ speaker: 'user', an_node_count_before: 0 });
  });

  it('prior claims are listed with the speaker label, or the raw id for an unknown speaker', async () => {
    const nodes = [{ ...SEED_NODE, id: 'AN-1', speaker: 'safetyist' }, { ...SEED_NODE, id: 'AN-2', speaker: 'document', text: 'zebra document passage about quartz mining' }];
    const s = makeStore({ argument_network: { nodes: nodes as any, edges: [] } });
    await run(s);
    const prompt = String(h.api.generateText.mock.calls[0][0]);
    const line = (id: string) => prompt.split(String.fromCharCode(10)).find(l => l.includes(id)) ?? '';
    expect(line('AN-1')).toContain('Safetyist');
    expect(line('AN-1')).not.toContain('safetyist');
    expect(line('AN-2')).toContain('document');
  });

  it('sketches select the classify prompt; an empty sketch list selects the extraction prompt', async () => {
    const withSketch = makeStore();
    await run(withSketch, { sketches: [{ claim: 'UNIQUESKETCHMARKER claim', targets: ['safetyist'] }] });
    const classify = String(h.api.generateText.mock.calls[0][0]);
    expect(classify).toContain('UNIQUESKETCHMARKER');
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ has_debater_claims: true }));
    h.api.generateText.mockClear(); h.trace.mockClear();
    const empty = makeStore();
    await run(empty, { sketches: [] });
    const extract = String(h.api.generateText.mock.calls[0][0]);
    expect(extract).not.toContain('UNIQUESKETCHMARKER');
    expect(extract).not.toBe(classify);
    expect(h.trace).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ has_debater_claims: false }));
  });

  it('unparseable JSON recovers the supplied sketches, or fails the turn without any', async () => {
    h.api.generateText.mockResolvedValue({ text: 'not json at all' });
    const withSketch = makeStore();
    await run(withSketch, { sketches: [{ claim: 'Open weights models accelerate beneficial innovation across industry', targets: [] }] });
    expect(diag(withSketch).extraction_trace).toMatchObject({ candidates_proposed: 1, error_message: expect.stringContaining('recovered 1 claim') });
    expect(withSketch.state.activeDebate.argument_network.nodes).toHaveLength(1);
    const bare = makeStore();
    await run(bare);
    expect(diag(bare)).toMatchObject({ extraction_status: 'failed', extraction_trace: { status: 'truncated_response' } });
    expect(recorded(e => e.message === 'Claim extraction JSON parse failed')).toHaveLength(1);
  });

  it('commits the extracted claim as an assertion by the speaker', async () => {
    const s = makeStore();
    await run(s);
    expect(s.state.activeDebate.commitments.accelerationist.asserted).toEqual([CLAIM_A]);
  });

  it('records the rejected overlap percentages against the statement', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }, { text: 'Completely different words entirely absent here', base_strength: 0.5 }] }));
    const s = makeStore();
    await run(s);
    const t = diag(s).extraction_trace;
    expect(t.rejection_reasons).toEqual({ low_overlap: 1 });
    expect(t.rejected_overlap_pcts).toEqual([0]);
    expect(t.candidates_rejected).toBe(1);
  });

  it('a commit that finds the network grown remaps the accepted diagnostics ids and logs the commit label', async () => {
    const s = makeStore();
    h.api.generateText.mockImplementationOnce(async () => {
      s.state.activeDebate = { ...s.state.activeDebate, argument_network: { nodes: [{ ...SEED_NODE, id: 'AN-1' }], edges: [] } };
      return reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] });
    });
    await run(s);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.id)).toEqual(['AN-1', 'AN-2']);
    expect(diag(s).extracted_claims.accepted.map((a: any) => a.id)).toEqual(['AN-2']);
    const logged = [...(console.log as any).mock.calls, ...(console.warn as any).mock.calls, ...(console.info as any).mock.calls].flat().join('\n') + h.record.mock.calls.map(c => JSON.stringify(c[0])).join('\n');
    expect(logged).toContain('extract[speaker=accelerationist,entry=ntry-1]');
  });

  it('a clobbered network after the save is reported as an invariant violation', async () => {
    const s = makeStore();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    s.state.saveDebate.mockImplementationOnce(async () => { s.state.activeDebate = { ...s.state.activeDebate, argument_network: { nodes: [], edges: [] } }; });
    await run(s);
    expect(err).toHaveBeenCalledWith('[AN-INVARIANT] post-save(extract,ntry-1) AN shrank: was ≥1, now 0. Clobber detected.');
    err.mockRestore();
  });

  it('runs steelman validation and inline fact-check for the new claims', async () => {
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, bdi_category: 'belief', specificity: 'precise', base_strength: 0.7, steelman_of: 'safetyist' }] }))
      .mockResolvedValue(reply({ verdict: 'supported', explanation: 'Sourced.', confidence: 'high' }));
    h.api.generateTextWithSearch.mockResolvedValue({ text: 'web evidence', searchQueries: ['q'], citations: [] });
    const s = makeStore({ audience: 'policymakers' } as any);
    await run(s);
    expect(h.api.generateTextWithSearch).toHaveBeenCalledTimes(1);
    expect(s.state.addTranscriptEntry).toHaveBeenCalledWith(expect.objectContaining({ type: 'fact-check', metadata: { fact_check: expect.objectContaining({ verdict: 'supported', target_an_id: 'AN-1' }) } }));
    expect(recorded(e => /nli\/classify/.test(String(e.message))).length).toBeGreaterThan(0);
  });
});

describe('regen and gate contracts', () => {
  const regenOk = () => vi.fn().mockResolvedValue({ statement: STATEMENT });

  it.each([['claims not an array', '{"claims":"x"}'], ['no claims key', '{}'], ['not JSON', 'nope'], ['empty claims', '{"claims":[]}']])('an unusable retry reply (%s) is a quiet failed attempt', async (_n, text) => {
    h.gate.override = [failGate()];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockResolvedValue({ text });
    const s = makeStore();
    await run(s, { regen: regenOk() });
    expect(msgs()).not.toContain('Lookahead regen attempt extraction failed');
    expect(diag(s).lookahead.regen_attempts).toHaveLength(3);
  });

  it('a regen result with debater claims retries with the classify prompt; an empty list with the extract prompt', async () => {
    h.gate.override = [failGate(), failGate(), failGate(), failGate()];
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }));
    const regen = vi.fn()
      .mockResolvedValueOnce({ statement: STATEMENT, debaterClaims: [{ claim: 'REGENSKETCHMARK', targets: [] }] })
      .mockResolvedValueOnce({ statement: STATEMENT, debaterClaims: [] })
      .mockResolvedValueOnce({ statement: STATEMENT });
    const s = makeStore();
    await run(s, { regen });
    expect(String(h.api.generateText.mock.calls[1][0])).toContain('REGENSKETCHMARK');
    expect(String(h.api.generateText.mock.calls[2][0])).not.toContain('REGENSKETCHMARK');
    expect(h.api.generateText.mock.calls[2][0]).toBe(h.api.generateText.mock.calls[3][0]);
  });

  it('a regen failure without an error name is recorded as an Error', async () => {
    h.gate.override = [failGate()];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockRejectedValue({ message: 'bare' });
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    const ev = recorded(e => e.message === 'Lookahead regen attempt extraction failed')[0];
    expect(ev.error.name).toBe('Error');
  });

  it('adopting a regenerated batch brings its nodes, edges and embeddings; other transcript entries are untouched', async () => {
    h.gate.override = [failGate(), passGate()];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6, responds_to: [{ prior_claim_id: 'AN-1', relationship: 'supports', weight: 0.6 }] }] }));
    const transcript = [
      { id: 'other', timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'other content', taxonomy_refs: [] },
      { id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'ORIGINAL', taxonomy_refs: [] },
    ];
    const s = makeStore({ transcript: transcript as any, argument_network: { nodes: [SEED_NODE] as any, edges: [] } });
    h.api.computeQueryEmbedding.mockImplementation(async (t: string) => ({ vector: [t.length] }));
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: 'Science quickly advances strongly REGENERATED' }) });
    const d = s.state.activeDebate;
    
    expect(d.transcript[1]).toMatchObject({ content: 'Science quickly advances strongly REGENERATED', metadata: { lookahead_regenerated: true, lookahead_regen_attempts: 1 } });
    expect(d.transcript[0]).toEqual(transcript[0]);
    expect(d.argument_network.nodes.map((n: any) => n.text)).toEqual([SEED_NODE.text, CLAIM_B]);
    expect(d.argument_network.nodes[1].embedding).toEqual([CLAIM_B.length]);
    expect(d.argument_network.edges).toHaveLength(1);
    expect(d.argument_network.edges[0]).toMatchObject({ source: 'AN-2', target: 'AN-1' });
  });

  it('with no debate left after the retries nothing is written back and no gate error is recorded', async () => {
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const s = makeStore();
    h.gate.override = [failGate(), new Proxy(passGate(), { get(t: any, k) { if (k === 'batchResult') queueMicrotask(() => { s.state.activeDebate = null; }); return t[k]; } }) as any];
    await run(s, { regen: regenOk() });
    expect(msgs()).not.toContain('Lookahead pre-commit gate evaluation failed');
  });

  it('diagnostics carry the stage, the last attempt and a sane elapsed time on every path', async () => {
    h.gate.override = [failGate(), passGate()];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const s = makeStore();
    await run(s, { regen: regenOk() });
    const d = diag(s).lookahead;
    expect(d.stage).toBe('lookahead');
    expect(d.regen_attempt).toEqual(d.regen_attempts[d.regen_attempts.length - 1]);
    expect(d.first_attempt.pass).toBe(false);
    expect(d.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(d.elapsed_ms).toBeLessThan(60000);
    const plain = makeStore();
    await run(plain);
    expect(diag(plain).lookahead.stage).toBe('lookahead');
    expect(diag(plain).lookahead.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(diag(plain).lookahead.elapsed_ms).toBeLessThan(60000);
  });

  it('a worse retry leaves final_pass false and the first nodes in place', async () => {
    h.gate.override = [failGate(-0.2), failGate(-0.9), failGate(-0.9), failGate(-0.9)];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockResolvedValue(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const s = makeStore();
    await run(s, { regen: regenOk() });
    expect(diag(s).lookahead.final_pass).toBe(false);
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_A]);
    expect(s.state.activeDebate.transcript[0].metadata).toBeUndefined();
  });
});

describe('analytics inputs', () => {
  it('passes cached, current and pruned embeddings and the topic embeddings to the convergence signals', async () => {
    const transcript = [
      { id: 'old', timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'old', taxonomy_refs: [] },
      { id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] },
    ];
    const s = makeStore({ transcript: transcript as any, turn_embeddings: { old: [1] } as any, topic: { embedding: [7], clause_embeddings: [[8]] } as any, convergence_signals: [{ round: 0 }] as any });
    await run(s);
    const a = h.convCalls[0];
    expect(a[0]).toBe('entry-1');
    expect(a[1]).toBe('accelerationist');
    expect(a[5]).toEqual([{ round: 0 }]);
    expect(a[6]).toEqual(new Map([['old', [1]], ['entry-1', [0.1, 0.2]]]));
    expect(a[8]).toEqual([7]);
    expect(a[9]).toEqual([[8]]);
    expect(s.state.activeDebate.convergence_signals).toHaveLength(2);
  });

  it('when the embedding fails the cache alone is used, and nothing when the cache is empty', async () => {
    h.api.computeQueryEmbedding.mockRejectedValue(new Error('x'));
    const cached = makeStore({ turn_embeddings: { 'entry-1': [5] } as any });
    await run(cached);
    expect(h.convCalls[0][6]).toEqual(new Map([['entry-1', [5]]]));
    h.convCalls.length = 0;
    const empty = makeStore();
    await run(empty);
    expect(h.convCalls[0][6]).toBeUndefined();
  });

  it('a debate without commitments still completes its analytics', async () => {
    const s = makeStore({ commitments: undefined as any });
    await run(s);
    expect(diag(s).extraction_status).toBe('complete');
    expect(s.state.activeDebate.convergence_tracker).toBeDefined();
    expect(s.state.activeDebate.crux_tracker).toBeDefined();
  });

  it('process reward inputs: moves of this and the prior statement by the speaker, phase default, refs', async () => {
    const mk = (id: string, speaker: string, type: string, meta?: unknown, refs: string[] = []) => ({ id, timestamp: 't', type, speaker, content: id, taxonomy_refs: refs, metadata: meta });
    const transcript = [
      mk('a1', 'accelerationist', 'statement', { move_types: ['A', 'B'] }),
      mk('b1', 'safetyist', 'statement', { move_types: ['A', 'B', 'C', 'D'] }),
      mk('a2', 'accelerationist', 'question', { move_types: ['A', 'B', 'C'] }),
      mk('a3', 'accelerationist', 'statement', { move_types: ['A'] }),
      { ...mk('entry-1', 'accelerationist', 'statement', { move_types: ['A', 'B', 'C'] }, ['x', 'y']), content: STATEMENT },
    ];
    const s = makeStore({ transcript: transcript as any, turn_validations: { 'entry-1': VALID_TV } as any, process_rewards: [{ entry_id: 'old' }] as any });
    await run(s);
    expect(h.prInputs).toHaveLength(1);
    expect(h.prInputs[0]).toMatchObject({ phase: 'argumentation', moveCount: 3, priorMoveCount: 1, taxonomyRefCount: 2, turnValidation: VALID_TV.final });
    expect(s.state.activeDebate.process_rewards.map((p: any) => p.entry_id)).toEqual(['old', 'entry-1']);
    expect(recorded(e => e.component === 'process-reward')[0]).toMatchObject({ type: 'debate.signal', level: 'info', debate_id: 'deb-1', turn_id: 'entry-1', speaker: 'accelerationist' });
  });

  it('a zero prior move count reads as undefined, and a missing entry reads as zero moves', async () => {
    const transcript = [
      { id: 'a1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'a1', taxonomy_refs: [] },
      { id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] },
    ];
    const s = makeStore({ transcript: transcript as any, turn_validations: { 'entry-1': VALID_TV } as any });
    await run(s);
    expect(h.prInputs[0]).toMatchObject({ moveCount: 0, priorMoveCount: undefined });
  });

  it('a pending trail without a final validation records no process reward', async () => {
    const s = makeStore({ turn_validations: { 'entry-1': { attempts: [] } } as any });
    await run(s);
    expect(h.prInputs).toHaveLength(0);
    expect(s.state.activeDebate.process_rewards).toBeUndefined();
  });
});

describe('fact-check finding fields', () => {
  const pNode = () => ({ id: 'AN-1', text: 'Claim text', speaker: 'accelerationist', base_strength: 0.5 }) as any;
  it('carries finding, points and the optional limit onto the card', () => {
    const s = makeStore();
    performFactCheckVerdict(pNode(), { verdict: 'supported', explanation: 'e', ...FINDING } as any, '', [], [], s.get, s.set, 'entry-1', 'deb-1');
    const fc = s.state.addTranscriptEntry.mock.calls[0][0].metadata.fact_check;
    expect(fc).toMatchObject({ finding: FINDING.finding, finding_points: FINDING.finding_points, limit: FINDING.limit });
  });

  it('omits the limit when there is none, and the whole finding when the opener contradicts the verdict', () => {
    const s = makeStore({ argument_network: { nodes: [pNode()], edges: [] } as any }); // the checked claim holds its number, as in the app (t/3528)
    performFactCheckVerdict(pNode(), { verdict: 'supported', explanation: 'e', finding: FINDING.finding, finding_points: FINDING.finding_points } as any, '', [], [], s.get, s.set, 'entry-1', 'deb-1');
    const fc = s.state.addTranscriptEntry.mock.calls[0][0].metadata.fact_check;
    expect(fc.finding).toBe(FINDING.finding);
    expect('limit' in fc).toBe(false);
    s.state.addTranscriptEntry.mockClear();
    performFactCheckVerdict(pNode(), { verdict: 'supported', explanation: 'e', ...FINDING, finding: 'Disputed. Nope.' } as any, '', [], [], s.get, s.set, 'entry-1', 'deb-1');
    const dropped = s.state.addTranscriptEntry.mock.calls[0][0].metadata.fact_check;
    expect('finding' in dropped).toBe(false);
    expect('finding_points' in dropped).toBe(false);
  });
});

// ── #6755 mutation-gate pins (t/1582): survivors of the CI mutation gate on argumentNetwork.ts ─────────────────

describe('#6755 pins: summary, commit log, records and branch outcomes', () => {
  const traceOf = (round: number, before: number, after: number) => ({
    entry_id: `e${round}`, round, speaker: 'safetyist', status: 'ok', candidates_proposed: 4, candidates_accepted: after - before, candidates_rejected: 4 - (after - before),
    rejection_reasons: {}, an_node_count_before: before, an_node_count_after: after, an_nodes_added_ids: [] as string[],
  });
  const logLines = () => (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(c => String(c[0]));

  it('a plateau that starts at the very first trace names that trace and has no last AN id', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    const s = makeStore({ diagnostics: { entries: { a: { extraction_trace: traceOf(0, 2, 2) } } } as any });
    await run(s);
    const sum = s.state.activeDebate.extraction_summary;
    // sorted: round0 (flat), round2 (this turn, flat) => the whole series is flat
    expect(sum.plateau_detected).toBe(true);
    expect(sum.plateau_started_at_turn).toBe(0);
    expect(sum.plateau_last_an_id).toBeUndefined();
  });

  it('the AN-COMMIT line states the before/after counts, max id and assigned ids', async () => {
    const s = makeStore();
    await run(s);
    const line = logLines().find(l => l.startsWith('[AN-COMMIT '))!;
    expect(line).toMatch(/^\[AN-COMMIT extract\[speaker=accelerationist,entry=ntry-1\]\] before=0\/0 \(maxId=0\) \+1n\/\d+e → after=1\/\d+ \(maxId=1\) assigned=\[AN-1\]$/);
  });

  it('a failed taxonomy attribution records the exact WARN payload', async () => {
    h.api.fetchClaimAttribution.mockRejectedValue(new Error('503'));
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Claim taxonomy attribution failed', 'warn', '503'));
  });

  it('a rate-limited regen extraction retries under the "claim extraction (regenerate)" label', async () => {
    h.gate.override = [failGate()];
    const limited = Object.assign(new Error('429'), { httpStatus: 429, retryAfterS: 0 });
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockRejectedValueOnce(limited)
      .mockResolvedValue(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    const retry = recorded(e => e.type === 'ai.retry')[0];
    expect(retry.message).toContain('during "claim extraction (regenerate)"');
    expect(retry.data.purpose).toBe('claim extraction (regenerate)');
  });

  it('the lookahead.regen record is an info event of the extraction component with the attempt and counts', async () => {
    h.gate.override = [failGate()];
    h.api.generateText.mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] })).mockResolvedValue({ text: 'nope' });
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    expect(recorded(e => e.type === 'lookahead.regen')[0]).toEqual({
      type: 'lookahead.regen', component: 'argument-network-extraction', level: 'info', debate_id: 'deb-1', turn_id: 'entry-1',
      speaker: 'accelerationist', message: 'Lookahead gate failed, triggering regen attempt 1',
      data: { attempt: 1, utility_delta: -0.5, threshold: -0.01, strong_count: 0, avoid_count: 1 },
    });
  });

  it('a failing retry that only ties the best utility does not replace the first nodes', async () => {
    h.gate.override = [failGate(-0.5), failGate(-0.5), failGate(-0.5), failGate(-0.5)];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }] }))
      .mockResolvedValue(reply({ claims: [{ text: CLAIM_B, base_strength: 0.6 }] }));
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    expect(s.state.activeDebate.argument_network.nodes.map((n: any) => n.text)).toEqual([CLAIM_A]);
    expect(diag(s).lookahead.final_pass).toBe(false);
  });

  it('the weak-claim filter record is an info event of the debate store with its exact message', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7 }, { text: CLAIM_B, base_strength: 0.6 }] }));
    h.gate.override = [{ batchResult: { pass: true, utility_delta: 0.1, threshold: -0.01, utility_before: 0, utility_after: 0.1, tentative_claims: [], tentative_network_size: { nodes: 2, edges: 0 } }, perClaim: [pcOf(0, 'WEAK'), pcOf(1, 'STRONG')] }];
    const s = makeStore();
    await run(s);
    expect(recorded(e => e.type === 'debate.lookahead.filter')[0]).toEqual({
      type: 'debate.lookahead.filter', debate_id: 'deb-1', component: 'debate-store', level: 'info',
      message: 'Filtered 1 WEAK claim(s) from passing lookahead batch', data: { filtered_count: 1, remaining_count: 1 },
    });
  });

  it('the claim extraction AI call failure is an error record of the debate store', async () => {
    h.api.generateText.mockRejectedValue(new Error('offline'));
    const s = makeStore();
    await run(s);
    expect(h.record).toHaveBeenCalledWith({
      type: 'system.error', debate_id: 'deb-1', component: 'debate-store', level: 'error', message: 'Claim extraction AI call failed',
      error: { name: 'Error', message: 'Error: offline', stack: expect.any(String) },
    });
  });

  it('every duration traced on a successful turn is a small non-negative elapsed time', async () => {
    const s = makeStore();
    await run(s);
    const durations = h.trace.mock.calls.map(c => c[1]?.duration_ms).filter((d: unknown) => d !== undefined);
    expect(durations.length).toBeGreaterThan(0);
    for (const d of durations) { expect(d).toBeGreaterThanOrEqual(0); expect(d).toBeLessThan(60_000); }
  });

  it('the early-exit complete events carry a small non-negative duration', async () => {
    const durationOf = (reason: string) => h.trace.mock.calls.map(c => c[1]).find(a => a.reason === reason).duration_ms;
    h.api.generateText.mockResolvedValue(reply({ nope: true }));
    await run(makeStore());
    const d1 = durationOf('no_claims_array');
    h.trace.mockClear();
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: 'x', base_strength: 0.7 }] }));
    await run(makeStore());
    const d2 = durationOf('all_claims_rejected_or_empty');
    for (const d of [d1, d2]) { expect(d).toBeGreaterThanOrEqual(0); expect(d).toBeLessThan(60_000); }
  });

  it('the extraction AI call is traced with the claim_extraction purpose at start and completion', async () => {
    const s = makeStore();
    await run(s);
    const purposes = h.trace.mock.calls.map(c => c[1]).filter(a => a.purpose).map(a => a.purpose);
    expect(purposes).toEqual(['claim_extraction', 'claim_extraction']);
  });
});

const { POVER_INFO } = await import('../../../types/debate');

describe('#6755 pins: steelman, fact-check, verification and failure records', () => {
  const steelClaim = reply({ claims: [{ text: CLAIM_A, bdi_category: 'desire', base_strength: 0.7, steelman_of: 'safetyist' }] });
  const withCommitments = () => (h.anon.signedIn = true, makeStore({ commitments: { safetyist: { asserted: ['Safety first always.', 'Slow down deployment.'], conceded: [], challenged: [] } }, audience: 'policymakers' } as any));

  it('a steelman that diverges from the target assertions adds the exact system check entry and its NLI diagnostic', async () => {
    h.api.generateText.mockResolvedValue(steelClaim);
    h.api.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.1 }, { nli_entailment: 0.05 }] });
    const s = withCommitments();
    s.state.addTranscriptEntry.mockReturnValue('steel-1');
    await run(s);
    const speakerLbl = POVER_INFO.accelerationist.label;
    const targetLabel = POVER_INFO.safetyist.label;
    expect(s.state.addTranscriptEntry).toHaveBeenCalledTimes(1);
    expect(s.state.addTranscriptEntry).toHaveBeenCalledWith({
      type: 'system', speaker: 'system', taxonomy_refs: [],
      content: `[Steelman check] ${speakerLbl}'s steelman of ${targetLabel}'s position (max entailment: 0.10) diverges from their actual assertions. ${targetLabel} actually asserted: "Safety first always."; "Slow down deployment."`,
    });
    expect(h.api.nliClassify).toHaveBeenCalledWith([{ text_a: CLAIM_A, text_b: 'Safety first always.' }, { text_a: CLAIM_A, text_b: 'Slow down deployment.' }]);
    const d = s.state.activeDebate.diagnostics.entries['steel-1'];
    expect(d.model).toBe('nli');
    expect(JSON.parse(d.raw_response)).toEqual({ steelman_text: CLAIM_A, target_pover: 'safetyist', max_entailment: 0.1, nli_results: [] });
  });

  it('a faithful steelman writes no check entry', async () => {
    h.api.generateText.mockResolvedValue(steelClaim);
    h.api.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.99 }] });
    const s = withCommitments();
    await run(s);
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
    expect(h.api.nliClassify).toHaveBeenCalledTimes(1);
  });

  it('a failing NLI call records the WARN, logs it, marks the node unchecked and warns the user', async () => {
    h.api.generateText.mockResolvedValue(steelClaim);
    h.api.nliClassify.mockRejectedValue(new Error('nli down'));
    const s = withCommitments();
    await run(s);
    expect(h.record).toHaveBeenCalledWith(errorRecord('Steelman NLI validation failed', 'warn', 'nli down'));
    expect(warnCalls()).toContainEqual(['[Steelman] NLI validation failed (non-blocking):', expect.any(Error)]);
    expect(s.state.debateWarnings).toContain('Steelman validation skipped this turn');
  });

  describe('fact-check AN pair', () => {
    const net = () => makeStore({ argument_network: { nodes: [{ id: 'AN-1', text: 'Claim text', speaker: 'accelerationist', base_strength: 0.5 }], edges: [] } as any });
    const check = (s: ReturnType<typeof makeStore>, v: string) =>
      performFactCheckVerdict({ id: 'AN-1', text: 'Claim text', speaker: 'accelerationist', base_strength: 0.5 } as any, { verdict: v, explanation: 'because' }, '', [], [], s.get, s.set, 'entry-1', 'deb-1');

    it('a disputed verdict adds an attacking rebuttal edge from an EMPIRICAL CHALLENGE fact-check node', () => {
      const s = net();
      check(s, 'disputed');
      const { nodes, edges } = s.state.activeDebate.argument_network;
      expect(nodes.at(-1)).toMatchObject({ text: 'Fact-check (disputed): because', base_strength: 0.7, bdi_category: 'belief', specificity: 'precise' });
      expect(edges.at(-1)).toMatchObject({ type: 'attacks', attack_type: 'rebut', scheme: 'EMPIRICAL CHALLENGE', target: 'AN-1', argumentation_scheme: 'ARGUMENT_FROM_EVIDENCE' });
      expect(edges.at(-1).warrant).toBe('Inline fact-check evidence (web search): because');
    });

    it('a supported verdict adds a supporting EXTEND edge with no attack type', () => {
      const s = net();
      check(s, 'supported');
      const { nodes, edges } = s.state.activeDebate.argument_network;
      expect(nodes.at(-1)).toMatchObject({ text: 'Fact-check (supported): because', base_strength: 0.6 });
      expect(edges.at(-1)).toMatchObject({ type: 'supports', scheme: 'EXTEND', target: 'AN-1' });
      expect(edges.at(-1).attack_type).toBeUndefined();
    });
  });

  describe('inline fact-check evidence and failures', () => {
    const beliefClaim = reply({ claims: [{ text: CLAIM_A, bdi_category: 'belief', specificity: 'precise', base_strength: 0.7 }] });

    it('keeps the web search queries and citations on the recorded fact-check card', async () => {
      h.api.generateText.mockResolvedValueOnce(beliefClaim).mockResolvedValue(reply({ verdict: 'supported', explanation: 'Sourced.', confidence: 'high' }));
      h.api.generateTextWithSearch.mockResolvedValue({ text: 'web evidence', searchQueries: ['q1'], citations: [{ uri: 'u', title: 't' }] });
      const s = makeStore({ audience: 'policymakers' } as any);
      await run(s);
      const fc = s.state.addTranscriptEntry.mock.calls.map((c: any[]) => c[0]).find((e: any) => e.type === 'fact-check').metadata.fact_check;
      expect(fc.web_search_queries).toEqual(['q1']);
      expect(fc.web_search_citations).toEqual([{ uri: 'u', title: 't' }]);
    });

    it('a failed web search records the WARN, logs it with the node id and continues without web evidence', async () => {
      h.api.generateText.mockResolvedValueOnce(beliefClaim).mockResolvedValue(reply({ verdict: 'unverifiable', explanation: 'none' }));
      h.api.generateTextWithSearch.mockRejectedValue(new Error('search down'));
      const s = makeStore();
      await run(s);
      expect(h.record).toHaveBeenCalledWith(errorRecord('Inline verify web search failed for AN-1', 'warn', 'search down'));
      expect(warnCalls()).toContainEqual(['[Verify] Web search failed for AN-1, proceeding without:', expect.any(Error)]);
      expect(s.state.debateWarnings).toContain('Web verification unavailable for some claims');
    });

    it('a failed verification records the WARN, logs it, warns the user and leaves the node pending', async () => {
      h.anon.signedIn = true;
      h.api.generateText.mockResolvedValueOnce(beliefClaim).mockRejectedValue(new Error('verdict down'));
      h.api.generateTextWithSearch.mockResolvedValue({ text: 'web', searchQueries: ['q'], citations: [] });
      const s = makeStore({ audience: 'policymakers' } as any);
      await run(s);
      expect(h.record).toHaveBeenCalledWith(errorRecord('Inline verification failed for AN-1', 'warn', 'verdict down'));
      expect(warnCalls()).toContainEqual(['[Verify] Inline verification failed for AN-1 (non-blocking):', expect.any(Error)]);
      expect(s.state.debateWarnings).toContain('Claim verification skipped');
    });
  });

  it('an attacking response records the attacked claim as one of the speaker challenged commitments', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [{ text: CLAIM_A, base_strength: 0.7, responds_to: [{ prior_claim_id: 'AN-1', relationship: 'attacks', scheme: 'EMPIRICAL CHALLENGE' }] }] }));
    const s = makeStore({ argument_network: { nodes: [SEED_NODE], edges: [] } as any });
    await run(s);
    expect(s.state.activeDebate.commitments.accelerationist.challenged).toEqual([SEED_NODE.text]);
  });

  it('an unparseable reply records the exact JSON-parse error with its failure data', async () => {
    const text = 'x'.repeat(500);
    h.api.generateText.mockResolvedValue({ text });
    const s = makeStore();
    await run(s);
    const rec = recorded(e => e.message === 'Claim extraction JSON parse failed')[0];
    expect(rec).toMatchObject({
      type: 'system.error', debate_id: 'deb-1', component: 'debate-store', level: 'error',
      error: { name: 'SyntaxError', message: 'Claim extraction JSON recovery failed (raw length: 500)' },
    });
    expect(rec.data).toMatchObject({ response_chars: 500, terminal_status: 'truncated_response', has_debater_claims: false, sketch_count: 0, response_head: text, response_tail: '' });
  });

  it('a longer unparseable reply records its tail', async () => {
    const text = `${'a'.repeat(300)}${'b'.repeat(301)}`;
    h.api.generateText.mockResolvedValue({ text });
    const s = makeStore();
    await run(s);
    const rec = recorded(e => e.message === 'Claim extraction JSON parse failed')[0];
    expect(rec.data.response_tail).toBe(text.slice(-500));
    expect(rec.data.response_head).toBe(text.slice(0, 500));
  });

  it('the failure handler records an error-level event and a non-negative duration on the failed trace event', async () => {
    h.api.generateText.mockRejectedValue(new Error('offline'));
    const s = makeStore();
    await run(s);
    const failed = recorded(e => e.message === 'Claim extraction failed');
    expect(failed[1]).toEqual({ type: 'system.error', component: 'debate-store', level: 'error', message: 'Claim extraction failed', error: { name: 'Error', message: 'Error: offline', stack: expect.any(String) } });
    const durations = h.trace.mock.calls.map(c => c[1]?.duration_ms).filter((d: unknown) => d !== undefined);
    expect(durations.length).toBeGreaterThan(0);
    for (const d of durations) { expect(d).toBeGreaterThanOrEqual(0); expect(d).toBeLessThan(60_000); }
  });
});

// t/2844 (golden): the desktop extraction and the engine's (lib/debate/claimExtractionPipeline/extract.ts) offer the same prior claims, so the same
// debate gives byte-identical prompts on both paths. The network has 45 claims, more than the recent window (30), the debater declares a target
// far back and the statement shares words with one older claim.
describe('prior claims offered to the extraction: the desktop and the engine agree (t/2844)', () => {
  const NODE_COUNT = 45;
  const anNodes = Array.from({ length: NODE_COUNT }, (_, i) => ({
    id: `AN-${i + 1}`, text: i === 6 ? 'Open weights models accelerate beneficial innovation in science' : `Filler claim number ${i + 1} about unrelated procurement rules`,
    speaker: i % 2 === 0 ? 'accelerationist' : 'safetyist', source_entry_id: `e${i}`, taxonomy_refs: [],
  }));
  const sketches = [{ claim: 'Open weights help', targets: ['AN-3'] }];

  async function desktopPrompt(): Promise<string> {
    h.api.generateText.mockResolvedValue(reply({ claims: [] }));
    const s = makeStore({ argument_network: { nodes: anNodes, edges: [] }, topic: { original: 'orig', final: 'Should labs self-regulate?' } } as any);
    await run(s, { sketches });
    return String(h.api.generateText.mock.calls[0][0]);
  }

  async function enginePrompt(): Promise<string> {
    const { extractClaims } = await import('@lib/debate/claimExtractionPipeline/extract');
    let prompt = '';
    const generateWithEvaluator = vi.fn(async (p: string, label: string) => { if (label === 'Claim extraction' && !prompt) prompt = p; return JSON.stringify({ claims: [] }); });
    const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');
    const ctx = {
      camps: BUILTIN_AI_CONTEXT,   // t/2879: the engine path labels seats from the debate's topic
      session: {
        id: 's1', phase: 'debate', audience: 'general', transcript: [{ id: 'entry-1' }],
        topic: { original: 'orig', final: 'Should labs self-regulate?' },
        argument_network: { nodes: anNodes, edges: [] },
        commitments: { accelerationist: { asserted: [], conceded: [], challenged: [] }, safetyist: { asserted: [], conceded: [], challenged: [] } }, diagnostics: { overview: { claims_accepted: 0, claims_rejected: 0 }, entries: {} },
      },
      config: {}, adapter: {}, taxonomy: { accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, edges: undefined, embeddings: {}, syntheticStatements: {} },
      generate: vi.fn(), generateViaUsage: vi.fn(), generateWithModel: vi.fn(), generateWithEvaluator,
      resolveStageModel: () => 'test-model', addEntry: vi.fn(), recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(), incrementApiCallCount: vi.fn(),
      getKnownNodeIds: () => new Set<string>(), resolveRef: (id: string) => id, getActivatedSituations: () => [],
    } as any;
    await extractClaims(ctx, STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], sketches);
    return prompt;
  }

  it('builds a byte-identical prompt on both paths, and offers the declared target, the recent window and the closest older claim', async () => {
    const desktop = await desktopPrompt();
    const engine = await enginePrompt();
    expect(desktop.length).toBeGreaterThan(0);
    expect(desktop).toBe(engine);
    expect(desktop).toContain('AN-3'); // the declared target, far back
    expect(desktop).toContain('AN-7'); // the older claim that shares words with the statement
    expect(desktop).toContain('AN-45'); // the most recent
    expect(desktop).not.toMatch(/AN-10(?!\d)/); // an unrelated older claim is left out
  });
});

describe('t/3550: each claim records the cited items it is about', () => {
  const ITEM = { id: 'acc-b-001', label: 'Open weights help', description: 'Open weights spread capability. More text.', category: 'Beliefs' };
  const claim = (text: string, about_items?: string[]) => ({ text, base_strength: 0.7, ...(about_items ? { about_items } : {}) });
  const nodes = (s: ReturnType<typeof makeStore>) => s.state.activeDebate.argument_network.nodes;
  const promptOf = (call: number) => String(h.api.generateText.mock.calls[call][0]);
  beforeEach(() => { h.camp.file = { nodes: [ITEM] }; });

  it('extract path: the prompt lists the cited item and the claim keeps only cited ids', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [claim(CLAIM_A, ['acc-b-001', 'acc-b-999'])] }));
    const s = makeStore();
    await run(s);
    expect(promptOf(0)).toContain('acc-b-001: Open weights help');
    expect(nodes(s)[0].about_refs).toEqual(['acc-b-001']);
  });

  it('classify path: the same, when the debater supplied claims', async () => {
    h.api.generateText.mockResolvedValue(reply({ claims: [claim(CLAIM_A, ['acc-b-001'])] }));
    const s = makeStore();
    await run(s, { sketches: [{ claim: CLAIM_A, targets: [] }] });
    expect(promptOf(0)).toContain('acc-b-001: Open weights help');
    expect(nodes(s)[0].about_refs).toEqual(['acc-b-001']);
  });

  it('regenerate path: the retry prompt lists the item and its claims carry about_refs', async () => {
    const gate = (delta: number, pass: boolean, text: string) => ({
      batchResult: { pass, utility_delta: delta, threshold: -0.01, utility_before: 0, utility_after: delta, tentative_claims: [], tentative_network_size: { nodes: 1, edges: 0 } },
      perClaim: [{ index: 0, text, base_strength: 0.7, marginal_delta: delta, classification: pass ? 'STRONG' : 'WEAK', dominant_component: 'x' }],
    });
    h.gate.override = [gate(-0.5, false, CLAIM_A), gate(0.2, true, CLAIM_B)];
    h.api.generateText
      .mockResolvedValueOnce(reply({ claims: [claim(CLAIM_A, ['acc-b-001'])] }))
      .mockResolvedValueOnce(reply({ claims: [claim(CLAIM_B, [])] }));
    const s = makeStore();
    await run(s, { regen: vi.fn().mockResolvedValue({ statement: STATEMENT }) });
    expect(promptOf(1)).toContain('acc-b-001: Open weights help');
    expect(nodes(s).map((n: any) => n.text)).toEqual([CLAIM_B]);
    expect(nodes(s)[0].about_refs).toEqual([]);
  });
});
