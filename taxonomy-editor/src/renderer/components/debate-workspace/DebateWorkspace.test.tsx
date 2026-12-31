// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { VIEW_MODE_HINTS } from './viewModeHints';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { DebateWorkspace, computeSelectionAnchor } from './DebateWorkspace';
import { turnLabel } from './glossary/editorLogic';
import { usePreferencesStore } from '../../store/preferencesStore';
import { api } from '@bridge';
import { isDebatePopoutWindow } from '../../hooks/useDebateStore/shared/guards';

import { topicWrapper } from '../../topic/testing';
// t/2778: useSynthesisTop reads useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

// ── Store mocks ───────────────────────────────────────────────

const mockStore: Record<string, any> = {
  activeDebate: null,
  debateLoading: false,
  debateError: null,
  debateGenerating: null,
  runClarification: vi.fn(),
  runOpeningStatements: vi.fn(),
  saveDebate: vi.fn(),
  compressOldTranscript: vi.fn(),
  diagnosticsEnabled: false,
  toggleDiagnostics: vi.fn(),
  selectedDiagEntry: null,
  selectDiagEntry: vi.fn(),
  diagPopoutOpen: false,
  setDiagPopoutOpen: vi.fn(),
  responseLength: 'detailed',
  setResponseLength: vi.fn(),
  defaultDisplayTier: undefined,
  setDefaultDisplayTier: vi.fn(),
  factCheckSelection: vi.fn(),
  reExtractClaims: vi.fn(),
  driverIsRemote: false,
};

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: any) => selector(mockStore),
    {
      getState: () => mockStore,
      setState: (partial: Record<string, any>) => Object.assign(mockStore, partial),
    },
  ),
}));

vi.mock('zustand/react/shallow', () => ({
  useShallow: (fn: any) => fn,
}));

const mockTaxStore: Record<string, any> = {
  runSemanticSearch: vi.fn(),
  setFindQuery: vi.fn(),
  setFindMode: vi.fn(),
  setToolbarPanel: vi.fn(),
  semanticResults: [],
  getLabelForId: vi.fn(() => 'label'),
  communityServerUrl: '',
  setActiveTab: vi.fn(),
};

// useTaxonomyStore is called both with and without a selector in this component, and via its
// static .getState() in DebateHeader's back-link (t/4693).
// MODELS_BY_BACKEND is pulled in transitively via DetailPane → NodeDetail → …/PromptInspector (t/1776).
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (selector?: any) => selector ? selector(mockTaxStore) : mockTaxStore,
    { getState: () => mockTaxStore },
  ),
  MODELS_BY_BACKEND: {},
  isRegisteredModelId: () => true,
}));

const mockInquiryStore: Record<string, any> = {
  openFromHistory: vi.fn(),
};

// t/4693: DebateHeader's back-link reads useInquiryStore via its static .getState() only.
vi.mock('../../hooks/useInquiryStore', () => ({
  useInquiryStore: { getState: () => mockInquiryStore },
}));

const mockCommentStore: Record<string, any> = {
  commentsFile: null,
  loadComments: vi.fn(),
  unloadComments: vi.fn(),
  sidebarOpen: false,
  toggleSidebar: vi.fn(),
};

// useCommentStore is called without a selector in this component
vi.mock('../../hooks/useCommentStore', () => ({
  useCommentStore: (selector?: any) => selector ? selector(mockCommentStore) : mockCommentStore,
}));

vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: any) => selector({ submitItem: vi.fn() }),
}));

vi.mock('../../hooks/useAuthStatus', () => ({
  useUserProfile: () => null,
  useAuthStatus: () => null, // t/1635: the synthesis out-of-date notice reads it (anonymous read-only)
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }),
}));

// ── Bridge / side-effect mocks ────────────────────────────────

const bridgeMode = vi.hoisted(() => ({ electron: false }));
vi.mock('@bridge', () => ({
  isElectronMode: () => bridgeMode.electron,
  api: {
    onDiagnosticsPopoutClosed: vi.fn(() => vi.fn()),
    onDebatePopoutClosed: vi.fn(() => vi.fn()),
    onReExtractClaims: vi.fn(() => vi.fn()),
    clipboardWriteText: vi.fn(),
    openExternal: vi.fn(),
    getDebateLeadImage: vi.fn(async () => ({ image: 'data:image/jpeg;base64,AAAA' })),
  },
}));

const mockMarkAsPopout = vi.fn(() => {
  mockStore.driverIsRemote = false;
});
vi.mock('../../hooks/useDebateStore/shared/guards', () => ({
  initDebatePopoutCloseHandler: vi.fn(() => vi.fn()),
  markAsPopout: (...args: any[]) => mockMarkAsPopout(...args),
  isDebatePopoutWindow: vi.fn(() => false),
}));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

vi.mock('../../lib/flightRecorderInit', () => ({
  triggerManualDump: vi.fn(),
}));

vi.mock('@lib/debate/coverageTracker', () => ({
  computeCoverageMap: vi.fn(() => null),
  computeStrengthWeightedCoverage: vi.fn(() => null),
}));

// ── External child-component mocks ────────────────────────────

vi.mock('../debate/DebateSourceViewer', () => ({
  DebateSourceViewer: () => <div data-testid="source-viewer" />,
}));
vi.mock('../analysis/NeutralEvaluationPanel', () => ({
  NeutralEvaluationPanel: () => <div data-testid="eval-panel" />,
}));
vi.mock('../analysis/ParameterHistoryPanel', () => ({
  ParameterHistoryPanel: () => <div data-testid="param-history" />,
}));
vi.mock('../chat/CommentCreationPopover', () => ({
  CommentCreationPopover: () => <div data-testid="comment-popover" />,
}));
vi.mock('../chat/CommentSidebar', () => ({
  CommentSidebar: () => <div data-testid="comment-sidebar" />,
}));
vi.mock('../shared/UsernamePromptDialog', () => ({
  UsernamePromptDialog: () => <div data-testid="username-dialog" />,
}));
vi.mock('../shared/CommunityShareBanner', () => ({
  CommunityShareBanner: () => <div data-testid="share-banner" />,
}));
vi.mock('../shared/EmptyState', () => ({
  EmptyState: ({ headline }: any) => <div data-testid="empty-state">{headline}</div>,
}));
const chatNav = vi.hoisted(() => ({ onNavigate: null as null | ((cmd: { entry?: string }) => void) }));
vi.mock('./DraftTestHost', () => ({ DraftTestHost: ({ runOff }: any) => <div data-testid="draft-page">{runOff}</div> }));
vi.mock('../debate-diagnostics/chat', () => ({
  DiagnosticsChatSidebar: ({ onNavigate }: { onNavigate: (cmd: { entry?: string }) => void }) => { chatNav.onNavigate = onNavigate; return <div data-testid="diag-chat" />; },
}));

// ── Debate type mocks ─────────────────────────────────────────

vi.mock('../../types/debate', () => ({
  POVER_INFO: {
    accelerationist: { label: 'Accelerationist', color: 'var(--color-acc)' },
    safetyist: { label: 'Safetyist', color: 'var(--color-saf)' },
    skeptic: { label: 'Skeptic', color: 'var(--color-skp)' },
  },
  DEBATE_AUDIENCES: [
    { id: 'policymaker', label: 'Policymaker' },
    { id: 'technical', label: 'Technical' },
  ],
}));

vi.mock('@lib/debate/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/debate/types')>();
  return { ...actual };
});

// ── Local workspace sub-component mocks ──────────────────────

