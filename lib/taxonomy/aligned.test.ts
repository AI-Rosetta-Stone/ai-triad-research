// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: its fixture is a committed copy (__fixtures__/aligned-real-edges.json); the title names the data commit; it reads no real AI data (t/2803)

// t/2510 (t/2509 Aligned tab): the selection rules of alignedItems, one by one, then one item taken from the real edges.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALIGNED_DEFAULTS, alignedItems, supportsAgreement, type AlignedEdge, type AlignedNode, type AlignedOptions } from './aligned.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const ME = 'acc-beliefs-001';
const node = (label: string, category = 'beliefs'): AlignedNode => ({ label, category });
const edge = (source: string, target: string, confidence: number, over: Partial<AlignedEdge> = {}): AlignedEdge =>
  ({ source, target, type: 'SUPPORTS', confidence, status: 'approved', rationale: `${source} supports ${target}`, ...over });
/** An index of nodes whose label is the id upper-cased, so a row's label shows which node it is. */
const index = (...ids: string[]): Map<string, AlignedNode> => new Map(ids.map((id) => [id, node(id.toUpperCase())]));
const run = (edges: AlignedEdge[], ids: string[], opts: AlignedOptions = {}) => {
  const warns: string[] = [];
  const rows = alignedItems(ME, edges, index(ME, ...ids), { warn: (m) => warns.push(m), ...opts });
  return { rows, warns, ids: rows.map((r) => r.id) };
};

describe('alignedItems: what qualifies', () => {
  it('an approved SUPPORTS edge to another camp becomes a row with the other end\'s id, label, camp, category, score and rationale', () => {
    const { rows } = run([edge(ME, 'saf-desires-002', 0.9)], ['saf-desires-002']);
    expect(rows).toEqual([{ id: 'saf-desires-002', label: 'SAF-DESIRES-002', pov: 'safetyist', category: 'beliefs', score: 0.9, mutual: false, direction: 'out', rationale: 'acc-beliefs-001 supports saf-desires-002', sameCamp: false }]);
  });

  it('either direction counts: an incoming edge is a row with direction in', () => {
    const { rows } = run([edge('skp-beliefs-003', ME, 0.92)], ['skp-beliefs-003']);
    expect(rows).toMatchObject([{ id: 'skp-beliefs-003', pov: 'skeptic', direction: 'in', mutual: false, score: 0.92 }]);
  });

  it.each([
    ['a proposed edge', { status: 'proposed' }],
    ['a rejected edge', { status: 'rejected' }],
    ['another edge type', { type: 'CONTRADICTS' }],
    ['CONVERGES_WITH', { type: 'CONVERGES_WITH' }],
  ])('%s is not alignment', (_n, over) => {
    expect(run([edge(ME, 'saf-desires-002', 0.95, over)], ['saf-desires-002']).rows).toEqual([]);
  });

  it('the floor is inclusive at minScore and exclusive below it; minScore is an option', () => {
    const edges = [edge(ME, 'saf-desires-002', 0.9), edge(ME, 'saf-desires-003', 0.8999)];
    expect(ALIGNED_DEFAULTS.minScore).toBe(0.9); // t/2515: 0.75 rows are often 'contributes to', not agreement
    expect(run(edges, ['saf-desires-002', 'saf-desires-003']).ids).toEqual(['saf-desires-002']);
    expect(run(edges, ['saf-desires-002', 'saf-desires-003'], { minScore: 0.75 }).ids).toEqual(['saf-desires-002', 'saf-desires-003']);
    expect(run([edge(ME, 'saf-desires-002', 0.76)], ['saf-desires-002']).rows).toEqual([]);
    expect(run(edges, ['saf-desires-002', 'saf-desires-003'], { minScore: 0.95 }).ids).toEqual([]);
  });

  it('the other end must be a BDI node: a situation, a cross-cutting node, a policy and an unknown prefix are out', () => {
    const edges = ['sit-001', 'cc-002', 'pol-003', 'zzz-beliefs-004'].map((id) => edge(ME, id, 0.95));
    const { rows, warns } = run(edges, ['sit-001', 'cc-002', 'pol-003', 'zzz-beliefs-004']);
    expect(rows).toEqual([]);
    expect(warns).toEqual([]);
  });

  it('an edge to itself, edges that do not touch the node, and a non-finite or non-number confidence are ignored', () => {
    const edges = [
      edge(ME, ME, 0.95),
      edge('saf-desires-002', 'skp-desires-003', 0.95),
      edge(ME, 'saf-desires-004', Number.NaN),
      edge(ME, 'saf-desires-005', undefined as unknown as number),
      edge(ME, 'saf-desires-006', '0.9' as unknown as number),
    ];
    expect(run(edges, ['saf-desires-002', 'skp-desires-003', 'saf-desires-004', 'saf-desires-005', 'saf-desires-006']).rows).toEqual([]);
  });

  it('an unknown or non-BDI nodeId has no rows, and no edges give an empty result', () => {
    expect(alignedItems('sit-001', [edge('sit-001', 'saf-desires-002', 0.9)], index('sit-001', 'saf-desires-002'))).toEqual([]);
    expect(alignedItems('nope', [], new Map())).toEqual([]);
    expect(run([], []).rows).toEqual([]);
  });
});

