// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { ActionableError } from '../errors.js';
import { runNodes, checkJudgeFamily, summaryJson, type RunnerDeps } from './runner.js';
import type { NodeMapping, MappingStats } from './map.js';
import type { RelationNode } from './relation.js';

const EXTRACTOR = 'gemini-3.5-flash-lite';
const JUDGE = 'gemini-3.1-pro-preview';
const nodes: RelationNode[] = ['n1', 'n2', 'n3', 'n4', 'n5'].map(id => ({ id, label: id, definition: `def ${id}` }));

function stats(over: Partial<MappingStats> = {}): MappingStats {
  return {
    candidates: 20, relationCacheHits: 0, relationClaimsJudged: 20, relationCalls: 1, relationRecalls: 0, faithfulnessJudged: 0, repairReJudged: 0,
    relatedByRank: { '1-5': 0, '6-10': 0, '11+': 0 }, directByRank: { '1-5': 0, '6-10': 0, '11+': 0 }, directBySource: { both: 0, dense_only: 0, bm25_only: 0 }, candidatesBySource: { both: 0, dense_only: 0, bm25_only: 0 }, relatedBySource: { both: 0, dense_only: 0, bm25_only: 0 }, ...over,
  };
}
const mappingOf = (node: RelationNode, s: MappingStats = stats(), served = 0): NodeMapping => ({
  nodeId: node.id, nodeHash: 'h', links: [], served: Array.from({ length: served }, (_, i) => ({ claimId: `c${i}` }) as never), stats: s,
});

/** A runner whose every node costs `perNode[i]` (the last value repeats) and which counts its calls. */
function makeDeps(perNode: number[], over: Partial<RunnerDeps> = {}) {
  let spent = 0;
  let i = 0;
  const mapNode = vi.fn(async (n: RelationNode) => { spent += perNode[Math.min(i, perNode.length - 1)]; i++; return mappingOf(n); });
  const previewNode = vi.fn(async () => 17);
  const deps: RunnerDeps = { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode, costUsd: () => spent, previewNode, ...over };
  return { deps, mapNode, previewNode };
}
const real = { confirmSpend: true, ledgerRef: 't/1050#170', maxUsd: 1 };

describe('the family check comes first and costs nothing (TL p/32#497)', () => {
  it('a same-family pair stops the run with ZERO model calls, in a real run', async () => {
    const { deps, mapNode, previewNode } = makeDeps([0.01], { extractorModels: ['gemini-3.5-pro'] });
    await expect(runNodes(nodes, deps, real)).rejects.toThrow(ActionableError);
    expect(mapNode).not.toHaveBeenCalled();
    expect(previewNode).not.toHaveBeenCalled();
  });
  it('and in a dry run', async () => {
    const { deps, mapNode, previewNode } = makeDeps([0.01], { extractorModels: ['gemini-3.5-pro'] });
    await expect(runNodes(nodes, deps, { confirmSpend: false })).rejects.toThrow(/family/);
    expect(mapNode).not.toHaveBeenCalled();
    expect(previewNode).not.toHaveBeenCalled();
  });
  it('checks EVERY extractor id the runs record: one of several in the judge\'s family stops the run', async () => {
    const { deps, mapNode } = makeDeps([0.01], { extractorModels: [EXTRACTOR, 'gemini-3.0-pro'] });
    await expect(runNodes(nodes, deps, real)).rejects.toThrow(/gemini-pro/);
    expect(mapNode).not.toHaveBeenCalled();
  });
  it('an UNREADABLE pair stops the run with zero model calls: an extractor id whose family cannot be read, or a judge id that cannot be read', async () => {
    for (const over of [{ extractorModels: ['mystery-1'] }, { judgeModel: 'mystery-2' }, { extractorModels: ['mystery-1'], judgeModel: 'mystery-2' }]) {
      const { deps, mapNode, previewNode } = makeDeps([0.01], over);
      await expect(runNodes(nodes, deps, real)).rejects.toThrow(/cannot be read/);
      await expect(runNodes(nodes, deps, { confirmSpend: false })).rejects.toThrow(/cannot be read/);
      expect(mapNode).not.toHaveBeenCalled();
      expect(previewNode).not.toHaveBeenCalled();
    }
  });
  it('the check uses the pair it is given, nothing fixed: a different judge model changes the verdict', async () => {
    const same = makeDeps([0.01], { extractorModels: ['gemini-3.1-pro-preview'], judgeModel: 'gemini-3.5-pro' });
    await expect(runNodes(nodes, same.deps, real)).rejects.toThrow(/family/);
    const other = makeDeps([0.01], { extractorModels: ['gemini-3.1-pro-preview'], judgeModel: 'gemini-3.5-flash-lite' });
    await expect(runNodes(nodes.slice(0, 1), other.deps, real)).resolves.toMatchObject({ nodesDone: 1 });
  });
  it('no extractor id found is a failure, not a pass', () => {
    expect(() => checkJudgeFamily([], JUDGE)).toThrow(/No extractor model id/);
  });
  it('an extractor id of another family passes, and a repeated id is checked once', () => {
    expect(() => checkJudgeFamily([EXTRACTOR, EXTRACTOR], JUDGE)).not.toThrow();
  });
});

