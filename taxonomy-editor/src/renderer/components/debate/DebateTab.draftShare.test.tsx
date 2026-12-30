// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3811: the My row's Share. The list row carries no `use`, so the loaded debate is checked. Scaffold from DebateTab.debateTopic.test.tsx.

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
const shared = vi.hoisted(() => vi.fn());
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ myRows, onOpenMy, communityRows, onOpenCommunity, intro, config }: {
    myRows: { id: string; title: string }[]; onOpenMy: (id: string) => void;
    communityRows?: { id: string }[]; onOpenCommunity?: (id: string) => void;
    intro?: React.ReactNode;
    config?: { newLabel: string; onNew?: () => void; onShare?: (row: { id: string; title: string }) => Promise<boolean | string> };
  }) => (
    <div data-testid="library-list-page">
      <button onClick={() => { void config?.onShare?.(myRows[0]).then(shared); }}>share first row</button>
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
// t/3055: the submit dialog is answered at once.
vi.mock('../shared/debateSubmit', async orig => ({ ...await orig<object>(), askDebateSubmit: async () => ({}), hasDebateDiagnostics: () => false }));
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
  DebateWorkspace: ({ onDebateTopic }: { onDebateTopic?: (topic: string) => void }) => (
    <div data-testid="debate-workspace">
      {onDebateTopic && <button onClick={() => onDebateTopic('What would settle the licensing dispute?')}>Debate this question</button>}
    </div>
  ),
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
import { DRAFT_NOT_SHARED } from '../../lib/draftShare';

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


describe('sharing a debate from the My row (t/3811)', () => {
  beforeEach(() => {
    const session = makeSession();
    debateStoreState = {
      sessions: [session], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
      activeDebateId: null, activeDebate: null, loadDebate: mockLoadDebate, deleteDebate: vi.fn(), renameDebate: vi.fn(),
      setActiveCommunityDebate: vi.fn(), closeCommunityDebateSignal: 0, pendingOpenCommunityId: null, clearPendingOpenCommunity: vi.fn(),
    };
    communityDebatesState = [];
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  async function shareRow(full: Record<string, unknown>) {
    const { api } = await import('@bridge');
    vi.mocked(api.loadDebateSession).mockResolvedValue(full as never);
    vi.mocked(api.submitToCommunity).mockResolvedValue({ submissionId: 'sub-1' } as never);
    render(<DebateTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'share first row' }));
    await vi.waitFor(() => expect(shared).toHaveBeenCalled());
    return api.submitToCommunity;
  }

  it('sends nothing for a Test my draft debate and says why', async () => {
    const submit = await shareRow(makeSession({ use: 'test_draft' }));
    expect(submit).not.toHaveBeenCalled();
    expect(shared).toHaveBeenCalledWith(DRAFT_NOT_SHARED);
  });

  it('still shares an ordinary debate', async () => {
    const submit = await shareRow(makeSession());
    expect(submit).toHaveBeenCalledTimes(1);
    expect(shared).toHaveBeenCalledWith(true);
  });
});
