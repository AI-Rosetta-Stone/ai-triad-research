// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1192 (TL p/10#616, Quality's gap 2): the 'You are viewing an example' bar must render when DebateTab shows the featured
// community debate in the desktop (table-mode) layout, which is where it was missing on staging. Scaffold copied from
// DebateTab.communityInPlace.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { registerRun, __resetRunningSignalForTest } from '../../navigation/runningSignal';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })),
});

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

const OWN_DEBATE = { id: 'own-1', title: 'My running debate', transcript: [] };
const COMMUNITY_SESSION = { id: 'deb-any-1382', title: 'A community debate', transcript: [], phase: 'closed' };

vi.mock('../../hooks/useDebateStore', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>(() => ({}));
  const reset = () => store.setState({
    sessions: [],
    sessionsLoading: false,
    loadSessions: vi.fn().mockResolvedValue(undefined),
    activeDebateId: null,
    activeDebate: null,
    debateGenerating: null,
    communityReadOnly: false,
    loadDebate: vi.fn(),
    deleteDebate: vi.fn(),
    renameDebate: vi.fn(),
    setActiveCommunityDebate: vi.fn(), // t/4888 (#4587): DebateTab publishes the open community debate for placeOf
    loadDebateFromData: vi.fn((raw: { id: string }) => store.setState({ activeDebate: raw, activeDebateId: raw.id, communityReadOnly: true })),
  }, true);
  reset();
  return { useDebateStore: Object.assign(store, { __reset: reset }) };
});
import { useDebateStore } from '../../hooks/useDebateStore';
const debateStore = useDebateStore as unknown as {
  setState: (s: Record<string, unknown>) => void;
  getState: () => Record<string, unknown>;
  __reset: () => void;
};

const COMMUNITY_DEBATE = {
  id: 'deb-any-1382', title: 'A community debate', created_at: '2026-01-01', updated_at: '2026-01-01',
  community_metadata: { submitted_by_display: 'Ada', submitted_at: '2026-10-28T15:25:00Z', approved_at: '2026-10-28T15:25:00Z', original_id: 'x' },
};

vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: () => ({ debates: [COMMUNITY_DEBATE], loading: false, fetchDebates: vi.fn().mockResolvedValue(undefined), copyItem: vi.fn() }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => ({ toolbarPanel: null }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const bridge = vi.hoisted(() => ({
  loadCommunityDebateSession: vi.fn(),
  exportDebateToFile: vi.fn().mockResolvedValue({ cancelled: false, filePath: '/tmp/x.json' }),
}));
vi.mock('@bridge', () => ({
  api: {
    getDebateQuotaStatus: vi.fn(),
    openDebateWindow: vi.fn(),
    loadDebateSession: vi.fn(),
    loadCommunityDebateSession: bridge.loadCommunityDebateSession,
    submitToCommunity: vi.fn(),
    exportDebateToFile: bridge.exportDebateToFile,
    openExternal: vi.fn(),
  },
  isElectronMode: () => false,
}));

vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: () => null }));
vi.mock('../debate-workspace', () => ({
  DebateWorkspace: ({ onExport }: { onExport: (f?: string) => void }) => (
    <div data-testid="workspace"><button type="button" onClick={() => onExport('json')}>Export</button></div>
  ),
}));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => null }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({ ToolbarPaneRenderer: () => null, isFullWidthPanel: () => false, PhoneToolClose: () => null }));
vi.mock('../shared/LineageDetailView', () => ({ LineageDetailView: () => null }));
vi.mock('../analysis/ParameterHistoryPanel', () => ({ ParameterHistoryPanel: () => null }));

import { DebateTab } from './DebateTab';

import { usePreferencesStore } from '../../store/preferencesStore';
import { clearOpenedFromHome } from '../homeReplay';

import { topicWrapper } from '../../topic/testing';
// t/2778: DebateTab reads useTopic() (an export's camps), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

describe('DebateTab — the Home example bar on the featured community debate (t/1192)', () => {
  const originalUserAgent = navigator.userAgent;
  const open = async () => {
    const user = userEvent.setup();
    render(<DebateTab />);
    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    await user.click(await screen.findByText('A community debate'));
  };

  beforeEach(() => {
    window.location.hash = '';
    sessionStorage.clear();
    clearOpenedFromHome();
    usePreferencesStore.setState({ viewMode: 'advanced' });
    debateStore.__reset();
    __resetRunningSignalForTest();
    bridge.loadCommunityDebateSession.mockReset().mockResolvedValue(COMMUNITY_SESSION);
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true });
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true });
    __resetRunningSignalForTest();
  });

  it('shows the bar in the desktop layout when the URL carries from=home', async () => {
    window.history.replaceState(null, '', '/debate/deb-any-1382?community=1&from=home');
    await open();
    expect(await screen.findByRole('note')).toHaveTextContent('You are viewing an example');
  });

  it('t/1382 (desktop): shows the bar on the reader\'s own (local) debate opened from Home', async () => {
    window.history.replaceState(null, '', '/debate/own-1?from=home');
    debateStore.setState({ activeDebate: OWN_DEBATE, activeDebateId: 'own-1', sessions: [OWN_DEBATE] });
    render(<DebateTab />);
    expect(await screen.findByRole('note')).toHaveTextContent('You are viewing an example');
  });

  it('t/1382 (desktop): no bar on a local debate opened without the Home flag', async () => {
    window.history.replaceState(null, '', '/debate/own-1');
    debateStore.setState({ activeDebate: OWN_DEBATE, activeDebateId: 'own-1', sessions: [OWN_DEBATE] });
    render(<DebateTab />);
    await waitFor(() => expect(screen.queryByTestId('workspace') ?? document.querySelector('.debate-tab-table-detail, .detail-panel')).not.toBeNull());
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows no bar when the reader opens the same debate from the library (no flag)', async () => {
    window.history.replaceState(null, '', '/debate');
    await open();
    await waitFor(() => expect(document.querySelector('.community-debate-in-place')).not.toBeNull());
    expect(screen.queryByRole('note')).toBeNull();
  });
});
