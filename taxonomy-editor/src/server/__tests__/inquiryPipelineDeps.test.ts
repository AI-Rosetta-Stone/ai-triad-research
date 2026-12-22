// @vitest-environment node
//
// t/3581 — the non-trivial parts of the server deps assembly: buildGroundingTaxonomy merges the
// per-pov corpus across camps (getAssembledCorpus is per-pov), skips an unreadable camp with a WARN,
// and the stage mapping folds the pipeline's 5-stage vocabulary onto the job store's 4 stages.
// runInquiryPipeline is mocked to capture the assembled deps without running a real pipeline.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { InquiryPipelineDeps } from '../../../../lib/debate/inquiryPipeline.js';
import { createDebateProgressTracker, type DebateProgressUpdate } from '../../../../lib/debate/debateProgressMapping.js';
import type { DebateProgress } from '../../../../lib/debate/debateEngine/internals.js';

const h = vi.hoisted(() => ({
  corpora: new Map<string, { povNodes: unknown[]; situationNodes: unknown[]; nodeEmbeddings: Record<string, unknown> }>(),
  fail: new Set<string>(),
  capturedDeps: null as InquiryPipelineDeps | null,
  warnSpy: vi.fn(),
  recordSpy: vi.fn(),
  saveDebateSessionSpy: vi.fn(async () => ({ newVersion: 1 })),
  runHeadlessDebateMock: vi.fn(async () => ({ session: { id: 'session-1' }, terminationReason: undefined })),
}));

vi.mock('../routes/corpusAssemblyCache.js', () => ({
  getAssembledCorpus: async (pov: string) => {
    if (h.fail.has(pov)) throw new Error(`corpus read failed: ${pov}`);
    return h.corpora.get(pov) ?? { povNodes: [], situationNodes: [], nodeEmbeddings: {}, allNodeIds: [] };
  },
}));
const computeQueryEmbeddingSpy = vi.fn(async (_text: string) => Array.from({ length: 384 }, (_, i) => i / 384));
vi.mock('../ai/aiBackends.js', () => ({
  getModelRegistry: () => ({ backends: [], models: [] }),
  computeEmbeddings: async () => ({ vectors: [] }),
  computeQueryEmbedding: (text: string) => computeQueryEmbeddingSpy(text),
  generateText: vi.fn(),
}));
// t/492: the server reads sources-index.json through the storage reader; the test controls what it returns.
const sourcesIndexHolder = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../storage/sourcesIndexReader.js', () => ({ loadSourcesIndex: async () => sourcesIndexHolder.value }));
vi.mock('../../../../lib/debate/headlessRunner.js', () => ({ runHeadlessDebate: h.runHeadlessDebateMock }));
vi.mock('../storage/debateStore.js', () => ({ saveDebateSession: h.saveDebateSessionSpy }));
vi.mock('../../../../lib/debate/taxonomyLoader.js', () => ({ loadTopicTaxonomy: () => ({ taxonomy: { embeddings: {} }, topic: { id: 'ai-policy' } }) }));   // t/2764, t/2778: the deps load the pair with loadTopicTaxonomy
vi.mock('../config.js', () => ({ getProjectRoot: () => '/repo' }));
vi.mock('../../../../lib/debate/inquiryPipeline.js', () => ({
  runInquiryPipeline: async (_req: unknown, deps: InquiryPipelineDeps) => { h.capturedDeps = deps; return { schemaVersion: 1 }; },
}));
vi.mock('../logger.js', () => ({ log: { server: { warn: h.warnSpy, info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: h.recordSpy }) }));

import { buildInquiryRunPipeline } from '../inquiryPipelineDeps.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const REQUEST = { question: 'q', fidelity: 'standard' as const };
const ctxOnStage = vi.fn();
const CTX = { onStage: ctxOnStage, jobId: 'job-123' };

