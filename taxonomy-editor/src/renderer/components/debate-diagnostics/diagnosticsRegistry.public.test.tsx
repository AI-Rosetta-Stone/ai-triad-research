// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1835: every Debate and Evidence section mounts on a debate shaped like the PUBLIC community projection
// (t/1832#10: no `diagnostics`, no stage data, no moderator_trace; extraction_trace_public, counts-only gap fields).
// Nothing renders empty, broken or with a "no diagnostics" note.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { DebateSession } from '../../types/debate';

vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: vi.fn().mockResolvedValue(null), loadPolicyRegistry: vi.fn().mockResolvedValue(null),
    loadEdges: vi.fn().mockResolvedValue(null), onReloadTaxonomy: vi.fn().mockReturnValue(() => {}),
    onDiagnosticsStateUpdate: vi.fn().mockReturnValue(() => {}), clipboardWriteText: vi.fn(),
  },
  isElectronMode: () => false, // the hosted build
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { DIAGNOSTICS_SECTIONS, visibleDiagnosticsSections } from './diagnosticsRegistry';
import { isCountsOnlyGaps } from './window/publicProjection';

const T = '2026-01-01T00:00:00.000Z';

/** Shaped like the community GET: the allowlisted top-level keys plus the t/1832#10 additions; no `diagnostics`. */
function publicDebate(): DebateSession {
  return {
    id: 'pub1', title: 'Public debate', created_at: T, updated_at: T, phase: 'debate', audience: 'policymakers',
    active_povers: ['accelerationist', 'safetyist', 'skeptic'], source_type: 'topic',
    topic: {
      original: 'q', refined: null, final: 'q',
      scope: { core_proposition: 'p', relevant_disciplines: ['d'], key_tensions: ['t'], off_scope_topics: [], drift_signatures: [], explicit_qualifiers: [], excluded_scenarios: [], on_scope_evidence: [], risk_level: 'low', constraint_confidence: 'explicit' },
      critique: { lineage_frame: [{ cluster_id: 'c1', label: 'Tradition', percentage: 60 }] },
    },
    transcript: [
      { id: 'S1', timestamp: T, type: 'statement', speaker: 'accelerationist', content: 'Move fast.', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'x' }],
        metadata: { round: 1, injection_manifest: { povNodeIds: ['acc-beliefs-001'], povPrimaryIds: ['acc-beliefs-001'], situationNodeIds: [], lineage_boost: { boosted: 1, promoted: 1, boostedNodeIds: ['acc-beliefs-001'], promotedNodeIds: ['acc-beliefs-001'] }, vulnerabilityCount: 0, policyCount: 0, filtered_out_count: 2 } } },
      { id: 'S2', timestamp: T, type: 'statement', speaker: 'safetyist', content: 'Slow down.', taxonomy_refs: [], metadata: { round: 1 } },
      { id: 'R1', timestamp: T, type: 'reflection', speaker: 'safetyist', content: 'Reflect.', taxonomy_refs: [] },
    ],
    context_summaries: [],
    argument_network: {
      nodes: [
        { id: 'AN-1', text: 'claim', speaker: 'accelerationist', type: 'claim', base_strength: 0.5, computed_strength: 0.6, turn_number: 1, source_entry_id: 'S1', steelman_of: 'safetyist' },
        { id: 'AN-2', text: 'rebuttal', speaker: 'safetyist', type: 'claim', base_strength: 0.4, turn_number: 2, source_entry_id: 'S2' },
      ],
      edges: [{ id: 'E1', type: 'attacks', source: 'AN-2', target: 'AN-1' }],
    },
    commitments: { accelerationist: { asserted: ['Move fast.'], conceded: [], challenged: [] }, safetyist: { asserted: [], conceded: [], challenged: ['Move fast.'] } },
    convergence_signals: [{
      entry_id: 'S1', round: 1, speaker: 'accelerationist',
      move_polarity: { confrontational: 1, collaborative: 1, ratio: 0.5 }, dialectical_engagement: { targeted: 1, standalone: 0, ratio: 1 },
      argument_redundancy: { avg_self_overlap: 0.1, max_self_overlap: 0.2 },
      dominant_counterargument: { node_id: 'AN-2', strength: 0.4, attacker: 'safetyist', bdi_category: 'beliefs' },
      concession_opportunity: { strong_attacks_faced: 0, concession_used: false, outcome: 'none' },
      position_drift: { overlap_with_opening: 0.8, drift: 0.2 }, crux_engagement_rate: { used_this_turn: false, cumulative_count: 0, cumulative_follow_through: 0 },
    }],
    extraction_summary: { total_turns: 2, total_proposed: 4, total_accepted: 2, total_rejected: 2, acceptance_rate: 0.5, an_growth_series: [{ round: 1, cumulative_count: 2 }], plateau_detected: false, rejection_reason_totals: { duplicate_claim: 2 }, unattributed_claim_ratio: 0.25 },
    exclude_greatest_hits: false,
    taxonomy_gap_analysis: { bdi_balance: { accelerationist: { beliefs: { node_count: 5, cited_count: 2 }, desires: { node_count: 3, cited_count: 0 }, intentions: { node_count: 1, cited_count: 1 } } } },
    gap_injections_count: 2,
    cross_cutting_proposals_count: 1,
    extraction_trace_public: [
      { entry_id: 'S1', round: 1, speaker: 'accelerationist', status: 'ok', attempt_count: 1, response_chars: 900, candidates_proposed: 3, candidates_accepted: 2, candidates_rejected: 1, rejection_reasons: { duplicate_claim: 1 }, max_overlap_vs_existing: 0.4, an_node_count_before: 0, an_node_count_after: 2 },
      { entry_id: 'S2', round: 1, speaker: 'safetyist', status: 'ok', attempt_count: 1, response_chars: 700, response_truncated: true, candidates_proposed: 1, candidates_accepted: 0, candidates_rejected: 1, rejection_reasons: {} },
    ],
  } as unknown as DebateSession;
}

