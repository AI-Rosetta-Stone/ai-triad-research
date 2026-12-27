// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Regression tests for t/2142: Zustand inline-object selector caused infinite
// render loop. Scalar selectors fix it; a successful render() call proves the
// fix holds. Also covers t/4826's What/Why/How tab-group filter, which replaced
// the per-node Simple/Advanced toggle and the old Analysis/Content tab.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { api } from '@bridge';
import type { PovNode } from '../../types/taxonomy';

// ── Store mocks ──────────────────────────────────────────────────────────────

const mockTaxonomyStore = {
  updatePovNode: vi.fn(),
  deletePovNode: vi.fn(),
  movePovNodeCategory: vi.fn(),
  movePovNode: vi.fn(),
  validationErrors: {},
  getAllNodeIds: vi.fn(() => []),
  getAllConflictIds: vi.fn(() => []),
  runAttributeFilter: vi.fn(),
  showAttributeInfo: vi.fn(),
  navigateToLineage: vi.fn(),
  setToolbarPanel: vi.fn(),
  selectedEdge: null,
  relatedNodeId: null,
  loadEdges: vi.fn(),
  edgesFile: null,
  setSelectedNodeId: vi.fn(),
  getLabelForId: vi.fn(() => ''),
  aggregatedCruxes: null,
  showCruxDetail: vi.fn(),
  conflicts: [],
  accelerationist: null,
  safetyist: null,
  skeptic: null,
  situations: null,
};

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => mockTaxonomyStore,
}));

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: () => ({ activeDebate: null }),
}));

// t/4826: the per-node nodeDetailModes override is retired. NodeDetail now reads the rail's
// global `viewMode` directly for tool-gating (header icons, description toolbar, Pin), and the
// panel-wide `nodeDetailTabGroup` drives which tabs are reachable.
const mockPrefsState = {
  viewMode: 'simple' as 'simple' | 'advanced',
  setViewMode: vi.fn(),
  hydrate: vi.fn(),
  nodeDetailTabGroup: 'what' as 'what' | 'why' | 'how',
  setNodeDetailTabGroup: vi.fn(async (group: 'what' | 'why' | 'how') => {
    mockPrefsState.nodeDetailTabGroup = group;
  }),
};

vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (selector: (s: typeof mockPrefsState) => unknown) =>
    selector(mockPrefsState),
}));

// ── Bridge / lib mocks ───────────────────────────────────────────────────────

// Its own tests live in PossiblyRelatedTab.test.tsx. The stub counts MOUNTS, so a test can tell a remount (a keyed change of node) from a re-render (state kept: the TL's #7914 defect).
const possiblyAlignedMounts = { n: 0 };
vi.mock('./PossiblyRelatedTab', async () => {
  const { useState } = await import('react');
  return { PossiblyRelatedTab: ({ nodeId }: { nodeId: string }) => { const [mount] = useState(() => ++possiblyAlignedMounts.n); return <div data-testid="possibly-related-content" data-node={nodeId} data-mount={mount} />; } };
});
vi.mock('@bridge', () => ({
  api: {
    clipboardWriteText: vi.fn(),
    getAlignedItems: vi.fn().mockResolvedValue([]), // t/2513: the Possibly Aligned tab's rows are fetched when an item opens
    resolveSourceDocument: vi.fn().mockResolvedValue({ available: false, type: null }),
    openExternal: vi.fn(),
    getSourceEvidence: vi.fn().mockResolvedValue({ facts: [], keyPoints: [], formattedBlock: '', nodesCovered: [], totalCandidates: 0 }),
    getWebAppUrl: vi.fn().mockResolvedValue(null),
    logNodeDeletion: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

vi.mock('@lib/electron-shared/povMeta', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lib/electron-shared/povMeta')>()),
  POV_META: {
    accelerationist: { label: 'Accelerationist', color: '#e74c3c' },
    safetyist: { label: 'Safetyist', color: '#2980b9' },
    skeptic: { label: 'Skeptic', color: '#27ae60' },
    'cross-cutting': { label: 'Cross-Cutting', color: '#8e44ad' },
  },
}));

// ── Heavy child stubs ─────────────────────────────────────────────────────────

vi.mock('../edge-browser/RelatedEdgesPanel', () => ({ RelatedEdgesPanel: () => null }));
vi.mock('../edge-browser/EdgeDetailPanel', () => ({ EdgeDetailPanel: () => null }));
vi.mock('../policy/SourcesPanel', () => ({ SourcesPanel: () => null }));
vi.mock('../policy/PhrasesPanel', () => ({ PhrasesPanel: () => null }));
vi.mock('../analysis/FactsPanel', () => ({
  // t/678: a button stands in for a fact row so the tests can select one.
  FactsPanel: ({ onSelectFact }: { onSelectFact: (f: unknown) => void }) => (
    <button onClick={() => onSelectFact({ doc_id: 'doc-1', claim: 'c' })}>pick fact</button>
  ),
  getFactCount: () => 0,
  preloadFactsIndex: vi.fn(),
}));
vi.mock('../conflict', () => ({
  ConflictsPanel: () => null,
  conflictsForNode: () => [],
}));
vi.mock('./GraphAttributesPanel', () => ({ GraphAttributesPanel: () => null }));
vi.mock('./NodeEditHistory', () => ({ NodeEditHistory: () => null }));
// t/3393/t/4574: spy (not a plain () => null) so tests can assert the status badge was
// actually reached for a given node category, not just that rendering didn't throw. The
// status moved from a Content-tab chip to the meta-line NodeStatusBadge (t/4574 spec §2.1).
const { mockNodeStatusBadge } = vi.hoisted(() => ({ mockNodeStatusBadge: vi.fn(() => null) }));
vi.mock('./DebateTestedChip', () => ({
  DebateTestedChip: vi.fn(() => null),
  NodeStatusBadge: mockNodeStatusBadge,
}));
vi.mock('./DebateTestedDrilldown', () => ({ DebateTestedDrilldown: () => null }));
vi.mock('../shared/MentionField', () => ({
  useContainerMentionKit: () => ({
    mentions: [],
    onSelectRef: vi.fn(),
    renderField: (_fieldName: string, fallback: string) => fallback,
    segmentsFor: () => [],
  }),
  MentionField: () => null,
}));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: () => null }));
vi.mock('../../prompts/research', () => ({ researchPrompt: () => '' }));
// t/4167: who may edit POV tags (default: may, so the other tests are unaffected).
const tagPerm = vi.hoisted(() => ({ canEdit: true }));
vi.mock('../../hooks/useCanEditPovTags', () => ({ useCanEditPovTags: () => tagPerm.canEdit }));
// t/4559: who sees the "..." menu / Pin fallback (default: admin, so the other tests —
// written against the pre-t/4559 always-visible menu — are unaffected).
const adminState = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../hooks/useIsAdmin', () => ({ useIsAdmin: () => adminState.isAdmin }));
// t/1172: whether the reader may edit (default: may, so the other tests are unaffected).
const writeState = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../../hooks/useCanWrite', () => ({ useReadOnlyUnlessCanWrite: (ro?: boolean) => !!ro || !writeState.canWrite }));
vi.mock('../conflict/edit-conflicts', () => ({
  EditConflictBadge: () => null,
}));

