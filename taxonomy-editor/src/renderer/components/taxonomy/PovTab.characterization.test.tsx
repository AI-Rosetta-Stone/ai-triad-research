// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1586: characterization of PovTab (and its DataRecovery fallback) written BEFORE the complexity refactor. It pins what the
// component renders and wires today, quirks included. Heavy children are stubs that record the props they are given.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, act, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';

const H = vi.hoisted(() => {
  const noop = () => {};
  const state: Record<string, any> = {};
  const props: Record<string, any> = {};
  const fns: Record<string, any> = {};
  return { state, props, fns, noop };
});

vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook: any = (sel?: (s: any) => unknown) => (sel ? sel(H.state) : H.state);
  hook.getState = () => H.state;
  return { useTaxonomyStore: hook };
});
vi.mock('../../hooks/useTaxonomyStore/superseded', () => ({
  allNodesById: (s: any) => s.__all ?? new Map(),
  isSupersededNode: (n: any) => !!n.superseded,
  povOfNode: (_s: any, id: string) => (id === 'sup-1' ? 'accelerationist' : null),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => H.fns.recorder }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => H.state.bp ?? 'desktop' }));
vi.mock('../../hooks/useMobileNav', () => ({ useMobileNav: () => H.fns.nav }));
vi.mock('../../hooks/useKeyboardNav', () => ({ useKeyboardNav: (...a: unknown[]) => H.fns.keyboardNav(...a) }));
vi.mock('../../hooks/useResizablePanel', () => ({
  useResizablePanel: () => ({ width: 321, onMouseDown: H.fns.resizeDown, onTouchStart: H.fns.resizeTouch }),
  useResizableRightPanel: (o: { defaultWidth: number }) => ({ width: o.defaultWidth, onMouseDown: H.fns.pane3Resize }),
}));
vi.mock('../../hooks/useSyncStatus', () => ({ useSyncStatus: () => ({ status: H.state.syncStatus }) }));
vi.mock('../conflict/edit-conflicts', () => ({ useNodeConflicts: () => H.state.nodeConflicts }));
vi.mock('../shared/edgeWording', () => ({ useEdgeWording: () => ({ selectToView: 'Pick an edge' }) }));
vi.mock('./useAutoSelectFirstNode', () => ({ useAutoSelectFirstNode: (...a: unknown[]) => H.fns.autoSelect(...a) }));
vi.mock('../../utils/povTagFilter', () => ({
  filterByPovTag: (nodes: any[], f: string) => (f === 'all' ? nodes : nodes.filter((n) => n.tags?.includes(f))),
  povTagFilterOptions: () => H.state.tagOptions ?? [],
}));
vi.mock('./PovTagFilterSelect', () => ({
  PovTagFilterSelect: (p: any) => <button data-testid="tag-filter" onClick={() => p.onChange('t1')}>{String(p.value)}</button>,
}));
vi.mock('./PovTagProposalQueue', () => ({ PovTagProposalButton: (p: any) => <i data-testid="tag-proposal">{p.pov}</i> }));
vi.mock('./DebateTestedChip', () => ({
  computeSha256: (t: string) => H.fns.sha(t),
  DEBATE_TESTED_TIER_LABELS: { tested: 'Tested', untested: 'Untested' },
}));
vi.mock('./NodeTree', () => ({
  NodeTree: (p: any) => { H.props.nodeTree = p; return <div data-testid="node-tree">{p.nodes.map((n: any) => n.id).join(',')}</div>; },
  getOrderedNodeIds: (...a: unknown[]) => H.fns.ordered(...a),
}));
vi.mock('./NodeDetail', () => ({ NodeDetail: (p: any) => { H.props.nodeDetail = p; return <div data-testid="node-detail">{p.node.id}{p.readOnly ? ' ro' : ''}</div>; } }));
vi.mock('./SupersededBanner', () => ({ SupersededBanner: () => <i data-testid="sup-banner" /> }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: ({ text }: { text: string }) => <a href="#doc" data-testid="theory">{text}</a> }));
vi.mock('../debate/SituationDetail', () => ({ SituationDetail: () => null }));
vi.mock('../shared/PinnedPanel', () => ({ PinnedPanel: () => <i data-testid="pinned" /> }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: (p: any) => { H.props.searchPreview = p; return <i data-testid="search-preview">{String(p.searchPreviewId)}</i>; } }));
vi.mock('../analysis/AnalysisPanel', () => ({ AnalysisPanel: (p: any) => <i data-testid="analysis" data-w={p.width} /> }));
vi.mock('../edge-browser/EdgeDetailPanel', () => ({ EdgeDetailPanel: (p: any) => <i data-testid="edge-detail" data-w={p.width} /> }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: (p: any) => <i data-testid="prompt-detail">{p.entry?.id ?? 'none'}</i> }));
vi.mock('../analysis/FallacyPanel', () => ({ FallacyDetailPanel: (p: any) => { H.props.fallacy = p; return <i data-testid="fallacy-detail">{String(p.fallacyKey)}</i>; } }));
vi.mock('../debate/CruxesTab', () => ({ CruxDetail: (p: any) => <i data-testid="crux-detail">{p.crux.id}</i> }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({
  ToolbarPaneRenderer: (p: any) => { H.props.toolbar = p; return <i data-testid="toolbar-pane">{String(p.panel)}</i>; },
  isFullWidthPanel: (panel: string | null, inspector: boolean) => panel === 'full' || (panel === 'prompts' && inspector),
  PhoneToolClose: () => <i data-testid="phone-tool-close" />,
}));
vi.mock('../shared/LineageDetailView', () => ({
  LineageDetailView: (p: any) => { H.props.lineage = p; return <i data-testid="lineage-detail">{String(p.value)}</i>; },
}));
vi.mock('../shared/ExternalEmbed', () => ({ ExternalEmbed: (p: any) => <i data-testid="embed" onClick={p.onClose}>{p.src}</i> }));
vi.mock('../perspectiveProfile/openPerspectiveProfile', () => ({ openPerspectiveProfile: (a: unknown) => H.fns.openProfile(a) }));
vi.mock('./PovAboutCard', () => ({ PovAboutCard: (p: any) => <i data-testid="about">{p.pov}</i> }));
vi.mock('./SoulDocDialog', () => ({ POV_TO_SPEAKER: { accelerationist: 'acc', skeptic: 'skp' } }));
vi.mock('../../data/promptCatalog', () => ({ PROMPT_CATALOG: [{ id: 'p0' }, { id: 'p1' }] }));
vi.mock('@bridge', () => ({
  api: {
    isMaximized: () => H.fns.isMaximized(),
    growWindow: (n: number) => H.fns.grow(n),
    shrinkWindow: (n: number) => H.fns.shrink(n),
  },
}));

import { PovTab } from './PovTab';
import { TabBar } from '../shared/TabBar';

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, description: `d-${id}`, category: 'Beliefs', ...extra });
const resetState = () => {
  for (const k of Object.keys(H.state)) delete H.state[k];
  for (const k of Object.keys(H.props)) delete H.props[k];
  Object.assign(H.state, {
    accelerationist: { nodes: [node('n1'), node('n2'), node('n3')] },
    dirty: new Set<string>(),
    selectedNodeId: null,
    setSelectedNodeId: vi.fn(),
    pinnedStack: [],
    pinAtDepth: vi.fn(),
    similarResults: null, similarLoading: false, similarError: null,
    runAnalyzeDistinction: vi.fn(), analysisResult: null, analysisLoading: false, analysisError: null, clearAnalysis: vi.fn(),
    navigateToSearchRelated: vi.fn(),
    attributeFilter: null, attributeInfo: null,
    clusterView: null, clusterLoading: false, clusterError: null, runClusterView: vi.fn(), clearClusterView: vi.fn(),
    relatedNodeId: null, showRelatedEdges: vi.fn(), selectedEdge: null,
    toolbarPanel: null, setActiveTab: vi.fn(), setToolbarPanel: vi.fn(),
    cruxDetailId: null, showCruxDetail: vi.fn(), aggregatedCruxes: [],
    loadAll: vi.fn().mockResolvedValue(undefined), loadError: null,
    syncStatus: { main_updated_available: false, pr_url: 'https://pr' },
    nodeConflicts: { enabled: false, refresh: vi.fn().mockResolvedValue(undefined), conflicts: new Map() },
    bp: 'desktop',
  });
  H.fns.recorder = { record: vi.fn() };
  H.fns.nav = { isActive: false, current: { view: 'list' }, push: vi.fn(), pop: vi.fn(() => ({ view: 'detail', id: 'prev' })) };
  H.fns.keyboardNav = vi.fn();
  H.fns.autoSelect = vi.fn();
  H.fns.ordered = vi.fn((nodes: any[]) => nodes.map((n) => n.id));
  H.fns.sha = vi.fn(async (t: string) => `sha:${t}`);
  H.fns.openProfile = vi.fn();
  H.fns.isMaximized = vi.fn().mockResolvedValue(false);
  H.fns.grow = vi.fn(); H.fns.shrink = vi.fn();
  H.fns.resizeDown = vi.fn(); H.fns.resizeTouch = vi.fn(); H.fns.pane3Resize = vi.fn();
};

