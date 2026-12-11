// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1880 (t/1576 gate): pins tallyLineage and lineageSummaryData in synthesisHelpers.ts: the citation-rate ratios, their rounding, and the exact
// impact-verdict boundaries (> 0.15 high, > 0.05 moderate, else low), so a mutated comparison, ratio or guard is caught.

import { describe, it, expect } from 'vitest';
import { tallyLineage, lineageSummaryData, type LineageTallies } from '../slices/synthesisHelpers';

const ids = (n: number, prefix = 'p'): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

function tallies(over: Partial<{ promoted: string[]; referenced: string[]; injected: string[]; boosted: string[]; turns: number }>): LineageTallies {
  return {
    allBoosted: new Set(over.boosted ?? []),
    allPromoted: new Set(over.promoted ?? []),
    allInjected: new Set(over.injected ?? []),
    allReferenced: new Set(over.referenced ?? []),
    turnsWithBoost: over.turns ?? 0,
  };
}

const debate = (frame?: { cluster_id: string; label?: string }[]) => ({ topic: { critique: frame ? { lineage_frame: frame } : undefined } }) as never;

/** promoted = 20 ids, `cited` of them referenced: rate = cited / 20. */
const verdictFor = (cited: number, promoted = 20): string =>
  lineageSummaryData(tallies({ promoted: ids(promoted), referenced: ids(cited) }), debate()).verdict as string;

describe('lineageSummaryData verdict boundaries (t/1880)', () => {
  it('is high_impact only strictly above 0.15', () => {
    expect(verdictFor(4)).toBe('high_impact'); // 0.20
    expect(verdictFor(20)).toBe('high_impact'); // 1.0
  });

  it('is moderate_impact at exactly 0.15 and between 0.05 and 0.15', () => {
    expect(verdictFor(3)).toBe('moderate_impact'); // 0.15, not high
    expect(verdictFor(2)).toBe('moderate_impact'); // 0.10
    expect(verdictFor(1, 10)).toBe('moderate_impact'); // 0.10 on a different size
  });

  it('is low_impact at exactly 0.05, below it and with nothing promoted', () => {
    expect(verdictFor(1)).toBe('low_impact'); // 0.05, not moderate
    expect(verdictFor(0)).toBe('low_impact'); // 0
    expect(lineageSummaryData(tallies({}), debate()).verdict).toBe('low_impact');
    expect(verdictFor(1, 40)).toBe('low_impact'); // 0.025
    expect(verdictFor(2, 30)).toBe('moderate_impact'); // 0.0667
  });

  it('counts only promoted ids that were referenced (not every referenced id)', () => {
    // 20 promoted, 1 of them referenced, plus many referenced ids that were never promoted: still 0.05 -> low.
    const t = tallies({ promoted: ids(20), referenced: [...ids(1), ...ids(30, 'other')] });
    const out = lineageSummaryData(t, debate());
    expect(out.promoted_cited).toBe(1);
    expect(out.promoted_citation_rate).toBe(0.05);
    expect(out.verdict).toBe('low_impact');
  });
});

describe('lineageSummaryData values (t/1880)', () => {
  it('reports the ratios rounded to 3 places, and 0 when the denominator is empty', () => {
    const out = lineageSummaryData(tallies({ promoted: ids(3), referenced: [...ids(1), 'x', 'y', 'z'], injected: ids(7, 'i') }), debate());
    expect(out.promoted_citation_rate).toBe(0.333); // 1/3
    expect(out.baseline_citation_rate).toBe(0.571); // 4 referenced / 7 injected
    const empty = lineageSummaryData(tallies({ referenced: ids(5) }), debate());
    expect(empty.promoted_citation_rate).toBe(0);
    expect(empty.baseline_citation_rate).toBe(0); // injected is empty: no divide by zero
  });

  it('copies the counts, the promoted ids and the turns', () => {
    const out = lineageSummaryData(tallies({ promoted: ['a', 'b'], boosted: ['a', 'b', 'c'], turns: 4, referenced: ['a'] }), debate());
    expect(out).toMatchObject({ turns_with_boost: 4, total_boosted: 3, total_promoted: 2, promoted_node_ids: ['a', 'b'], promoted_cited: 1 });
  });

  it('labels the lineage frame by label, falling back to cluster_id, and defaults to []', () => {
    expect(lineageSummaryData(tallies({}), debate([{ cluster_id: 'c1', label: 'Safety' }, { cluster_id: 'c2' }])).lineage_frame).toEqual(['Safety', 'c2']);
    expect(lineageSummaryData(tallies({}), debate()).lineage_frame).toEqual([]);
    expect(lineageSummaryData(tallies({}), { topic: undefined } as never).lineage_frame).toEqual([]);
  });
});

describe('tallyLineage (t/1880)', () => {
  const entry = (type: string, manifest: unknown, refs?: string[]) =>
    ({ type, metadata: manifest === undefined ? undefined : { injection_manifest: manifest }, taxonomy_refs: refs?.map(node_id => ({ node_id })) }) as never;

  it('folds opening and statement turns only, and counts boost turns', () => {
    const t = tallyLineage([
      entry('opening', { povNodeIds: ['n1', 'n2'], lineage_boost: { boostedNodeIds: ['b1'], promotedNodeIds: ['p1'] } }, ['r1']),
      entry('statement', { povNodeIds: ['n2', 'n3'], lineage_boost: { promotedNodeIds: ['p1', 'p2'] } }, ['r1', 'r2']),
      entry('statement', { povNodeIds: ['n4'] }), // no lineage_boost: not a boost turn
      entry('synthesis', { povNodeIds: ['zz'], lineage_boost: { promotedNodeIds: ['zz'] } }, ['zz']), // wrong type: ignored
      entry('statement', undefined), // no manifest: ignored
    ]);
    expect([...t.allInjected].sort()).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect([...t.allBoosted]).toEqual(['b1']);
    expect([...t.allPromoted].sort()).toEqual(['p1', 'p2']);
    expect([...t.allReferenced].sort()).toEqual(['r1', 'r2']);
    expect(t.turnsWithBoost).toBe(2);
  });

  it('tolerates a boost with no id lists and a turn with no taxonomy_refs', () => {
    const t = tallyLineage([entry('opening', { lineage_boost: {} })]);
    expect(t.turnsWithBoost).toBe(1);
    expect(t.allBoosted.size + t.allPromoted.size + t.allInjected.size + t.allReferenced.size).toBe(0);
  });
});