vi.mock('./StatementCard', () => ({
  StatementCard: ({ entry, statementId }: any) => <div data-testid={`statement-${entry.id}`} data-statement-id={statementId} />,
  ProbingCard: ({ entry }: any) => <div data-testid={`probing-${entry.id}`} />,
  FactCheckCard: ({ entry }: any) => <div data-testid={`factcheck-${entry.id}`} />,
  PhaseHairline: ({ label }: any) => <div data-testid={`hairline-${label}`} />,
  EntryDeleteControls: () => null,
  HighlightedText: ({ text }: any) => <span>{text}</span>,
}));
vi.mock('./DebateActionBar', () => ({
  PhaseProgressBar: () => <div data-testid="phase-progress" />,
  SessionPhaseStepper: () => <div data-testid="session-stepper" />,
  UnifiedPhaseIndicator: ({ adaptive }: any) => (
    <div data-testid="unified-phase-indicator" data-has-adaptive={adaptive ? 'yes' : 'no'} />
  ),
  ProgressIndicator: () => <div data-testid="progress-indicator" />,
  // Renders real toggle buttons (wired to the setters it's actually given) so tests
  // can drive showEvaluation/showParamHistory without reimplementing the Tools menu.
  DebateActions: ({ showEvaluation, setShowEvaluation, showParamHistory, setShowParamHistory }: any) => (
    <div data-testid="debate-actions">
      <button type="button" onClick={() => setShowEvaluation(!showEvaluation)}>Evaluation</button>
      <button type="button" onClick={() => setShowParamHistory(!showParamHistory)}>Calibration</button>
    </div>
  ),
}));
// Controllable feature-flag mock (default: all flags off — preserves existing flag-off tests).
const mockFlags: Record<string, boolean> = {};
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags[name] ?? false,
}));
vi.mock('./ClarificationPanel', () => ({
  ClarificationActions: () => <div data-testid="clarification-actions" />,
  ClaimsEditor: () => <div data-testid="claims-editor" />,
  RefinedTopicEditor: () => <div data-testid="refined-topic-editor" />,
  TopicScoreComparison: () => <div data-testid="topic-score-comparison" />,
}));
vi.mock('./OpeningPanel', () => ({
  OpeningActions: () => <div data-testid="opening-actions" />,
}));
vi.mock('./TaxonomyRefs', () => ({
  CoverageBadge: () => <div data-testid="coverage-badge" />,
}));
const mockRequestExplainForSelection = vi.fn(() => false);
vi.mock('./explainRequestBus', () => ({
  requestExplainForSelection: (...args: unknown[]) => mockRequestExplainForSelection(...args),
}));
vi.mock('./utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./utils')>();
  return {
    ...actual,
    speakerLabel: (s: string) => s.charAt(0).toUpperCase() + s.slice(1),
    speakerColor: () => 'red',
    nodeIdToTab: () => ({ tab: 'beliefs', colorVar: 'var(--color-acc)' }),
    focusMainWindowNode: vi.fn(),
    countOccurrences: () => 0,
  };
});

// ── Test fixture ──────────────────────────────────────────────

function makeDebate(overrides: Partial<any> = {}): any {
  return {
    id: 'test-debate-1',
    title: 'Test Debate',
    topic: { original: 'AI regulation', final: 'Should AI be regulated?', refined: null },
    phase: 'debate',
    transcript: [],
    active_povers: ['accelerationist', 'safetyist', 'skeptic'],
    audience: 'policymaker',
    debate_model: 'gemini-2.5-flash',
    created_at: '2026-06-15T12:00:00Z',
    updated_at: '2026-06-15T12:30:00Z',
    context_summaries: [],
    source_type: 'topic',
    adaptive_staging: null,
    argument_network: null,
    document_analysis: null,
    neutral_evaluations: null,
    ...overrides,
  };
}

afterEach(() => { vi.clearAllMocks(); });

// ── Loading and empty states ──────────────────────────────────

describe('computeSelectionAnchor: a comment is anchored to the tier the card shows', () => {
  const selection = { getRangeAt: () => ({ startContainer: document.createElement('div'), startOffset: 0 }), toString: () => 'picked' } as unknown as Selection;
  const entry = (display_tier?: string) => ({ id: 'e1', type: 'statement', display_tier }) as any;

  it('t/697 (Quality, t/467#84): a statement saved on convergence anchors to reasoning, never convergence', () => {
    expect(computeSelectionAnchor(selection, entry('convergence'), 'picked', 'detailed').tier).toBe('reasoning');
    expect(computeSelectionAnchor(selection, entry(), 'picked', 'convergence' as any).tier).toBe('reasoning');
  });

  it('t/701 §2: a saved medium anchors to brief; brief and detailed are unchanged', () => {
    expect(computeSelectionAnchor(selection, entry('medium'), 'picked', 'detailed').tier).toBe('brief');
    expect(computeSelectionAnchor(selection, entry(), 'picked', 'medium').tier).toBe('brief');
    expect(computeSelectionAnchor(selection, entry('detailed'), 'picked', 'brief').tier).toBe('detailed');
    expect(computeSelectionAnchor(selection, entry(), 'picked', 'brief')).toEqual({ startOffset: 0, endOffset: 6, tier: 'brief' });
  });

  it('a card that is not a substantive statement always anchors to detailed', () => {
    expect(computeSelectionAnchor(selection, { id: 'q', type: 'question', display_tier: 'convergence' } as any, 'picked', 'brief').tier).toBe('detailed');
  });
});

describe('loading and empty states', () => {
  it('renders loading text when debateLoading is true', () => {
    mockStore.debateLoading = true;
    mockStore.activeDebate = null;
    render(<DebateWorkspace />);
    expect(screen.getByText('Loading debate...')).toBeInTheDocument();
  });

  it('does not render the workspace toolbar while loading', () => {
    mockStore.debateLoading = true;
    mockStore.activeDebate = null;
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-toolbar')).toBeNull();
  });

  it('renders no-debate message when activeDebate is null and not loading', () => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = null;
    render(<DebateWorkspace />);
    expect(screen.getByText('No debate selected')).toBeInTheDocument();
  });

  it('does not render the workspace toolbar when no debate is selected', () => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = null;
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-toolbar')).toBeNull();
  });
});

// ── Toolbar ───────────────────────────────────────────────────

describe('lead image placement (t/2276)', () => {
  const LEAD = { source: 'openverse', openverse_id: 'x', title: 'T', creator: 'C', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', landing_url: 'https://example.org/p', query: 'q', matched_terms: ['a', 'b'], alt: 'An alt', content_type: 'image/jpeg', bytes: 10, width: 800, height: 400, sha256: 'b'.repeat(64), blob_key: 'debate-test-debate-1.lead.jpg', stored_at: '2026-12-15T00:00:00.000Z' };
  const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const entry = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, type, speaker: type === 'concluding' ? 'system' : 'skeptic', content: 'text', metadata: {}, ...extra });
  beforeEach(() => {
    mockFlags.DEBATE_CHAT_REDESIGN = true;
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate({ lead_image: LEAD, transcript: [entry('o1', 'opening'), entry('d1', 'statement'), entry('c1', 'concluding', { metadata: {} })] });
  });

  afterEach(() => { delete mockFlags.DEBATE_CHAT_REDESIGN; });

  for (const view of ['brief', 'transcript'] as const) {
    it(`${view}: the image is under the header and before the statements`, async () => {
      render(<DebateWorkspace />);
      fireEvent.click(document.querySelector(`[data-view="${view}"] .transcript-outline-view`) as HTMLElement);
      const figure = await screen.findByTestId('debate-lead-image');
      const title = screen.getAllByText(/Should AI be regulated/)[0];
      expect(follows(title, figure)).toBe(true);
      expect(follows(figure, screen.getByTestId('statement-d1'))).toBe(true);
      expect(screen.getByRole('img', { name: 'An alt' })).toBeInTheDocument();
    });
  }

  it('shows no figure when the debate has no lead_image', () => {
    mockStore.activeDebate = makeDebate({ transcript: [entry('o1', 'opening'), entry('d1', 'statement'), entry('c1', 'concluding', { metadata: {} })] });
    render(<DebateWorkspace />);
    fireEvent.click(document.querySelector('[data-view="brief"] .transcript-outline-view') as HTMLElement);
    expect(screen.queryByTestId('debate-lead-image')).toBeNull();
    expect(screen.queryByTestId('debate-lead-image-pending')).toBeNull();
  });
});

