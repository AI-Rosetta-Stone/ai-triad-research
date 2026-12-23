// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2137: a click on a Featured debate card (Home) -> goToPath(BUILTIN_AI_CONTEXT, '/debate/:id?community=1&from=home'). With the REAL DebateTab, real
// stores, real route restore and the real nav subscriber, the history must end on the debate, not on the Debate library.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render as rtlRender, cleanup, act } from '@testing-library/react';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));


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

vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('../../store/preferencesStore', () => ({ usePreferencesStore: () => 'full' }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const mockOpenDebateWindow = vi.hoisted(() => vi.fn().mockResolvedValue({ atCap: false }));
vi.mock('@bridge', () => ({
  api: {
    trackEvent: vi.fn(),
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

vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: () => null }));
vi.mock('../debate-workspace', () => ({ DebateWorkspace: ({ onExport }: { onExport?: (format?: string) => void; exportStatus?: string | null }) => <div data-testid="debate-workspace">Debate Workspace</div> }));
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
import { MemoryHistory } from '../../navigation/navHistory';
import { installNavSubscriber } from '../../navigation/subscriber';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { goToPath } from '../../navigation/restore';
import { __resetToolMemoryForTest, recordPlace } from '../../navigation/toolMemory';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useChatStore } from '../../hooks/useChatStore';
import { useOpEdStore } from '../../hooks/useOpEdStore';
import { useInquiryStore } from '../../hooks/useInquiryStore';
import { useCommunityStore } from '../../hooks/useCommunityStore';

import { topicWrapper } from '../../topic/testing';
// t/2778: DebateTab reads useTopic() (an export's camps), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const tick = () => new Promise<void>(r => setTimeout(r, 0));
const CD = { id: 'c1', title: 'Legal personhood' };
let history: MemoryHistory;
let stop: () => void;

beforeEach(() => {
  __resetToolMemoryForTest();
  useChatStore.setState({ activeChatId: null, activeChat: null, activeCommunityChat: null });
  useDebateStore.setState({ activeDebateId: null, activeDebate: null, activeCommunityDebate: null, pendingOpenCommunityId: null, sessions: [], loadSessions: vi.fn().mockResolvedValue(undefined) } as never);
  useTaxonomyStore.setState({ activeTab: 'rosetta-stone', selectedNodeId: null } as never);
  useCommunityStore.setState({
    debates: [CD],
    fetchDebates: async () => { await tick(); useCommunityStore.setState({ debates: [CD] } as never); },
  } as never);
  history = new MemoryHistory();
  history.subscribe(e => recordPlace(e));
  history.push({ path: '/', placeKey: 'rosetta-stone:none', label: 'Home' });
  stop = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore }, history, (path) => goToPath(BUILTIN_AI_CONTEXT, path));
});
afterEach(() => { stop(); cleanup(); });

describe('Featured card click with the real DebateTab (t/2137)', () => {
  it('DebateTab mounts when the tab switches; the history ends on the debate', async () => {
    // Home is showing; the Debate tab is mounted lazily once the tab switches, so render it after the click like the shell does.
    let mounted = false;
    const mount = () => { if (!mounted && useTaxonomyStore.getState().activeTab === 'debate') { mounted = true; render(<DebateTab />); } };
    useTaxonomyStore.subscribe(mount);
    await act(async () => { goToPath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1&from=home'); });
    for (let i = 0; i < 8; i++) await act(async () => { await tick(); });
    expect(history.current()?.placeKey).toBe('debate:c1');
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:c1']);
  });
  it('a stale closeCommunityDebateSignal from an earlier visit to /debate', async () => {
    // Home is showing; the Debate tab is mounted lazily once the tab switches, so render it after the click like the shell does.
    useDebateStore.setState({ closeCommunityDebateSignal: 1 } as never);
    let mounted = false;
    const mount = () => { if (!mounted && useTaxonomyStore.getState().activeTab === 'debate') { mounted = true; render(<DebateTab />); } };
    useTaxonomyStore.subscribe(mount);
    await act(async () => { goToPath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1&from=home'); });
    for (let i = 0; i < 8; i++) await act(async () => { await tick(); });
    expect(history.current()?.placeKey).toBe('debate:c1');
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:c1']);
  });
  it('the community list is not in the store yet when the tab mounts (slow fetch)', async () => {
    // Home is showing; the Debate tab is mounted lazily once the tab switches, so render it after the click like the shell does.
    useCommunityStore.setState({ debates: [], fetchDebates: async () => { await tick(); await tick(); await tick(); useCommunityStore.setState({ debates: [CD] } as never); } } as never);
    let mounted = false;
    const mount = () => { if (!mounted && useTaxonomyStore.getState().activeTab === 'debate') { mounted = true; render(<DebateTab />); } };
    useTaxonomyStore.subscribe(mount);
    await act(async () => { goToPath(BUILTIN_AI_CONTEXT, '/debate/c1?community=1&from=home'); });
    for (let i = 0; i < 8; i++) await act(async () => { await tick(); });
    expect(history.current()?.placeKey).toBe('debate:c1');
    expect(history.entries().map(e => e.placeKey)).toEqual(['rosetta-stone', 'debate:c1']);
  });
});