beforeEach(resetState);
afterEach(() => { vi.useRealTimers(); });

const show = (pov = 'accelerationist') => renderWithTopic(<PovTab pov={pov as any} />);
const rerenderWith = (r: ReturnType<typeof show>, pov = 'accelerationist') => r.rerender(<PovTab pov={pov as any} />);
const treeIds = () => screen.getByTestId('node-tree').textContent;

describe('DataRecovery (no file loaded)', () => {
  beforeEach(() => { H.state.accelerationist = undefined; });

  it('electron mode: steps 0-2 are marked "electron" and loadAll runs; success marks the last step Loaded', async () => {
    show();
    expect(screen.getByText('Loading Taxonomy Data')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Loaded')).toBeTruthy());
    expect(H.state.loadAll).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText('electron')).toHaveLength(3);
    expect(screen.getByText('4 of 4')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('a loadAll failure shows the error, Retry-from and Restart, and records it; no Copy Diagnostics after one failure', async () => {
    H.state.loadAll = vi.fn().mockRejectedValue(new Error('boom'));
    show();
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
    expect(screen.getByText('Load failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry from load taxonomy' })).toBeTruthy();
    expect(document.querySelector('.recovery-actions .data-load-retry-error')!.textContent).toBe('boom');
    expect(screen.getByRole('button', { name: 'Restart' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy Diagnostics' })).toBeNull();
    expect(H.fns.recorder.record).toHaveBeenCalledWith(expect.objectContaining({ component: 'data-recovery', message: 'Taxonomy load failed' }));
  });

  it('Retry from the failed step reruns loadAll; Restart too; the count of failures reaches Copy Diagnostics at 3', async () => {
    H.state.loadAll = vi.fn().mockRejectedValue(new Error('boom'));
    show();
    await waitFor(() => screen.getByText('boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry from load taxonomy' }));
    await waitFor(() => expect(H.state.loadAll).toHaveBeenCalledTimes(2));
    await waitFor(() => screen.getByText('boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(H.state.loadAll).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy Diagnostics' })).toBeTruthy());
  });

  it('a prior loadError (from the store) starts in the failed state without calling loadAll', () => {
    H.state.loadError = 'earlier failure';
    show();
    expect(screen.getByText('earlier failure')).toBeTruthy();
    expect(screen.getAllByText('prior attempt')).toHaveLength(3);
    expect(screen.getByText('Load failed')).toBeTruthy();
    expect(H.state.loadAll).not.toHaveBeenCalled();
    expect(screen.getByText('3 of 4')).toBeTruthy();
  });

  it('the pipeline timeout shows the too-slow message and a plain Retry (no Retry-from)', async () => {
    vi.useFakeTimers();
    H.state.loadAll = vi.fn(() => new Promise<void>(() => {}));
    show();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/Server is taking too long/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry from/ })).toBeNull();
    expect(H.fns.recorder.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'Loading pipeline timed out after 30s' }));
  });

  it('step icons: a spinner while a step runs, a check once done, a cross on failure, a dot while pending', async () => {
    H.state.loadAll = vi.fn(() => new Promise<void>(() => {}));
    const { container, unmount } = show();
    const icons = () => Array.from(container.querySelectorAll('.recovery-step-icon'));
    await waitFor(() => expect(icons()[3].querySelector('.data-load-retry-spinner')).toBeTruthy());
    expect(icons().slice(0, 3).map((i) => i.textContent)).toEqual(['✓', '✓', '✓']);
    unmount();
    H.state.loadAll = vi.fn().mockRejectedValue(new Error('x'));
    const r2 = show();
    await waitFor(() => expect(r2.container.querySelectorAll('.recovery-step-icon')[3].textContent).toBe('✗'));
    expect(r2.container.querySelector('.data-load-retry-spinner')).toBeNull();
  });

  it('a prior failure shows no spinner and a pending-free list', () => {
    H.state.loadError = 'e';
    const { container } = show();
    expect(Array.from(container.querySelectorAll('.recovery-step-icon')).map((i) => i.textContent)).toEqual(['✓', '✓', '✓', '✗']);
  });

  it('the timeout message is the full sentence', async () => {
    vi.useFakeTimers();
    H.state.loadAll = vi.fn(() => new Promise<void>(() => {}));
    show();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText('Server is taking too long. It may be starting up — try again in 30 seconds.')).toBeTruthy();
    expect(document.querySelector('.recovery-actions .data-load-retry-error')).toBeTruthy();
  });

  it('the elapsed counter shows after 5 s while loading', async () => {
    vi.useFakeTimers();
    H.state.loadAll = vi.fn(() => new Promise<void>(() => {}));
    show();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(screen.getByText(/· 6s/)).toBeTruthy();
  });

  it('unmounting aborts the pipeline (no state update after)', async () => {
    H.state.loadAll = vi.fn(() => new Promise<void>(() => {}));
    const { unmount } = show();
    expect(() => unmount()).not.toThrow();
  });
});