describe('toolbar', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.diagnosticsEnabled = false;
    mockStore.activeDebate = makeDebate();
  });

  // t/1195 (Design t/1195#2/#3): the header holds Export, Share, the labelled View control and More; the rest is in More.
  const openMore = () => fireEvent.click(screen.getByRole('button', { name: /^More/ }));
  const menuLabels = () => screen.getAllByRole('menuitem').map(i => i.textContent);

  it('Simple view: More holds Details, Comments (no count) and Diagnostics (t/1319)', () => {
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<DebateWorkspace />);
    openMore();
    expect(menuLabels()).toEqual(['Details', 'Comments', 'Diagnostics', 'Find in debate', 'Share with Community']);
  });

  it('Advanced view: More holds Setup, Comments (n) and Diagnostics, in that order', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    openMore();
    expect(menuLabels()).toEqual(['Setup', 'Comments (0)', 'Diagnostics', 'Find in debate', 'Share with Community']);
  });

  it('shows the diagnostics ON label in the menu when diagnosticsEnabled is true', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    mockStore.diagnosticsEnabled = true;
    render(<DebateWorkspace />);
    openMore();
    expect(screen.getByRole('menuitem', { name: 'Diagnostics ON' })).toBeInTheDocument();
  });

  it('choosing Diagnostics in More toggles it and closes the menu', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Diagnostics' }));
    expect(mockStore.toggleDiagnostics).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('More: arrow keys move, Escape closes and returns focus to the button', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    const more = screen.getByRole('button', { name: /^More/ });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    openMore();
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('a debate with no transcript entries has no Transcript heading row (t/1212)', () => {
    mockStore.activeDebate = makeDebate({ transcript: [] });
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-transcript-head')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Transcript' })).toBeNull();
  });

  it('switching from Advanced to Simple with Diagnostics on leaves it on (t/1319, reverses t/1212)', () => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    mockStore.diagnosticsEnabled = true;
    mockStore.toggleDiagnostics.mockClear();
    render(<DebateWorkspace />);
    expect(mockStore.toggleDiagnostics).not.toHaveBeenCalled();
    act(() => { usePreferencesStore.setState({ viewMode: 'simple' }); });
    expect(mockStore.toggleDiagnostics).not.toHaveBeenCalled();
    openMore();
    expect(screen.getByRole('menuitem', { name: 'Diagnostics ON' })).toBeInTheDocument();
  });

  it("the view control carries a visible 'View' label and is a radiogroup named by it", () => {
    render(<DebateWorkspace />);
    expect(screen.getByText('View')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'View' })).toBeInTheDocument();
  });

  it('renders the three-mode control: Text | Why | How (t/4625)', () => {
    render(<DebateWorkspace />);
    expect(screen.getByText('Statement')).toBeInTheDocument();
    expect(screen.getByText('Why')).toBeInTheDocument();
    expect(screen.getByText('How')).toBeInTheDocument();
    expect(screen.queryByText('Analysis')).not.toBeInTheDocument();
    // t/1768: the Brief / Full toggle is gone; the view (Brief, Transcript) sets the length.
    expect(screen.queryByRole('button', { name: 'Brief' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Full' })).not.toBeInTheDocument();
    expect(screen.queryByText('Medium')).not.toBeInTheDocument();
    expect(screen.queryByText('Detailed')).not.toBeInTheDocument();
  });

  it('on Text: 3 mode segments and no length toggle or dropdown (t/1768)', () => {
    const { container } = render(<DebateWorkspace />);
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Statement', 'Why', 'How']);
    // each segment explains itself in a tooltip (human request, d8)
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-description'))).toEqual([VIEW_MODE_HINTS.text, VIEW_MODE_HINTS.why, VIEW_MODE_HINTS.analysis]);
    expect(screen.queryByRole('group', { name: 'Statement length' })).toBeNull();
    expect(container.querySelector('select.debate-value-dropdown')).toBeNull();
  });

  it('t/1768: choosing Statement stores the length the view sets (brief in the Brief view)', () => {
    mockStore.defaultDisplayTier = 'why';
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('radio', { name: 'Statement' }));
    expect(mockStore.setDefaultDisplayTier).toHaveBeenLastCalledWith('brief');
    mockStore.defaultDisplayTier = undefined;
  });

  it('t/701 §8: the toolbar offers Expand all turns only when a debate has more than 3 turns', () => {
    const turn = (i: number) => ({ id: `e${i}`, type: 'statement', speaker: 'accelerationist', content: `Turn ${i}.`, taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' });
    mockStore.activeDebate = makeDebate({ id: 'collapse-toolbar', transcript: [1, 2, 3].map(turn) });
    const first = render(<DebateWorkspace />);
    expect(screen.queryByRole('button', { name: 'Expand all turns' })).toBeNull();
    first.unmount();
    mockStore.activeDebate = makeDebate({ id: 'collapse-toolbar', transcript: [1, 2, 3, 4, 5].map(turn) });
    // The cards are mocked in this file; which turns collapse is covered in StatementCard.collapse.test.tsx.
    render(<DebateWorkspace />);
    // t/1195: the control sits on the transcript's own heading row, not in the header.
    expect(screen.getByRole('button', { name: 'Expand all turns' }).closest('.debate-transcript-head')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all turns' }));
    expect(screen.queryByRole('button', { name: 'Expand all turns' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse earlier turns' }));
    expect(screen.getByRole('button', { name: 'Expand all turns' })).toBeInTheDocument();
  });

  // t/4625: global Why mode.
  it('clicking Why sets the global default tier to why', () => {
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByText('Why'));
    expect(mockStore.setDefaultDisplayTier).toHaveBeenCalledWith('why');
  });

  it('marks Why mode active and shows its single-option dropdown when defaultDisplayTier is why', () => {
    mockStore.defaultDisplayTier = 'why';
    const { container } = render(<DebateWorkspace />);
    const activeSegs = container.querySelectorAll('.debate-mode-seg-active');
    expect(activeSegs.length).toBe(1);
    expect(activeSegs[0].textContent).toBe('Why');
    const select = container.querySelector('select.debate-value-dropdown') as HTMLSelectElement;
    expect(select.value).toBe('why');
    const opts = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(opts).toEqual(['BDI']);
    mockStore.defaultDisplayTier = undefined; // don't leak into later tests in this block
  });

  it('clicking How (the renamed Analysis mode) still sets the reasoning tier', () => {
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByText('How'));
    expect(mockStore.setDefaultDisplayTier).toHaveBeenCalledWith('reasoning');
  });

  it('t/697: the global How control offers Plan and Claims only, with no Convergence', () => {
    mockStore.defaultDisplayTier = 'reasoning';
    const { container } = render(<DebateWorkspace />);
    const select = container.querySelector('select.debate-value-dropdown') as HTMLSelectElement;
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['Plan', 'Claims']);
    mockStore.defaultDisplayTier = undefined;
  });

  it('t/697: a saved global default of convergence shows How on Plan, not a blank or Convergence value', () => {
    mockStore.defaultDisplayTier = 'convergence';
    const { container } = render(<DebateWorkspace />);
    const activeSegs = container.querySelectorAll('.debate-mode-seg-active');
    expect(activeSegs[0].textContent).toBe('How');
    const select = container.querySelector('select.debate-value-dropdown') as HTMLSelectElement;
    expect(select.value).toBe('reasoning');
    mockStore.defaultDisplayTier = undefined;
  });

  it('does not render Export button when onExport prop is not provided', () => {
    render(<DebateWorkspace />);
    expect(screen.queryByTitle('Export debate')).toBeNull();
  });

  it('shows exportStatus text when exportStatus prop is provided', () => {
    render(<DebateWorkspace exportStatus="Exporting..." />);
    expect(screen.getByText('Exporting...')).toBeInTheDocument();
  });
});

// ── Evaluation panel scroll-trap fix (t/3843) ─────────────────
// The eval/param-history panels must render INSIDE .debate-scroll-content, not
// as siblings after it — that's the actual defect (flex scroll-trap), so a test
// that only checks "renders somewhere" would pass even if a future refactor
// moved them back out.

// ── t/917 (INCIDENT): community debates shared since t/196 have no context_summaries ──
// The server's allowlist projection drops it. With 16+ entries the auto-compress effect used to call
// isCompressionDue, which read `undefined.length` and crashed the whole page on open.
describe('community debate without context_summaries and 16+ entries (t/917)', () => {
  const entries = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `e${i}`, type: 'statement', speaker: ['accelerationist', 'safetyist', 'skeptic'][i % 3], content: `Statement ${i}`, metadata: {},
  }));
  // The shape of a projected debate: no context_summaries (nor commitments, diagnostics, ...).
  const projected = () => {
    const d = makeDebate({ transcript: entries(18) });
    delete d.context_summaries;
    return d;
  };
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.debateGenerating = null;
    mockStore.compressOldTranscript.mockClear();
  });
  afterEach(() => { mockStore.communityReadOnly = false; });

  it('opens without throwing, and never compresses a read-only debate', () => {
    mockStore.communityReadOnly = true;
    mockStore.activeDebate = projected();
    expect(() => render(<DebateWorkspace />)).not.toThrow();
    expect(screen.getByTestId('statement-e17')).toBeInTheDocument();
    expect(mockStore.compressOldTranscript).not.toHaveBeenCalled();
  });

  it('own debate missing the field (a restored old file) opens too instead of crashing', () => {
    mockStore.communityReadOnly = false;
    mockStore.activeDebate = projected();
    expect(() => render(<DebateWorkspace />)).not.toThrow();
    expect(screen.getByTestId('statement-e17')).toBeInTheDocument();
  });

  it('own debate with 16+ entries still auto-compresses (the guard is only for read-only)', () => {
    mockStore.communityReadOnly = false;
    mockStore.activeDebate = makeDebate({ transcript: entries(18) });
    render(<DebateWorkspace />);
    expect(mockStore.compressOldTranscript).toHaveBeenCalledTimes(1);
  });
});

