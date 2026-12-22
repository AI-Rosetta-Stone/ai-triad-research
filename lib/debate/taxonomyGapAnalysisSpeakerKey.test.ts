// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 1 (PA t/2778#98): characterization pins for the four reads of the camp-to-speaker map in
// taxonomyGapAnalysis.ts (per-camp coverage, BDI argument counts, the cited set, and the cross-camp gap's
// "involved" test). Pinned on the ORIGINAL code before the map is replaced, for an AI camp key and a pack camp key.

import { describe, it, expect } from 'vitest';
import { computeTaxonomyGapAnalysis } from './taxonomyGapAnalysis.js';
import type { ContextManifestEntry, TaxonomyNode } from './taxonomyGapAnalysis.js';
import type { ArgumentNetworkNode, TranscriptEntry } from './types.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const tx = (id: string, speaker: string, refs: string[], extra: Partial<TranscriptEntry> = {}): TranscriptEntry =>
  ({ id, speaker, type: 'statement', content: '', taxonomy_refs: refs.map(node_id => ({ node_id, relevance: 'r' })), ...extra } as unknown as TranscriptEntry);
const an = (id: string, speaker: string, bdi: string): ArgumentNetworkNode =>
  ({ id, text: 'x', speaker, source_entry_id: `e-${id}`, taxonomy_refs: [{ node_id: 'x' }], turn_number: 1, bdi_category: bdi } as unknown as ArgumentNetworkNode);
const node = (id: string, category: string, label = 'unrelated label'): TaxonomyNode => ({ id, label, category });
const manifest = (pov: string, injected: string[]): ContextManifestEntry =>
  ({ round: 1, speaker: pov, pov, injected_node_ids: injected, primary_node_ids: injected, referenced_node_ids: [] });

const taxonomy: Record<string, TaxonomyNode[]> = {
  skeptic: [node('skp-beliefs-001', 'Beliefs'), node('skp-desires-001', 'Desires')],
  grower: [node('grw-beliefs-001', 'Beliefs'), node('grw-intentions-001', 'Intentions')],
};

const transcript: TranscriptEntry[] = [
  tx('t1', 'skeptic', ['skp-beliefs-001']),
  tx('t2', 'grower', ['grw-intentions-001']),
  tx('t3', 'cassandra', ['skp-desires-001']),
  tx('t4', 'broker', ['grw-beliefs-001']),
];

const run = (t: TranscriptEntry[] = transcript, a: ArgumentNetworkNode[] = [], m: ContextManifestEntry[] = []) =>
  computeTaxonomyGapAnalysis(t, a, taxonomy, m, BUILTIN_AI_CONTEXT);

describe('taxonomyGapAnalysis: a camp reads its own speaker\'s entries (t/2778 slice 1)', () => {
  it('coverage counts only the transcript refs of the speaker named by the camp key, for an AI key and a pack key', () => {
    const r = run(transcript, [], [manifest('skeptic', ['skp-beliefs-001', 'skp-desires-001']), manifest('grower', ['grw-beliefs-001'])]);
    expect(r.pov_coverage.skeptic.referenced_nodes).toBe(1);
    expect(r.pov_coverage.skeptic.unreferenced_relevant).toEqual(['skp-desires-001']);
    expect(r.pov_coverage.grower.referenced_nodes).toBe(1);
    expect(r.pov_coverage.grower.unreferenced_relevant).toEqual(['grw-beliefs-001']);
  });

  it('a legacy alias speaker (cassandra) is not read as the skeptic camp', () => {
    const r = run([tx('t3', 'cassandra', ['skp-desires-001'])], [], [manifest('skeptic', ['skp-desires-001'])]);
    expect(r.pov_coverage.skeptic.referenced_nodes).toBe(0);
    expect(r.bdi_balance.skeptic.desires.cited_count).toBe(0);
  });

  it('the BDI cited count takes the camp speaker\'s transcript refs', () => {
    const r = run();
    expect(r.bdi_balance.skeptic.beliefs.cited_count).toBe(1);
    expect(r.bdi_balance.skeptic.desires.cited_count).toBe(0);
    expect(r.bdi_balance.grower.intentions.cited_count).toBe(1);
    expect(r.bdi_balance.grower.beliefs.cited_count).toBe(0);
  });

  it('the BDI argument count takes only the camp speaker\'s argument nodes', () => {
    const r = run([], [an('a1', 'skeptic', 'Beliefs'), an('a2', 'cassandra', 'Beliefs'), an('a3', 'grower', 'Desires'), an('a4', 'grower', 'Desires'), an('a5', 'broker', 'Intentions')]);
    expect(r.bdi_balance.skeptic.beliefs.argument_count).toBe(1);
    expect(r.bdi_balance.grower.desires.argument_count).toBe(2);
    expect(r.bdi_balance.grower.intentions.argument_count).toBe(0);
  });
});

describe('taxonomyGapAnalysis: the cross-camp gap\'s involved test (t/2778 slice 1)', () => {
  const concluding = (positions: Array<Record<string, string>>) =>
    tx('c1', 'system', [], { type: 'concluding', metadata: { areas_of_disagreement: [{ point: 'orbital zebra quorum', positions, bdi_layer: 'desire' }] } } as Partial<TranscriptEntry>);
  const gapsFor = (positions: Array<Record<string, string>>) =>
    run([concluding(positions)]).cross_pov_gaps.map(g => g.suggested_pov);

  it('flags the camp a position names by pover or by pov, not the others', () => {
    expect(gapsFor([{ pover: 'grower', stance: 's' }])).toEqual(['grower']);
    expect(gapsFor([{ pov: 'skeptic', stance: 's' }])).toEqual(['skeptic']);
    expect(gapsFor([{ pover: 'cassandra', stance: 's' }])).toEqual([]);
  });

  it('flags every camp when there are no positions', () => {
    expect(gapsFor([])).toEqual(['skeptic', 'grower']);
  });

  it('a position naming no camp flags a pack camp key but not an AI camp key (original behaviour)', () => {
    expect(gapsFor([{ stance: 's' }])).toEqual(['grower']);
  });

  it('a camp whose nodes cover the point is never flagged', () => {
    const covered = { ...taxonomy, grower: [node('grw-beliefs-009', 'Beliefs', 'orbital zebra quorum')] };
    const r = computeTaxonomyGapAnalysis([concluding([])], [], covered, [], BUILTIN_AI_CONTEXT);
    expect(r.cross_pov_gaps.map(g => g.suggested_pov)).toEqual(['skeptic']);
  });
});
