// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): runTurnPipeline's EVIDENCE (2.5) and CITATION BANK (2.6) stages as they are
// on main. Both are deterministic. The expected evidence block and bank block are computed here with the same library calls and
// arguments the stage should make (retrieveSourceEvidence with 3 facts / 2 key points; buildCitationBank, buildScopedCitationBank,
// formatCitationBank), so a changed argument, a dropped scope input or a dropped prompt injection shows. Also pinned: the
// diagnostics entry, the recorder events, the progress event, the frozen paths and both non-fatal failure records.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { TurnPipelineInput, StageGenerateFn } from '../turnPipeline.js';
import { retrieveSourceEvidence, type SourceEvidenceIndex, type DocMetaMap } from '../evidenceFromSummaries.js';
import { buildCitationBank, buildScopedCitationBank, formatCitationBank } from '../citationResolution.js';
import { makeBaseInput as harnessBaseInput, makeGenerate, VALID_PLAN } from './__tests__/testHarness.js';

/** The harness input with the ids this file's plans target marked known: with none known the plan's target_nodes are dropped (fail closed, t/2331). */
const makeBaseInput = (overrides?: Partial<TurnPipelineInput>): TurnPipelineInput => harnessBaseInput({ availablePovNodeIds: ['acc-beliefs-001', 'acc-desires-002'], ...overrides });

import { planArgumentText } from './stage-evidence.js';

/** The retrieval ranks by the plan's argument (t/2329): the expected blocks are built with the same text the stage passes. */
const Q = { queryText: planArgumentText(VALID_PLAN) };

const NODE = 'acc-beliefs-001';
const OTHER = 'acc-desires-002';
const CLAIMS = ['Training compute doubled every six months between 2018 and 2023', 'Open-weight releases cut inference prices by eighty percent', 'Regulatory sandboxes shortened approval cycles in Singapore', 'Chip export controls reduced data-centre build-outs in three regions', 'Benchmark saturation now arrives within a year of release', 'Startup formation rose where licensing stayed light'];
const POINTS = ['Openness speeds diffusion of safety tooling', 'Concentrated labs slow independent auditing', 'Early deployment surfaces failure modes sooner', 'Permissive licences grow the research workforce', 'Competition lowers the cost of evaluation'];
const fact = (doc: string, n: number, extra: Record<string, unknown> = {}) => ({ claim: CLAIMS[n - 1], label: `F${n}`, doc_id: doc, specificity: 'precise', ...extra });
const kp = (doc: string, n: number) => ({ stance: 'supports', pov: 'accelerationist', point: POINTS[n - 1], verbatim: `verbatim ${n}`, doc_id: doc });
const INDEX: SourceEvidenceIndex = {
  [NODE]: {
    facts: [fact('doc-a', 1, { doc_position: 'supports' }), fact('doc-b', 2, { doc_position: 'disputes', temporal_bound: '2024' }), fact('doc-c', 3), fact('doc-a', 4), fact('doc-d', 5)],
    keyPoints: [kp('doc-a', 1), kp('doc-b', 2), kp('doc-c', 3), kp('doc-e', 4)],
  },
  [OTHER]: { facts: [fact('doc-f', 6)], keyPoints: [kp('doc-g', 5)] },
};
const TITLES = { 'doc-a': 'Alpha Report', 'doc-b': { title: 'Beta Study', author: 'B. Author' }, 'doc-c': 'Gamma Brief', 'doc-f': 'Foxtrot Paper', 'doc-g': 'Golf Notes' } as unknown as TurnPipelineInput['docTitles'];
const POLICIES = [{ id: 'pol-001', action: 'Fund open compute' }];