// ── t/938: the outline's Synthesis item follows the v2 panel ──
// A community debate's projection drops metadata.synthesis (t/940), so the concluding entry keeps its old
// text at the bottom: the outline must not list Synthesis first then, or it points at the wrong end.
describe('the page follows the view: Report when a synthesis exists, else Brief (t/938, t/1768)', () => {
  beforeEach(() => { mockFlags.DEBATE_CHAT_REDESIGN = true; mockStore.debateLoading = false; });
  afterEach(() => { delete mockFlags.DEBATE_CHAT_REDESIGN; mockStore.communityReadOnly = false; });
  const entry = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, type, speaker: type === 'concluding' ? 'system' : 'skeptic', content: 'text', metadata: {}, ...extra });
  const outlineLabels = () => [...document.querySelectorAll('.transcript-outline-list button')].map(b => b.textContent);
  const activeView = () => document.querySelector('.transcript-outline-view--active')?.textContent;
  const synthesis = { topic_resolution: { restated_question: 'Q?', where_it_landed: 'It landed.' }, areas_of_agreement: [{ point: 'a' }], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] };

  it('opens on the Report when the concluding entry carries a structured synthesis: its sections are the outline', () => {
    mockStore.activeDebate = makeDebate({ transcript: [entry('o1', 'opening'), entry('d1', 'statement'), entry('c1', 'concluding', { metadata: { synthesis } })] });
    render(<DebateWorkspace />);
    expect(activeView()).toContain('Report');
    expect(outlineLabels()[0]).toBe('At a glance');
    expect(screen.queryByTestId('statement-d1')).toBeNull(); // the Report shows no statements
  });

  it('opens on the Brief when the concluding entry has metadata {} (a projected community debate): Report listed but disabled', () => {
    mockStore.communityReadOnly = true;
    mockStore.activeDebate = makeDebate({ transcript: [entry('o1', 'opening'), entry('d1', 'statement'), entry('c1', 'concluding', { metadata: {} })] });
    render(<DebateWorkspace />);
    expect(activeView()).toContain('Brief');
    expect(outlineLabels()).toEqual(['Opening statement', 'Cross examination', 'Round 1']);
    expect(document.querySelector('[data-view="report"] .transcript-outline-view')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('pressing Transcript shows the statements and hides the Report', () => {
    mockStore.activeDebate = makeDebate({ transcript: [entry('o1', 'opening'), entry('d1', 'statement'), entry('c1', 'concluding', { metadata: { synthesis } })] });
    render(<DebateWorkspace />);
    const scrollTo = vi.fn();
    (document.querySelector('.debate-scroll-content') as HTMLElement).scrollTo = scrollTo as never;
    fireEvent.click(document.querySelector('[data-view="transcript"] .transcript-outline-view') as HTMLElement);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 }); // a switch starts at the top of the new view
    expect(activeView()).toContain('Transcript');
    expect(screen.getByTestId('statement-d1')).toBeInTheDocument();
    expect(document.querySelector('.syn-panel')).toBeNull();
    expect(document.querySelector('nav[aria-label="Debate outline"] [role="status"]')?.textContent).toMatch(/^Transcript view, \d+ statements$/);
  });
});

describe('part headings show once (t/2711)', () => {
  beforeEach(() => { mockFlags.DEBATE_CHAT_REDESIGN = true; mockStore.debateLoading = false; });
  afterEach(() => { delete mockFlags.DEBATE_CHAT_REDESIGN; });
  const e = (id: string, type: string) => ({ id, type, speaker: 'skeptic', content: 'text', metadata: {} });

  it('Cross examination appears once at the first statement, even after a fact check or an intervention', () => {
    mockStore.activeDebate = makeDebate({ transcript: [e('o1', 'opening'), e('o2', 'opening'), e('f1', 'fact-check'), e('d1', 'statement'), e('i1', 'intervention'), e('d2', 'statement'), e('i2', 'intervention'), e('d3', 'statement')] });
    render(<DebateWorkspace />);
    fireEvent.click(document.querySelector('[data-view="transcript"] .transcript-outline-view') as HTMLElement);
    const heads = [...document.querySelectorAll('[data-testid^="hairline-"]')].map((h) => h.getAttribute('data-testid'));
    expect(heads).toEqual(['hairline-Opening statements', 'hairline-Cross examination']);
  });
});

describe('read-only community debate (t/4905)', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate();
  });
  afterEach(() => { mockStore.communityReadOnly = false; });

  it('own debate: Setup and the action region (composer, continue controls) render', () => {
    mockStore.communityReadOnly = false;
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.getByRole('menuitem', { name: 'Setup' })).toBeInTheDocument();
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
  });

  it('read-only community debate: no Setup and no action region', () => {
    mockStore.communityReadOnly = true;
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.queryByText('Setup')).not.toBeInTheDocument();
    expect(screen.queryByTestId('debate-actions')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Ask the debater/)).not.toBeInTheDocument();
  });

  it('read-only community debate: Details opens the view-only dialog titled Debate Details (t/4906)', () => {
    mockStore.communityReadOnly = true;
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    expect(screen.getByRole('dialog', { name: 'Debate Details' })).toBeInTheDocument();
  });

  it('own debate in the Simple view: the item is Details (the view-only name), not Setup (t/1195)', () => {
    mockStore.communityReadOnly = false;
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.queryByRole('menuitem', { name: 'Setup' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    expect(screen.getByRole('dialog', { name: 'Debate Details' })).toBeInTheDocument();
  });

  it('own debate: Setup opens the same dialog titled Debate Setup (t/4906)', () => {
    mockStore.communityReadOnly = false;
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.queryByRole('menuitem', { name: 'Details' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Setup' }));
    expect(screen.getByRole('dialog', { name: 'Debate Setup' })).toBeInTheDocument();
  });

  it('read-only community debate keeps the read-only tools: Comments and Diagnostics', () => {
    mockStore.communityReadOnly = true;
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.getByRole('menuitem', { name: 'Comments (0)' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Diagnostics' })).toBeInTheDocument();
  });
});

describe('evaluation + parameter-history panels (t/3843)', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate({ phase: 'debate', neutral_evaluations: [{ checkpoint: 'final' }] });
  });

  it('renders the evaluation panel inside .debate-scroll-content once toggled on via the Evaluation action', () => {
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('[data-testid="eval-panel"]')).toBeNull();

    fireEvent.click(screen.getByText('Evaluation'));

    const scrollContent = container.querySelector('.debate-scroll-content') as HTMLElement;
    expect(within(scrollContent).getByTestId('eval-panel')).toBeInTheDocument();
    // Not merely present in the document — specifically a descendant of the scroll column,
    // which is the structural fix this ticket exists to verify.
    expect(container.querySelector(':scope > [data-testid="eval-panel"]')).toBeNull();
  });

  it('renders the parameter-history panel inside .debate-scroll-content once toggled on', () => {
    const { container } = render(<DebateWorkspace />);

    fireEvent.click(screen.getByText('Calibration'));

    const scrollContent = container.querySelector('.debate-scroll-content') as HTMLElement;
    expect(within(scrollContent).getByTestId('param-history')).toBeInTheDocument();
  });
});

// ── Phase routing ─────────────────────────────────────────────

