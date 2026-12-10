// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { DebateSession } from '../../types/debate';

const mockIsElectron = vi.fn(() => true);
vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: vi.fn().mockResolvedValue(null),
    loadPolicyRegistry: vi.fn().mockResolvedValue(null),
    loadEdges: vi.fn().mockResolvedValue(null),
    onReloadTaxonomy: vi.fn().mockReturnValue(() => {}),
    onDiagnosticsStateUpdate: vi.fn().mockReturnValue(() => {}),
    clipboardWriteText: vi.fn(),
  },
  isElectronMode: () => mockIsElectron(),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import {
  DIAGNOSTICS_SECTIONS, HOSTED_DIAGNOSTICS_EXPOSURE, visibleDiagnosticsSections, getDiagnosticsSection,
  type DiagnosticsSectionId,
} from './diagnosticsRegistry';

// A debate saved anonymously: diagnostics stripped, nothing optional present (t/725).
function bareDebate(): DebateSession {
  return {
    id: 'bare', title: 'Bare', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
    phase: 'debate', topic: { original: 'q', refined: null, final: 'q' }, source_type: 'topic', source_ref: '', source_content: '',
    active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false,
    transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'Go.', taxonomy_refs: [] }],
    context_summaries: [],
  } as unknown as DebateSession;
}

// Everything optional present, so every section is listed.
function richDebate(): DebateSession {
  const d = bareDebate() as unknown as Record<string, unknown>;
  const t = d.transcript as Record<string, unknown>[];
  t[0].taxonomy_refs = [{ node_id: 'acc-beliefs-001', relevance: 'x' }];
  t.push({ id: 'R1', timestamp: '2026-01-01T00:01:00.000Z', type: 'reflection', speaker: 'safetyist', content: 'Reflect.', taxonomy_refs: [] });
  d.topic = {
    original: 'q', refined: null, final: 'q',
    scope: { core_proposition: 'p', relevant_disciplines: [], key_tensions: [], off_scope_topics: [], drift_signatures: [], explicit_qualifiers: [], excluded_scenarios: [], on_scope_evidence: [], risk_level: 'low', constraint_confidence: 'explicit' },
    critique: { lineage_frame: [{ cluster_id: 'c1', label: 'L', percentage: 60 }] },
  };
  d.argument_network = {
    nodes: [{ id: 'AN-1', text: 'claim', speaker: 'accelerationist', type: 'claim', base_strength: 0.5, turn_number: 1, source_entry_id: 'S1', steelman_of: 'safetyist' }],
    edges: [],
  };
  d.commitments = { accelerationist: { asserted: [], conceded: [], challenged: [] } };
  d.convergence_signals = [{ turn: 1 }, { turn: 2 }];
  d.gap_injections = [{ turn: 1 }];
  d.adaptive_staging_diagnostics = { phases: [], regressions: [], total_predicate_evaluations: 0, confidence_deferrals: 0, vetoes_fired: 0, forces_fired: 0, network_size_peak: 0, gc_events: [], signal_telemetry: [] };
  d.extraction_summary = { plateau_detected: true };
  return d as unknown as DebateSession;
}

// Sidebar contents of the pre-registry window (the three buildXSection functions), written out.
const LEGACY_RICH: [string, string, string | undefined][] = [
  ['DEBATE', 'topic-scope', 'Topic Scope'], ['DEBATE', 'argument-network', 'Arg Net'], ['DEBATE', 'arg-strength', 'Arg Strength'],
  ['DEBATE', 'commitments', 'Commitments'], ['DEBATE', 'steelmans', 'Steelmans (1)'],
  ['DEBATE', 'transcript', 'Transcript (1 stmts / 2 total)'], ['DEBATE', 'convergence', 'Convergence (2)'], ['DEBATE', 'gaps', 'Gaps'],
  ['DEBATE', 'pov-progression', 'Perspective Progression'], ['DEBATE', 'reflections', 'Post-Debate Reflections'],
  ['EVIDENCE', 'extraction', 'Extraction'], ['EVIDENCE', 'grounding', 'Grounding (1)'], ['EVIDENCE', 'lineage', 'Lineage (1)'],
  ['ENGINE', 'utility', 'Agent Utility'], ['ENGINE', 'exclusion-overview', 'Exclusion Guard'], ['ENGINE', 'emotional-register', 'Emotional Register'],
  ['ENGINE', 'adaptive', 'Adaptive'], ['ENGINE', 'prompt-diff', 'Prompt Diff'], ['ENGINE', 'fr-context', 'Flight Recorder'],
];
const LEGACY_BARE: [string, string, string][] = [
  ['DEBATE', 'transcript', 'Transcript (1 stmts / 1 total)'], ['DEBATE', 'pov-progression', 'Perspective Progression'],
  ['EVIDENCE', 'extraction', 'Extraction'],
  ['ENGINE', 'exclusion-overview', 'Exclusion Guard'], ['ENGINE', 'emotional-register', 'Emotional Register'],
  ['ENGINE', 'prompt-diff', 'Prompt Diff'], ['ENGINE', 'fr-context', 'Flight Recorder'],
];
const HEADER = { debate: 'DEBATE', evidence: 'EVIDENCE', engine: 'ENGINE' } as const;