const planWith = (targets: string[]) => makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: targets })]]);
const draftPrompt = (gen: StageGenerateFn): string => {
  const calls = (gen as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const c = calls.find((a) => String(a[3]).endsWith(' draft'));
  if (!c) throw new Error(`no draft call; labels: ${calls.map((a) => a[3]).join(', ')}`);
  return String(c[0]);
};
const docMetaOf = (titles: TurnPipelineInput['docTitles']): DocMetaMap => {
  const m: DocMetaMap = {};
  for (const [id, e] of Object.entries(titles ?? {})) m[id] = typeof e === 'string' ? { title: e } : (e as DocMetaMap[string]);
  return m;
};
const recs = (type: string) => h.records.filter((r) => r.type === type);

beforeEach(() => { h.records.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline: EVIDENCE (2.5)', () => {
  it('retrieves 3 facts / 2 key points for the plan targets, puts the block in the result, the diagnostics and the draft prompt', async () => {
    const gen = planWith([NODE]);
    const onProgress = vi.fn();
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), gen, onProgress);
    const expected = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q);
    expect(expected.facts.length).toBe(3);
    expect(expected.keyPoints.length).toBe(2);
    const block = `\n\n${expected.formattedBlock}`;
    expect(result.evidenceBlock).toBe(block);
    // The bank block (2.6) is injected after this, ahead of the output schema.
    expect(draftPrompt(gen)).toContain(`${block}\n\nYou MUST cite at least one source from the evidence above by title in your statement.\n\n`);
    const diag = result.stage_diagnostics.find((d) => d.stage === 'evidence');
    expect(diag).toEqual({
      stage: 'evidence', prompt: `target_nodes: ${NODE}`, raw_response: expected.formattedBlock, model: 'deterministic', temperature: 0, response_time_ms: 0,
      work_product: {
        facts: expected.facts, keyPoints: expected.keyPoints, nodesCovered: expected.nodesCovered, totalCandidates: expected.totalCandidates,
        ...(expected.diversity ? {
          raw_count: expected.diversity.raw_count, candidate_count: expected.diversity.candidate_count, dedup_removed: expected.diversity.dedup_removed,
          source_diversity: expected.diversity.source_diversity, has_dispute: expected.diversity.has_dispute, temporal_range: expected.diversity.temporal_range,
        } : {}),
        // Added to this entry later by the post-draft evidence citation verification; pinned with that stage.
        citation_pipeline: expect.any(Array),
        evidence_utilization: expect.any(Object),
      },
    });
    expect(recs('turn.evidence')).toEqual([{
      type: 'turn.evidence', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: `Evidence: ${expected.facts.length} facts, ${expected.keyPoints.length} keyPoints`,
      data: {
        facts_count: expected.facts.length, keypoints_count: expected.keyPoints.length, candidate_pool: expected.totalCandidates, contradicting_count: expected.contradicting.length,
        ...(expected.diversity ? { dedup_removed: expected.diversity.dedup_removed, source_diversity: expected.diversity.source_diversity, has_dispute: expected.diversity.has_dispute, temporal_range: expected.diversity.temporal_range, ...(expected.diversity.shared_words ? { shared_words: expected.diversity.shared_words } : {}) } : {}),
      },
    }]);
    expect(onProgress).toHaveBeenCalledWith('evidence', 'Accelerationist retrieving evidence...', expect.objectContaining({ step: expect.any(Number), total: expect.any(Number) }));
  });

  it('passes ignoredEvidenceDocIds through as a set, and leaves the option out when the list is empty', async () => {
    const gen = planWith([NODE]);
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES, ignoredEvidenceDocIds: ['doc-a'] }), gen);
    const expected = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, { ...Q, ignoredDocIds: new Set(['doc-a']) });
    expect(result.evidenceBlock).toBe(`\n\n${expected.formattedBlock}`);
    expect(result.evidenceBlock).not.toBe(`\n\n${retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q).formattedBlock}`);
    const none = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES, ignoredEvidenceDocIds: [] }), planWith([NODE]));
    expect(none.evidenceBlock).toBe(`\n\n${retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q).formattedBlock}`);
  });

  it('a frozen evidence block is reused as is, and nothing is retrieved', async () => {
    const gen = planWith([NODE]);
    const frozen = '\n\nFROZEN EVIDENCE BLOCK';
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, frozenEvidenceBlock: frozen }), gen);
    expect(result.evidenceBlock).toBe(frozen);
    expect(draftPrompt(gen)).toContain(`${frozen}\n\nYou MUST cite at least one source`);
    expect(result.stage_diagnostics.some((d) => d.stage === 'evidence')).toBe(false);
    expect(recs('turn.evidence')).toEqual([]);
  });

  it('no plan targets, or no index, means no evidence and no citing instruction', async () => {
    for (const [targets, index] of [[[], INDEX], [[NODE], undefined]] as const) {
      h.records.length = 0;
      const gen = planWith([...targets]);
      const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: index }), gen);
      expect(result.evidenceBlock).toBe('');
      expect(draftPrompt(gen)).not.toContain('You MUST cite at least one source');
      expect(recs('turn.evidence')).toEqual([]);
    }
  });

  it('a retrieval that throws records a WARN and proceeds without evidence; the bank failure is recorded too', async () => {
    const bad = { get [NODE]() { throw new Error('index exploded'); } } as unknown as SourceEvidenceIndex;
    Object.defineProperty(bad, 'other', { enumerable: true, get() { throw new Error('index exploded'); } });
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: bad }), planWith([NODE]));
    expect(result.evidenceBlock).toBe('');
    const warns = recs('system.error');
    expect(warns.find((r) => r.message === 'Evidence retrieval failed — proceeding without evidence')).toMatchObject({ component: 'turn-pipeline', level: 'warn', error: { name: 'Error', message: 'Error: index exploded' } });
    expect(warns.find((r) => r.message === 'Citation bank build failed')).toMatchObject({ component: 'turn-pipeline', level: 'warn', error: { name: 'Error', message: 'Error: index exploded' } });
    const warned = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(warned).toContain('[pipeline] Citation bank build failed: index exploded');
  });
});