describe('phase routing', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.debateGenerating = null;
    usePreferencesStore.setState({ viewMode: 'advanced' });
  });

  // t/1316: the status row is gone; only a debate that is not closed shows a chip after the title.
  it.each([['clarification', 'In progress'], ['opening', 'In progress'], ['debate', 'In progress'], ['setup', 'In progress'], ['cancelled', 'Cancelled']])(
    'a %s debate shows the chip "%s" after the title', (phase, chip) => {
      mockStore.activeDebate = makeDebate({ phase: phase as never });
      const { container } = render(<DebateWorkspace />);
      expect(container.querySelector('.debate-hdr-state-chip')?.textContent).toBe(chip);
    },
  );

  it('a closed debate shows no chip and no status row at all', () => {
    mockStore.activeDebate = makeDebate({ phase: 'closed' });
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-hdr-state-chip')).toBeNull();
    expect(container.querySelector('.debate-hdr-phase')).toBeNull();
    expect(container.querySelector('.debate-hdr-band2')).toBeNull();
    expect(container.querySelector('.debate-hdr-id')).toBeNull();
    expect(container.querySelector('.debate-audience-badge')).toBeNull();
  });

  it.each(['advanced', 'simple'] as const)('renders the Debate system overview text link in the header in %s view (t/2347 mount e, t/2153)', (viewMode) => {
    usePreferencesStore.setState({ viewMode });
    mockStore.activeDebate = makeDebate();
    render(<DebateWorkspace />);
    expect(screen.getByRole('link', { name: 'Debate system overview, opens on GitHub in your browser' })).toBeInTheDocument();
  });

  it('renders ClarificationActions in clarification phase when no substantive transcript entries', () => {
    mockStore.activeDebate = makeDebate({ phase: 'clarification', transcript: [] });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('clarification-actions')).toBeInTheDocument();
  });

  it('does not render ClarificationActions when transcript already has opening entries', () => {
    mockStore.activeDebate = makeDebate({
      phase: 'clarification',
      transcript: [{ id: 'e1', type: 'opening', content: 'Hello', speaker: 'accelerationist' }],
    });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('clarification-actions')).toBeNull();
  });

  it('renders OpeningActions in opening phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'opening' });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('opening-actions')).toBeInTheDocument();
  });

  it('renders DebateActions in debate phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'debate' });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
  });

  it('renders DebateActions in closed phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'closed' });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
  });

  it('a camp that already spoke but is out of the rounds stays in the Debaters band, marked sitting out (t/1378)', () => {
    mockStore.activeDebate = makeDebate({
      active_povers: ['accelerationist', 'skeptic'],
      transcript: [
        { id: 'e1', type: 'statement', speaker: 'safetyist', content: 'x', taxonomy_refs: [] },
        { id: 'e2', type: 'statement', speaker: 'safetyist', content: 'y', taxonomy_refs: [] },
        { id: 'e3', type: 'statement', speaker: 'skeptic', content: 'z', taxonomy_refs: [] },
      ],
    });
    const { container } = render(<DebateWorkspace />);
    const cells = Array.from(container.querySelectorAll('.debate-hdr-pov-cell'));
    // t/1398: the name is a PerspectiveChip; its first text node is the visible name (a hidden 'about this perspective' follows).
    expect(cells.map(c => c.querySelector('.debate-hdr-pov-name')?.firstChild?.textContent)).toEqual(['Accelerationist', 'Safetyist', 'Skeptic']);
    expect(cells.map(c => c.querySelector('.debate-hdr-pov-turns')?.textContent)).toEqual(['0 turns', '2 turns, sitting out', '1 turn']);
    expect(container.querySelector('.debate-hdr-debaters-count')?.textContent).toBe('2 positions'); // the active camps
  });

  it('an inactive camp that never spoke is NOT in the Debaters band (t/1378, Quality survivor)', () => {
    mockStore.activeDebate = makeDebate({
      active_povers: ['accelerationist', 'skeptic'],
      transcript: [{ id: 'e1', type: 'statement', speaker: 'skeptic', content: 'z', taxonomy_refs: [] }],
    });
    const { container } = render(<DebateWorkspace />);
    const names = Array.from(container.querySelectorAll('.debate-hdr-pov-cell .debate-hdr-pov-name')).map(n => n.firstChild?.textContent);
    expect(names).toEqual(['Accelerationist', 'Skeptic']); // Safetyist is out and has no turns: absent
    expect(container.querySelector('.debate-hdr-pov-out')).toBeNull();
    expect(container.querySelector('.debate-hdr-pov-cell-out')).toBeNull();
  });

  it('has no Debaters toggle row in any phase (t/1378: the remove-a-camp-from-next-rounds control is gone)', () => {
    for (const phase of ['opening', 'debate', 'clarification']) {
      mockStore.activeDebate = makeDebate({ phase });
      const { container, unmount } = render(<DebateWorkspace />);
      expect(container.querySelector('.debate-debater-toggles')).toBeNull();
      expect(screen.queryByText('Debaters:')).toBeNull();
      unmount();
    }
  });

  it('does not render ClarificationActions or OpeningActions in debate phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'debate' });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('clarification-actions')).toBeNull();
    expect(screen.queryByTestId('opening-actions')).toBeNull();
  });

  it('renders SessionPhaseStepper during debate phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'debate' });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('session-stepper')).toBeInTheDocument();
  });

  it('hides SessionPhaseStepper when debate is closed (t/1027)', () => {
    mockStore.activeDebate = makeDebate({ phase: 'closed' });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('session-stepper')).toBeNull();
  });

  it('hides PhaseProgressBar when debate is closed (t/1027)', () => {
    mockStore.activeDebate = makeDebate({
      phase: 'closed',
      adaptive_staging: { enabled: true, current_phase: 'concluding', phase_progress: 1, rounds_in_phase: 4, approaching_transition: false },
    });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('phase-progress')).toBeNull();
  });

  it('renders PhaseProgressBar during active debate with adaptive staging', () => {
    mockStore.activeDebate = makeDebate({
      phase: 'debate',
      adaptive_staging: { enabled: true, current_phase: 'confrontation', phase_progress: 0.5, rounds_in_phase: 3, approaching_transition: false },
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('phase-progress')).toBeInTheDocument();
  });

  describe('DEBATE_CHAT_REDESIGN on — unified phase indicator (t/2238)', () => {
    beforeEach(() => { mockFlags.DEBATE_CHAT_REDESIGN = true; });
    afterEach(() => { delete mockFlags.DEBATE_CHAT_REDESIGN; });

    it('replaces the stacked stepper + progress bar with a single unified indicator', () => {
      mockStore.activeDebate = makeDebate({
        phase: 'debate',
        adaptive_staging: { enabled: true, current_phase: 'confrontation', phase_progress: 0.5, rounds_in_phase: 3, approaching_transition: false },
      });
      render(<DebateWorkspace />);
      expect(screen.getByTestId('unified-phase-indicator')).toBeInTheDocument();
      expect(screen.queryByTestId('session-stepper')).toBeNull();
      expect(screen.queryByTestId('phase-progress')).toBeNull();
    });

    it('nests adaptive staging into the unified indicator during the debate phase', () => {
      mockStore.activeDebate = makeDebate({
        phase: 'debate',
        adaptive_staging: { enabled: true, current_phase: 'argumentation', phase_progress: 0.6, rounds_in_phase: 2, approaching_transition: true },
      });
      render(<DebateWorkspace />);
      expect(screen.getByTestId('unified-phase-indicator')).toHaveAttribute('data-has-adaptive', 'yes');
    });

    it('omits the adaptive sub-track when staging is disabled', () => {
      mockStore.activeDebate = makeDebate({ phase: 'debate' });
      render(<DebateWorkspace />);
      expect(screen.getByTestId('unified-phase-indicator')).toHaveAttribute('data-has-adaptive', 'no');
    });

    it('hides the unified indicator when the debate is closed (t/1027 parity)', () => {
      mockStore.activeDebate = makeDebate({
        phase: 'closed',
        adaptive_staging: { enabled: true, current_phase: 'concluding', phase_progress: 1, rounds_in_phase: 4, approaching_transition: false },
      });
      render(<DebateWorkspace />);
      expect(screen.queryByTestId('unified-phase-indicator')).toBeNull();
    });
  });

  it('renders ClaimsEditor in edit-claims phase', () => {
    mockStore.activeDebate = makeDebate({ phase: 'edit-claims' });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('claims-editor')).toBeInTheDocument();
  });
});

// ── Back-link to the originating question (t/4693) ────────────