// ── Minimal valid PovNode fixture ────────────────────────────────────────────

const mockNode: PovNode = {
  id: 'acc-beliefs-001',
  category: 'beliefs',
  label: 'Test Belief',
  description: 'A test belief node.',
  parent_id: null,
  children: [],
  situation_refs: [],
};

/** Opens the Attributes tab — the metrics row, label error and POV tags now live there (t/4826 §3). */
function openAttributesTab() {
  fireEvent.click(screen.getByRole('tab', { name: /attributes/i }));
}

// ── Component under test ──────────────────────────────────────────────────────

import { NodeDetail } from './NodeDetail';
import { requestPlainDescriptions, usePlainDescriptionStore } from '../../utils/plainDescriptionQueue';
vi.mock('../../utils/plainDescriptionQueue', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/plainDescriptionQueue')>()), requestPlainDescriptions: vi.fn() }));

describe('NodeDetail — Zustand scalar selector regression (t/2142)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  it('renders without infinite loop in the What group', () => {
    // Pre-fix: inline `{ viewMode }` object selector created new ref each render
    // → Zustand re-subscribed → re-render → "Maximum update depth exceeded"
    expect(() =>
      renderWithTopic(
        <NodeDetail
          pov="acc"
          node={mockNode}
          readOnly={false}
          onPin={vi.fn()}
          onSimilarSearch={vi.fn()}
          onRelated={vi.fn()}
        />,
      ),
    ).not.toThrow();
  });

  it('renders without infinite loop in the How group', () => {
    mockPrefsState.nodeDetailTabGroup = 'how';
    expect(() =>
      renderWithTopic(
        <NodeDetail
          pov="acc"
          node={mockNode}
          readOnly={false}
          onPin={vi.fn()}
          onSimilarSearch={vi.fn()}
          onRelated={vi.fn()}
        />,
      ),
    ).not.toThrow();
  });

  it('the What group shows Strongest objection and Knowledge Graph (t/2506), and Attributes only in Advanced (t/1197)', () => {
    mockPrefsState.viewMode = 'simple';
    renderWithTopic(
      <NodeDetail
        pov="acc"
        node={mockNode}
        readOnly={false}
        onPin={vi.fn()}
        onSimilarSearch={vi.fn()}
        onRelated={vi.fn()}
      />,
    );
    expect(screen.getByRole('tab', { name: /strongest objection/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /knowledge graph/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /attributes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /intellectual lineage/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /research/i })).not.toBeInTheDocument();
  });

  it('the WHAT tabs are Strongest objection, then Possibly Aligned, then Knowledge Graph (PI, t/2581); with NO cross-camp rows the item opens on Strongest objection (D-210 b)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    const tabs = screen.getAllByRole('tab').map(t => t.textContent ?? '');
    expect(tabs[0]).toMatch(/^Strongest objection/);
    expect(tabs[1]).toMatch(/^Possibly Aligned$/); // no count while it has none
    expect(tabs[2]).toMatch(/^Knowledge Graph/);
    await waitFor(() => expect((api.getAlignedItems as ReturnType<typeof vi.fn>)).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.getByRole('tab', { name: /strongest objection/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /possibly aligned/i })).toHaveAttribute('aria-selected', 'false');
  });

  it('with at least one cross-camp row the item opens on Possibly Aligned, and a later choice of the reader is never undone (D-210 b)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: null, sameCamp: false },
    ]);
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: /possibly aligned\s*1/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /strongest objection/i }));
    await new Promise(r => setTimeout(r, 20));
    expect(screen.getByRole('tab', { name: /strongest objection/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('a tab the reader chose BEFORE the rows loaded is not overridden when they arrive (D-210 b: the reader always wins)', async () => {
    mockPrefsState.viewMode = 'simple';
    let resolveRows: (rows: unknown[]) => void = () => {};
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(res => { resolveRows = res; }));
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /^strongest objection/i }));
    resolveRows([{ id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: null, sameCamp: false }]);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned\s*1/i })).toBeInTheDocument());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.getByRole('tab', { name: /^strongest objection/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('only same-camp rows count as no rows: the item opens on the next tab (Design t/2558#5 d)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'acc-beliefs-007', label: 'Same camp item', pov: 'accelerationist', category: 'Beliefs', score: 0.95, mutual: true, direction: 'both', rationale: null, sameCamp: true },
    ]);
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    await waitFor(() => expect(api.getAlignedItems).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.getByRole('tab', { name: /strongest objection/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('the Possibly Aligned count is every row the tab lists, and same-camp rows alone do not make it the default (t/3208)', async () => {
    mockPrefsState.viewMode = 'simple';
    const row = (id: string) => ({ id, label: id, pov: 'accelerationist', category: 'Beliefs', score: 0.95, mutual: true, direction: 'both', rationale: null, sameCamp: true });
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([row('acc-beliefs-007'), row('acc-beliefs-008'), row('acc-beliefs-009')]);
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned\s*3/i })).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: /strongest objection/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('the Possibly Aligned tab is REMOUNTED for another item, so its open rationales and same-camp group never carry over (TL #7914)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: 'r', sameCamp: false },
    ]);
    const props = { pov: 'acc', readOnly: false, onPin: vi.fn(), onSimilarSearch: vi.fn(), onRelated: vi.fn() } as const;
    const { rerender } = renderWithTopic(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(screen.getByTestId('possibly-related-content')).toBeInTheDocument());
    const first = screen.getByTestId('possibly-related-content');
    expect(first.getAttribute('data-node')).toBe(mockNode.id);
    const mountA = first.getAttribute('data-mount');
    rerender(<NodeDetail {...props} node={{ ...mockNode, id: 'acc-beliefs-099', label: 'Another item' } as never} />);
    await waitFor(() => expect(screen.getByTestId('possibly-related-content').getAttribute('data-node')).toBe('acc-beliefs-099'));
    expect(screen.getByTestId('possibly-related-content').getAttribute('data-mount')).not.toBe(mountA); // a new instance: its state started empty
  });

  it('with cross-camp rows the order is the same and Possibly Aligned (second) is the selected default, with its count badge (PI t/2581, D-210 b)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: 'r', sameCamp: false },
    ]);
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned\s*1/i })).toHaveAttribute('aria-selected', 'true'));
    const tabs = screen.getAllByRole('tab').map(t => t.textContent ?? '');
    expect(tabs.map(t => t.replace(/\d+$/, ''))).toEqual(['Strongest objection', 'Possibly Aligned', 'Knowledge Graph']);
  });

  it('switching to the WHAT group from another group opens Possibly Aligned when the item has cross-camp rows, else the first tab (Strongest objection)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: 'r', sameCamp: false },
    ]);
    mockPrefsState.nodeDetailTabGroup = 'why';
    const props = { pov: 'acc', readOnly: false, onPin: vi.fn(), onSimilarSearch: vi.fn(), onRelated: vi.fn() } as const;
    const { rerender } = renderWithTopic(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(api.getAlignedItems).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20)); // the rows have loaded
    mockPrefsState.nodeDetailTabGroup = 'what';
    rerender(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned\s*1/i })).toHaveAttribute('aria-selected', 'true'));
    mockPrefsState.nodeDetailTabGroup = 'what';
  });

  it('switching INTO the WHAT group with NO cross-camp rows opens Strongest objection, never the empty Possibly Aligned tab (Quality p/57#1031)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    mockPrefsState.nodeDetailTabGroup = 'why';
    const props = { pov: 'acc', readOnly: false, onPin: vi.fn(), onSimilarSearch: vi.fn(), onRelated: vi.fn() } as const;
    const { rerender } = renderWithTopic(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(api.getAlignedItems).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20)); // the (empty) rows have loaded
    mockPrefsState.nodeDetailTabGroup = 'what';
    rerender(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /strongest objection/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: /possibly aligned/i })).toHaveAttribute('aria-selected', 'false');
  });

  it('switching to a group that does NOT contain Possibly Aligned (WHY) with cross-camp rows still opens the first tab of that group, never a tab outside the group (Quality p/57#1031)', async () => {
    mockPrefsState.viewMode = 'simple';
    (api.getAlignedItems as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.93, mutual: false, direction: 'out', rationale: 'r', sameCamp: false },
    ]);
    mockPrefsState.nodeDetailTabGroup = 'what';
    const props = { pov: 'acc', readOnly: false, onPin: vi.fn(), onSimilarSearch: vi.fn(), onRelated: vi.fn() } as const;
    const { rerender } = renderWithTopic(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /possibly aligned\s*1/i })).toHaveAttribute('aria-selected', 'true'));
    mockPrefsState.nodeDetailTabGroup = 'why';
    rerender(<NodeDetail {...props} node={mockNode} />);
    await waitFor(() => expect(screen.getByRole('tab', { name: /intellectual lineage/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByRole('tab', { name: /possibly aligned/i })).toBeNull(); // not in this group's strip
    mockPrefsState.nodeDetailTabGroup = 'what';
  });

  it('selecting a tab scrolls the tab row so the tab shows fully (t/2506, Design p/25#1241)', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    const kg = screen.getByRole('tab', { name: /attributes/i }); // a tab whose panel renders here (Knowledge Graph's needs the edge browser)
    const row = kg.parentElement as HTMLElement;
    Object.defineProperty(row, 'clientWidth', { value: 100, configurable: true });
    row.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    kg.getBoundingClientRect = () => ({ left: 90, width: 60 }) as DOMRect; // 50 px of it is past the row's right edge
    row.scrollLeft = 0;
    fireEvent.click(kg);
    expect(row.scrollLeft).toBe(50);
  });

  it('Advanced adds Attributes to the What group (t/1197)', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /attributes/i })).toBeInTheDocument();
  });

  it('the Why group shows Intellectual Lineage, Sources, Conflicts and Cruxes only', () => {
    mockPrefsState.nodeDetailTabGroup = 'why';
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    expect(screen.getByRole('tab', { name: /intellectual lineage/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^sources$/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /conflicts/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /cruxes/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /strongest objection/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /^related$/i })).not.toBeInTheDocument();
  });

  it('the How group shows only Facts in Simple, with no Sources tab (t/1197)', () => {
    mockPrefsState.nodeDetailTabGroup = 'how';
    mockPrefsState.viewMode = 'simple';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /facts/i })).toBeInTheDocument();
    for (const name of [/^sources$/i, /phrases/i, /history/i, /research/i, /conflicts/i]) {
      expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
    }
  });

  it('the How group adds Phrases, History and Research in Advanced, still with no Sources tab (t/1197)', () => {
    mockPrefsState.nodeDetailTabGroup = 'how';
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    for (const name of [/facts/i, /phrases/i, /history/i, /research/i]) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('tab', { name: /^sources$/i })).not.toBeInTheDocument();
  });

  it('exactly one Sources tab exists across the three groups (t/1197)', () => {
    let total = 0;
    for (const group of ['what', 'why', 'how'] as const) {
      mockPrefsState.nodeDetailTabGroup = group;
      mockPrefsState.viewMode = 'advanced';
      const { unmount } = renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
      total += screen.queryAllByRole('tab', { name: /^sources$/i }).length;
      unmount();
    }
    expect(total).toBe(1);
  });

  // t/2826 — the Pin-for-comparison ("bookmark") control is Advanced-view only (rail viewMode).
  it('omits Pin for Comparison from the actions menu when the rail is Simple', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    fireEvent.click(screen.getByTitle('More actions'));
    expect(screen.queryByRole('menuitem', { name: /pin for comparison/i })).not.toBeInTheDocument();
  });

  it('includes Pin for Comparison in the actions menu when the rail is Advanced', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    fireEvent.click(screen.getByTitle('More actions'));
    expect(screen.getByRole('menuitem', { name: /pin for comparison/i })).toBeInTheDocument();
  });

  // t/4200 — the soul-doc button hands the node's pov_tags to the dialog, which opens on that tag's soul.
  it('the soul-doc button passes the node pov_tags to onOpenSoulDoc', () => {
    mockPrefsState.viewMode = 'advanced';
    const onOpenSoulDoc = vi.fn();
    renderWithTopic(
      <NodeDetail pov="skeptic" node={{ ...mockNode, pov_tags: ['institutional'] }} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} onOpenSoulDoc={onOpenSoulDoc} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Soul document' }));
    expect(onOpenSoulDoc).toHaveBeenCalledWith(['institutional']);
  });
});