describe('runTurnPipeline: CITATION BANK (2.6)', () => {
  it('builds the full bank, scopes it to evidence docs, prior refs and targets, and injects the scoped bank into the draft prompt', async () => {
    const gen = planWith([NODE]);
    const input = makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES, policyRegistry: POLICIES, priorRefs: [OTHER] });
    await runTurnPipeline(input, gen);
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q);
    const full = buildCitationBank(INDEX, docMetaOf(TITLES), POLICIES);
    const scoped = buildScopedCitationBank(full, {
      evidenceDocIds: new Set([...ev.facts.map((f) => f.doc_id), ...ev.keyPoints.map((k) => k.doc_id)]),
      priorCitedDocIds: new Set(['doc-f', 'doc-g']),
      targetNodeIds: [NODE],
      evidenceIndex: INDEX,
    });
    expect(scoped.length).toBeGreaterThan(0);
    expect(draftPrompt(gen)).toContain(`\n\n${formatCitationBank(scoped)}\n\nRespond ONLY with a JSON`);
    expect(recs('turn.citation_bank')).toEqual([{
      type: 'turn.citation_bank', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: `Citation bank: ${scoped.length} scoped / ${full.length} full`,
      data: { scoped_entries: scoped.length, full_entries: full.length, tokens_saved_est: Math.round((full.length - scoped.length) * 25) },
    }]);
  });

  it('prior refs that are not in the index add nothing; without prior refs the scope has no prior set', async () => {
    const gen = planWith([NODE]);
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES, priorRefs: ['zzz-none-001'] }), gen);
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q);
    const full = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    const scoped = buildScopedCitationBank(full, {
      evidenceDocIds: new Set([...ev.facts.map((f) => f.doc_id), ...ev.keyPoints.map((k) => k.doc_id)]),
      priorCitedDocIds: undefined, targetNodeIds: [NODE], evidenceIndex: INDEX,
    });
    expect(draftPrompt(gen)).toContain(`\n\n${formatCitationBank(scoped)}\n\nRespond ONLY with a JSON`);
  });

  it('an empty index builds no bank block and records no bank event; no index skips the stage', async () => {
    for (const index of [{}, undefined]) {
      h.records.length = 0;
      const gen = planWith([NODE]);
      await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: index as SourceEvidenceIndex | undefined }), gen);
      expect(recs('turn.citation_bank')).toEqual([]);
      expect(draftPrompt(gen)).not.toMatch(/CITATION BANK/i);
    }
  });
});