const GROUPS = ['debate', 'evidence'] as const;
const SECTIONS = DIAGNOSTICS_SECTIONS.filter(s => (GROUPS as readonly string[]).includes(s.group));

describe('Debate and Evidence sections on the public projection (t/1835)', () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { errors = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { errors.mockRestore(); });

  it('lists every Debate and Evidence section on hosted (D-111) and no Engine section', () => {
    const ids = visibleDiagnosticsSections(publicDebate(), { hosted: true }).map(v => v.def.id);
    expect(ids).toEqual(expect.arrayContaining(['topic-scope', 'argument-network', 'commitments', 'convergence', 'gaps', 'extraction', 'grounding', 'lineage', 'steelmans', 'reflections', 'transcript']));
    expect(visibleDiagnosticsSections(publicDebate(), { hosted: true }).some(v => v.def.group === 'engine')).toBe(false);
  });

  it.each(SECTIONS.map(s => [s.id, s] as const))('%s: renders real content, no empty/no-data line, no diagnostics note, no React error', async (_id, def) => {
    const { container } = render(<def.Component debate={publicDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-diagnostics-section]')).not.toBeNull(), { timeout: 10000 });
    expect(container.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    expect(container.textContent).not.toMatch(/No .* data recorded for this debate/);
    expect(container.querySelector('.ndn-note')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('gaps: counts-only mode says so and points to the desktop app', async () => {
    const d = publicDebate();
    expect(isCountsOnlyGaps(d)).toBe(true);
    const def = SECTIONS.find(s => s.id === 'gaps')!;
    const { container } = render(<def.Component debate={d} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-gaps="counts-only"]')).not.toBeNull(), { timeout: 10000 });
    expect(container.textContent).toContain('2 gap injections and 1 cross-cutting proposal recorded');
    expect(container.textContent).toContain('Details are in the desktop app.');
    expect(container.textContent).toContain('2 / 5'); // beliefs: cited / nodes
    expect(container.textContent).not.toContain('Gap analysis not available');
  });

  it('gaps: the item is listed from the counts alone (no analysis object)', () => {
    const d = publicDebate() as unknown as Record<string, unknown>;
    delete d.taxonomy_gap_analysis;
    expect(visibleDiagnosticsSections(d as unknown as DebateSession, { hosted: true }).map(v => v.def.id)).toContain('gaps');
  });

  it('extraction: reads extraction_trace_public (rows, truncation flag, delta, top reject) and the summary', async () => {
    const def = SECTIONS.find(s => s.id === 'extraction')!;
    const { container } = render(<def.Component debate={publicDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-extraction="public"]')).not.toBeNull(), { timeout: 10000 });
    const rows = [...container.querySelectorAll('tbody tr')].map(r => [...r.querySelectorAll('td')].map(c => c.textContent));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(['S1', 'Accelerationist', 'ok', '900', '', '3', '2', '+2', 'duplicate_claim (1)', '40%']);
    expect(rows[1][4]).toBe('✓');
    expect(container.textContent).toContain('2 of 4 proposed claims accepted (50%)');
  });

  it('transcript: the two diagnostics badges are absent when the data is absent', async () => {
    const def = SECTIONS.find(s => s.id === 'transcript')!;
    const { container } = render(<def.Component debate={publicDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('.ovr-transcript-entry')).not.toBeNull(), { timeout: 10000 });
    expect(container.querySelector('.ovr-pipeline-badge')).toBeNull();
    expect(container.querySelector('.ovr-mod-row')).toBeNull();
    expect(container.querySelector('[title="Statement S1 — pipeline error"]')).toBeNull();
  });

  it('extraction: a public debate with no traces says so in one line', async () => {
    const d = publicDebate() as unknown as Record<string, unknown>;
    delete d.extraction_trace_public;
    const def = SECTIONS.find(s => s.id === 'extraction')!;
    const { container } = render(<def.Component debate={d as unknown as DebateSession} host="workspace" />);
    await waitFor(() => expect(container.textContent).toContain('No extraction data recorded for this debate.'), { timeout: 10000 });
  });
});
