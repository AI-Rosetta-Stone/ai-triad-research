// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3929: typed, unsent text survives the screen crossing the phone width, in both directions.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

let width = 'desktop';
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => width }));

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));

let debateStoreState: Record<string, unknown>;
const mockLoadDebate = vi.hoisted(() => vi.fn());
// t/4888#3: asserting this is NEVER called is the regression guard — DebateTab used to null
// activeDebate/activeDebateId here on a Community open, risking a round in flight.
const mockDebateStoreSetState = vi.hoisted(() => vi.fn());

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(debateStoreState),
    { getState: () => debateStoreState, setState: mockDebateStoreSetState },
  ),
}));

let communityDebatesState: Array<{ id: string; title: string }>;
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: () => ({ debates: communityDebatesState, loading: false, fetchDebates: vi.fn().mockResolvedValue(undefined), copyItem: vi.fn() }),
}));

// A minimal stand-in exposing exactly what DebateTab wires to it — the real LibraryListPage's
// own My/Community tab gating isn't under test here (mirrors ChatTab.inPlaceOpen.test.tsx).
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ myRows, onOpenMy, communityRows, onOpenCommunity, intro, config }: {
    myRows: { id: string; title: string }[]; onOpenMy: (id: string) => void;
    communityRows?: { id: string }[]; onOpenCommunity?: (id: string) => void;
    intro?: React.ReactNode;
    config?: { newLabel: string; onNew?: () => void };
  }) => (
    <div data-testid="library-list-page">
      {config?.onNew && <button onClick={config.onNew}>{config.newLabel}</button>}
      {intro}
      {myRows.map(row => (
        <button key={row.id} data-testid={`row-${row.id}`} onClick={() => onOpenMy(row.id)}>
          {row.title}
        </button>
      ))}
      {(communityRows ?? []).map(row => (
        <button key={row.id} data-testid={`community-row-${row.id}`} onClick={() => onOpenCommunity?.(row.id)}>
          {row.id}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => ({ toolbarPanel: null }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('../../store/preferencesStore', () => ({ usePreferencesStore: () => 'full' }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const mockOpenDebateWindow = vi.hoisted(() => vi.fn().mockResolvedValue({ atCap: false }));
vi.mock('@bridge', () => ({
  api: {
    getDebateQuotaStatus: vi.fn().mockResolvedValue({ allowed: true, current: 0, limit: 5 }),
    openDebateWindow: mockOpenDebateWindow,
    loadDebateSession: vi.fn(),
    loadCommunityDebateSession: vi.fn().mockResolvedValue({ found: false }),
    submitToCommunity: vi.fn(),
    exportDebateToFile: vi.fn(),
    openExternal: vi.fn(),
  },
  isElectronMode: () => false,
}));

const mockNewDebateDialog = vi.hoisted(() => vi.fn(() => null));
vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: (props: unknown) => mockNewDebateDialog(props) }));
vi.mock('../debate-workspace', () => ({
  DebateWorkspace: () => <div className="debate-workspace-row"><input aria-label="question" defaultValue="" /></div>,
}));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => null }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({
  ToolbarPaneRenderer: () => null,
  isFullWidthPanel: () => false,
  PhoneToolClose: () => null,
}));
vi.mock('../shared/LineageDetailView', () => ({ LineageDetailView: () => null }));
vi.mock('../analysis/ParameterHistoryPanel', () => ({ ParameterHistoryPanel: () => null }));
vi.mock('./DebateBriefExports', () => ({
  useDebateBriefExports: () => ({ openBrief: vi.fn(), node: null }),
  useRowBriefExport: () => ({ openRowBrief: vi.fn(), rowBriefNode: null }),
}));
vi.mock('./ExportDropdown', () => ({ ExportDropdown: () => null }));

import { DebateTab } from './DebateTab';
import { keptDebateId } from './KeptWorkspace';

import { topicWrapper } from '../../topic/testing';
// t/2778: DebateTab reads useTopic() (an export's camps), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'debate-1',
    title: 'Test Debate',
    phase: 'debate',
    turn_count: 3,
    model: 'gemini-flash-lite-latest',
    updated_at: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    topic: { original: 'AI governance', refined: null, final: 'AI governance' },
    active_povers: ['accelerationist', 'safetyist'],
    source_type: 'topic',
    transcript: [],
    ...overrides,
  };
}


describe('DebateTab when the screen crosses the phone width (t/3929)', () => {
  const state = (open: ReturnType<typeof makeSession>) => ({
    sessions: [makeSession()], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
    activeDebateId: open.id, activeDebate: open, loadDebate: mockLoadDebate, deleteDebate: vi.fn(), renameDebate: vi.fn(),
    setActiveCommunityDebate: vi.fn(), closeCommunityDebateSignal: 0, pendingOpenCommunityId: null, clearPendingOpenCommunity: vi.fn(),
  });
  beforeEach(() => { communityDebatesState = []; debateStoreState = state(makeSession()); try { localStorage.clear(); } catch { /* jsdom always has localStorage in this suite */ } });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  const box = () => screen.getByLabelText<HTMLInputElement>('question');

  it.each([['desktop', 'phone'], ['phone', 'desktop']])('keeps what was typed from %s to %s and back', async (from, to) => {
    width = from;
    const { container, rerender } = render(<DebateTab />);
    fireEvent.change(await screen.findByLabelText('question'), { target: { value: 'why?' } });

    for (const next of [to, from]) {
      width = next;
      rerender(<DebateTab />);
      expect(box().value).toBe('why?');
      expect(screen.getAllByLabelText('question')).toHaveLength(1);
      // t/878: the open debate stays open, in the pane this width shows.
      expect(container.querySelector(next === 'phone' ? '.detail-panel' : '.debate-tab-table-detail')!.contains(box())).toBe(true);
    }
  });

  it('does not carry the text into another debate', async () => {
    width = 'desktop';
    const { rerender } = render(<DebateTab />);
    fireEvent.change(await screen.findByLabelText('question'), { target: { value: 'why?' } });

    debateStoreState = state(makeSession({ id: 'debate-2' }));
    rerender(<DebateTab />);
    expect(box().value).toBe('');
  });
});

// A pane that shows something else must keep no workspace: it would run its effects out of sight.
describe('keptDebateId (t/3929)', () => {
  const open = { toolbarPanel: null, isPhone: false, listCollapsed: false, lastOpenedVariant: 'my' as const, selectedCommunityDebate: null, activeDebate: { id: 'debate-1' } };

  it('keeps the open debate', () => expect(keptDebateId(open)).toBe('debate-1'));

  it.each([
    ['a community debate is showing', { lastOpenedVariant: 'community' as const, selectedCommunityDebate: { id: 'cd-1' } }],
    ['a tool panel is open', { toolbarPanel: 'search' }],
    ['a tool panel is open on a phone', { toolbarPanel: 'search', isPhone: true }],
    ['the list is collapsed on a wide screen', { listCollapsed: true }],
  ])('keeps none while %s', (_, change) => expect(keptDebateId({ ...open, ...change })).toBeUndefined());
});