// ── t/4826: the What/Why/How tab-group toggle replaces the retired per-node Simple/Advanced
// toggle. It's panel-wide (not per-node), independent of the rail's global viewMode, and
// switching groups keeps the active tab when it's still in the new group, otherwise opens the
// new group's first tab (Design spec §1-§2).

describe('NodeDetail — What/Why/How tab-group toggle (t/4826)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  it('is a radiogroup labeled "Tab group" with three options, defaulting to What', () => {
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('radiogroup', { name: 'Tab group' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'What' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Why' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'How' })).toHaveAttribute('aria-checked', 'false');
  });

  it('clicking Why calls setNodeDetailTabGroup, not setViewMode — the group is panel-wide, not per-node', () => {
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(mockPrefsState.setNodeDetailTabGroup).toHaveBeenCalledWith('why');
    expect(mockPrefsState.setViewMode).not.toHaveBeenCalled();
  });

  // Header icons / Pin gating read the rail's global viewMode directly now (t/4826 §4) — not any
  // per-node state, and not the tab group.
  it('header icons show when the rail viewMode is Advanced, independent of the tab group', () => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'how';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('link', { name: /^Taxonomy ontology guide, opens on GitHub/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Soul documents analysis, opens on GitHub/ })).toBeInTheDocument();
  });

  it('switching to a group that still contains the active tab keeps it selected', () => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'how';
    const { rerender } = renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /^history/i }));
    expect(screen.getByRole('tab', { name: /^history/i }).className).toContain('node-detail-tab-active');
    // Re-render with the same group: the active tab stays.
    rerender(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /^history/i }).className).toContain('node-detail-tab-active');
  });

  it('leaving Advanced while on an Advanced-only tab opens the first visible tab (t/1197)', () => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'how';
    const { rerender } = renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /^research/i }));
    mockPrefsState.viewMode = 'simple';
    rerender(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /facts/i }).className).toContain('node-detail-tab-active');
  });

  it('switching to a group without the active tab opens that group\'s first tab', () => {
    mockPrefsState.viewMode = 'advanced';
    const { rerender } = renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /attributes/i }));
    expect(screen.getByRole('tab', { name: /attributes/i }).className).toContain('node-detail-tab-active');

    // 'why' doesn't contain 'attributes' — its first tab (lineage) opens instead.
    mockPrefsState.nodeDetailTabGroup = 'why';
    rerender(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /intellectual lineage/i }).className).toContain('node-detail-tab-active');
  });
});