describe('back-link to the originating question', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.debateGenerating = null;
    mockInquiryStore.openFromHistory.mockClear();
    mockTaxStore.setActiveTab.mockClear();
  });
  afterEach(() => { vi.mocked(isDebatePopoutWindow).mockReturnValue(false); });

  it('renders nothing for a non-inquiry-origin debate', () => {
    mockStore.activeDebate = makeDebate({ origin: { mode: 'gui' } });
    render(<DebateWorkspace />);
    expect(screen.queryByText(/From a question/)).toBeNull();
  });

  it('renders nothing for an inquiry-origin debate missing inquiry_id', () => {
    mockStore.activeDebate = makeDebate({ origin: { mode: 'inquiry' } });
    render(<DebateWorkspace />);
    expect(screen.queryByText(/From a question/)).toBeNull();
  });

  it('in the main window: renders a short "View the answer" link naming the question in its accessible name', () => {
    mockStore.activeDebate = makeDebate({
      origin: { mode: 'inquiry', inquiry_id: 'job-42' },
      topic: { original: 'orig', refined: 'refined', final: 'Should AI be regulated?' },
    });
    const { container } = render(<DebateWorkspace />);
    const link = screen.getByRole('button', { name: 'View the answer to: Should AI be regulated?' });
    expect(link).toBeInTheDocument();
    expect(link.textContent).toBe('View the answer');
    expect(container.querySelector('.debate-hdr-from-question')?.textContent).toBe('From a question · View the answer');
    fireEvent.click(link);
    expect(mockTaxStore.setActiveTab).toHaveBeenCalledWith('inquiry');
    expect(mockInquiryStore.openFromHistory).toHaveBeenCalledWith('job-42');
  });

  it("falls back through topic.refined then topic.original for the link's accessible name when topic.final is empty", () => {
    mockStore.activeDebate = makeDebate({
      origin: { mode: 'inquiry', inquiry_id: 'job-42' },
      topic: { original: 'the original question', refined: null, final: '' },
    });
    render(<DebateWorkspace />);
    expect(screen.getByRole('button', { name: 'View the answer to: the original question' })).toBeInTheDocument();
  });

  it('in a pop-out window: renders plain text naming Ask a Question, not a button, and never calls the nav actions', () => {
    vi.mocked(isDebatePopoutWindow).mockReturnValue(true);
    mockStore.activeDebate = makeDebate({
      origin: { mode: 'inquiry', inquiry_id: 'job-42' },
      topic: { original: 'orig', refined: null, final: 'Should AI be regulated?' },
    });
    const { container } = render(<DebateWorkspace />);
    const fromQuestion = container.querySelector('.debate-hdr-from-question');
    expect(fromQuestion?.textContent).toBe('From a question in Ask a Question');
    expect(fromQuestion?.querySelector('em')).toBeNull();
    expect(fromQuestion?.querySelector('button')).toBeNull();
  });

  it('recovers the legacy flat inquiryJobId shape via normalizeDebateOrigin', () => {
    mockStore.activeDebate = makeDebate({
      origin: 'inquiry',
      inquiryJobId: 'legacy-job-7',
      topic: { original: 'orig', refined: null, final: 'Legacy inquiry question' },
    });
    render(<DebateWorkspace />);
    const link = screen.getByRole('button', { name: 'View the answer to: Legacy inquiry question' });
    fireEvent.click(link);
    expect(mockInquiryStore.openFromHistory).toHaveBeenCalledWith('legacy-job-7');
  });
});

// ── Transcript rendering ──────────────────────────────────────