describe('diagnostics registry (t/1810)', () => {
  beforeEach(() => { mockIsElectron.mockReturnValue(true); });

  it('lists every OverviewTab once, grouped debate then evidence then engine', () => {
    const ids = DIAGNOSTICS_SECTIONS.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(19);
    const order = DIAGNOSTICS_SECTIONS.map(s => ['debate', 'evidence', 'engine'].indexOf(s.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('gives the window the same items, order, labels and counts as before (rich fixture)', () => {
    const got = visibleDiagnosticsSections(richDebate(), { hosted: false }).map(v => [HEADER[v.def.group], v.def.id, v.label]);
    expect(got).toEqual(LEGACY_RICH);
  });

  it('gives the window the same items for the bare fixture', () => {
    const got = visibleDiagnosticsSections(bareDebate(), { hosted: false }).map(v => [HEADER[v.def.group], v.def.id, v.label]);
    expect(got).toEqual(LEGACY_BARE);
  });

  it('badges Extraction with a warning sign only when the plateau was detected', () => {
    const ext = (d: DebateSession) => visibleDiagnosticsSections(d, { hosted: false }).find(v => v.def.id === 'extraction')?.badge;
    expect(ext(richDebate())).toBe('⚠');
    expect(ext(bareDebate())).toBeUndefined();
  });

  it('marks exactly prompt-diff and fr-context as desktop-only', () => {
    expect(DIAGNOSTICS_SECTIONS.filter(s => s.availability === 'desktop-only').map(s => s.id)).toEqual(['prompt-diff', 'fr-context']);
  });

  it('hides every hosted section until the PI exposes a group (D-111), then only that group', () => {
    expect(Object.values(HOSTED_DIAGNOSTICS_EXPOSURE).every(v => v === false)).toBe(true);
    expect(visibleDiagnosticsSections(richDebate(), { hosted: true })).toEqual([]);
    HOSTED_DIAGNOSTICS_EXPOSURE.evidence = true;
    try {
      expect(visibleDiagnosticsSections(richDebate(), { hosted: true }).map(v => v.def.group)).toEqual(['evidence', 'evidence', 'evidence']);
    } finally { HOSTED_DIAGNOSTICS_EXPOSURE.evidence = false; }
  });
});

describe('each section renders in a plain div host', () => {
  beforeEach(() => { mockIsElectron.mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(DIAGNOSTICS_SECTIONS.map(s => [s.id, s] as const))('%s: bare fixture shows a no-data line or its own non-empty body', async (_id, def) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const bare = bareDebate();
    const { container, unmount } = render(<def.Component debate={bare} host="workspace" />, { container: host });
    await waitFor(() => expect(container.textContent?.trim().length ?? 0).toBeGreaterThan(0));
    if (!def.visible(bare)) {
      expect(container.textContent).toBe(`No ${def.label} data recorded for this debate.`);
    }
    unmount();
    host.remove();
  });

  it.each(DIAGNOSTICS_SECTIONS.map(s => [s.id, s] as const))('%s: rich fixture mounts without throwing', async (_id, def) => {
    const { container } = render(<div><def.Component debate={richDebate()} host="workspace" /></div>);
    await waitFor(() => expect(container.textContent?.trim().length ?? 0).toBeGreaterThan(0));
  });

  it.each(['prompt-diff', 'fr-context'] as DiagnosticsSectionId[])('%s: hosted build shows a desktop-only note, not an empty body', (id) => {
    mockIsElectron.mockReturnValue(false);
    const def = getDiagnosticsSection(id);
    const { container } = render(<def.Component debate={richDebate()} host="workspace" />);
    expect(container.textContent).toContain('available in the desktop app only');
  });

  it.each(['grounding', 'argument-network'] as DiagnosticsSectionId[])('%s works on the web bridge (isElectronMode false)', async (id) => {
    mockIsElectron.mockReturnValue(false);
    const def = getDiagnosticsSection(id);
    const { container } = render(<def.Component debate={richDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-diagnostics-section]')).not.toBeNull());
    expect(container.textContent).not.toContain(`No ${def.label} data recorded`);
  });
});