describe('alignedItems: pairs in both directions', () => {
  it('A to B and B to A make ONE row, mutual, direction both, with the higher confidence and ITS rationale', () => {
    const { rows } = run([edge(ME, 'saf-desires-002', 0.91, { rationale: 'out' }), edge('saf-desires-002', ME, 0.93, { rationale: 'in' })], ['saf-desires-002']);
    expect(rows).toMatchObject([{ id: 'saf-desires-002', mutual: true, direction: 'both', score: 0.93, rationale: 'in' }]);
    const reversed = run([edge('saf-desires-002', ME, 0.92, { rationale: 'in' }), edge(ME, 'saf-desires-002', 0.95, { rationale: 'out' })], ['saf-desires-002']).rows;
    expect(reversed).toMatchObject([{ score: 0.95, rationale: 'out', mutual: true }]);
  });

  it('a tie takes the outgoing edge\'s rationale', () => {
    const { rows } = run([edge('saf-desires-002', ME, 0.9, { rationale: 'in' }), edge(ME, 'saf-desires-002', 0.9, { rationale: 'out' })], ['saf-desires-002']);
    expect(rows[0]).toMatchObject({ score: 0.9, rationale: 'out', mutual: true });
  });

  it('a mutual pair where only ONE direction clears the floor is a single, non-mutual row', () => {
    const { rows } = run([edge(ME, 'saf-desires-002', 0.9), edge('saf-desires-002', ME, 0.5)], ['saf-desires-002']);
    expect(rows).toMatchObject([{ mutual: false, direction: 'out', score: 0.9 }]);
  });

  it('two edges the same way keep the higher one', () => {
    const { rows } = run([edge(ME, 'saf-desires-002', 0.91, { rationale: 'low' }), edge(ME, 'saf-desires-002', 0.95, { rationale: 'high' })], ['saf-desires-002']);
    expect(rows).toMatchObject([{ score: 0.95, rationale: 'high', direction: 'out', mutual: false }]);
  });

  it('a missing or empty rationale is null', () => {
    const rows = run([edge(ME, 'saf-desires-002', 0.9, { rationale: undefined }), edge(ME, 'saf-desires-003', 0.9, { rationale: '' })], ['saf-desires-002', 'saf-desires-003']).rows;
    expect(rows.map((r) => r.rationale)).toEqual([null, null]);
  });
});

describe('alignedItems: order and caps', () => {
  const crossIds = Array.from({ length: 12 }, (_, i) => `saf-desires-${String(i + 10).padStart(3, '0')}`);
  const crossEdges = crossIds.map((id, i) => edge(ME, id, 0.999 - i * 0.008));

  it('cross-camp rows come by score descending and stop at maxCross (default 8)', () => {
    expect(run(crossEdges, crossIds).ids).toEqual(crossIds.slice(0, ALIGNED_DEFAULTS.maxCross));
    expect(run(crossEdges, crossIds, { maxCross: 3 }).ids).toEqual(crossIds.slice(0, 3));
    expect(run([...crossEdges].reverse(), crossIds).ids).toEqual(crossIds.slice(0, 8));
  });

  it('equal scores order by label, then id', () => {
    const ids = ['saf-desires-020', 'skp-desires-010', 'saf-desires-010'];
    const nodes = new Map<string, AlignedNode>([[ME, node('me')], ['saf-desires-020', node('Beta')], ['skp-desires-010', node('Alpha')], ['saf-desires-010', node('Alpha')]]);
    const rows = alignedItems(ME, ids.map((id) => edge(ME, id, 0.9)), nodes);
    expect(rows.map((r) => r.id)).toEqual(['saf-desires-010', 'skp-desires-010', 'saf-desires-020']);
  });

  it('same-camp rows come LAST in their own group, with the same floor, capped at maxSame (default 3)', () => {
    const sameIds = ['acc-beliefs-020', 'acc-beliefs-021', 'acc-beliefs-022', 'acc-beliefs-023', 'acc-beliefs-024'];
    const edges = [...sameIds.map((id, i) => edge(ME, id, 0.99 - i * 0.01)), edge(ME, 'acc-beliefs-099', 0.6), edge(ME, 'saf-desires-010', 0.91)];
    const { rows } = run(edges, [...sameIds, 'acc-beliefs-099', 'saf-desires-010']);
    expect(rows.map((r) => [r.id, r.sameCamp])).toEqual([['saf-desires-010', false], ['acc-beliefs-020', true], ['acc-beliefs-021', true], ['acc-beliefs-022', true]]);
    expect(run(edges, [...sameIds, 'saf-desires-010'], { maxSame: 0 }).ids).toEqual(['saf-desires-010']);
    expect(run(edges, [...sameIds, 'saf-desires-010'], { maxSame: 5 }).ids).toHaveLength(6);
  });

  it('the two caps are separate: many same-camp rows never push out a cross-camp row, and maxCross 0 leaves only the same-camp group', () => {
    const edges = [edge(ME, 'acc-beliefs-020', 0.99), edge(ME, 'saf-desires-010', 0.91)];
    expect(run(edges, ['acc-beliefs-020', 'saf-desires-010']).ids).toEqual(['saf-desires-010', 'acc-beliefs-020']);
    expect(run(edges, ['acc-beliefs-020', 'saf-desires-010'], { maxCross: 0 }).ids).toEqual(['acc-beliefs-020']);
  });

  it('does not change the edges it is given', () => {
    const copy = JSON.parse(JSON.stringify(crossEdges)) as AlignedEdge[];
    run(crossEdges, crossIds);
    expect(crossEdges).toEqual(copy);
  });
});