describe('a real run needs its ledger line and its cap', () => {
  it('refuses without a ledger reference, with a malformed one, and without a cap, before any call', async () => {
    const { deps, mapNode } = makeDeps([0.01]);
    await expect(runNodes(nodes, deps, { confirmSpend: true, maxUsd: 1 })).rejects.toThrow(/ledger line/);
    await expect(runNodes(nodes, deps, { confirmSpend: true, ledgerRef: 'posted it', maxUsd: 1 })).rejects.toThrow(/ledger line/);
    await expect(runNodes(nodes, deps, { confirmSpend: true, ledgerRef: 't/1050#170' })).rejects.toThrow(/spend cap/);
    await expect(runNodes(nodes, deps, { confirmSpend: true, ledgerRef: 't/1050#170', maxUsd: 0 })).rejects.toThrow(/spend cap/);
    expect(mapNode).not.toHaveBeenCalled();
  });
  it.each([
    ['a ticket without the comment number (the line must be a specific comment)', 't/1050'],
    ['text around the reference', 'see t/1050#168 later'],
    ['a prefix', 'xt/1050#168'],
    ['a leading space', ' t/1050#168'],
    ['a trailing newline', 't/1050#168\n'],
    ['a non-numeric comment', 't/1050#abc'],
  ])('refuses a ledger reference that is %s, before any call', async (_name, ledgerRef) => {
    const { deps, mapNode } = makeDeps([0.01]);
    await expect(runNodes(nodes, deps, { confirmSpend: true, ledgerRef, maxUsd: 1 })).rejects.toThrow(/ledger line/);
    expect(mapNode).not.toHaveBeenCalled();
  });
  it('accepts t/<ticket>#<comment> exactly', async () => {
    const { deps } = makeDeps([0.01]);
    await expect(runNodes(nodes.slice(0, 1), deps, { confirmSpend: true, ledgerRef: 't/1050#168', maxUsd: 1 })).resolves.toMatchObject({ nodesDone: 1 });
  });
  it('a dry run (no --confirm-spend) previews every node for free and maps none', async () => {
    const { deps, mapNode, previewNode } = makeDeps([0.01]);
    const s = await runNodes(nodes, deps, { confirmSpend: false });
    expect(s.dryRun).toBe(true);
    expect(s.preview).toEqual(nodes.map(n => ({ nodeId: n.id, candidates: 17 })));
    expect(previewNode).toHaveBeenCalledTimes(5);
    expect(mapNode).not.toHaveBeenCalled();
    expect(s.totalCostUsd).toBe(0);
  });
});

