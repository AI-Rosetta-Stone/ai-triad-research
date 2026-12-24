// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1835: every Debate and Evidence section mounts on a debate shaped like the PUBLIC community projection
// (t/1832#10: no `diagnostics`, no stage data, no moderator_trace; extraction_trace_public, counts-only gap fields).
// Nothing renders empty, broken or with a "no diagnostics" note.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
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
import { BUILTIN_AI_CONTEXT as TOPIC } from '@lib/topic/browser';
// TaxonomyServer's pinned public shape (t/1832#10; their communityDebatePublicShape.test.ts pins its key set). A byte copy of
// src/server/__tests__/fixtures/communityDebatePublicExample.json: the renderer must not import server files (depcruise
// renderer-not-to-server), so the copy stays; diagnosticsFixtureParity.test.ts fails if the two drift (t/1863).
import PUBLIC_EXAMPLE from './__fixtures__/communityDebatePublicExample.json';

const T = '2026-01-01T00:00:00.000Z';

/** The community GET's allowlisted top-level keys (no `diagnostics`); the t/1832#10 additions are overlaid from the pinned example. */
function baseDebate(): Record<string, unknown> {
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
  };
}

function publicDebate(): DebateSession {
  const { transcript_metadata_example: metaExample, ...additions } = PUBLIC_EXAMPLE as Record<string, unknown>;
  const d = baseDebate() as { transcript: { id: string; metadata?: Record<string, unknown> }[]; argument_network: { nodes: { id: string; source_entry_id?: string }[]; edges: { source: string; target: string }[] } };
  // The example refers to entry 'e1' and argument node 'n1'.
  d.transcript[0].id = 'e1'; d.transcript[1].id = 'e2';
  d.argument_network.nodes[0].id = 'n1'; d.argument_network.nodes[0].source_entry_id = 'e1';
  d.argument_network.nodes[1].source_entry_id = 'e2'; d.argument_network.edges[0].target = 'n1';
  d.transcript[0].metadata = metaExample as Record<string, unknown>;
  return { ...d, ...additions } as unknown as DebateSession;
}

const GROUPS = ['debate', 'evidence'] as const;
const SECTIONS = DIAGNOSTICS_SECTIONS.filter(s => (GROUPS as readonly string[]).includes(s.group));

describe('Debate and Evidence sections on the public projection (t/1835)', () => {
  // The first mount of any section imports the whole section graph (the lazy chunk). Warm it once here, with a generous
  // hook timeout, so no single test pays that cold import against its own 5 s limit when the machine is loaded.
  beforeAll(async () => { await import('./diagnosticsSectionBody'); }, 120000);

  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { errors = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { errors.mockRestore(); });

  it('lists every Debate and Evidence section on hosted (D-111) and no Engine section', () => {
    const ids = visibleDiagnosticsSections(publicDebate(), { hosted: true, topic: TOPIC }).map(v => v.def.id);
    expect(ids).toEqual(expect.arrayContaining(['topic-scope', 'argument-network', 'commitments', 'convergence', 'gaps', 'extraction', 'grounding', 'lineage', 'steelmans', 'reflections', 'transcript']));
    expect(visibleDiagnosticsSections(publicDebate(), { hosted: true, topic: TOPIC }).some(v => v.def.group === 'engine')).toBe(false);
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
    expect(container.textContent).toContain('2 / 5'); // safetyist beliefs: cited / nodes
    expect(container.textContent).not.toContain('Gap analysis not available');
  });

  it('gaps: the item is listed from the counts alone (no analysis object)', () => {
    const d = publicDebate() as unknown as Record<string, unknown>;
    delete d.taxonomy_gap_analysis;
    expect(visibleDiagnosticsSections(d as unknown as DebateSession, { hosted: true, topic: TOPIC }).map(v => v.def.id)).toContain('gaps');
  });

  it('extraction: reads extraction_trace_public (rows, truncation flag, delta, top reject) and the summary', async () => {
    const def = SECTIONS.find(s => s.id === 'extraction')!;
    const { container } = render(<def.Component debate={publicDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-extraction="public"]')).not.toBeNull(), { timeout: 10000 });
    const rows = [...container.querySelectorAll('tbody tr')].map(r => [...r.querySelectorAll('td')].map(c => c.textContent));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(['S1', 'Safetyist', 'ok', '400', '', '3', '2', '+2', 'truncated (1)', '90%']);
    expect(container.textContent).toContain('3 of 5 proposed claims accepted (60%)');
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

describe('a public debate whose taxonomy references were left out (projection_degraded)', () => {
  it('mounts every Debate/Evidence section without the injection manifest and shows no error', async () => {
    const d = publicDebate() as unknown as { transcript: { metadata?: Record<string, unknown> }[]; projection_degraded?: string[] };
    for (const e of d.transcript) if (e.metadata) delete e.metadata.injection_manifest;
    d.projection_degraded = ['injection_manifest'];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const def of SECTIONS) {
      const { container, unmount } = render(<def.Component debate={d as unknown as DebateSession} host="workspace" />);
      await waitFor(() => expect(container.querySelector('[data-diagnostics-section]')).not.toBeNull(), { timeout: 10000 });
      expect(container.textContent).not.toMatch(/No .* data recorded for this debate/);
      unmount();
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
