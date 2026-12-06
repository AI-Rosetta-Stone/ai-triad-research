// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4625: per-statement view-mode toggle — Text | Why | How. "Analysis" is a label-only rename
// to "How" (tier id stays `analysis`); "Why" is a new mode showing the statement's BDI
// grounding. Real ./utils (modeOfTier, TIER_LABELS, META_TIERS) is used — not mocked — since
// that is exactly the logic under test.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const debateState = {
  activeDebate: { transcript: [], speaker_models: {} } as Record<string, unknown>,
  responseLength: 'detailed',
  defaultDisplayTier: undefined as string | undefined,
  setEntryDisplayTier: vi.fn(),
  askQuestion: vi.fn(),
  debateGenerating: null,
  diagnosticsEnabled: false,
  toggleDiagnostics: vi.fn(),
  selectDiagEntry: vi.fn(),
  deleteTranscriptEntries: vi.fn(),
};

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: (s: typeof debateState) => unknown) => selector(debateState),
    { getState: () => debateState },
  ),
}));

vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));

const mockFlags: Record<string, boolean> = {};
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags[name] ?? false,
}));

vi.mock('../../hooks/useCommentStore', () => ({
  COMMENT_TYPE_META: {},
  useCommentStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      commentsFile: null,
      filters: { types: new Set(), authors: new Set(), searchText: '', showResolved: true },
      focusedCommentId: null,
      focusComment: vi.fn(),
      setSidebarOpen: vi.fn(),
      toggleSidebar: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector({}),
    { getState: () => ({ policyRegistry: null }) },
  ),
}));
vi.mock('@bridge', () => ({
  api: { focusNodeInMainWindow: vi.fn(), clipboardWriteText: vi.fn(), openExternal: vi.fn() },
}));

vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => <div data-testid="vocab-terms-view" /> }));
vi.mock('./TaxonomyRefs', () => ({
  TaxonomyRefsSection: () => <div data-testid="taxonomy-refs" />,
  BdiGroundingView: ({ collapsibleGroups }: { collapsibleGroups?: boolean }) => <div data-testid="bdi-grounding-view" data-collapsible={String(!!collapsibleGroups)} />,
}));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {}, extractLineageNames: () => [] }));
vi.mock('../../utils/vocabularyAnnotations', () => ({ getDebateMarkdownComponents: () => ({}) }));

import { StatementCard } from './StatementCard';
import type { TranscriptEntry } from '@lib/debate/types';

function makeEntry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    id: 'e1',
    timestamp: '2026-01-01T00:00:00Z',
    type: 'statement',
    speaker: 'accelerationist',
    content: 'One two three four five.',
    taxonomy_refs: [],
    display_tier: 'detailed',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  debateState.defaultDisplayTier = undefined;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