describe('transcript rendering', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.debateGenerating = null;
  });

  it('renders StatementCard for statement-type entries', () => {
    mockStore.activeDebate = makeDebate({
      transcript: [
        { id: 'e1', type: 'statement', content: 'Hello world', speaker: 'accelerationist' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('statement-e1')).toBeInTheDocument();
  });

  it('renders ProbingCard for probing-type entries', () => {
    mockStore.activeDebate = makeDebate({
      transcript: [
        { id: 'e2', type: 'probing', content: 'Probing question', speaker: 'moderator' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('probing-e2')).toBeInTheDocument();
  });

  it('renders FactCheckCard for fact-check-type entries', () => {
    mockStore.activeDebate = makeDebate({
      transcript: [
        { id: 'e3', type: 'fact-check', content: 'Fact check result', speaker: 'moderator' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('factcheck-e3')).toBeInTheDocument();
  });

  it('skips clarification-type entries — renders no card for them', () => {
    mockStore.activeDebate = makeDebate({
      phase: 'debate',
      transcript: [
        { id: 'e4', type: 'clarification', content: 'Clarification content', speaker: 'moderator' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('statement-e4')).toBeNull();
    expect(screen.queryByTestId('probing-e4')).toBeNull();
    expect(screen.queryByTestId('factcheck-e4')).toBeNull();
  });

  it('renders multiple mixed entry types', () => {
    mockStore.activeDebate = makeDebate({
      transcript: [
        { id: 'e1', type: 'statement', content: 'Statement', speaker: 'accelerationist' },
        { id: 'e2', type: 'probing', content: 'Probing', speaker: 'moderator' },
        { id: 'e3', type: 'fact-check', content: 'Fact', speaker: 'moderator' },
        { id: 'e4', type: 'clarification', content: 'Clarification', speaker: 'moderator' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('statement-e1')).toBeInTheDocument();
    expect(screen.getByTestId('probing-e2')).toBeInTheDocument();
    expect(screen.getByTestId('factcheck-e3')).toBeInTheDocument();
    expect(screen.queryByTestId('statement-e4')).toBeNull();
  });

  it('skips system-type entries (housekeeping/phase-transition turns) — renders no card and no content (t/4749)', () => {
    mockStore.activeDebate = makeDebate({
      phase: 'debate',
      transcript: [
        { id: 'e5', type: 'system', content: '[Phase transition] confrontation → argumentation', speaker: 'system' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('statement-e5')).toBeNull();
    expect(screen.queryByText('[Phase transition] confrontation → argumentation')).toBeNull();
  });

  it('t/1678: a card is labelled with the same S number its links use (stored index + 1), and a hidden turn skips its number', () => {
    mockStore.activeDebate = makeDebate({
      transcript: [
        { id: 'e1', type: 'opening', content: 'a', speaker: 'skeptic' },
        { id: 'e2', type: 'system', content: 'hidden', speaker: 'system' },
        { id: 'e3', type: 'statement', content: 'b', speaker: 'safetyist' },
      ],
    });
    render(<DebateWorkspace />);
    expect(screen.getByTestId('statement-e1').getAttribute('data-statement-id')).toBe('S1');
    expect(screen.getByTestId('statement-e3').getAttribute('data-statement-id')).toBe('S3'); // S2 is the hidden turn: labels may jump, links use the same index
    expect(turnLabel(2)).toBe('S3');
  });

  it.each([['generating', 'thinking…'], ['retrying', 'retrying…'], ['error', 'failed']])('t/1678: an opening slot that is %s shows its label first, before the speaker', (status, text) => {
    mockStore.activeDebate = makeDebate({
      transcript: [{ id: 'e1', type: 'opening', status, content: '', speaker: 'skeptic', errorMessage: 'x' }],
    });
    render(<DebateWorkspace />);
    const header = screen.getByText(text).closest('.debate-statement-header') as HTMLElement;
    expect(header.firstElementChild?.classList.contains('stmt-label')).toBe(true);
    expect(header.firstElementChild?.textContent).toBe('Statement S1');
  });

  it('shows generating indicator with speaker label and "thinking..." when debateGenerating is set', () => {
    mockStore.activeDebate = makeDebate();
    mockStore.debateGenerating = 'accelerationist';
    render(<DebateWorkspace />);
    // Scope to the generating indicator: the header's DEBATERS strip (t/2293) also
    // renders POV names, so an unscoped getByText('Accelerationist') is ambiguous.
    // speakerLabel mock: 'accelerationist' → 'Accelerationist'
    const indicator = screen.getByText('thinking...').closest('.debate-generating') as HTMLElement;
    expect(within(indicator).getByText('Accelerationist')).toBeInTheDocument();
  });

  it('does not show generating indicator when debateGenerating is null', () => {
    mockStore.activeDebate = makeDebate();
    mockStore.debateGenerating = null;
    render(<DebateWorkspace />);
    expect(screen.queryByText('thinking...')).toBeNull();
  });

  it('shows empty transcript message when transcript is empty and not generating', () => {
    mockStore.activeDebate = makeDebate({ transcript: [] });
    mockStore.debateGenerating = null;
    render(<DebateWorkspace />);
    expect(screen.getByText(/The debate is ready to begin/)).toBeInTheDocument();
  });

  it('does not show empty transcript message when generating is set', () => {
    mockStore.activeDebate = makeDebate({ transcript: [] });
    mockStore.debateGenerating = 'safetyist';
    render(<DebateWorkspace />);
    expect(screen.queryByText(/The debate is ready to begin/)).toBeNull();
  });
});

// ── Export ────────────────────────────────────────────────────

describe('export (in More, t/1316)', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate();
  });
  const openMore = () => fireEvent.click(screen.getByRole('button', { name: /^More/ }));

  it('no Export button in the header row any more', () => {
    render(<DebateWorkspace onExport={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Export/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Share$/ })).toBeNull();
  });

  it('More has an Export group of the five formats after a separator, then Share', () => {
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<DebateWorkspace onExport={vi.fn()} />);
    openMore();
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(i => i.getAttribute('aria-label') ?? i.textContent)).toEqual([
      'Details', 'Comments', 'Diagnostics', 'Find in debate', 'Export as JSON', 'Export as Markdown (brief)', 'Export as Plain Text', 'Export as PDF', 'Export as Package (ZIP)', 'Share with Community',
    ]);
    expect(within(menu).getByText('Export')).toBeInTheDocument();
    expect(within(menu).getAllByRole('separator').length).toBeGreaterThanOrEqual(1);
  });

  it('without an onExport there is no Export group but Share stays', () => {
    render(<DebateWorkspace />);
    openMore();
    expect(screen.queryByRole('menuitem', { name: /^Export as/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Share with Community' })).toBeInTheDocument();
  });

  it.each([['JSON', 'json'], ['Markdown (brief)', 'markdown'], ['PDF', 'pdf']])('calls onExport with the format when "Export as %s" is chosen, and closes the menu', (label, fmt) => {
    const onExport = vi.fn();
    render(<DebateWorkspace onExport={onExport} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: `Export as ${label}` }));
    expect(onExport).toHaveBeenCalledWith(fmt);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

// ── Find bar ──────────────────────────────────────────────────

describe('find bar', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate();
    bridgeMode.electron = false;
  });
  afterEach(() => { bridgeMode.electron = false; vi.useRealTimers(); });

  const openFromMore = () => {
    fireEvent.click(screen.getByRole('button', { name: /^More/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Find in debate' }));
  };

  it('does not show find bar on initial render', () => {
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-find-bar')).toBeNull();
  });

  it('More > Find in debate opens the bar with the labelled input focused (t/1322)', () => {
    render(<DebateWorkspace />);
    openFromMore();
    const input = screen.getByRole('searchbox', { name: 'Find in debate' });
    expect(input).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Previous match' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next match' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('web: Ctrl+F is left to the browser and does not open the bar (t/1322)', () => {
    const { container } = render(<DebateWorkspace />);
    const ev = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(container.querySelector('.debate-find-bar')).toBeNull();
  });

  it('desktop app: opens find bar on Ctrl+F', () => {
    bridgeMode.electron = true;
    const { container } = render(<DebateWorkspace />);
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    expect(container.querySelector('.debate-find-bar')).toBeTruthy();
  });

  it('desktop app: opens find bar on Meta+F (macOS)', () => {
    bridgeMode.electron = true;
    const { container } = render(<DebateWorkspace />);
    fireEvent.keyDown(document, { key: 'f', metaKey: true });
    expect(container.querySelector('.debate-find-bar')).toBeTruthy();
  });

  it('does not open find bar on plain F key', () => {
    bridgeMode.electron = true;
    const { container } = render(<DebateWorkspace />);
    fireEvent.keyDown(document, { key: 'f' });
    expect(container.querySelector('.debate-find-bar')).toBeNull();
  });

  it('Escape inside the input closes the bar and returns focus to the More button', () => {
    const { container } = render(<DebateWorkspace />);
    openFromMore();
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Find in debate' }), { key: 'Escape' });
    expect(container.querySelector('.debate-find-bar')).toBeNull();
    expect(screen.getByRole('button', { name: /^More/ })).toHaveFocus();
  });

  it('Close closes the bar, and reopening starts empty', () => {
    const { container } = render(<DebateWorkspace />);
    openFromMore();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find in debate' }), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(container.querySelector('.debate-find-bar')).toBeNull();
    openFromMore();
    expect(screen.getByRole('searchbox', { name: 'Find in debate' })).toHaveValue('');
  });

  it('renders find input with placeholder text', () => {
    render(<DebateWorkspace />);
    openFromMore();
    expect(screen.getByPlaceholderText('Find in debate…')).toBeInTheDocument();
  });
});

// ── Selection context menu (t/3382 — touch long-press support) ─

describe('selection context menu', () => {
  const realGetSelection = window.getSelection;

  function mockSelection(text: string) {
    window.getSelection = vi.fn(() => ({
      toString: () => text,
      anchorNode: null,
      rangeCount: 0,
    })) as unknown as typeof window.getSelection;
  }

  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.activeDebate = makeDebate();
  });

  afterEach(() => {
    window.getSelection = realGetSelection;
    vi.useRealTimers();
  });

  it('shows the menu on desktop right-click when text is selected', () => {
    mockSelection('hello world');
    const { container } = render(<DebateWorkspace />);
    fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
    expect(container.querySelector('.debate-context-menu')).toBeTruthy();
  });

  it('does not show the menu on right-click without a selection', () => {
    mockSelection('');
    const { container } = render(<DebateWorkspace />);
    fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
    expect(container.querySelector('.debate-context-menu')).toBeNull();
  });

  it('shows the menu after touchend when a selection survives the release (t/3382)', () => {
    vi.useFakeTimers();
    mockSelection('selected phrase');
    const { container } = render(<DebateWorkspace />);
    fireEvent.touchEnd(container.querySelector('.debate-scroll-content')!, {
      changedTouches: [{ clientX: 50, clientY: 80 }],
    });
    act(() => { vi.advanceTimersByTime(60); });
    expect(container.querySelector('.debate-context-menu')).toBeTruthy();
  });

  it('does not show the menu after touchend with no selection (native scroll/tap)', () => {
    vi.useFakeTimers();
    mockSelection('');
    const { container } = render(<DebateWorkspace />);
    fireEvent.touchEnd(container.querySelector('.debate-scroll-content')!, {
      changedTouches: [{ clientX: 50, clientY: 80 }],
    });
    act(() => { vi.advanceTimersByTime(60); });
    expect(container.querySelector('.debate-context-menu')).toBeNull();
  });

  // t/1231: Fact check (adds an entry) and Add Comment (writes the comments file) are not offered in a read-only session.
  describe('write items in the menu (t/1231)', () => {
    function selectInStatement(): HTMLElement {
      const host = document.createElement('div');
      host.dataset.entryId = 'e-pover';
      host.dataset.isPover = 'true';
      const inner = document.createElement('span');
      host.appendChild(inner);
      document.body.appendChild(host);
      mockSelection('hello world');
      (window.getSelection as unknown as () => { anchorNode: Node | null }) = vi.fn(() => ({ toString: () => 'hello world', anchorNode: inner, rangeCount: 0 })) as never;
      return host;
    }
    it('an editable session, selection in an entry that is not a debater statement: Add Comment is offered, Fact check is not', () => {
      mockStore.communityReadOnly = false;
      const host = selectInStatement();
      host.dataset.isPover = 'false';
      const { container } = render(<DebateWorkspace />);
      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      expect(container.querySelector('.debate-context-menu')).toBeTruthy();
      expect(screen.queryByText('Fact check')).toBeNull();
      expect(screen.getByText('Add Comment')).toBeTruthy();
      host.remove();
    });
    const viewers = [
      { who: 'the owner (personal session)', readOnly: false, sees: true },
      { who: 'a signed-in non-owner (community session)', readOnly: true, sees: false },
      { who: 'an anonymous reader (community session)', readOnly: true, sees: false },
    ];
    for (const v of viewers) {
      it(`${v.who}: Fact check and Add Comment ${v.sees ? 'are' : 'are not'} offered; Explain stays`, () => {
        mockStore.communityReadOnly = v.readOnly;
        const host = selectInStatement();
        const { container } = render(<DebateWorkspace />);
        fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
        expect(container.querySelector('.debate-context-menu')).toBeTruthy();
        expect(!!screen.queryByText('Fact check')).toBe(v.sees);
        expect(!!screen.queryByText('Add Comment')).toBe(v.sees);
        expect(screen.getByText('Explain…')).toBeTruthy();
        mockStore.communityReadOnly = false;
        host.remove();
      });
    }
  });

  // t/4514: right-click "Explain…" routes through the same inline in-app panel the card's
  // "Explain" button uses, via explainRequestBus — not clipboard+browser directly.
  describe('"Explain…"', () => {
    afterEach(() => { mockRequestExplainForSelection.mockClear(); (api.clipboardWriteText as any).mockClear(); (api.openExternal as any).mockClear(); });

    it('when an inline panel is registered for the entry, routes through the bus and does not fall back to Gemini', () => {
      mockRequestExplainForSelection.mockReturnValue(true);
      mockSelection('hello world');
      const { container } = render(<DebateWorkspace />);
      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));

      expect(mockRequestExplainForSelection).toHaveBeenCalledWith('', 'hello world');
      expect(api.clipboardWriteText).not.toHaveBeenCalled();
      expect(api.openExternal).not.toHaveBeenCalled();
      expect(container.querySelector('.debate-context-menu')).toBeNull(); // menu closes either way
    });

    it('falls back to the Gemini escape hatch — copies, shows a visible confirmation, then opens Gemini', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockRequestExplainForSelection.mockReturnValue(false);
      mockSelection('hello world');
      const { container } = render(<DebateWorkspace />);
      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));

      expect(mockRequestExplainForSelection).toHaveBeenCalledWith('', 'hello world');
      expect(api.clipboardWriteText).toHaveBeenCalledWith('EXPLAIN: hello world');

      // t/4645: routed through copyPromptForGemini, same sequence as ExplainPanel's button —
      // a visible, aria-live confirmation appears before Gemini opens, not immediately on copy.
      await vi.waitFor(() => expect(screen.getByText('Prompt copied. Paste it into Gemini.')).toBeInTheDocument());
      expect(screen.getByText('Prompt copied. Paste it into Gemini.').closest('[aria-live="polite"]')).toBeTruthy();
      expect(api.openExternal).not.toHaveBeenCalled();

      act(() => { vi.advanceTimersByTime(3000); });
      expect(api.openExternal).toHaveBeenCalledWith('https://gemini.google.com/app');
      vi.useRealTimers();
    });

    // t/3774: the run row keeps its own status region mounted too, so name the fallback toast's.
    const toastStatus = () => screen.getByTestId('gemini-fallback-status');

    it('does not open Gemini when the clipboard write fails in the fallback path', async () => {
      mockRequestExplainForSelection.mockReturnValue(false);
      (api.clipboardWriteText as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
      mockSelection('hello world');
      const { container } = render(<DebateWorkspace />);
      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));

      expect(api.clipboardWriteText).toHaveBeenCalledWith('EXPLAIN: hello world');
      await waitFor(() => expect(toastStatus()).toBeInTheDocument());
      expect(toastStatus().textContent).toMatch(/couldn't copy/i);
      expect(api.openExternal).not.toHaveBeenCalled();
    });

    it('keeps the fallback status region mounted across the toast appearing and clearing (t/4645 a11y)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockRequestExplainForSelection.mockReturnValue(false);
      mockSelection('hello world');
      const { container } = render(<DebateWorkspace />);

      // Present before the fallback ever runs — SR tools need the region to already exist,
      // not appear already filled, or they often miss the announcement.
      const region = toastStatus();
      expect(region).toBeInTheDocument();
      expect(region.getAttribute('role')).toBe('status');
      expect(region.textContent).toBe('');

      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));
      await vi.waitFor(() => expect(toastStatus().textContent).toBe('Prompt copied. Paste it into Gemini.'));
      expect(toastStatus()).toBe(region); // same node — only text/class toggled

      act(() => { vi.advanceTimersByTime(3000); });
      expect(toastStatus()).toBe(region);
      expect(toastStatus().textContent).toBe('');
      vi.useRealTimers();
    });

    it('a double trigger within the confirmation window opens Gemini only once (t/4645)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockRequestExplainForSelection.mockReturnValue(false);
      mockSelection('hello world');
      const { container } = render(<DebateWorkspace />);

      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));
      await vi.waitFor(() => expect(api.clipboardWriteText).toHaveBeenCalledTimes(1));

      act(() => { vi.advanceTimersByTime(1000); }); // still within the confirmation window
      fireEvent.contextMenu(container.querySelector('.debate-scroll-content')!);
      fireEvent.click(screen.getByText('Explain…'));
      await vi.waitFor(() => expect(api.clipboardWriteText).toHaveBeenCalledTimes(2));

      act(() => { vi.advanceTimersByTime(3000); });
      expect(api.openExternal).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });
  });
});

// ── Remote driver overlay (t/1077) ──────────────────────────

describe('remote driver overlay', () => {
  beforeEach(() => {
    mockStore.debateLoading = false;
    mockStore.debateGenerating = null;
    mockStore.driverIsRemote = false;
    mockStore.activeDebate = makeDebate({ phase: 'debate' });
  });

  it('does not show remote overlay when driverIsRemote is false', () => {
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-remote-overlay')).toBeNull();
  });

  it('shows remote overlay when driverIsRemote is true', () => {
    mockStore.driverIsRemote = true;
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-remote-overlay')).toBeTruthy();
    expect(screen.getByText(/Debate running in popout window/)).toBeInTheDocument();
  });

  it('hides DebateActions when driverIsRemote is true', () => {
    mockStore.driverIsRemote = true;
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('debate-actions')).toBeNull();
  });

  it('hides ClarificationActions when driverIsRemote is true during clarification phase', () => {
    mockStore.driverIsRemote = true;
    mockStore.activeDebate = makeDebate({ phase: 'clarification', transcript: [] });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('clarification-actions')).toBeNull();
  });

  it('hides OpeningActions when driverIsRemote is true during opening phase', () => {
    mockStore.driverIsRemote = true;
    mockStore.activeDebate = makeDebate({ phase: 'opening' });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('opening-actions')).toBeNull();
  });

  it('shows DebateActions again when driverIsRemote becomes false', () => {
    mockStore.driverIsRemote = false;
    render(<DebateWorkspace />);
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
    expect(screen.queryByText(/Debate running in popout window/)).toBeNull();
  });

  it('markAsPopout resets driverIsRemote to false (t/1274)', () => {
    mockStore.driverIsRemote = true;
    mockMarkAsPopout();
    expect(mockStore.driverIsRemote).toBe(false);
  });

  it('does not show remote overlay after markAsPopout even if driverIsRemote was set (t/1274)', () => {
    mockStore.driverIsRemote = true;
    mockMarkAsPopout();
    const { container } = render(<DebateWorkspace />);
    expect(container.querySelector('.debate-remote-overlay')).toBeNull();
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
  });
});

describe('chat navigate (t/1663)', () => {
  it('a chat command to an entry scrolls the pane to it (nearest) through scrollWithin, never the page', () => {
    mockStore.activeDebate = makeDebate();
    const pane = document.createElement('div'); pane.className = 'debate-scroll-content';
    const target = document.createElement('div'); target.id = 'debate-entry-e9';
    pane.append(target); document.body.append(pane);
    const scrollTo = vi.fn(); pane.scrollTo = scrollTo as never;
    const intoView = vi.fn(); target.scrollIntoView = intoView;
    Object.defineProperty(pane, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(pane, 'scrollHeight', { value: 3000, configurable: true });
    const box = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    pane.getBoundingClientRect = box(0, 300); target.getBoundingClientRect = box(900, 40); // below the view: align its bottom edge
    render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: 'Debate Chat' }));
    expect(chatNav.onNavigate).toBeTypeOf('function');
    act(() => chatNav.onNavigate?.({ entry: 'e9' }));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 640 })); // 900 + 40 - 300
    expect(intoView).not.toHaveBeenCalled();
    pane.remove();
  });
});