// ── Simple-view last-edited line (t/3022, Option 3) ───────────────────────────
// The full History tab stays reachable from the How group; the footer shows the
// who/when last-edited datum inline regardless of rail viewMode (t/4574 spec §2.6).

describe('NodeDetail — Simple-view last-edited line (t/3022)', () => {
  const nodeWithMeta: PovNode = {
    ...mockNode,
    _edit_meta: { last_edited_by: 'editor@test.com', last_edited_at: '2026-02-03T10:00:00Z' },
  };
  const nodeWithHistoryOnly: PovNode = {
    ...mockNode,
    _edit_history: [{ user: 'histuser@test.com', timestamp: '2026-02-04T10:00:00Z', fields_changed: ['label'] }],
  };

  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  // t/2454 (PI, Design t/2454#2): the footer is `Last edited <date>` with a <time dateTime>, and NO name anywhere in it (the History tab rows keep the who).
  it('shows `Last edited <date>` from _edit_meta, as a <time> element, with no name', () => {
    const { container } = renderWithTopic(<NodeDetail pov="acc" node={nodeWithMeta} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    const footer = container.querySelector('.nd-last-edited')!;
    expect(footer.textContent).toMatch(/^Last edited .*2026/);
    expect(footer.textContent).not.toMatch(/ by /i);
    expect(footer.textContent).not.toContain('editor');
    expect(footer.querySelector('time')?.getAttribute('datetime')).toBe('2026-02-03T10:00:00Z');
  });

  it('falls back to the most-recent _edit_history entry when _edit_meta is absent (date only, no name)', () => {
    const { container } = renderWithTopic(<NodeDetail pov="acc" node={nodeWithHistoryOnly} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    const footer = container.querySelector('.nd-last-edited')!;
    expect(footer.textContent).toMatch(/^Last edited /);
    expect(footer.textContent).not.toContain('histuser');
  });

  it('shows the date even when there is no user at all; nothing without a date', () => {
    const noUser = { ...mockNode, _edit_meta: { last_edited_at: '2026-02-03T10:00:00Z' } } as never;
    const { container, rerender } = renderWithTopic(<NodeDetail pov="acc" node={noUser} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(container.querySelector('.nd-last-edited time')).not.toBeNull();
    const noDate = { ...mockNode, _edit_meta: { last_edited_by: 'someone@test.com' } } as never;
    rerender(<NodeDetail pov="acc" node={noDate} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(container.querySelector('.nd-last-edited')).toBeNull();
  });

  it('shows the last-edited line in Advanced rail viewMode too', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithMeta} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText(/last edited/i)).toBeInTheDocument();
  });

  it('omits the last-edited line when the node has no edit metadata', () => {
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.queryByText(/last edited/i)).not.toBeInTheDocument();
  });
});