describe('StatementCard view-mode toggle — Text | Why | How (t/4625)', () => {
  it('shows Statement, Why and How — never Text or Analysis (t/701 §4)', () => {
    render(<StatementCard entry={makeEntry()} />);
    expect(screen.getByRole('radio', { name: 'Statement' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Text' })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Why' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'How' })).toBeInTheDocument();
    expect(screen.queryByText('Analysis')).not.toBeInTheDocument();
  });

  it('clicking Why sets this entry\'s display tier to why (AC1/AC2)', async () => {
    const user = userEvent.setup();
    render(<StatementCard entry={makeEntry()} />);
    await user.click(screen.getByRole('radio', { name: 'Why' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'why');
  });

  it('clicking How still sets the reasoning tier (label-only rename, AC1)', async () => {
    const user = userEvent.setup();
    render(<StatementCard entry={makeEntry()} />);
    await user.click(screen.getByRole('radio', { name: 'How' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'reasoning');
  });

  it('when display_tier is why, marks Why active and renders BdiGroundingView in the body (AC2)', () => {
    // Note: the footer's TaxonomyRefsSection (Explain button + caveats) still renders alongside
    // it — unlike 'reasoning', 'why' doesn't suppress the footer, since its simplified body view
    // has no Explain/caveats affordance of its own. (The footer's own BDI section was removed as
    // redundant with this always-visible Why tab, t/4625#10.)
    render(<StatementCard entry={makeEntry({ display_tier: 'why' })} />);
    expect(screen.getByRole('radio', { name: 'Why' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('bdi-grounding-view')).toBeInTheDocument();
    // t/1369: the debate Why tab's groups are collapsible (closed by default).
    expect(screen.getByTestId('bdi-grounding-view').getAttribute('data-collapsible')).toBe('true');
  });

  it('an old saved entry with display_tier reasoning (pre-t/4625) still marks How active, not Why (AC4)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    expect(screen.getByRole('radio', { name: 'How' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Why' })).toHaveAttribute('aria-checked', 'false');
  });

  it('an entry with no display_tier override and no global default falls back to Statement (AC4)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: undefined })} />);
    expect(screen.getByRole('radio', { name: 'Statement' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Why panel: BDI | Vocabulary tabs', () => {
  const withVocab = { metadata: { vocabulary_resolutions: [{ term: 'alignment', standardized: 'saf-alignment' }] } } as Partial<TranscriptEntry>;

  it('shows BDI and Vocabulary tabs when the statement has resolved terms', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'why', ...withVocab })} />);
    expect(screen.getByRole('tab', { name: 'BDI' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Vocabulary' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('bdi-grounding-view')).toBeInTheDocument();
  });

  it('without vocabulary terms the tabs are BDI and Intellectual Lineage, no Vocabulary (t/1321)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'why' })} />);
    expect(screen.getAllByRole('tab').map(t => t.getAttribute('aria-label') ?? t.textContent)).toEqual(['BDI', 'Intellectual Lineage']);
    // t/1321: under 500px the visible label is the short 'Lineage'; the accessible name stays the full one
    expect(screen.getByRole('tab', { name: 'Intellectual Lineage' }).querySelector('.debate-why-tab-short')?.textContent).toBe('Lineage');
    expect(screen.queryByRole('tab', { name: 'Vocabulary' })).not.toBeInTheDocument();
    expect(screen.getByTestId('bdi-grounding-view')).toBeInTheDocument();
  });

  it('clicking Vocabulary sets the entry tier to terms', async () => {
    const user = userEvent.setup();
    render(<StatementCard entry={makeEntry({ display_tier: 'why', ...withVocab })} />);
    await user.click(screen.getByRole('tab', { name: 'Vocabulary' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'terms');
  });

  it('ArrowRight from BDI moves to Vocabulary', async () => {
    const user = userEvent.setup();
    render(<StatementCard entry={makeEntry({ display_tier: 'why', ...withVocab })} />);
    screen.getByRole('tab', { name: 'BDI' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(debateState.setEntryDisplayTier).toHaveBeenCalledWith('e1', 'terms');
  });

  it('a saved terms override opens on Why → Vocabulary and renders the terms view', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'terms', ...withVocab })} />);
    expect(screen.getByRole('radio', { name: 'Why' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('tab', { name: 'Vocabulary' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('vocab-terms-view')).toBeInTheDocument();
  });

  it('a stale terms override on a statement with no terms falls back to BDI', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'terms' })} />);
    expect(screen.getByTestId('bdi-grounding-view')).toBeInTheDocument();
    expect(screen.queryByTestId('vocab-terms-view')).not.toBeInTheDocument();
  });

  it('Why is a plain mode button: no value dropdown in the header, tabs carry the choice (t/4904#2)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'why', ...withVocab })} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Vocabulary' })).toBeInTheDocument();
  });

  it('no header dropdown in any mode: How sub-views are tabs in the pane (t/1318); Statement has no length dropdown (t/701 §2)', () => {
    const { unmount } = render(<StatementCard entry={makeEntry({ display_tier: 'detailed' })} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    unmount();
    render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'How view' })).toBeInTheDocument();
  });

  it('t/643: How no longer offers Convergence, and clicking How still lands on Reasoning', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    const tabs = screen.getAllByRole('tab').map(t => t.textContent);
    expect(tabs.some(l => /convergence/i.test(l ?? ''))).toBe(false);
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
    unmount();
    render(<StatementCard entry={makeEntry({ display_tier: 'detailed' })} />);
    await user.click(screen.getByRole('radio', { name: 'How' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenLastCalledWith('e1', 'reasoning');
  });

  it('t/697: a statement saved on Convergence opens on Reasoning, and Convergence is not offered', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'convergence' })} />);
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab').some(t => /conv/i.test(t.textContent ?? ''))).toBe(false);
    expect(screen.getByRole('radio', { name: 'How' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('No convergence data for this turn.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Help: convergence signals/)).not.toBeInTheDocument();
  });

  it('t/697: a saved global default of Convergence also opens statements on Reasoning', () => {
    debateState.defaultDisplayTier = 'convergence';
    render(<StatementCard entry={makeEntry({ display_tier: undefined })} />);
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
  });

  it('How no longer offers Vocabulary or Lineage: two tabs, Plan and Claims (t/1318, Design p/14#308)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'reasoning', ...withVocab })} />);
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Plan', 'Claims']);
  });
});