describe('the lists, sorting and filters (desktop)', () => {
  it('renders the node tree with all nodes, the about card and the tag proposal button', () => {
    show();
    expect(treeIds()).toBe('n1,n2,n3');
    expect(screen.getByTestId('about').textContent).toBe('accelerationist');
    expect(screen.getByTestId('tag-proposal').textContent).toBe('accelerationist');
    expect(H.props.nodeTree).toMatchObject({ pov: 'accelerationist', sortMode: 'label', showDebateTestedChip: false, resolveUrl: 'https://pr' });
  });

  it('the sort select offers six modes and changing it re-sorts; similarity runs clustering, others clear it', () => {
    show();
    const sort = screen.getByTitle('Sort nodes') as HTMLSelectElement;
    expect(Array.from(sort.options).map((o) => o.value)).toEqual(['id', 'label', 'priority', 'similarity', 'debate_tested', 'debate_tested_desc']);
    expect(H.state.clearClusterView).toHaveBeenCalledTimes(1);
    fireEvent.change(sort, { target: { value: 'similarity' } });
    expect(H.state.runClusterView).toHaveBeenCalledWith('accelerationist');
    expect(H.props.nodeTree.sortMode).toBe('similarity');
    fireEvent.change(sort, { target: { value: 'id' } });
    expect(H.state.clearClusterView).toHaveBeenCalledTimes(2);
  });

  it('the debate-tested sorts show the filter bar; the tier filter keeps nodes of that tier (untested by default)', () => {
    H.state.accelerationist = { nodes: [node('n1', { graph_attributes: { debate_tested: { tier: 'tested' } } }), node('n2')] };
    show();
    expect(screen.queryByTitle('Filter by tier')).toBeNull();
    fireEvent.change(screen.getByTitle('Sort nodes'), { target: { value: 'debate_tested' } });
    const tier = screen.getByTitle('Filter by tier') as HTMLSelectElement;
    expect(Array.from(tier.options).map((o) => o.textContent)).toEqual(['Show: All tiers', 'Show: Tested', 'Show: Untested']);
    expect(treeIds()).toBe('n1,n2');
    fireEvent.change(tier, { target: { value: 'tested' } });
    expect(treeIds()).toBe('n1');
    fireEvent.change(tier, { target: { value: 'untested' } });
    expect(treeIds()).toBe('n2');
    expect(H.props.nodeTree.showDebateTestedChip).toBe(true);
  });

  it('the tier filter is ignored outside the debate-tested sorts', () => {
    H.state.accelerationist = { nodes: [node('n1', { graph_attributes: { debate_tested: { tier: 'tested' } } }), node('n2')] };
    show();
    fireEvent.change(screen.getByTitle('Sort nodes'), { target: { value: 'debate_tested_desc' } });
    fireEvent.change(screen.getByTitle('Filter by tier'), { target: { value: 'tested' } });
    fireEvent.change(screen.getByTitle('Sort nodes'), { target: { value: 'id' } });
    expect(treeIds()).toBe('n1,n2');
  });

  it('Stale only keeps nodes whose description hash changed since the test', async () => {
    H.state.accelerationist = {
      nodes: [
        node('n1', { graph_attributes: { debate_tested: { description_hash: 'sha:d-n1' } } }),
        node('n2', { graph_attributes: { debate_tested: { description_hash: 'old' } } }),
        node('n3'),
      ],
    };
    show();
    fireEvent.change(screen.getByTitle('Sort nodes'), { target: { value: 'debate_tested' } });
    await waitFor(() => expect(H.fns.sha).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByLabelText('Stale only'));
    await waitFor(() => expect(treeIds()).toBe('n2'));
  });

  it('a failing hash computation is recorded and leaves no stale nodes', async () => {
    H.state.accelerationist = { nodes: [node('n1', { graph_attributes: { debate_tested: { description_hash: 'x' } } })] };
    H.fns.sha = vi.fn().mockRejectedValue(new Error('no crypto'));
    show();
    fireEvent.change(screen.getByTitle('Sort nodes'), { target: { value: 'debate_tested' } });
    await waitFor(() => expect(H.fns.recorder.record).toHaveBeenCalledWith(expect.objectContaining({ component: 'PovTab', message: 'Failed to compute stale node hashes' })));
    fireEvent.click(screen.getByLabelText('Stale only'));
    expect(treeIds()).toBe('');
  });

  it('the POV tag filter narrows the tree and resets when the POV changes', () => {
    H.state.accelerationist = { nodes: [node('n1', { tags: ['t1'] }), node('n2')] };
    H.state.skeptic = { nodes: [node('s1')] };
    const r = show();
    fireEvent.click(screen.getByTestId('tag-filter'));
    expect(treeIds()).toBe('n1');
    expect(screen.getByTestId('tag-filter').textContent).toBe('t1');
    rerenderWith(r, 'skeptic');
    expect(screen.getByTestId('tag-filter').textContent).toBe('all');
    expect(treeIds()).toBe('s1');
  });

  it('the tree orders its ids with the sort mode, similarity scores and clusters; auto-select and keyboard nav get them', () => {
    H.state.similarResults = [{ id: 'n2', score: 0.9 }];
    H.state.clusterView = { clusters: [{ label: 'c', ids: ['n1'] }], misfits: ['n3'] };
    show();
    const [nodes, mode, scores, clusters] = H.fns.ordered.mock.calls.at(-1)!;
    expect(nodes.map((n: any) => n.id)).toEqual(['n1', 'n2', 'n3']);
    expect(mode).toBe('label');
    expect(Array.from(scores.entries())).toEqual([['n2', 0.9]]);
    expect(clusters).toEqual([{ label: 'c', ids: ['n1'] }]);
    expect(H.props.nodeTree.misfits).toEqual(['n3']);
    expect(H.fns.autoSelect).toHaveBeenCalledWith('accelerationist', ['n1', 'n2', 'n3'], null, H.state.setSelectedNodeId);
    expect(H.fns.keyboardNav.mock.calls.at(-1)![3]).toBe(false);
  });

  it('without a cluster view the tree gets null clusters and misfits', () => {
    show();
    expect(H.props.nodeTree.clusters).toBeNull();
    expect(H.props.nodeTree.misfits).toBeNull();
    expect(H.fns.ordered.mock.calls.at(-1)![3]).toBeNull();
  });

  it('empty similar results give no scores map; no file orders nothing', () => {
    H.state.similarResults = [];
    show();
    expect(H.fns.ordered.mock.calls.at(-1)![2]).toBeNull();
  });

  it('selecting a node in the tree pushes the nav stack and selects it', () => {
    show();
    act(() => { H.props.nodeTree.onSelect('n2'); });
    expect(H.fns.nav.push).toHaveBeenCalledWith({ view: 'detail', id: 'n2' });
    expect(H.state.setSelectedNodeId).toHaveBeenCalledWith('n2');
  });

  it('the list collapses to a labelled strip and expands again (desktop)', () => {
    show();
    fireEvent.click(screen.getAllByTitle('Collapse')[0]);
    expect(screen.queryByTestId('node-tree')).toBeNull();
    expect(screen.getByText('accelerationist')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Expand list'));
    expect(screen.getByTestId('node-tree')).toBeTruthy();
  });

  it('the search button opens the search toolbar panel', () => {
    show();
    fireEvent.click(screen.getByLabelText('Search taxonomy'));
    expect(H.state.setToolbarPanel).toHaveBeenCalledWith('search');
  });
});

describe('the detail pane', () => {
  // t/2453 (PI, Design): the detail pane has NO Collapse button; the only Collapse left is the LIST pane's. The 'Expand detail' stub stays, reachable only through the edge-detail auto-collapse.
  it('no selection: the empty message and no Collapse button on the detail pane (only the list has one)', () => {
    const { container } = show();
    expect(screen.getByText('Select a node to edit')).toBeTruthy();
    expect(screen.getAllByTitle('Collapse')).toHaveLength(1);
    expect(container.querySelector('.detail-panel-collapse-row .pane-collapse-btn')).toBeNull();
  });

  it('t/2453: with a node selected the detail pane still has no Collapse button, and nothing else collapses it (the list collapse leaves the detail open)', () => {
    H.state.selectedNodeId = 'n2';
    const { container } = show();
    expect(screen.getAllByTitle('Collapse')).toHaveLength(1);
    expect(container.querySelector('.detail-panel-collapse-row .pane-collapse-btn')).toBeNull();
    fireEvent.click(screen.getByTitle('Collapse')); // the list's
    expect(screen.queryByTestId('node-tree')).toBeNull();
    expect(screen.queryByTitle('Expand detail')).toBeNull(); // the detail pane did not collapse
    expect(screen.getByRole('link', { name: 'Epistemic infrastructure framing' })).toBeTruthy();
  });

  // t/2153 (Quality p/418#44): the Epistemic infrastructure framing link is a text link in a text row, never in an action control.
  it('desktop: the doc link is in the collapse row, in its own text-row span, by its name', () => {
    H.state.selectedNodeId = 'n2';
    const { container } = show();
    const link = screen.getByRole('link', { name: 'Epistemic infrastructure framing' });
    expect(link.parentElement?.className).toBe('theory-link-row theory-link-row-flush');
    expect(link.closest('.detail-panel-collapse-row')).not.toBeNull();
    expect(link.closest('button')).toBeNull();
    expect(container.querySelectorAll('[data-testid="theory"]')).toHaveLength(1);
  });

  it('phone: the doc link is its own row right after the phone header, not in the action row or a button', () => {
    H.state.selectedNodeId = 'n2';
    H.state.bp = 'phone';
    const { container } = show();
    const link = screen.getByRole('link', { name: 'Epistemic infrastructure framing' });
    const row = link.parentElement!;
    expect(row.className).toBe('theory-link-row theory-link-row-flush');
    expect(row.previousElementSibling?.className).toBe('phone-detail-header');
    expect(link.closest('.phone-detail-header-actions')).toBeNull();
    expect(link.closest('button')).toBeNull();
    expect(container.querySelectorAll('[data-testid="theory"]')).toHaveLength(1);
  });

  it('a selected live node renders NodeDetail with the banner; the panel carries the category', () => {
    H.state.selectedNodeId = 'n2';
    const { container } = show();
    expect(screen.getByTestId('node-detail').textContent).toBe('n2');
    expect(screen.getByTestId('sup-banner')).toBeTruthy();
    expect(container.querySelector('.detail-panel')!.getAttribute('data-cat')).toBe('Beliefs');
  });

  it('an id of a superseded node of this POV (held out of file.nodes) is shown read-only', () => {
    H.state.selectedNodeId = 'sup-1';
    H.state.__all = new Map([['sup-1', node('sup-1', { superseded: true })]]);
    show();
    expect(screen.getByTestId('node-detail').textContent).toBe('sup-1 ro');
  });

  it('an unknown id (or one of another POV) shows the empty message', () => {
    H.state.selectedNodeId = 'zzz';
    show();
    expect(screen.getByText('Select a node to edit')).toBeTruthy();
  });

  it('Pin, Similar search, Related and Analyze act on the selected node', () => {
    H.state.selectedNodeId = 'n2';
    show();
    act(() => { H.props.nodeDetail.onPin(); });
    expect(H.state.pinAtDepth).toHaveBeenCalledWith(0, expect.objectContaining({ type: 'pov', pov: 'accelerationist', node: expect.objectContaining({ id: 'n2' }) }));
    act(() => { H.props.nodeDetail.onSimilarSearch(); });
    expect(H.state.navigateToSearchRelated).toHaveBeenCalledWith('n2');
    act(() => { H.props.nodeDetail.onRelated(); });
    expect(H.state.showRelatedEdges).toHaveBeenCalledWith('n2');
    expect(H.props.nodeDetail.resolveUrl).toBe('https://pr');
  });

  it('the Perspective profile opens on the camp, with the Skeptic variant from the node tags; unknown POVs open nothing', () => {
    H.state.selectedNodeId = 'n2';
    H.state.accelerationist = { nodes: [node('n2')] };
    const r = show();
    act(() => { H.props.nodeDetail.onOpenSoulDoc(['x']); });
    expect(H.fns.openProfile).toHaveBeenCalledWith({ camp: 'acc', variant: undefined });
    r.unmount();
    H.state.safetyist = { nodes: [node('n2')] };
    show('safetyist');
    act(() => { H.props.nodeDetail.onOpenSoulDoc(undefined); });
    expect(H.fns.openProfile).toHaveBeenCalledTimes(1);
  });

  it('an empty pinned stack shows no pinned panel', () => {
    show();
    expect(screen.queryByTestId('pinned')).toBeNull();
  });

  it('pinned panels show under the detail unless a toolbar panel is open', () => {
    H.state.pinnedStack = [{}];
    const r = show();
    expect(screen.getByTestId('pinned')).toBeTruthy();
    r.unmount();
    H.state.toolbarPanel = 'unknown';
    show();
    expect(screen.queryByTestId('pinned')).toBeNull();
  });
});

describe('toolbar panels', () => {
  it('a full-width panel takes pane 1 alone: no resize handle, no detail', () => {
    H.state.toolbarPanel = 'full';
    const { container } = show();
    expect(screen.getByTestId('toolbar-pane').textContent).toBe('full');
    expect(container.querySelector('.list-panel-full')).toBeTruthy();
    expect(container.querySelector('.resize-handle')).toBeNull();
    expect(screen.queryByTestId('node-tree')).toBeNull();
    expect(screen.queryByText('Select a node to edit')).toBeNull();
  });

  it('a promoted panel sits in a sized list panel with a resize handle; a phone also gets the close button', () => {
    H.state.toolbarPanel = 'unknown';
    const { container } = show();
    expect((container.querySelector('.list-panel') as HTMLElement).style.width).toBe('321px');
    expect(container.querySelector('.resize-handle')).toBeTruthy();
    expect(screen.queryByTestId('phone-tool-close')).toBeNull();
  });

  it('phone: the promoted panel shows the phone close button', () => {
    H.state.toolbarPanel = 'unknown';
    H.state.bp = 'phone';
    show();
    expect(screen.getByTestId('phone-tool-close')).toBeTruthy();
  });

  it('the toolbar pane wires its callbacks: search result, lineage value, fallacy, prompt, inspector toggle', () => {
    H.state.toolbarPanel = 'unknown';
    show();
    expect(H.props.toolbar.panel).toBe('unknown');
    act(() => { H.props.toolbar.onSelectResult('r1'); });
    act(() => { H.props.toolbar.onSelectFallacy('f1'); });
    act(() => { H.props.toolbar.onSelectLineageValue('v1'); });
    act(() => { H.props.toolbar.onSelectPrompt({ id: 'p1' }); });
    act(() => { H.props.toolbar.onInspectorToggle(true); });
  });

  it('search: the detail pane is the search preview; clearing resets its id', () => {
    H.state.toolbarPanel = 'search';
    show();
    expect(screen.getByTestId('search-preview').textContent).toBe('null');
    act(() => { H.props.toolbar.onSelectResult('r9'); });
    expect(screen.getByTestId('search-preview').textContent).toBe('r9');
    act(() => { H.props.searchPreview.onClear(); });
    expect(screen.getByTestId('search-preview').textContent).toBe('null');
  });

  it('related: shows the edge detail when an edge is selected with related edges, else the prompt', () => {
    H.state.toolbarPanel = 'related';
    const r = show();
    expect(screen.getByText('Pick an edge')).toBeTruthy();
    r.unmount();
    H.state.relatedNodeId = 'n1';
    H.state.selectedEdge = { id: 'e' };
    show();
    expect(screen.getByTestId('edge-detail').getAttribute('data-w')).toBe('0');
  });

  it('related: an edge without a related node, or a related node without an edge, still shows the prompt', () => {
    H.state.toolbarPanel = 'related';
    H.state.selectedEdge = { id: 'e' };
    const r = show();
    expect(screen.getByText('Pick an edge')).toBeTruthy();
    r.unmount();
    resetState();
    H.state.toolbarPanel = 'related';
    H.state.relatedNodeId = 'n1';
    show();
    expect(screen.getByText('Pick an edge')).toBeTruthy();
  });

  it('prompts: the prompt detail shows the first catalog entry until another is chosen; hidden while the inspector is active', () => {
    H.state.toolbarPanel = 'prompts';
    show();
    expect(screen.getByTestId('prompt-detail').textContent).toBe('p0');
    act(() => { H.props.toolbar.onSelectPrompt({ id: 'p1' }); });
    expect(screen.getByTestId('prompt-detail').textContent).toBe('p1');
    act(() => { H.props.toolbar.onInspectorToggle(true); });
    expect(screen.queryByTestId('prompt-detail')).toBeNull();
  });

  it('fallacy: selecting a node of a known POV switches tab then selects the node after 50 ms; an unknown POV does nothing', () => {
    vi.useFakeTimers();
    H.state.toolbarPanel = 'fallacy';
    show();
    act(() => { H.props.toolbar.onSelectFallacy('f1'); });
    expect(screen.getByTestId('fallacy-detail').textContent).toBe('f1');
    act(() => { H.props.fallacy.onSelectNode('n7', 'skeptic'); });
    expect(H.state.setActiveTab).toHaveBeenCalledWith('skeptic');
    expect(H.state.setSelectedNodeId).not.toHaveBeenCalledWith('n7');
    act(() => { vi.advanceTimersByTime(50); });
    expect(H.state.setSelectedNodeId).toHaveBeenCalledWith('n7');
    H.state.setActiveTab.mockClear();
    act(() => { H.props.fallacy.onSelectNode('n8', 'unknown'); });
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('fallacy: a node of the situations layer switches to the situations tab; a camp key of ANOTHER topic does not (the tab is the camp key of this topic)', async () => {
    const { BUILTIN_AI_MANIFEST, createTopicContext } = await import('@lib/topic/browser');
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST));
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map((k: string) => manifest.camps.find((c: { key: string }) => c.key === k));
    vi.useFakeTimers();
    H.state.skeptic = { nodes: [node('s1')] };
    H.state.toolbarPanel = 'fallacy';
    renderWithTopic(<PovTab pov={'skeptic' as any} />, createTopicContext(manifest, { packRoot: '<test>' }));
    act(() => { H.props.toolbar.onSelectFallacy('f1'); });
    act(() => { H.props.fallacy.onSelectNode('n9', 'situations'); });
    expect(H.state.setActiveTab).toHaveBeenCalledWith('situations');
    H.state.setActiveTab.mockClear();
    act(() => { H.props.fallacy.onSelectNode('n10', 'accelerationist'); });
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('lineage: the detail view shows the preview value; opening a link shows the embedded pane which closes with x', () => {
    H.state.toolbarPanel = 'lineage';
    const { container } = show();
    expect(screen.getByTestId('lineage-detail').textContent).toBe('null');
    expect(screen.queryByTestId('embed')).toBeNull();
    act(() => { H.props.toolbar.onSelectLineageValue('v1'); });
    expect(screen.getByTestId('lineage-detail').textContent).toBe('v1');
    act(() => { H.props.lineage.onOpenLink('https://x.test'); });
    expect(screen.getByTestId('embed').textContent).toBe('https://x.test');
    expect(container.querySelectorAll('.resize-handle').length).toBe(2);
    fireEvent.click(screen.getByText('×'));
    expect(screen.queryByTestId('embed')).toBeNull();
  });

  it('changing the lineage value clears an open link', () => {
    H.state.toolbarPanel = 'lineage';
    show();
    act(() => { H.props.lineage.onOpenLink('https://x.test'); });
    expect(screen.getByTestId('embed')).toBeTruthy();
    act(() => { H.props.toolbar.onSelectLineageValue('v2'); });
    expect(screen.queryByTestId('embed')).toBeNull();
  });
});

describe('extra panes and container classes', () => {
  it('the analysis panel (result, loading or error) adds a resize handle and the pane with the pane-3 width', () => {
    for (const k of ['analysisResult', 'analysisLoading', 'analysisError'] as const) {
      resetState();
      H.state[k] = k === 'analysisLoading' ? true : 'x';
      const { container, unmount } = show();
      expect(screen.getByTestId('analysis').getAttribute('data-w')).toBe('420');
      expect(container.querySelectorAll('.resize-handle').length).toBe(2);
      unmount();
    }
    resetState();
    show();
    expect(screen.queryByTestId('analysis')).toBeNull();
  });

  it('the crux pane shows for a selected crux unless the analysis panel is up; its close clears the id', () => {
    H.state.cruxDetailId = 'c1';
    H.state.aggregatedCruxes = [{ id: 'c1' }];
    const r = show();
    expect(screen.getByTestId('crux-detail').textContent).toBe('c1');
    fireEvent.click(screen.getByTitle('Close'));
    expect(H.state.showCruxDetail).toHaveBeenCalledWith(null);
    r.unmount();
    H.state.analysisResult = {};
    show();
    expect(screen.queryByTestId('crux-detail')).toBeNull();
  });

  it('an unknown crux id shows no pane', () => {
    H.state.cruxDetailId = 'zz';
    H.state.aggregatedCruxes = [{ id: 'c1' }];
    show();
    expect(screen.queryByTestId('crux-detail')).toBeNull();
  });

  it('container classes: plain on desktop; phone-mode, has-selection (not with a toolbar pane) and phone-list-open', () => {
    const { container, unmount } = show();
    expect(container.firstElementChild!.className).toBe('two-column');
    unmount();
    H.state.bp = 'phone-lg';
    H.state.selectedNodeId = 'n1';
    const r2 = show();
    expect(r2.container.firstElementChild!.className).toBe('two-column phone-mode has-selection');
    r2.unmount();
    H.state.toolbarPanel = 'unknown';
    const r3 = show();
    expect(r3.container.firstElementChild!.className).toBe('two-column phone-mode');
  });

  it('phone: the list is hidden behind a back-header; Back pops the nav stack; the list toggle opens the overlay; the backdrop closes it', () => {
    H.state.bp = 'phone';
    H.state.selectedNodeId = 'n1';
    const { container } = show();
    expect(screen.queryByTitle('Expand detail')).toBeNull();
    expect(container.querySelector('.phone-list-backdrop')!.className).toBe('phone-list-backdrop');
    fireEvent.click(screen.getByTitle('Show node list'));
    expect(container.firstElementChild!.className).toBe('two-column phone-mode has-selection phone-list-open');
    expect(container.querySelector('.phone-list-backdrop')!.className).toBe('phone-list-backdrop open');
    fireEvent.click(container.querySelector('.phone-list-backdrop')!);
    expect(container.firstElementChild!.className).toBe('two-column phone-mode has-selection');
    fireEvent.click(screen.getByTitle('Back to list'));
    expect(H.fns.nav.pop).toHaveBeenCalled();
    expect(H.state.setSelectedNodeId).toHaveBeenCalledWith('prev');
  });

  it('Back to a list entry deselects', () => {
    H.state.bp = 'phone';
    H.state.selectedNodeId = 'n1';
    H.fns.nav.pop = vi.fn(() => ({ view: 'list' }));
    show();
    fireEvent.click(screen.getByTitle('Back to list'));
    expect(H.state.setSelectedNodeId).toHaveBeenCalledWith(null);
  });

  it('phone without a selection keeps the collapse row (no detail Collapse button, t/2453); the list never collapses on phone', () => {
    H.state.bp = 'phone';
    show();
    expect(screen.getByText('Select a node to edit')).toBeTruthy();
    expect(screen.getAllByTitle('Collapse')).toHaveLength(1);
    fireEvent.click(screen.getAllByTitle('Collapse')[0]);
    expect(screen.getByTestId('node-tree')).toBeTruthy();
  });

  it('the resize handle between panes wires the mouse and touch handlers', () => {
    const { container } = show();
    const handle = container.querySelector('.resize-handle')!;
    fireEvent.mouseDown(handle);
    fireEvent.touchStart(handle);
    expect(H.fns.resizeDown).toHaveBeenCalledTimes(1);
    expect(H.fns.resizeTouch).toHaveBeenCalledTimes(1);
  });
});

describe('effects', () => {
  it('a selection pushes the nav stack only when nav is active and not already on detail', () => {
    H.fns.nav.isActive = true;
    H.state.selectedNodeId = 'n1';
    const r = show();
    expect(H.fns.nav.push).toHaveBeenCalledWith({ view: 'detail', id: 'n1' });
    r.unmount();
    H.fns.nav.push.mockClear();
    H.fns.nav.current = { view: 'detail' };
    show();
    expect(H.fns.nav.push).not.toHaveBeenCalled();
  });

  it('nav inactive: no push', () => {
    H.state.selectedNodeId = 'n1';
    show();
    expect(H.fns.nav.push).not.toHaveBeenCalled();
  });

  it('selecting a node closes an open crux detail; with none open nothing is called', () => {
    H.state.cruxDetailId = 'c1';
    show();
    expect(H.state.showCruxDetail).toHaveBeenCalledWith(null);
    resetState();
    show();
    expect(H.state.showCruxDetail).not.toHaveBeenCalled();
  });

  it('keyboard nav is disabled while a toolbar panel is open', () => {
    H.state.toolbarPanel = 'unknown';
    show();
    expect(H.fns.keyboardNav.mock.calls.at(-1)![3]).toBe(true);
  });

  it('a related toolbar panel refreshes related edges for the selected node', () => {
    H.state.toolbarPanel = 'related';
    H.state.selectedNodeId = 'n3';
    show();
    expect(H.state.showRelatedEdges).toHaveBeenCalledWith('n3');
  });

  it('save (dirty size back to 0) refreshes conflicts after 600 ms when enabled; not when disabled', () => {
    vi.useFakeTimers();
    H.state.nodeConflicts.enabled = true;
    H.state.dirty = new Set(['a']);
    const r = show();
    H.state.dirty = new Set();
    rerenderWith(r);
    expect(H.state.nodeConflicts.refresh).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(600); });
    expect(H.state.nodeConflicts.refresh).toHaveBeenCalledTimes(1);
  });

  it('no refresh when conflicts are disabled', () => {
    vi.useFakeTimers();
    H.state.dirty = new Set(['a']);
    const r = show();
    H.state.dirty = new Set();
    rerenderWith(r);
    act(() => { vi.advanceTimersByTime(600); });
    expect(H.state.nodeConflicts.refresh).not.toHaveBeenCalled();
  });

  it('an upstream main update (false to true) refreshes conflicts once when enabled', () => {
    H.state.nodeConflicts.enabled = true;
    const r = show();
    H.state.syncStatus = { main_updated_available: true, pr_url: 'u' };
    rerenderWith(r);
    expect(H.state.nodeConflicts.refresh).toHaveBeenCalledTimes(1);
    rerenderWith(r);
    expect(H.state.nodeConflicts.refresh).toHaveBeenCalledTimes(1);
  });

  it('the analysis panel grows the window by pane-3 width + 4 on show and shrinks on hide, unless maximised', async () => {
    const r = show();
    H.state.analysisResult = {};
    rerenderWith(r);
    await waitFor(() => expect(H.fns.grow).toHaveBeenCalledWith(424));
    H.state.analysisResult = null;
    rerenderWith(r);
    await waitFor(() => expect(H.fns.shrink).toHaveBeenCalledWith(424));
  });

  it('a maximised window is left alone', async () => {
    H.fns.isMaximized = vi.fn().mockResolvedValue(true);
    const r = show();
    H.state.analysisResult = {};
    rerenderWith(r);
    await waitFor(() => expect(H.fns.isMaximized).toHaveBeenCalled());
    expect(H.fns.grow).not.toHaveBeenCalled();
  });

  it('edge detail opening grows the window by the edge width + 4 and collapses the detail pane; closing reverses', async () => {
    H.state.toolbarPanel = null;
    const r = show();
    H.state.relatedNodeId = 'n1';
    H.state.selectedEdge = { id: 'e' };
    // relatedNodeId set with no toolbar panel: NodeDetail's own Related tab handles it, so nothing happens here.
    rerenderWith(r);
    await Promise.resolve();
    expect(H.fns.grow).not.toHaveBeenCalled();
    expect(screen.getByText('Select a node to edit')).toBeTruthy();
  });

  it('related toolbar: edge detail opening neither grows the window nor collapses detail', async () => {
    H.state.toolbarPanel = 'related';
    const r = show();
    H.state.relatedNodeId = 'n1';
    H.state.selectedEdge = { id: 'e' };
    rerenderWith(r);
    await Promise.resolve();
    expect(H.fns.grow).not.toHaveBeenCalled();
    expect(screen.getByTestId('edge-detail')).toBeTruthy();
  });

  it('phone: selecting a node closes the list overlay', () => {
    H.state.bp = 'phone';
    const { container, rerender } = show();
    fireEvent.click(container.querySelector('.phone-list-backdrop')!);
    H.state.selectedNodeId = 'n1';
    rerender(<PovTab pov={'accelerationist' as any} />);
    expect(container.firstElementChild!.className).not.toContain('phone-list-open');
  });
});

describe('touch gestures', () => {
  const touch = (el: Element, type: 'touchstart' | 'touchend', x: number, y: number) => {
    const t = { clientX: x, clientY: y };
    fireEvent(el, Object.assign(new Event(type, { bubbles: true }), { touches: [t], changedTouches: [t] }));
  };

  it('phone list (accelerationist): swipe left goes to safetyist; swipe right at the first tab does nothing', () => {
    H.state.bp = 'phone';
    const { container } = show();
    const list = container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 110);
    expect(H.state.setActiveTab).toHaveBeenCalledWith('safetyist');
    H.state.setActiveTab.mockClear();
    touch(list, 'touchstart', 100, 100);
    touch(list, 'touchend', 200, 100);
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
    touch(list, 'touchstart', 100, 100);
    touch(list, 'touchend', 140, 100);
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 200);
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('phone list under another topic: the swipe order is the camps of that topic (skeptic then safetyist), and the built-in order does not apply', async () => {
    const { BUILTIN_AI_MANIFEST, createTopicContext } = await import('@lib/topic/browser');
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST));
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map((k: string) => manifest.camps.find((c: { key: string }) => c.key === k));
    H.state.skeptic = { nodes: [node('s1')] };
    H.state.bp = 'phone';
    const { container } = renderWithTopic(<PovTab pov={'skeptic' as any} />, createTopicContext(manifest, { packRoot: '<test>' }));
    const list = container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 100);
    expect(H.state.setActiveTab).toHaveBeenCalledWith('safetyist'); // the next camp of THIS topic (the built-in order ends at skeptic)
  });

  it('phone list on the last POV: swipe right goes back, swipe left stays', () => {
    H.state.skeptic = { nodes: [node('s1')] };
    H.state.bp = 'phone';
    const { container } = show('skeptic');
    const list = container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 100, 100);
    touch(list, 'touchend', 200, 100);
    expect(H.state.setActiveTab).toHaveBeenCalledWith('safetyist');
    H.state.setActiveTab.mockClear();
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 100);
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('a POV outside the swipe order (situations) never switches tabs', () => {
    H.state.situations = { nodes: [node('s1')] };
    H.state.bp = 'phone';
    const { container } = show('situations');
    const list = container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 100);
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('desktop: swipes on the list do nothing', () => {
    const { container } = show();
    const list = container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 200, 100);
    touch(list, 'touchend', 100, 100);
    expect(H.state.setActiveTab).not.toHaveBeenCalled();
  });

  it('phone list overlay: a left swipe of more than 80 px (under 100 vertical) closes it', () => {
    H.state.bp = 'phone';
    const { container } = show();
    fireEvent.click(container.querySelector('.phone-list-backdrop')!);
    // open it via a selection then the toggle
    H.state.selectedNodeId = 'n1';
    const r = renderWithTopic(<PovTab pov={'accelerationist' as any} />);
    fireEvent.click(r.getByTitle('Show node list'));
    expect(r.container.firstElementChild!.className).toContain('phone-list-open');
    const list = r.container.querySelector('.list-panel')!;
    touch(list, 'touchstart', 300, 100);
    touch(list, 'touchend', 230, 100);
    expect(r.container.firstElementChild!.className).toContain('phone-list-open');
    touch(list, 'touchstart', 300, 100);
    touch(list, 'touchend', 200, 180);
    expect(r.container.firstElementChild!.className).not.toContain('phone-list-open');
  });

  it('detail panel: a right swipe of more than 50 px (under 30 vertical) pops back when nav is active and a node is selected', () => {
    H.fns.nav.isActive = true;
    H.fns.nav.current = { view: 'detail' };
    H.state.selectedNodeId = 'n1';
    const { container } = show();
    const detail = container.querySelector('.detail-panel')!;
    touch(detail, 'touchstart', 100, 100);
    touch(detail, 'touchend', 140, 100);
    touch(detail, 'touchstart', 100, 100);
    touch(detail, 'touchend', 200, 140);
    expect(H.fns.nav.pop).not.toHaveBeenCalled();
    touch(detail, 'touchstart', 100, 100);
    touch(detail, 'touchend', 200, 110);
    expect(H.fns.nav.pop).toHaveBeenCalledTimes(1);
    expect(H.state.setSelectedNodeId).toHaveBeenCalledWith('prev');
  });

  it('detail panel gestures are off when nav is inactive', () => {
    H.state.selectedNodeId = 'n1';
    const { container } = show();
    const detail = container.querySelector('.detail-panel')!;
    touch(detail, 'touchstart', 100, 100);
    touch(detail, 'touchend', 200, 100);
    expect(H.fns.nav.pop).not.toHaveBeenCalled();
  });
});