// ── Debate Tested on all BDI categories (t/3393) ────────────────────────────
// Previously gated to `node.category === 'Beliefs'` only; the underlying
// debate_tested record is populated on Desires/Intentions nodes too (confirmed
// against live taxonomy data), so the chip must render on every category.

describe('NodeDetail — Debate Tested chip renders on every BDI category (t/3393)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  it.each(['Beliefs', 'Desires', 'Intentions'] as const)('renders the Debate Tested chip for a %s node', (category) => {
    renderWithTopic(
      <NodeDetail
        pov="acc"
        node={{ ...mockNode, category }}
        readOnly={false}
        onPin={vi.fn()}
        onSimilarSearch={vi.fn()}
        onRelated={vi.fn()}
      />,
    );
    expect(mockNodeStatusBadge).toHaveBeenCalled();
  });
});

// ── Delete flow: dangling-reference warning + durable log (t/3852) ─────────

describe('NodeDetail — delete flow warns of dangling references and logs the deletion (t/3852)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
    mockTaxonomyStore.accelerationist = null;
    mockTaxonomyStore.safetyist = null;
    mockTaxonomyStore.skeptic = null;
    mockTaxonomyStore.situations = null;
    mockTaxonomyStore.edgesFile = null;
  });

  function openDeleteDialog() {
    fireEvent.click(screen.getByTitle('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
  }

  it('shows no dangling warning and logs zero counts when nothing references the node', async () => {
    const { api } = await import('@bridge');
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    openDeleteDialog();
    expect(screen.queryByText(/this will orphan/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(mockTaxonomyStore.deletePovNode).toHaveBeenCalledWith('acc', mockNode.id);
    expect(api.logNodeDeletion).toHaveBeenCalledWith({
      nodeId: mockNode.id,
      pov: 'acc',
      label: mockNode.label,
      user: '_anonymous',
      danglingEdges: 0,
      danglingSituationRefs: 0,
      danglingChildren: 0,
    });
  });

  it('shows the dangling-reference count and logs it when edges and situations reference the node', async () => {
    const { api } = await import('@bridge');
    mockTaxonomyStore.edgesFile = {
      _schema_version: '1', _doc: '', last_modified: '', edge_types: [],
      edges: [
        { source: mockNode.id, target: 'saf-beliefs-002', type: 'supports', bidirectional: false, confidence: 1 },
        { source: 'skp-beliefs-003', target: mockNode.id, type: 'supports', bidirectional: false, confidence: 1 },
      ],
    } as never;
    mockTaxonomyStore.situations = {
      _schema_version: '1', _doc: '', last_modified: '',
      nodes: [{ id: 'sit-001', label: 'S', description: 'd', linked_nodes: [mockNode.id], conflict_ids: [] }],
    } as never;

    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    openDeleteDialog();
    expect(screen.getByText('This will orphan 2 edges, 1 situation reference.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(mockTaxonomyStore.deletePovNode).toHaveBeenCalledWith('acc', mockNode.id);
    expect(api.logNodeDeletion).toHaveBeenCalledWith({
      nodeId: mockNode.id,
      pov: 'acc',
      label: mockNode.label,
      user: '_anonymous',
      danglingEdges: 2,
      danglingSituationRefs: 1,
      danglingChildren: 0,
    });
  });
});

// ── POV tags are admin-only (t/4167) ─────────────────────────────────────────
// t/4826 §3: the metrics row, label error and POV tags moved to the top of the Attributes tab
// (from the retired Analysis/Content tab) — these tests now open Attributes first.
describe('NodeDetail — POV tag editing is admin-only (t/4167)', () => {
  const renderTagged = () => renderWithTopic(
    <NodeDetail pov="skeptic" node={{ ...mockNode, pov_tags: ['critical'] }} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
  );

  beforeEach(() => {
    tagPerm.canEdit = true;
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.nodeDetailTabGroup = 'what';
  });

  it('without tag permission the chips show but there is no remove or add control', () => {
    tagPerm.canEdit = false;
    mockPrefsState.viewMode = 'advanced'; // t/1197: Attributes is Advanced-only
    renderTagged();
    openAttributesTab();
    expect(screen.getByText('Critical')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove tag/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Add tag' })).not.toBeInTheDocument();
  });

  it('without tag permission the rest of the node stays editable', () => {
    tagPerm.canEdit = false;
    renderTagged();
    expect(screen.getAllByRole('textbox').length).toBeGreaterThan(0);
  });

  it('with tag permission the remove and add controls show', () => {
    mockPrefsState.viewMode = 'advanced'; // t/1197: Attributes is Advanced-only
    renderTagged();
    openAttributesTab();
    expect(screen.getByRole('button', { name: 'Remove tag Critical' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Add tag' })).toBeInTheDocument();
  });
});

// ── t/4559: the "..." overflow menu and the read-only Pin fallback are admin-only ──
// (desktop: always admin; web: profile.isAdmin === true; while loading/on error: not admin —
// covered by useIsAdmin.test.ts. Here: the component actually hides the controls either way.)

describe('NodeDetail — "..." menu and Pin fallback are admin-only (t/4559)', () => {
  beforeEach(() => {
    adminState.isAdmin = true;
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'what';
  });

  it('admin: sees the "..." menu (editable) when the rail is Advanced', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    expect(screen.getByTitle('More actions')).toBeInTheDocument();
  });

  it('non-admin: the "..." menu is hidden (editable) when the rail is Advanced', () => {
    adminState.isAdmin = false;
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    expect(screen.queryByTitle('More actions')).not.toBeInTheDocument();
  });

  // t/4574 spec §2.2: the read-only Pin fallback is now a "⋯" menu item, not a separate button.
  it('admin: sees Pin for Comparison in the "⋯" menu in read-only Advanced rail mode', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    fireEvent.click(screen.getByTitle('More actions'));
    expect(screen.getByRole('menuitem', { name: /pin for comparison/i })).toBeInTheDocument();
  });

  it('non-admin: the "⋯" menu (and its Pin entry) is hidden in read-only Advanced rail mode', () => {
    adminState.isAdmin = false;
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    expect(screen.queryByTitle('More actions')).not.toBeInTheDocument();
  });
});

// ── t/4826: Steelman Vulnerability and Intellectual Lineage, promoted to standalone
// always-expanded tabs (retiring the t/4532 collapsible sections of the old Analysis tab).

describe('NodeDetail — Steelman Vulnerability and Intellectual Lineage tabs (t/4826)', () => {
  const nodeWithBoth: PovNode = {
    ...mockNode,
    graph_attributes: {
      steelman_vulnerability: 'A real vulnerability.',
      intellectual_lineage: ['Rawls', 'Nozick'],
    } as never,
  };

  beforeEach(() => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  it('Strongest objection renders expanded with no disclosure control once selected (Aligned is the default tab, t/2513)', () => {
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithBoth} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /strongest objection/i })); // t/2513: Aligned is now the default tab
    expect(screen.getByRole('tab', { name: /strongest objection/i }).className).toContain('node-detail-tab-active');
    expect(screen.getByDisplayValue('A real vulnerability.')).toBeInTheDocument();
  });

  it('editing the Steelman Vulnerability textarea writes through updatePovNode', () => {
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithBoth} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /strongest objection/i })); // t/2513: Aligned is now the default tab
    const textarea = screen.getByDisplayValue('A real vulnerability.');
    fireEvent.change(textarea, { target: { value: 'An updated vulnerability.' } });
    expect(mockTaxonomyStore.updatePovNode).toHaveBeenCalledWith(
      'acc', nodeWithBoth.id,
      { graph_attributes: expect.objectContaining({ steelman_vulnerability: 'An updated vulnerability.' }) },
    );
  });

  it('shows the empty state with an Add Vulnerability affordance when the node has graph_attributes but no vulnerability', () => {
    const nodeWithEmptyAttrs: PovNode = { ...mockNode, graph_attributes: {} as never };
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithEmptyAttrs} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /strongest objection/i })); // t/2513: Aligned is now the default tab
    expect(screen.getByText('No steelman analysis yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Add Vulnerability' })).toBeInTheDocument();
  });

  it('shows the empty state with no Add affordance when the node has no graph_attributes at all', () => {
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /strongest objection/i })); // t/2513: Aligned is now the default tab
    expect(screen.getByText('No steelman analysis yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add Vulnerability' })).not.toBeInTheDocument();
  });

  it('the Intellectual Lineage tab (Why group) renders expanded, and the chip drill-down still works', () => {
    mockPrefsState.nodeDetailTabGroup = 'why';
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithBoth} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByRole('tab', { name: /intellectual lineage/i }).className).toContain('node-detail-tab-active');
    expect(screen.getByText('Rawls')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Rawls'));
    // getLineageInfo is mocked to return null (module mock above) — the "no detail" arm still proves the drill-down fired.
    expect(screen.getByText('No detailed information available for this lineage.')).toBeInTheDocument();
  });

  it('shows the empty state on the Intellectual Lineage tab when the node has none', () => {
    mockPrefsState.nodeDetailTabGroup = 'why';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('No intellectual lineage recorded')).toBeInTheDocument();
  });
});