describe('stop rules', () => {
  it('stops after the FIRST node when it cost more than $0.05, and lists the nodes not run', async () => {
    const { deps, mapNode } = makeDeps([0.051, 0.01]);
    const s = await runNodes(nodes, deps, real);
    expect(mapNode).toHaveBeenCalledTimes(1);
    expect(s.stopped).toBe('first_node_over');
    expect(s.nodesDone).toBe(1);
    expect(s.notRun).toEqual(['n2', 'n3', 'n4', 'n5']);
    expect(s.totalCostUsd).toBeCloseTo(0.051, 10);
  });
  it('a first node at exactly $0.05 goes on', async () => {
    const { deps } = makeDeps([0.05, 0.01]);
    const s = await runNodes(nodes, deps, real);
    expect(s.stopped).toBeNull();
    expect(s.nodesDone).toBe(5);
  });
  it('the $0.05 rule is for the first node only: a later expensive node does not stop on it', async () => {
    const { deps } = makeDeps([0.01, 0.2, 0.01]);
    const s = await runNodes(nodes, deps, { ...real, maxUsd: 5 });
    expect(s.stopped).toBeNull();
    expect(s.nodesDone).toBe(5);
  });
  it('the first-node limit can be set', async () => {
    const { deps, mapNode } = makeDeps([0.02]);
    const s = await runNodes(nodes, deps, { ...real, firstNodeMaxUsd: 0.01 });
    expect(s.stopped).toBe('first_node_over');
    expect(mapNode).toHaveBeenCalledTimes(1);
  });
  it('stops at the cap: the node that crosses it is kept, the next is not started', async () => {
    const { deps, mapNode } = makeDeps([0.04, 0.4, 0.4, 0.4]);
    const s = await runNodes(nodes, deps, { ...real, firstNodeMaxUsd: 1, maxUsd: 0.5 });
    expect(mapNode).toHaveBeenCalledTimes(3); // 0.04, 0.44 (< 0.5, go on), 0.84 (>= 0.5, stop)
    expect(s.stopped).toBe('cap');
    expect(s.nodesDone).toBe(3);
    expect(s.notRun).toEqual(['n4', 'n5']);
  });
  it('a cost EXACTLY at the cap stops the run: the next node is not started', async () => {
    const { deps, mapNode } = makeDeps([0.25]);
    const s = await runNodes(nodes, deps, { ...real, firstNodeMaxUsd: 1, maxUsd: 0.5 });
    expect(mapNode).toHaveBeenCalledTimes(2); // 0.25, then 0.5 = the cap: stop before the third
    expect(s.stopped).toBe('cap');
    expect(s.totalCostUsd).toBe(0.5);
    expect(s.notRun).toEqual(['n3', 'n4', 'n5']);
  });
  it('a node that throws is an error for THAT node: it is listed with its cost and a WARN naming it, the cost counts against the cap, the run goes on (CL p/183#186)', async () => {
    let spent = 0;
    let i = 0;
    const mapNode = vi.fn(async (n: RelationNode) => {
      spent += 0.3;
      if (i++ === 0) throw new Error('no usable reply twice');
      return mappingOf(n);
    });
    const deps: RunnerDeps = { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode, costUsd: () => spent, previewNode: vi.fn(async () => 1) };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await runNodes(nodes.slice(0, 5), deps, { ...real, firstNodeMaxUsd: 1, maxUsd: 0.7 });
    const warned = warn.mock.calls.map(c => String(c[0]));
    warn.mockRestore();
    expect(s.failed).toHaveLength(1);
    expect(s.failed[0]).toMatchObject({ nodeId: 'n1', problem: 'no usable reply twice' });
    expect(s.failed[0].costUsd).toBeCloseTo(0.3, 10);
    expect(warned.some(w => w.includes('n1') && w.includes('no usable reply twice'))).toBe(true);
    // 0.3 (failed) + 0.3 + 0.3 = 0.9 >= 0.7: the failed node's cost counted toward the cap, so the run stopped before n4
    expect(s.nodesDone).toBe(2);
    expect(s.stopped).toBe('cap');
    expect(s.notRun).toEqual(['n4', 'n5']);
    expect(s.totalCostUsd).toBeCloseTo(0.9, 10);
  });
  it('sums relationRecalls over the nodes into the totals and prints it with the failed list and the per-node count', async () => {
    const perNodeStats = [stats({ relationRecalls: 2 }), stats({ relationRecalls: 1 })];
    let i = 0;
    const deps: RunnerDeps = { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode: vi.fn(async (n: RelationNode) => mappingOf(n, perNodeStats[i++])), costUsd: () => 0, previewNode: vi.fn(async () => 1) };
    const s = await runNodes(nodes.slice(0, 2), deps, { ...real, firstNodeMaxUsd: 1 });
    expect(s.totals.relationRecalls).toBe(3);
    const printed = JSON.parse(summaryJson(s));
    expect(printed.relationRecalls).toBe(3);
    expect(printed.failed).toEqual([]);
    expect(printed.perNode.map((p: { relationRecalls: number }) => p.relationRecalls)).toEqual([2, 1]);
  });
  it('just under the cap goes on', async () => {
    const { deps, mapNode } = makeDeps([0.2]);
    const s = await runNodes(nodes.slice(0, 3), deps, { ...real, firstNodeMaxUsd: 1, maxUsd: 0.5 }); // 0.2, 0.4 (< 0.5, go on), 0.6
    expect(mapNode).toHaveBeenCalledTimes(3);
    expect(s.stopped).toBeNull(); // the last node ran and there is no next one to refuse
  });
  it('counts only what THIS run spent: a cost tracker that starts above zero does not eat the cap', async () => {
    let spent = 3;
    const mapNode = vi.fn(async (n: RelationNode) => { spent += 0.01; return mappingOf(n); });
    const s = await runNodes(nodes, { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode, costUsd: () => spent }, real);
    expect(s.nodesDone).toBe(5);
    expect(s.stopped).toBeNull();
    expect(s.totalCostUsd).toBeCloseTo(0.05, 10);
  });
});

