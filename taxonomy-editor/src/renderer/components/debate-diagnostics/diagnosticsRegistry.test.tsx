// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';
import { steelmanCount } from '../shared/Steelman';
import { BUILTIN_AI_CONTEXT as TOPIC } from '@lib/topic/browser';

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

import { handleTabNav } from './window/useDiagnosticsState';
import {
  DIAGNOSTICS_SECTIONS, HOSTED_DIAGNOSTICS_EXPOSURE, visibleDiagnosticsSections, getDiagnosticsSection, steelmanTotal,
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
    const got = visibleDiagnosticsSections(richDebate(), { hosted: false, topic: TOPIC }).map(v => [HEADER[v.def.group], v.def.id, v.label]);
    expect(got).toEqual(LEGACY_RICH);
  });

  it('gives the window the same items for the bare fixture', () => {
    const got = visibleDiagnosticsSections(bareDebate(), { hosted: false, topic: TOPIC }).map(v => [HEADER[v.def.group], v.def.id, v.label]);
    expect(got).toEqual(LEGACY_BARE);
  });

  it('badges Extraction with a warning sign only when the plateau was detected', () => {
    const ext = (d: DebateSession) => visibleDiagnosticsSections(d, { hosted: false, topic: TOPIC }).find(v => v.def.id === 'extraction')?.badge;
    expect(ext(richDebate())).toBe('⚠');
    expect(ext(bareDebate())).toBeUndefined();
  });

  it('marks exactly prompt-diff and fr-context as desktop-only', () => {
    expect(DIAGNOSTICS_SECTIONS.filter(s => s.availability === 'desktop-only').map(s => s.id)).toEqual(['prompt-diff', 'fr-context']);
  });

  it('exposes Debate and Evidence on hosted and no Engine section (D-111)', () => {
    expect(HOSTED_DIAGNOSTICS_EXPOSURE).toEqual({ debate: true, evidence: true, engine: false });
    const hosted = visibleDiagnosticsSections(richDebate(), { hosted: true, topic: TOPIC });
    expect(hosted.map(v => v.def.group)).not.toContain('engine');
    expect(hosted.map(v => v.def.id)).toEqual(
      visibleDiagnosticsSections(richDebate(), { hosted: false, topic: TOPIC }).filter(v => v.def.group !== 'engine').map(v => v.def.id),
    );
    expect(hosted.map(v => v.def.id)).toEqual(expect.arrayContaining(['transcript', 'extraction', 'grounding', 'lineage']));
  });

  it('counts steelmans the same as the shared steelmanCount (the registry does not import that module)', () => {
    const d = richDebate();
    expect(steelmanTotal(d, TOPIC)).toBe(steelmanCount(d, TOPIC));
    expect(steelmanTotal(bareDebate(), TOPIC)).toBe(steelmanCount(bareDebate(), TOPIC));
  });
});

/** Length of the rendered text once the lazy chunk has loaded (the Suspense fallback does not count). */
const loadedText = (c: HTMLElement): number => (/^Loading /.test(c.textContent ?? '') ? 0 : (c.textContent?.trim().length ?? 0));

describe('each section renders in a plain div host', () => {
  // The first mount of any section imports the whole section graph (the lazy chunk). Warm it once here, with a generous
  // hook timeout, so no single test pays that cold import against its own 5 s limit when the machine is loaded.
  beforeAll(async () => { await import('./diagnosticsSectionBody'); }, 120000);

  beforeEach(() => { mockIsElectron.mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(DIAGNOSTICS_SECTIONS.map(s => [s.id, s] as const))('%s: bare fixture shows a no-data line or its own non-empty body', async (_id, def) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const bare = bareDebate();
    const { container, unmount } = render(<def.Component debate={bare} host="workspace" />, TOPIC, { container: host });
    await waitFor(() => expect(loadedText(container)).toBeGreaterThan(0), { timeout: 10000 });
    if (!def.visible(bare, TOPIC)) {
      expect(container.textContent).toBe(`No ${def.label} data recorded for this debate.`);
    }
    unmount();
    host.remove();
  });

  it.each(DIAGNOSTICS_SECTIONS.map(s => [s.id, s] as const))('%s: rich fixture mounts without throwing', async (_id, def) => {
    const { container } = render(<div><def.Component debate={richDebate()} host="workspace" /></div>);
    await waitFor(() => expect(loadedText(container)).toBeGreaterThan(0), { timeout: 10000 });
  });

  it.each(['prompt-diff', 'fr-context'] as DiagnosticsSectionId[])('%s: hosted build shows a desktop-only note, not an empty body', async (id) => {
    mockIsElectron.mockReturnValue(false);
    const def = getDiagnosticsSection(id);
    const { container } = render(<def.Component debate={richDebate()} host="workspace" />);
    await waitFor(() => expect(container.textContent).toContain('available in the desktop app only'));
  });

  it.each(['grounding', 'argument-network'] as DiagnosticsSectionId[])('%s works on the web bridge (isElectronMode false)', async (id) => {
    mockIsElectron.mockReturnValue(false);
    const def = getDiagnosticsSection(id);
    const { container } = render(<def.Component debate={richDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-diagnostics-section]')).not.toBeNull());
    expect(container.textContent).not.toContain(`No ${def.label} data recorded`);
  });
});

describe('Ctrl-arrow navigation walks the sidebar list (t/1810)', () => {
  const nav = (debate: DebateSession, from: DiagnosticsSectionId, dir: number): DiagnosticsSectionId | null => {
    const setOverviewTab = vi.fn();
    handleTabNav(dir, { topic: TOPIC, entry: null, debate, overviewTab: from, setOverviewTab, setEntryTab: vi.fn() } as never);
    return setOverviewTab.mock.calls.length ? setOverviewTab.mock.calls[0][0] : null;
  };

  it('steps through every listed section in order on the rich fixture, including lineage, adaptive and arg-strength', () => {
    const d = richDebate();
    const ids = visibleDiagnosticsSections(d, { hosted: false, topic: TOPIC }).map(v => v.def.id);
    for (let i = 0; i < ids.length - 1; i++) expect(nav(d, ids[i], 1)).toBe(ids[i + 1]);
    for (let i = 1; i < ids.length; i++) expect(nav(d, ids[i], -1)).toBe(ids[i - 1]);
    expect(nav(d, ids[ids.length - 1], 1)).toBeNull();
    expect(ids).toEqual(expect.arrayContaining(['arg-strength', 'lineage', 'adaptive']));
  });

  it('skips sections the bare fixture does not list', () => {
    const d = bareDebate();
    expect(nav(d, 'transcript', 1)).toBe('pov-progression');
    expect(nav(d, 'pov-progression', 1)).toBe('extraction');
  });
});

describe('workspace host has no per-entry Prompt Diff button', () => {
  it('the transcript section shows no Prompt Diff button (it lives in the window-only entry pane)', async () => {
    mockIsElectron.mockReturnValue(true);
    const def = getDiagnosticsSection('transcript');
    const { container } = render(<def.Component debate={richDebate()} host="workspace" />);
    await waitFor(() => expect(container.querySelector('[data-diagnostics-section="transcript"]')).not.toBeNull());
    expect([...container.querySelectorAll('button')].some(b => /prompt diff/i.test(b.textContent ?? ''))).toBe(false);
  });
});