beforeEach(() => {
  h.corpora.clear(); h.fail.clear(); h.capturedDeps = null;
  h.warnSpy.mockClear(); h.recordSpy.mockClear(); ctxOnStage.mockClear();
  computeQueryEmbeddingSpy.mockClear();
  h.saveDebateSessionSpy.mockClear().mockResolvedValue({ newVersion: 1 });
  h.runHeadlessDebateMock.mockClear().mockResolvedValue({ session: { id: 'session-1' }, terminationReason: undefined });
  // Each camp's pov file contributes one distinct node + embedding; situations are shared.
  for (const pov of ['accelerationist', 'safetyist', 'skeptic', 'cross-cutting']) {
    h.corpora.set(pov, { povNodes: [{ id: `${pov}-n1` }], situationNodes: [{ id: 'sit-1' }], nodeEmbeddings: { [`${pov}-n1`]: { pov, vector: [0] } } });
  }
});

describe('t/3581 — buildGroundingTaxonomy (camp merge)', () => {
  it('merges povNodes + nodeEmbeddings across all camps; situationNodes taken once', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const tax = h.capturedDeps!.taxonomy as unknown as { povNodes: { id: string }[]; situationNodes: unknown[]; nodeEmbeddings: Record<string, unknown> };
    expect(tax.povNodes.map(n => n.id).sort()).toEqual(['accelerationist-n1', 'cross-cutting-n1', 'safetyist-n1', 'skeptic-n1']);
    expect(Object.keys(tax.nodeEmbeddings).length).toBe(4);
    expect(tax.situationNodes).toHaveLength(1); // shared file, not duplicated 4×
  });

  it('reads the files of the topic camps (and its situations fallback), no AI camp file, under a non-AI topic (t/1969 S5)', async () => {
    h.corpora.set('utilities', { povNodes: [{ id: 'utilities-n1' }], situationNodes: [{ id: 'sit-1' }], nodeEmbeddings: {} });
    h.corpora.set('regulators', { povNodes: [{ id: 'regulators-n1' }], situationNodes: [{ id: 'sit-1' }], nodeEmbeddings: {} });
    await buildInquiryRunPipeline(nonAiTopicContext())(REQUEST, CTX);
    const tax = h.capturedDeps!.taxonomy as unknown as { povNodes: { id: string }[] };
    expect(tax.povNodes.map(n => n.id).sort()).toEqual(['cross-cutting-n1', 'regulators-n1', 'utilities-n1']); // the manifest's declared situations fallback is read; no AI camp file is
  });

  it('skips an unreadable camp with a WARN, keeps the others', async () => {
    h.fail.add('skeptic');
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const tax = h.capturedDeps!.taxonomy as unknown as { povNodes: { id: string }[] };
    expect(tax.povNodes.map(n => n.id)).not.toContain('skeptic-n1');
    expect(tax.povNodes).toHaveLength(3);
    expect(h.warnSpy.mock.calls.some(c => /skeptic/.test(JSON.stringify(c)))).toBe(true);
    expect(h.recordSpy.mock.calls.some(c => c[0]?.level === 'warn')).toBe(true);
  });

  it('all camps unreadable → empty taxonomy + WARN (pipeline degrades to empty grounding)', async () => {
    for (const pov of ['accelerationist', 'safetyist', 'skeptic', 'cross-cutting']) h.fail.add(pov);
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const tax = h.capturedDeps!.taxonomy as unknown as { povNodes: unknown[] };
    expect(tax.povNodes).toHaveLength(0);
    expect(h.warnSpy).toHaveBeenCalled();
  });
});

describe('t/3581 — stage mapping (pipeline 5-stage → job 4-stage)', () => {
  it('folds deriving→grounding and projecting→judging; passes debating/synthesizing through', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const onStage = h.capturedDeps!.onStage!;
    onStage('deriving'); onStage('grounding'); onStage('debating'); onStage('projecting'); onStage('synthesizing');
    expect(ctxOnStage.mock.calls.map(c => c[0])).toEqual(['grounding', 'grounding', 'debating', 'judging', 'synthesizing']);
  });
});