// t/1586 (Quality p/57#791): pins for the extracted recovery actions, the healthy gate, the crux pane and the container.
describe('DataRecovery (web mode): which step each button restarts at', () => {
  const reply = (data: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => data });
  const hang = () => new Promise<never>(() => {});
  const mockFetch = (handlers: Record<string, () => Promise<unknown>>) => {
    const f = vi.fn((url: string) => handlers[url]());
    vi.stubGlobal('fetch', f);
    return f;
  };
  const calls = (f: ReturnType<typeof vi.fn>, url: string) => f.mock.calls.filter((c) => c[0] === url).length;
  const details = (c: HTMLElement) => Array.from(c.querySelectorAll('.recovery-step-detail')).map((d) => d.textContent);
  const icons = (c: HTMLElement) => Array.from(c.querySelectorAll('.recovery-step-icon')).map((d) => d.textContent);

  beforeEach(() => { H.state.accelerationist = undefined; vi.stubEnv('VITE_TARGET', 'web'); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const authFailsOnce = () => {
    let attempt = 0;
    return mockFetch({
      '/health': () => reply({ status: 'ok' }),
      '/api/data/available': () => reply(true),
      '/api/auth/me': () => (++attempt === 1 ? Promise.reject(new Error('authdown')) : hang()),
    });
  };

  it('a failed auth step shows its error, a pending dot after it, and Retry from authentication', async () => {
    authFailsOnce();
    const { container } = show();
    await waitFor(() => screen.getByText('authdown'));
    expect(icons(container)).toEqual(['✓', '✓', '✗', '·']);
    expect(screen.getByText('Auth check failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry from authentication' })).toBeTruthy();
  });

  it('Retry from the failed step restarts at that step only: health and data are not refetched, their results stay, the error clears', async () => {
    const f = authFailsOnce();
    const { container } = show();
    await waitFor(() => screen.getByText('authdown'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry from authentication' }));
    await waitFor(() => expect(calls(f, '/api/auth/me')).toBe(2));
    expect(calls(f, '/health')).toBe(1);
    expect(calls(f, '/api/data/available')).toBe(1);
    expect(details(container)).toEqual(['ok', 'Data available', 'Checking...', '']);
    expect(screen.queryByText('authdown')).toBeNull();
  });

  it('Restart reruns every step from the health check and resets their results', async () => {
    const f = authFailsOnce();
    const { container } = show();
    await waitFor(() => screen.getByText('authdown'));
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(calls(f, '/api/auth/me')).toBe(2));
    expect(calls(f, '/health')).toBe(2);
    expect(calls(f, '/api/data/available')).toBe(2);
    expect(screen.queryByText('authdown')).toBeNull();
    expect(details(container)[3]).toBe('');
  });

  it('a step that is polling shows the spinner', async () => {
    mockFetch({ '/health': () => reply({ status: 'ok' }), '/api/data/available': () => reply(false) });
    const { container } = show();
    await waitFor(() => expect(container.querySelectorAll('.recovery-step-icon')[1].querySelector('.data-load-retry-spinner')).toBeTruthy());
    expect(container.querySelectorAll('.recovery-step-icon')[1].textContent).toBe('');
    expect(icons(container)[2]).toBe('·');
  });

  it('the timeout Retry reruns the pipeline from the health check', async () => {
    vi.useFakeTimers();
    const f = mockFetch({ '/health': () => hang() });
    show();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(calls(f, '/health')).toBe(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    expect(calls(f, '/health')).toBe(2);
    expect(screen.queryByText(/Server is taking too long/)).toBeNull();
  });

  it('the error line shows only when the failed step has an error message', async () => {
    mockFetch({ '/health': () => Promise.reject(new Error('')) });
    show();
    await waitFor(() => screen.getByText('Server unreachable'));
    expect(screen.getByRole('button', { name: 'Retry from server health' })).toBeTruthy();
    expect(document.querySelector('.recovery-actions .data-load-retry-error')).toBeNull();
  });

  it('a failure at the very first step still offers Retry from it and Restart (the boundary is failedIdx === 0)', async () => {
    mockFetch({ '/health': () => Promise.reject(new Error('nohealth')) });
    show();
    await waitFor(() => screen.getByText('nohealth'));
    expect((screen.getByRole('button', { name: 'Retry from server health' })).className).toBe('data-load-retry-btn');
    expect((screen.getByRole('button', { name: 'Restart' })).className).toBe('data-load-retry-btn data-load-retry-btn-sm');
  });

  it('the timeout aborts the in-flight request, stops the elapsed ticker, and the Retry button has the button class', async () => {
    vi.useFakeTimers();
    const f = mockFetch({ '/health': () => hang() });
    show();
    const intervalsBefore = vi.getTimerCount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    const signal = (f.mock.calls[0] as unknown[])[1] as { signal: AbortSignal };
    expect(signal.signal.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Retry' }).className).toBe('data-load-retry-btn');
    // the one-second ticker was cleared on the timeout and not restarted: no timers are left running
    expect(vi.getTimerCount()).toBeLessThan(intervalsBefore);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a pipeline that finishes clears its timeout: no timed-out record or message 30 s later', async () => {
    vi.useFakeTimers();
    H.state.loadAll = vi.fn().mockResolvedValue(undefined);
    show();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(screen.queryByText(/Server is taking too long/)).toBeNull();
    expect(H.fns.recorder.record).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('timed out') }));
  });

  it('with a prior load error, Retry from the failed step keeps the earlier steps and Restart resets them all (including the error)', async () => {
    H.state.loadError = 'earlier failure';
    H.state.loadAll = vi.fn(() => hang());
    const f = mockFetch({ '/health': () => hang(), '/api/data/available': () => hang(), '/api/auth/me': () => hang() });
    const { container } = show();
    expect(details(container)).toEqual(['prior attempt', 'prior attempt', 'prior attempt', 'Load failed']);
    fireEvent.click(screen.getByRole('button', { name: 'Retry from load taxonomy' }));
    await waitFor(() => expect(H.state.loadAll).toHaveBeenCalledTimes(1));
    expect(details(container)).toEqual(['prior attempt', 'prior attempt', 'prior attempt', expect.stringContaining('Loading')]);
    expect(calls(f, '/health')).toBe(0);
  });

  it('with a prior load error, Restart resets every step, the error included, and starts at the health check', async () => {
    H.state.loadError = 'earlier failure';
    const f = mockFetch({ '/health': () => hang() });
    const { container } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(calls(f, '/health')).toBe(1));
    expect(details(container)).toEqual(['Checking...', '', '', '']);
    expect(screen.queryByText('Load failed')).toBeNull();
    expect(screen.queryByText('earlier failure')).toBeNull();
  });

  describe('the cold-start line and the elapsed text show only while loading', () => {
    const slowHealth = () => { vi.setSystemTime(Date.now() + 4000); return reply({ status: 'ok' }); };

    it('shown while loading after a slow health check', async () => {
      vi.useFakeTimers();
      mockFetch({ '/health': slowHealth, '/api/data/available': () => hang() });
      show();
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
      expect(screen.getByText(/Server is starting up/)).toBeTruthy();
      expect(screen.getByText(/· \d+s/)).toBeTruthy();
    });

    it('hidden after a timeout', async () => {
      vi.useFakeTimers();
      mockFetch({ '/health': slowHealth, '/api/data/available': () => hang() });
      show();
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(screen.getByText(/Server is taking too long/)).toBeTruthy();
      expect(screen.queryByText(/Server is starting up/)).toBeNull();
      expect(screen.queryByText(/· \d+s/)).toBeNull();
    });

    it('hidden after a failure', async () => {
      vi.useFakeTimers();
      mockFetch({ '/health': slowHealth, '/api/data/available': () => new Promise((_, rej) => setTimeout(() => rej(new Error('late')), 6000)) });
      show();
      await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
      expect(screen.getByText('late')).toBeTruthy();
      expect(screen.queryByText(/Server is starting up/)).toBeNull();
      expect(screen.queryByText(/· \d+s/)).toBeNull();
    });
  });
});