describe('the summary', () => {
  it('reports the cost per node, the total, the mean, and sums the rank and ranker statistics over the nodes', async () => {
    const perNodeStats = [
      stats({ relatedByRank: { '1-5': 2, '6-10': 1, '11+': 0 }, directByRank: { '1-5': 1, '6-10': 1, '11+': 0 }, directBySource: { both: 1, dense_only: 1, bm25_only: 0 }, faithfulnessJudged: 1 }),
      stats({ relatedByRank: { '1-5': 1, '6-10': 0, '11+': 3 }, directByRank: { '1-5': 0, '6-10': 0, '11+': 2 }, directBySource: { both: 0, dense_only: 0, bm25_only: 2 }, relationCalls: 0 }),
    ];
    let spent = 0;
    let i = 0;
    const costs = [0.02, 0.04];
    const mapNode = vi.fn(async (n: RelationNode) => { spent += costs[i]; return mappingOf(n, perNodeStats[i++], i); });
    const s = await runNodes(nodes.slice(0, 2), { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode, costUsd: () => spent }, real);
    expect(s.perNode.map(p => [p.nodeId, +p.costUsd.toFixed(4), p.served])).toEqual([['n1', 0.02, 1], ['n2', 0.04, 2]]);
    expect(s.totalCostUsd).toBeCloseTo(0.06, 10);
    expect(s.costPerNodeUsd).toBeCloseTo(0.03, 10);
    expect(s.totals.relatedByRank).toEqual({ '1-5': 3, '6-10': 1, '11+': 3 });
    expect(s.totals.directByRank).toEqual({ '1-5': 1, '6-10': 1, '11+': 2 });
    expect(s.totals.directBySource).toEqual({ both: 1, dense_only: 1, bm25_only: 2 });
    expect(s.totals).toMatchObject({ candidates: 40, relationCalls: 1, faithfulnessJudged: 1 });
  });
  it('sums the candidates and the judge\'s keepers by ranker over the nodes', async () => {
    const a = stats({ candidatesBySource: { both: 2, dense_only: 8, bm25_only: 10 }, relatedBySource: { both: 1, dense_only: 2, bm25_only: 0 } });
    const b = stats({ candidatesBySource: { both: 1, dense_only: 9, bm25_only: 9 }, relatedBySource: { both: 0, dense_only: 1, bm25_only: 3 } });
    let n = 0;
    const mapNode = vi.fn(async (node: RelationNode) => mappingOf(node, [a, b][n++]));
    const s = await runNodes(nodes.slice(0, 2), { extractorModels: [EXTRACTOR], judgeModel: JUDGE, mapNode, costUsd: () => 0 }, real);
    expect(s.totals.candidatesBySource).toEqual({ both: 3, dense_only: 17, bm25_only: 19 });
    expect(s.totals.relatedBySource).toEqual({ both: 1, dense_only: 3, bm25_only: 3 });
    expect(s.perNode[0].mapping.stats.candidatesBySource).toEqual({ both: 2, dense_only: 8, bm25_only: 10 }); // per node, as the TL asked
  });
  it('has no mean cost when no node ran', async () => {
    const { deps } = makeDeps([0.01]);
    expect((await runNodes([], deps, real)).costPerNodeUsd).toBeNull();
  });
});