describe('NodeDetail — Intellectual Lineage default-expands its first chip (t/4919)', () => {
  const nodeWithLineage: PovNode = {
    ...mockNode,
    graph_attributes: { intellectual_lineage: ['Rawls', 'Nozick'] } as never,
  };
  const nodeWithOtherLineage: PovNode = {
    ...mockNode,
    id: 'acc-B-002',
    graph_attributes: { intellectual_lineage: ['Zed'] } as never,
  };

  beforeEach(() => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'why';
    vi.clearAllMocks();
  });

  // The chip's own label and the expanded detail panel's header can share text (e.g. the detail
  // panel also echoes the selected chip's label) — query by chip class to avoid ambiguous matches.
  const chip = (label: string) => screen.getByText(label, { selector: '.ga-promoted-chip' });

  it('expands the alphabetically-first chip (Nozick) on mount, aria-expanded set', () => {
    renderWithTopic(<NodeDetail pov="acc" node={nodeWithLineage} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(chip('Nozick')).toHaveAttribute('aria-expanded', 'true');
    expect(chip('Rawls')).toHaveAttribute('aria-expanded', 'false');
    // getLineageInfo mocked to null — "no detail" arm proves the default actually opened the chip.
    expect(screen.getByText('No detailed information available for this lineage.')).toBeInTheDocument();
  });

  it('collapsing the default-expanded chip holds across a re-render for the same node', () => {
    const { rerender } = renderWithTopic(<NodeDetail pov="acc" node={nodeWithLineage} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(chip('Nozick')); // user collapses the default-opened chip
    expect(chip('Nozick')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('No detailed information available for this lineage.')).toBeNull();

    // Re-render with the same node identity (equal, but not referentially identical, attrs) — must not reopen.
    const sameNodeNewRef: PovNode = { ...nodeWithLineage, graph_attributes: { intellectual_lineage: ['Rawls', 'Nozick'] } as never };
    rerender(<NodeDetail pov="acc" node={sameNodeNewRef} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(chip('Nozick')).toHaveAttribute('aria-expanded', 'false');
  });

  it('a node switch re-applies the default to the new node\'s first chip', () => {
    const { rerender } = renderWithTopic(<NodeDetail pov="acc" node={nodeWithLineage} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(chip('Nozick'));
    expect(chip('Nozick')).toHaveAttribute('aria-expanded', 'false');

    rerender(<NodeDetail pov="acc" node={nodeWithOtherLineage} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(chip('Zed')).toHaveAttribute('aria-expanded', 'true');
  });

  it('an empty lineage list renders the empty state without throwing (nothing to default-expand)', () => {
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('No intellectual lineage recorded')).toBeInTheDocument();
  });
});

describe('NodeDetail — issue-type chips (t/4834)', () => {
  beforeEach(() => {
    mockPrefsState.nodeDetailTabGroup = 'what';
    vi.clearAllMocks();
  });

  it('renders no chips when issue_types is absent', () => {
    mockPrefsState.viewMode = 'simple';
    renderWithTopic(<NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.queryByText('Loss of Control')).not.toBeInTheDocument();
    expect(screen.queryByText('No issue type')).not.toBeInTheDocument();
  });

  it('renders a single chip with its label', () => {
    mockPrefsState.viewMode = 'simple';
    const node: PovNode = { ...mockNode, graph_attributes: { issue_types: ['misuse'] } as never };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('Misuse')).toBeInTheDocument();
  });

  it('renders three chips in array (primary-first) order', () => {
    mockPrefsState.viewMode = 'simple';
    const node: PovNode = {
      ...mockNode,
      graph_attributes: { issue_types: ['power_concentration', 'economic', 'social'] } as never,
    };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    const chips = screen.getAllByText(/Power Concentration|Economic|Social/);
    expect(chips.map((el) => el.textContent)).toEqual(['Power Concentration', 'Economic', 'Social']);
  });

  it('Advanced mode shows confidence and method per chip', () => {
    mockPrefsState.viewMode = 'advanced';
    const node: PovNode = {
      ...mockNode,
      graph_attributes: {
        issue_types: ['loss_of_control'],
        issue_types_provenance: {
          method: 'llm',
          model: 'gemini-3.5-flash-lite',
          prompt_version: 'v1',
          run_id: 'issue-types-full-2026-11-04',
          classified_at: '2026-11-04T00:00:00Z',
          confidence: { loss_of_control: 0.87 },
          rationale: 'Discusses AI systems acting outside human oversight.',
        },
      } as never,
    };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('Loss of Control')).toBeInTheDocument();
    expect(screen.getByText('87% · llm')).toBeInTheDocument();
  });

  it('Simple mode does not show confidence/method even when provenance is present', () => {
    mockPrefsState.viewMode = 'simple';
    const node: PovNode = {
      ...mockNode,
      graph_attributes: {
        issue_types: ['loss_of_control'],
        issue_types_provenance: {
          method: 'llm', model: 'm', prompt_version: 'v1', run_id: 'r1',
          classified_at: '2026-11-04T00:00:00Z', confidence: { loss_of_control: 0.87 }, rationale: 'x',
        },
      } as never,
    };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('Loss of Control')).toBeInTheDocument();
    expect(screen.queryByText('87% · llm')).not.toBeInTheDocument();
  });

  it('Advanced mode shows "No issue type" when issue_types is an empty array', () => {
    mockPrefsState.viewMode = 'advanced';
    const node: PovNode = { ...mockNode, graph_attributes: { issue_types: [] } as never };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.getByText('No issue type')).toBeInTheDocument();
  });

  it('Simple mode renders nothing when issue_types is an empty array', () => {
    mockPrefsState.viewMode = 'simple';
    const node: PovNode = { ...mockNode, graph_attributes: { issue_types: [] } as never };
    renderWithTopic(<NodeDetail pov="acc" node={node} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    expect(screen.queryByText('No issue type')).not.toBeInTheDocument();
  });
});