describe('How panel: Plan | Claims tabs (t/1318)', () => {
  const withClaims = () => {
    debateState.activeDebate = {
      transcript: [],
      speaker_models: {},
      argument_network: {
        nodes: [
          { id: 'AN-1', text: 'a', source_entry_id: 'e1' },
          { id: 'AN-2', text: 'b', source_entry_id: 'e1' },
          { id: 'AN-3', text: 'c', source_entry_id: 'other' },
        ],
        edges: [],
      },
    } as never;
  };
  afterEach(() => { debateState.activeDebate = { transcript: [], speaker_models: {} }; });

  it("labels Claims with this statement's claim count, and a bare Claims when it has none", () => {
    const { unmount } = render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    expect(screen.getByRole('tab', { name: 'Claims' })).toBeInTheDocument();
    unmount();
    withClaims();
    render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    expect(screen.getByRole('tab', { name: 'Claims (2)' })).toBeInTheDocument();
  });

  it('pairs the selected tab with a labelled tab panel, and the Claims tab shows the claims view', () => {
    const { unmount } = render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    const plan = screen.getByRole('tab', { name: 'Plan' });
    const panel = screen.getByRole('tabpanel');
    expect(plan.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(plan.id);
    expect(plan).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'Claims' })).toHaveAttribute('tabindex', '-1');
    unmount();
    render(<StatementCard entry={makeEntry({ display_tier: 'claims' })} />);
    expect(screen.getByRole('tab', { name: 'Claims' })).toHaveAttribute('aria-selected', 'true');
    // the Claims tab holds the claim cards (StatementHowLayout part=claims); with no argument network yet it says so
    expect(screen.getByRole('tabpanel')).toHaveTextContent('No argument network yet');
  });

  // t/1363 (Quality survivor on #6095): with a real argument network the card wires part=claims to the Claims tab and
  // part=plan to the Plan tab (the empty-state test above cannot tell them apart: both parts show 'No argument network yet').
  it('the Claims tab shows the claim cards and no plan; the Plan tab shows the plan and no claim cards', () => {
    withClaims();
    const metadata = { move_types: [{ move: 'DISTINGUISH', detail: 'd' }] };
    const claims = render(<StatementCard entry={makeEntry({ display_tier: 'claims', metadata })} />);
    expect(claims.container.querySelector('.sh-claims')).not.toBeNull();
    expect(claims.container.querySelector('.sh-moves')).toBeNull();
    claims.unmount();
    const plan = render(<StatementCard entry={makeEntry({ display_tier: 'reasoning', metadata })} />);
    expect(plan.container.querySelector('.sh-moves')).not.toBeNull();
    expect(plan.container.querySelector('.sh-claims')).toBeNull();
  });

  it('clicking Claims sets the claims tier; arrows, Home and End move between the tabs', async () => {
    const user = userEvent.setup();
    render(<StatementCard entry={makeEntry({ display_tier: 'reasoning' })} />);
    await user.click(screen.getByRole('tab', { name: 'Claims' }));
    expect(debateState.setEntryDisplayTier).toHaveBeenLastCalledWith('e1', 'claims');
    screen.getByRole('tab', { name: 'Plan' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(debateState.setEntryDisplayTier).toHaveBeenLastCalledWith('e1', 'claims');
    expect(screen.getByRole('tab', { name: 'Claims' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Claims' })).toHaveFocus();
  });

  it('a card on the old Lineage tier now shows the Why view with Intellectual Lineage selected (t/1321)', () => {
    render(<StatementCard entry={makeEntry({ display_tier: 'lineage' })} />);
    expect(screen.queryByRole('tab', { name: 'Plan' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Intellectual Lineage' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('No intellectual lineage recorded for this statement.')).toBeInTheDocument();
  });
});