// t/4289/t/4290: without computeQueryEmbedding on the server inquiry adapter, every run fell back
// to lexical relevance, skipped claim attribution, and skipped turn embeddings for convergence —
// all three gate on this adapter member being present. Exercises the REAL createInquiryAdapter()
// (via buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)'s captured deps.adapter), not a fixture — must fail on main
// before the fix (deps.adapter.computeQueryEmbedding undefined) and pass after.
describe('t/4289/t/4290 — server inquiry adapter wires computeQueryEmbedding', () => {
  it('deps.adapter.computeQueryEmbedding is defined and returns a 384-dim vector', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const adapter = h.capturedDeps!.adapter;
    expect(adapter.computeQueryEmbedding).toBeDefined();
    const { vector } = await adapter.computeQueryEmbedding!('what is the risk?');
    expect(vector).toHaveLength(384);
    expect(computeQueryEmbeddingSpy).toHaveBeenCalledWith('what is the risk?');
  });

  it('does not swallow a computeQueryEmbedding failure — propagates so the engine\'s own fallback+WARN can handle it', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const adapter = h.capturedDeps!.adapter;
    computeQueryEmbeddingSpy.mockRejectedValueOnce(new Error('ONNX runtime unavailable'));
    await expect(adapter.computeQueryEmbedding!('q')).rejects.toThrow('ONNX runtime unavailable');
  });
});

// t/4338: runHeadlessDebate's session was never persisted, so result.debateId (session.id)
// pointed at nothing — "View raw run" (t/3617) 404'd for every inquiry answer ever produced.
describe('t/4338 + t/476 — the debate session is saved by persistSession, not inside runDebate', () => {
  it('persistSession saves with mustNotExist:true, listedButExempt:true, and the typed origin marker', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const config = { model: 'test-model', topic: 'q' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0];
    await h.capturedDeps!.runDebate(config, 'q');
    expect(h.saveDebateSessionSpy).not.toHaveBeenCalled(); // t/476: runDebate no longer saves

    await h.capturedDeps!.persistSession!({ id: 'session-1' } as never);

    expect(h.saveDebateSessionSpy).toHaveBeenCalledTimes(1);
    const [savedSession, caller, opts] = h.saveDebateSessionSpy.mock.calls[0];
    expect((savedSession as { id: string }).id).toBe('session-1');
    expect((savedSession as { origin: { mode: string; inquiry_id: string } }).origin).toEqual({ mode: 'inquiry', inquiry_id: 'job-123' });
    expect(caller).toBe('inquiry');
    expect(opts).toEqual({ mustNotExist: true, listedButExempt: true });
  });

  it('refuses to run the debate when the config topic is not the inquiry question (t/284 item 6), before any spend', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const config = { model: 'test-model', topic: 'a different topic' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0];
    await expect(h.capturedDeps!.runDebate(config, 'q')).rejects.toThrow(/does not match the inquiry question/);
    expect(h.runHeadlessDebateMock).not.toHaveBeenCalled();
  });

  it('runDebate still returns the session/terminationReason to the pipeline', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const config = { model: 'test-model', topic: 'q' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0];
    const result = await h.capturedDeps!.runDebate(config, 'q');
    expect(result.session).toEqual({ id: 'session-1' });
  });

  it('a save failure is logged, does not throw, and the job result drops its debate link', async () => {
    h.saveDebateSessionSpy.mockRejectedValueOnce(new Error('WRITE_CONFLICT'));
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    await expect(h.capturedDeps!.persistSession!({ id: 'session-1' } as never)).resolves.toBeUndefined();
    expect(h.warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-123' }),
      expect.stringContaining('Failed to persist inquiry debate session'),
    );
    expect(h.recordSpy).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });
});

