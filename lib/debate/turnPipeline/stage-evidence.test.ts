// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2329 + t/2330: what the evidence stage reads from the turn input: the budget, the plan's argument, and the opponent's nodes.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));

import { evidenceStage, opponentNodeFields } from './stage-evidence.js';
import { makeBaseInput, VALID_PLAN } from './__tests__/testHarness.js';
import type { SourceEvidenceIndex } from '../evidenceFromSummaries.js';
import type { PlanWorkProduct, StageDiagnostics } from '../types.js';

const MINE = 'acc-beliefs-001';
const THEIRS = 'saf-beliefs-001';
const fact = (n: number, claim: string, position = 'supports') => ({ claim, label: `F${n}`, doc_id: `doc-${n}`, specificity: 'precise', doc_position: position });
const kp = (n: number, point: string) => ({ stance: 'supports', pov: 'accelerationist', point, verbatim: `v${n}`, doc_id: `doc-${n}` });
const INDEX: SourceEvidenceIndex = {
  [MINE]: {
    facts: [fact(1, 'Alpha measurement of training compute growth'), fact(2, 'Beta survey of regulatory sandboxes in Singapore'), fact(3, 'Gamma report on open-weight inference prices'), fact(4, 'Delta audit of chip export licences')],
    keyPoints: [kp(1, 'Openness speeds diffusion of safety tooling'), kp(2, 'Early deployment surfaces failure modes sooner'), kp(3, 'Permissive licences grow the research workforce')],
  },
  [THEIRS]: { facts: [fact(7, 'Red teams elicited weapons advice from a released model', 'disputes')], keyPoints: [] },
};
const plan = (over: Partial<PlanWorkProduct> = {}): PlanWorkProduct => ({ ...VALID_PLAN, target_nodes: [MINE], ...over }) as PlanWorkProduct;
const run = async (over: Record<string, unknown>, p = plan()) => {
  const ids = new Set<string>(); const diags: StageDiagnostics[] = [];
  const block = await evidenceStage(makeBaseInput({ sourceEvidenceIndex: INDEX, ...over }), p, ids, diags);
  return { block, ids, diags };
};
const factLines = (block: string) => (block.match(/^\s+\[\d+\] "/gm) ?? []).length;

beforeEach(() => { h.records.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); });

describe('evidenceStage reads the budget from the turn input', () => {
  it('without one: 3 facts and 2 key points', async () => {
    const { block } = await run({});
    expect(factLines(block)).toBe(3);
    expect(block).toContain('[5]');
    expect(block).not.toContain('[6]');
  });
  it('a smaller budget (2+1) gives 2 facts and 1 key point', async () => {
    const { block } = await run({ evidenceBudget: { facts: 2, keyPoints: 1 } });
    expect(block).toContain('[3]');
    expect(block).not.toContain('[4]');
  });
  it('a larger budget (5+3) gives every fact the node has (4) and 3 key points', async () => {
    const { block } = await run({ evidenceBudget: { facts: 5, keyPoints: 3 } });
    expect(block).toContain('[7]');
    expect(block).not.toContain('[8]');
  });
});

describe('evidenceStage ranks by the plan argument', () => {
  it('the facts that share words with the plan come first', async () => {
    const p = plan({ argument_sketch: 'Chip export licences decide who can train', target_claims: [], planned_moves: [] });
    const { block } = await run({ evidenceBudget: { facts: 1, keyPoints: 0 } }, p);
    expect(block).toContain('Delta audit of chip export licences');
  });
});

describe('evidenceStage and the opponent (t/2330)', () => {
  const opp = { opponentNodeIds: [THEIRS] };
  it('adds one disputing fact of the opponent node by default, under its heading', async () => {
    const { block, ids } = await run(opp);
    expect(block).toContain("filed against the node the opponent's last claim rests on");
    expect(block).toContain('Red teams elicited weapons advice');
    expect(ids.has('doc-7')).toBe(true); // its document is citable
  });
  it('on the index shape of today (no fact stance) the opposing key point is added, citable, and counted', async () => {
    const idx: SourceEvidenceIndex = { ...INDEX, [THEIRS]: { facts: [fact(7, 'Frontier labs reported eleven misuse incidents', undefined as unknown as string)], keyPoints: [{ stance: 'strongly_opposed', pov: 'safetyist', point: 'Release pipelines skip independent audit', verbatim: 'q', doc_id: 'doc-9' }] } };
    const ids = new Set<string>(); const diags: StageDiagnostics[] = [];
    const block = await evidenceStage(makeBaseInput({ sourceEvidenceIndex: idx, opponentNodeIds: [THEIRS] }), plan(), ids, diags);
    expect(block).toContain("Source analysis filed against the node the opponent's last claim rests on");
    expect(block).toContain('Release pipelines skip independent audit');
    expect(block).not.toContain('Facts from the corpus filed against');
    expect(ids.has('doc-9')).toBe(true);
  });
  it('the turn.evidence record counts the opposing items (the metric: rebuttal turns with at least one)', async () => {
    const idx: SourceEvidenceIndex = { ...INDEX, [THEIRS]: { facts: [], keyPoints: [{ stance: 'opposed', pov: 'safetyist', point: 'Release pipelines skip independent audit', verbatim: 'q', doc_id: 'doc-9' }] } };
    await evidenceStage(makeBaseInput({ sourceEvidenceIndex: idx, opponentNodeIds: [THEIRS] }), plan(), new Set(), []);
    await evidenceStage(makeBaseInput({ sourceEvidenceIndex: idx }), plan(), new Set(), []);
    const counts = h.records.filter((r) => r.type === 'turn.evidence').map((r) => (r.data as { contradicting_count: number }).contradicting_count);
    expect(counts).toEqual([1, 0]);
  });
  it('contradictFacts 0 turns it off', async () => {
    const { block } = await run({ ...opp, contradictFacts: 0 });
    expect(block).not.toContain('filed against');
  });
  it('no opponent nodes (an opening, or a turn with no opponent entry): nothing is added', async () => {
    expect((await run({})).block).not.toContain('filed against');
    expect((await run({ opponentNodeIds: [] })).block).not.toContain('filed against');
  });
  it('the diagnostic records how many were added', async () => {
    const { diags } = await run(opp);
    expect(JSON.stringify(diags[0].work_product)).toContain('F7');
  });
});

describe('opponentNodeFields', () => {
  it('lists the node ids of the taxonomy_refs of the entry', () => {
    expect(opponentNodeFields({ taxonomy_refs: [{ node_id: 'saf-beliefs-001' }, { node_id: 'saf-desires-002' }] })).toEqual({ opponentNodeIds: ['saf-beliefs-001', 'saf-desires-002'] });
  });
  it.each([[undefined], [{}], [{ taxonomy_refs: [] }]])('gives nothing for %j', (e) => {
    expect(opponentNodeFields(e as never)).toEqual({});
  });
});