describe('alignedItems: missing nodes and bad options', () => {
  it('an other end that is BDI-shaped but missing from the index is skipped with ONE WARN per id, however many edges name it', () => {
    const edges = [edge(ME, 'saf-desires-002', 0.9), edge('saf-desires-002', ME, 0.9), edge(ME, 'saf-desires-003', 0.9), edge(ME, 'skp-desires-004', 0.9)];
    const { rows, warns } = run(edges, ['skp-desires-004']);
    expect(rows.map((r) => r.id)).toEqual(['skp-desires-004']);
    expect(warns).toHaveLength(2);
    expect(warns.filter((w) => w.includes('saf-desires-002'))).toHaveLength(1);
    expect(warns.filter((w) => w.includes('saf-desires-003'))).toHaveLength(1);
  });

  it.each([
    ['minScore', { minScore: Number.NaN }],
    ['minScore', { minScore: -1 }],
    ['maxCross', { maxCross: Number.POSITIVE_INFINITY }],
    ['maxSame', { maxSame: '2' as unknown as number }],
  ])('a given but unusable %s falls back to the default with one WARN naming it', (name, opts) => {
    const { rows, warns } = run([edge(ME, 'saf-desires-002', 0.95)], ['saf-desires-002'], opts);
    expect(rows).toHaveLength(1);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain(name);
  });

  it('absent options and valid options produce no WARN; fractional caps round down', () => {
    expect(run([edge(ME, 'saf-desires-002', 0.8)], ['saf-desires-002'], { minScore: 0.8, maxCross: 1, maxSame: 0 }).warns).toEqual([]);
    expect(run([edge(ME, 'saf-desires-002', 0.95), edge(ME, 'saf-desires-003', 0.91)], ['saf-desires-002', 'saf-desires-003'], { maxCross: 1.9 }).ids).toEqual(['saf-desires-002']);
  });
});

describe('alignedItems on a real item (acc-beliefs-086, ai-triad-data 2184ac5b)', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, '__fixtures__', 'aligned-real-edges.json'), 'utf8')) as {
    nodeId: string; nodes: Record<string, AlignedNode>; edges: AlignedEdge[];
  };
  const rows = alignedItems(fx.nodeId, fx.edges, new Map(Object.entries(fx.nodes)), { warn: () => undefined });

  it('lists the cross-camp rows at or above 0.90 by score then label (the 0.80 row of the 0.75 era is gone), then the first three same-camp rows', () => {
    expect(rows.map((r) => [r.id, r.score, r.direction, r.sameCamp])).toEqual([
      ['skp-intentions-004', 0.9, 'in', false],
      ['skp-desires-078', 0.9, 'in', false],
      ['skp-desires-011', 0.9, 'out', false],
      ['saf-intentions-059', 0.9, 'out', false],
      ['skp-beliefs-008', 0.9, 'out', false],
      ['acc-desires-001', 0.95, 'both', true],
      ['acc-intentions-052', 0.95, 'out', true],
      ['acc-intentions-035', 0.95, 'in', true],
    ]);
  });

  it('every row is approved-SUPPORTS-backed, cross-camp rows come before same-camp rows, and each row has the index\'s label and a rationale', () => {
    const firstSame = rows.findIndex((r) => r.sameCamp);
    expect(rows.slice(firstSame).every((r) => r.sameCamp)).toBe(true);
    for (const r of rows) {
      expect(r.score).toBeGreaterThanOrEqual(ALIGNED_DEFAULTS.minScore);
      expect(r.label).toBe(fx.nodes[r.id].label);
      expect(r.rationale).toBeTruthy();
      expect(r.mutual).toBe(r.direction === 'both');
      const backing = fx.edges.filter((e) => e.type === 'SUPPORTS' && e.status === 'approved' && ((e.source === fx.nodeId && e.target === r.id) || (e.target === fx.nodeId && e.source === r.id)));
      expect(backing.length, r.id).toBeGreaterThan(0);
    }
  });

  it('the fixture really holds the cases the rules exist for: proposed edges and non-SUPPORTS edges touch this node and are not rows', () => {
    expect(fx.edges.some((e) => e.status === 'proposed')).toBe(true);
    expect(fx.edges.some((e) => e.type !== 'SUPPORTS')).toBe(true);
    const listed = new Set(rows.map((r) => r.id));
    const onlyProposed = fx.edges.filter((e) => e.status === 'proposed').map((e) => (e.source === fx.nodeId ? e.target : e.source))
      .filter((id) => !fx.edges.some((e) => e.status === 'approved' && e.type === 'SUPPORTS' && e.confidence >= ALIGNED_DEFAULTS.minScore && (e.source === id || e.target === id)));
    expect(onlyProposed.length).toBeGreaterThan(0);
    for (const id of onlyProposed) expect(listed.has(id), id).toBe(false);
  });
});