// t/678: Design found on prod that an anonymous visitor saw 'Source document not available' instead of the sign-in prompt,
// because the server answers { available: false, type: null, signInRequired: true } and the viewer only mounted for available.
describe('NodeDetail Facts tab: source document viewer states (t/678)', () => {
  beforeEach(() => {
    mockPrefsState.nodeDetailTabGroup = 'how';
    vi.clearAllMocks();
  });

  async function pickFactWith(resolution: Record<string, unknown>) {
    const { api } = await import('@bridge');
    vi.mocked(api.resolveSourceDocument).mockResolvedValueOnce(resolution as never);
    renderWithTopic(
      <NodeDetail pov="acc" node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /facts/i }));
    fireEvent.click(screen.getByText('pick fact'));
  }

  it('shows the sign-in prompt for an anonymous resolution that is not available', async () => {
    await pickFactWith({ available: false, type: null, signInRequired: true });
    await screen.findByText(/Sign in to read the full text of this source/);
    expect(screen.queryByText('Source document not available for this fact.')).toBeNull();
  });

  it('no longer shows the old unavailable line when the document is missing (t/1746: the source card covers it)', async () => {
    await pickFactWith({ available: false, type: null });
    await screen.findByText('pick fact');
    expect(screen.queryByText('Source document not available for this fact.')).toBeNull();
  });
});