describe('runTurnPipeline: EVIDENCE and BANK log lines, guards and scope inputs', () => {
  const logs = (): string[] => (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
  const warns = (): string[] => (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));

  it('logs the evidence counts and the bank sizes, path and build time', async () => {
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), planWith([NODE]));
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, TITLES, Q);
    expect(logs()).toContain(`[pipeline] EVIDENCE retrieved: ${ev.facts.length} facts, ${ev.keyPoints.length} keyPoints, block=${ev.formattedBlock.length} chars`);
    expect(logs().find((l) => l.startsWith('[pipeline] Citation bank built:'))).toMatch(/^\[pipeline\] Citation bank built: \d+ scoped \/ \d+ full entries, path=bank-scrub \(intended=A\), \d{1,6}ms$/);
  });

  it('the intended citation path is B for a gemini or claude model and A otherwise; the path used is always bank-scrub', async () => {
    for (const [model, intended] of [['gemini-3.5-flash-lite', 'B'], ['claude-sonnet-5', 'B'], ['openai-gpt-4', 'A']] as const) {
      (console.log as unknown as { mockClear: () => void }).mockClear();
      await runTurnPipeline(makeBaseInput({ model, sourceEvidenceIndex: INDEX, docTitles: TITLES }), planWith([NODE]));
      expect(logs().find((l) => l.startsWith('[pipeline] Citation bank built:'))).toContain(`, path=bank-scrub (intended=${intended}), `);
    }
  });

  it('logs the frozen evidence and frozen draft reuse', async () => {
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, frozenEvidenceBlock: 'XYZ' }), planWith([NODE]));
    expect(logs()).toContain('[pipeline] Evidence stage FROZEN — reusing prior output (3 chars)');
    await runTurnPipeline(makeBaseInput({ frozenDraft: { statement: 'Frozen statement.', claim_sketches: [], move_types: [], disagreement_type: 'EMPIRICAL' } as never }), planWith([NODE]));
    expect(logs()).toContain('[pipeline] Draft stage FROZEN — reusing prior output (skipping evidence, linkification, pre-check)');
  });

  it('warns with the first 100 characters of an Error, or the thrown value itself', async () => {
    const long = 'x'.repeat(150);
    const bad = { get [NODE]() { throw new Error(long); } } as unknown as SourceEvidenceIndex;
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: bad }), planWith([NODE]));
    expect(warns()).toContain(`[pipeline] Evidence retrieval failed: ${'x'.repeat(100)}`);
    (console.warn as unknown as { mockClear: () => void }).mockClear();
    const badStr = { get [NODE]() { throw 'plain failure'; } } as unknown as SourceEvidenceIndex;
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: badStr }), planWith([NODE]));
    expect(warns()).toContain('[pipeline] Evidence retrieval failed: plain failure');
  });

  it('a bank is still built when priorRefs is absent', async () => {
    const gen = planWith([NODE]);
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES, priorRefs: undefined }), gen);
    expect(recs('turn.citation_bank')).toHaveLength(1);
    expect(recs('system.error').some((r) => r.message === 'Citation bank build failed')).toBe(false);
  });

  it('a prior ref contributes its key points\' documents to the scope, not only its facts\'', async () => {
    const onlyKp: SourceEvidenceIndex = { ...INDEX, [OTHER]: { facts: [], keyPoints: [kp('doc-g', 5)] } };
    const gen = planWith([NODE]);
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: onlyKp, docTitles: TITLES, priorRefs: [OTHER] }), gen);
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', onlyKp, 3, 2, TITLES, Q);
    const full = buildCitationBank(onlyKp, docMetaOf(TITLES), undefined);
    const scope = { evidenceDocIds: new Set([...ev.facts.map((f) => f.doc_id), ...ev.keyPoints.map((k) => k.doc_id)]), targetNodeIds: [NODE], evidenceIndex: onlyKp };
    const withPrior = formatCitationBank(buildScopedCitationBank(full, { ...scope, priorCitedDocIds: new Set(['doc-g']) }));
    const without = formatCitationBank(buildScopedCitationBank(full, { ...scope, priorCitedDocIds: undefined }));
    expect(withPrior).not.toBe(without);
    expect(draftPrompt(gen)).toContain(`\n\n${withPrior}\n\nRespond ONLY with a JSON`);
  });
});