describe('alignedItems: the agreement source is one switch (PI D-199 (c))', () => {
  /** A stand-in for the validated agreement set: records are {source, target, judge score} pairs, mapped through `agreement`. */
  const judged = (source: string, target: string, score: number): AlignedEdge => ({ source, target, type: 'JUDGED', status: 'validated', confidence: 0, rationale: 'judge', ...({ judge: score } as object) });
  const byJudge = (r: AlignedEdge) => (r.type === 'JUDGED' ? (r as unknown as { judge: number }).judge : undefined);

  it('with a source the row score is the score the source gives, and SUPPORTS edges no longer count', () => {
    const edges = [judged(ME, 'saf-desires-002', 0.93), edge(ME, 'saf-desires-003', 0.99)];
    const { rows } = run(edges, ['saf-desires-002', 'saf-desires-003'], { agreement: byJudge });
    expect(rows).toMatchObject([{ id: 'saf-desires-002', score: 0.93, direction: 'out', rationale: 'judge', sameCamp: false }]);
  });

  it('the floor, both directions, mutual pairs, the caps and the same-camp group apply to the scores the source gives, unchanged', () => {
    const edges = [judged(ME, 'saf-desires-002', 0.91), judged('saf-desires-002', ME, 0.96), judged(ME, 'skp-desires-003', 0.5), judged(ME, 'acc-beliefs-020', 0.95)];
    const { rows } = run(edges, ['saf-desires-002', 'skp-desires-003', 'acc-beliefs-020'], { agreement: byJudge });
    expect(rows.map((r) => [r.id, r.score, r.mutual, r.sameCamp])).toEqual([['saf-desires-002', 0.96, true, false], ['acc-beliefs-020', 0.95, false, true]]);
    expect(run(edges, ['saf-desires-002', 'skp-desires-003', 'acc-beliefs-020'], { agreement: byJudge, minScore: 0.4 }).ids).toEqual(['saf-desires-002', 'skp-desires-003', 'acc-beliefs-020']);
  });

  it('a source that returns undefined, NaN or a non-number for a record makes it not agreement, never a row', () => {
    const edges = [edge(ME, 'saf-desires-002', 0.95), edge(ME, 'saf-desires-003', 0.95), edge(ME, 'saf-desires-004', 0.95)];
    const bad = (r: AlignedEdge) => (r.target === 'saf-desires-002' ? undefined : r.target === 'saf-desires-003' ? Number.NaN : ('0.95' as unknown as number));
    expect(run(edges, ['saf-desires-002', 'saf-desires-003', 'saf-desires-004'], { agreement: bad }).rows).toEqual([]);
  });

  it('the default is supportsAgreement: passing it explicitly changes nothing', () => {
    const edges = [edge(ME, 'saf-desires-002', 0.95), edge('skp-desires-003', ME, 0.92), edge(ME, 'saf-desires-004', 0.95, { status: 'proposed' })];
    const ids = ['saf-desires-002', 'skp-desires-003', 'saf-desires-004'];
    expect(run(edges, ids, { agreement: supportsAgreement }).rows).toEqual(run(edges, ids).rows);
    expect(supportsAgreement(edge(ME, 'saf-desires-002', 0.9))).toBe(0.9);
    expect(supportsAgreement(edge(ME, 'saf-desires-002', 0.9, { type: 'CONTRADICTS' }))).toBeUndefined();
  });
});