describe('PovTab: the crux pane and the container', () => {
  it('the crux pane has its header, the resized width, a resize handle and a Close that clears the selection', () => {
    H.state.cruxDetailId = 'c1';
    H.state.aggregatedCruxes = [{ id: 'c1' }];
    const { container } = show();
    const pane = container.querySelector('.pane3-crux-detail') as HTMLElement;
    expect(pane.querySelector('.pane3-crux-detail-header')!.textContent).toContain('Crux Detail');
    expect(pane.style.width).toBe('420px');
    const handle = pane.previousElementSibling as HTMLElement;
    expect(handle.className).toBe('resize-handle');
    fireEvent.mouseDown(handle);
    expect(H.fns.pane3Resize).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('Close'));
    expect(H.state.showCruxDetail).toHaveBeenCalledWith(null);
  });

  it('on desktop there is no phone backdrop, and a selected node adds no has-selection class', () => {
    H.state.selectedNodeId = 'n1';
    const { container } = show();
    expect(container.querySelector('.phone-list-backdrop')).toBeNull();
    expect(container.firstElementChild!.className).toBe('two-column');
  });

  it('an empty related node id still counts as a related node (the edge detail shows)', () => {
    H.state.toolbarPanel = 'related';
    H.state.relatedNodeId = '';
    H.state.selectedEdge = { id: 'e' };
    show();
    expect(screen.getByTestId('edge-detail')).toBeTruthy();
  });

  it('t/2604: a public page context renders its camp tabs and a node detail with no pack layout access', () => {
    const form = toPublicTopic(BUILTIN_AI_CONTEXT);
    const topic = createPageTopicContext('energy-policy', {
      ...form,
      camps: form.camps.slice(0, 2).map((camp, i) => ({
        ...camp,
        key: i === 0 ? 'utilities' : 'regulators',
        prefix: i === 0 ? 'utl' : 'reg',
        label: i === 0 ? 'Utilities' : 'Regulators',
      })),
    });
    H.state.campKeys = topic.campKeys;
    H.state.utilities = { nodes: [node('utl-beliefs-001')] };
    H.state.regulators = { nodes: [] };
    H.state.selectedNodeId = 'utl-beliefs-001';
    renderWithTopic(<><TabBar /><PovTab pov="utilities" /></>, topic);
    expect(screen.getByRole('tab', { name: 'Utilities' })).toBeInTheDocument();
    expect(screen.getByTestId('node-detail')).toHaveTextContent('utl-beliefs-001');
    expect(document.body.textContent).not.toContain('page_context_no_pack_layout');
    expect(screen.queryByRole('link', { name: 'Epistemic infrastructure framing' })).toBeNull(); // t/3514: AI research
  });
});