// t/4917: on hosted, runDebate dropped the pipeline's onProgress and deps never set
// onDebateProgress, so no debate event reached the job and the poll sat at the 15% floor with no
// stageDetail (observed live on prod 4b8d8830). These fail on that wiring.
describe('t/4917 — debate progress reaches the job through the prod wiring', () => {
  const config = { model: 'test-model', topic: 'q' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0];

  it('runDebate relays the pipeline-supplied onProgress to runHeadlessDebate', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    const onProgress = vi.fn();
    await h.capturedDeps!.runDebate(config, 'q', onProgress);
    expect(h.runHeadlessDebateMock.mock.calls[0][4]).toBe(onProgress);   // t/2778: after config, adapter, taxonomy and the topic
  });

  it('runDebate passes the loaded taxonomy with the context it was loaded for (t/2778)', async () => {
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    await h.capturedDeps!.runDebate(config, 'q', vi.fn());
    expect(h.runHeadlessDebateMock.mock.calls[0][2]).toEqual({ embeddings: {} });
    expect(h.runHeadlessDebateMock.mock.calls[0][3]).toEqual({ id: 'ai-policy' });
  });

  it('runDebate refuses a request topic that is not the loaded taxonomy\'s, and runs no debate (t/2778, PA t/2778#11 b)', async () => {
    const other = nonAiTopicContext();
    await buildInquiryRunPipeline(other)(REQUEST, CTX);
    await expect(h.capturedDeps!.runDebate(config, 'q', vi.fn())).rejects.toMatchObject({
      code: 'INQUIRY_TOPIC_NOT_SERVED',
      message: expect.stringContaining(`the inquiry debate can only use the "ai-policy" taxonomy, and this request is for "${other.id}"`),
    });
    expect(h.runHeadlessDebateMock).not.toHaveBeenCalled();
  });

  it('deps.onDebateProgress is the job context\'s sink', async () => {
    const onDebateProgress = vi.fn();
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, { ...CTX, onDebateProgress });
    expect(h.capturedDeps!.onDebateProgress).toBe(onDebateProgress);
  });

  it('engine events arrive at the job sink as rising {fraction, detail} updates', async () => {
    const updates: DebateProgressUpdate[] = [];
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, { ...CTX, onDebateProgress: (u: DebateProgressUpdate) => updates.push(u) });
    const deps = h.capturedDeps!;
    // The engine emits raw DebateProgress through whatever onProgress runDebate was handed.
    h.runHeadlessDebateMock.mockImplementationOnce(async (_c: unknown, _a: unknown, _t: unknown, _topic: unknown, onProgress?: (p: DebateProgress) => void) => {   // t/2778: the topic is the 4th argument
      onProgress?.({ phase: 'opening', speaker: 'accelerationist', totalRounds: 2, message: 'Accelerationist preparing opening statement' });
      onProgress?.({ phase: 'debate', speaker: 'safetyist', round: 1, totalRounds: 2, message: 'safetyist responding (round 1)' });
      onProgress?.({ phase: 'debate', speaker: 'skeptic', round: 2, totalRounds: 2, message: 'skeptic responding (round 2)' });
      return { session: { id: 'session-1' }, terminationReason: undefined };
    });
    // Same wiring runInquiryPipeline uses (lib/debate/inquiryPipeline.ts, Stage 3).
    await deps.runDebate(config, 'q', deps.onDebateProgress ? createDebateProgressTracker(deps.onDebateProgress) : undefined);

    expect(updates.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < updates.length; i++) expect(updates[i].fraction).toBeGreaterThan(updates[i - 1].fraction);
    expect(updates.every(u => typeof u.detail === 'string' && u.detail.length > 0)).toBe(true);
  });
});

describe('t/492 — the inquiry debate carries document titles from sources-index.json', () => {
  const INDEX = { schema_version: 1, docs: [
    { id: 'doc-a', title: 'The Title of A', resolved_url: 'https://example.org/a', provenance: [{ id: 'prov-a' }] },
    { id: 'doc-b', title: '' },
  ] } as unknown;

  it('the config passed to runHeadlessDebate carries docTitles when the index has titles', async () => {
    sourcesIndexHolder.value = INDEX;
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    await h.capturedDeps!.runDebate({ model: 'test-model', topic: 'q' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0], 'q');
    const cfg = h.runHeadlessDebateMock.mock.calls[0][0] as unknown as { docTitles?: Record<string, unknown> };
    expect(cfg.docTitles).toEqual({ 'doc-a': { title: 'The Title of A', resolved_url: 'https://example.org/a', provenance_label: 'prov-a' } });
  });

  it('the config carries no docTitles key when the reader returns null', async () => {
    sourcesIndexHolder.value = null;
    h.runHeadlessDebateMock.mockClear();
    await buildInquiryRunPipeline(BUILTIN_AI_CONTEXT)(REQUEST, CTX);
    await h.capturedDeps!.runDebate({ model: 'test-model', topic: 'q' } as unknown as Parameters<InquiryPipelineDeps['runDebate']>[0], 'q');
    const cfg = h.runHeadlessDebateMock.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect('docTitles' in cfg).toBe(false);
    expect(cfg.soulResolver).toBeDefined(); // the existing soulResolver injection is unchanged
  });
});