// t/1172: an anonymous or read-only reader gets the reading view: no Edit, no Regenerate (Advanced view), no Remove.
describe('NodeDetail editing controls for a reader who cannot write (t/1172)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'advanced';
    mockPrefsState.nodeDetailTabGroup = 'what';
    writeState.canWrite = true;
    vi.clearAllMocks();
  });

  const renderNode = () => renderWithTopic(
    <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: 'Plain.' } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
  );

  it('shows Edit and Regenerate when the reader can write', () => {
    renderNode();
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Edit$/ })).toBeInTheDocument();
  });

  it.each(['human-edited', 'agent-corrected'] as const)('Regenerate is disabled with the reason for a %s plain description (t/1898)', (provenance) => {
    renderWithTopic(
      <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: 'Plain.', plain_description_provenance: provenance } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled(); // aria-disabled keeps it focusable, so keyboard and touch users reach the reason
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')).toHaveTextContent('Fixed by hand. Edit the formal description to replace it.');
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(requestPlainDescriptions).not.toHaveBeenCalled();
  });

  it('Regenerate stays enabled for an ai-generated plain description (t/1898)', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: 'Plain.', plain_description_provenance: 'ai-generated' } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/Fixed by hand/)).toBeNull();
  });

  // t/1898 (Quality p/57#806): a description being written is natively disabled with no reason line; a hand-fixed one is
  // aria-disabled only (stays focusable). t/3561: being written is the queue's word for it, not an empty field.
  it('Regenerate is natively disabled with no reason line while the plain description is being written', () => {
    usePlainDescriptionStore.setState({ jobs: { [mockNode.id]: { state: 'queued' } } });
    renderWithTopic(
      <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: null } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/Fixed by hand/)).toBeNull();
    usePlainDescriptionStore.setState({ jobs: {} });
  });

  it('a missing plain description has a working Regenerate button (t/3561)', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: null } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(vi.mocked(requestPlainDescriptions).mock.calls.at(-1)?.[1]).toEqual([mockNode.id]);
  });

  it('a hand-fixed node whose plain text is null is aria-disabled with the reason, not natively disabled', () => {
    renderWithTopic(
      <NodeDetail pov="acc" node={{ ...mockNode, description: 'A description.', plain_description: null, plain_description_provenance: 'human-edited' } as never} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: /regenerate/i });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(/Fixed by hand/)).toBeInTheDocument();
  });

  it('hides Edit, Regenerate and the Delete action when the reader cannot write', () => {
    writeState.canWrite = false;
    renderNode();
    expect(screen.queryByRole('button', { name: /regenerate/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Edit$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(delete|remove)/i })).toBeNull();
  });
});

describe('NodeDetail — cross-camp move targets read the topic (t/1970 S2b-2, Quality on #8059)', () => {
  beforeEach(() => { adminState.isAdmin = true; writeState.canWrite = true; mockPrefsState.viewMode = 'advanced'; mockPrefsState.nodeDetailTabGroup = 'what'; });

  const CATS = ['Desires', 'Beliefs', 'Intentions']; // the menu's category order
  const transfers = () => screen.getAllByRole('menuitem').map(m => m.textContent).filter(t => / \/ /.test(t ?? ''));
  const twoCamps = async () => {
    const { BUILTIN_AI_MANIFEST, createTopicContext } = await import('@lib/topic/browser');
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST));
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map((k: string) => manifest.camps.find((c: { key: string }) => c.key === k));
    return createTopicContext(manifest, { packRoot: '<test>' });
  };

  it('the built-in topic: the transfer targets are every OTHER camp times every category, in the topic order, labelled with the camp', () => {
    renderWithTopic(<NodeDetail pov={'accelerationist' as never} node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
    fireEvent.click(screen.getByTitle('More actions'));
    expect(transfers()).toEqual([...CATS.map(c => `Safetyist / ${c}`), ...CATS.map(c => `Skeptic / ${c}`)]);
  });

  it('another topic: only its other camps, in its order (the camp of the node itself is not offered)', async () => {
    renderWithTopic(<NodeDetail pov={'skeptic' as never} node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />, await twoCamps());
    fireEvent.click(screen.getByTitle('More actions'));
    expect(transfers()).toEqual(CATS.map(c => `Safetyist / ${c}`));
  });

  const refNode = (id: string) => ({ id, label: id, situation_refs: [mockNode.id], children: [], parent_id: null });
  const withReferencingCamps = () => {
    mockTaxonomyStore.accelerationist = { nodes: [refNode('acc-x')] } as never;
    mockTaxonomyStore.safetyist = { nodes: [refNode('saf-x')] } as never;
    mockTaxonomyStore.skeptic = { nodes: [refNode('skp-x')] } as never;
  };
  // earlier tests in this file leave edges and situations in the shared mock store: this count is about the camp files only
  const clearCamps = () => { mockTaxonomyStore.accelerationist = null; mockTaxonomyStore.safetyist = null; mockTaxonomyStore.skeptic = null; };
  beforeEach(() => { clearCamps(); mockTaxonomyStore.edgesFile = null; mockTaxonomyStore.situations = null; });
  const openDelete = () => { fireEvent.click(screen.getByTitle('More actions')); fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' })); };

  it('the delete warning counts the references in every camp file of the topic: three camps, three references', () => {
    withReferencingCamps();
    try {
      renderWithTopic(<NodeDetail pov={'accelerationist' as never} node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />);
      openDelete();
      expect(screen.getByText(/3 situation references/)).toBeInTheDocument();
    } finally { clearCamps(); }
  });

  it('another topic counts only its own camps: two camps, two references (the third camp file is not read)', async () => {
    withReferencingCamps();
    try {
      renderWithTopic(<NodeDetail pov={'skeptic' as never} node={mockNode} readOnly={false} onPin={vi.fn()} onSimilarSearch={vi.fn()} onRelated={vi.fn()} />, await twoCamps());
      openDelete();
      expect(screen.getByText(/2 situation references/)).toBeInTheDocument();
    } finally { clearCamps(); }
  });
});