// Quality p/375#137: gaps the original code already had, pinned before the next slice.
describe('runTurnPipeline: EVIDENCE and BANK scope gaps', () => {
  const logs = (): string[] => (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));

  it('the selected key points\' documents are in the evidence tier of the scoped bank, ahead of the prior refs', async () => {
    const index: SourceEvidenceIndex = { [NODE]: { facts: [fact('doc-a', 1)], keyPoints: [kp('doc-k', 1)] }, [OTHER]: { facts: [fact('doc-p', 6)], keyPoints: [] } };
    const titles = { 'doc-a': 'Alpha Report', 'doc-k': 'Kilo Review', 'doc-p': 'Papa Survey' } as unknown as TurnPipelineInput['docTitles'];
    const gen = planWith([NODE]);
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: index, docTitles: titles, priorRefs: [OTHER] }), gen);
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', index, 3, 2, titles, Q);
    expect(ev.keyPoints.map((k) => k.doc_id)).toEqual(['doc-k']);
    const full = buildCitationBank(index, docMetaOf(titles), undefined);
    const scope = { priorCitedDocIds: new Set(['doc-p']), targetNodeIds: [NODE], evidenceIndex: index };
    const withKp = buildScopedCitationBank(full, { ...scope, evidenceDocIds: new Set(['doc-a', 'doc-k']) });
    const factsOnly = buildScopedCitationBank(full, { ...scope, evidenceDocIds: new Set(['doc-a']) });
    expect(withKp.map((e) => e.doc_id)).toEqual(['doc-a', 'doc-k', 'doc-p']);
    expect(factsOnly.map((e) => e.doc_id)).toEqual(['doc-a', 'doc-p', 'doc-k']);
    expect(draftPrompt(gen)).toContain(`\n\n${formatCitationBank(withKp)}\n\nRespond ONLY with a JSON`);
  });

  it('the plan\'s target nodes reach the scoped bank: their unselected documents fill the buffer tier', async () => {
    const index: SourceEvidenceIndex = { [NODE]: { facts: [fact('doc-a', 1), fact('doc-b', 2), fact('doc-c', 3), fact('doc-d', 4), fact('doc-h', 5)], keyPoints: [] } };
    const titles = { 'doc-a': 'Alpha Report', 'doc-b': 'Beta Study', 'doc-c': 'Gamma Brief', 'doc-d': 'Delta Memo', 'doc-h': 'Hotel Audit' } as unknown as TurnPipelineInput['docTitles'];
    const gen = planWith([NODE]);
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: index, docTitles: titles }), gen);
    const ev = retrieveSourceEvidence([NODE], 'accelerationist', index, 3, 2, titles, Q);
    const full = buildCitationBank(index, docMetaOf(titles), undefined);
    const evidenceDocIds = new Set(ev.facts.map((f) => f.doc_id));
    expect(evidenceDocIds.size).toBe(3);
    const withTargets = buildScopedCitationBank(full, { evidenceDocIds, priorCitedDocIds: undefined, targetNodeIds: [NODE], evidenceIndex: index });
    const withoutTargets = buildScopedCitationBank(full, { evidenceDocIds, priorCitedDocIds: undefined, targetNodeIds: undefined, evidenceIndex: index });
    expect(withTargets).toHaveLength(5);
    expect(withoutTargets).toHaveLength(3);
    expect(draftPrompt(gen)).toContain(`\n\n${formatCitationBank(withTargets)}\n\nRespond ONLY with a JSON`);
  });

  it('a retrieval with an empty formatted block puts no block in the prompt and pushes no evidence diagnostic', async () => {
    const index: SourceEvidenceIndex = { [NODE]: { facts: [], keyPoints: [] } };
    const gen = planWith([NODE]);
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: index }), gen);
    expect(logs()).toContain('[pipeline] EVIDENCE retrieved: 0 facts, 0 keyPoints, block=0 chars');
    expect(recs('turn.evidence')).toHaveLength(1);
    expect(result.evidenceBlock).toBe('');
    expect(result.stage_diagnostics.some((d) => d.stage === 'evidence')).toBe(false);
    expect(draftPrompt(gen)).not.toContain('You MUST cite at least one source');
  });

  it('the bank event estimates the tokens saved as 25 per entry left out of the scoped bank', async () => {
    await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), planWith([NODE]));
    const [event] = recs('turn.citation_bank') as Array<{ data: { scoped_entries: number; full_entries: number; tokens_saved_est: number } }>;
    // INDEX's OTHER node (doc-f, doc-g) is neither a target nor a prior ref, so the scope leaves it out.
    expect(event.data.full_entries - event.data.scoped_entries).toBe(2);
    expect(event.data.tokens_saved_est).toBe(50);
  });
});