describe('no debate chat for a Test my draft debate (t/3818)', () => {
  it('shows the draft page instead, with no chat: chat would send the text past the chosen company', () => {
    mockStore.activeDebate = makeDebate();
    const { rerender } = render(<DebateWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: 'Debate Chat' }));
    expect(screen.getByTestId('diag-chat')).toBeTruthy();
    mockStore.activeDebate = { ...makeDebate(), draft_test: { parts: [], agenda: [] } };
    rerender(<DebateWorkspace />);
    expect(screen.getByTestId('draft-page')).toBeTruthy();
    expect(screen.queryByTestId('diag-chat')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Debate Chat' })).toBeNull();
  });
});

describe('a draft debate on the website without your own key (t/3859)', () => {
  beforeEach(() => { mockStore.debateLoading = false; vi.stubEnv('VITE_TARGET', 'web'); });
  afterEach(() => vi.unstubAllEnvs());

  it('shows the reason where the run controls are', () => {
    mockStore.activeDebate = makeDebate({ use: 'test_draft' });
    render(<DebateWorkspace />);
    expect(screen.queryByTestId('debate-actions')).toBeNull();
    expect(screen.getByText(/To run this draft, add your own AI key/)).toBeInTheDocument();
  });

  it('gives the draft page the reason, which turns its run buttons off', () => {
    mockStore.activeDebate = { ...makeDebate({ use: 'test_draft' }), draft_test: { parts: [], agenda: [] } };
    render(<DebateWorkspace />);
    expect(screen.getByTestId('draft-page').textContent).toMatch(/To run this draft, add your own AI key/);
  });

  it('keeps the run controls of any other debate', () => {
    mockStore.activeDebate = makeDebate();
    render(<DebateWorkspace />);
    expect(screen.getByTestId('debate-actions')).toBeInTheDocument();
  });
});
