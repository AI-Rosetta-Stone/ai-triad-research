// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3353: the empty chat list names the topic on screen's own camps, not the AI's three.
// Mock scaffolding follows ChatTab.pendingNewChat.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    openChatWindow: vi.fn().mockResolvedValue(undefined),
    loadChatSession: vi.fn(),
    loadCommunityChatSession: vi.fn().mockResolvedValue({ found: false }),
    exportChatToFile: vi.fn(),
    submitToCommunity: vi.fn(),
  },
}));
vi.mock('@bridge', () => ({ api: mockApi, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

let chatStoreState: Record<string, unknown>;
const clearPendingNewChat = vi.fn(() => { chatStoreState.pendingNewChat = null; });

vi.mock('../../hooks/useChatStore', () => ({
  useChatStore: Object.assign(() => chatStoreState, {
    getState: () => chatStoreState,
    setState: (partial: Record<string, unknown>) => Object.assign(chatStoreState, partial),
  }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({ toolbarPanel: null }), { getState: () => ({ toolbarPanel: null }) }),
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash-lite-latest', label: 'Flash Lite' }] },
  getStoredModel: () => 'gemini-flash-lite-latest',
  backendForModel: () => 'gemini',
}));
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: Object.assign(
    () => ({ chats: [], loading: false, fetchChats: vi.fn(), copyItem: vi.fn() }),
    { getState: () => ({ chats: [], loading: false, fetchChats: vi.fn(), copyItem: vi.fn() }) },
  ),
}));
// SessionListPanel (home of the empty-list copy) renders only in phone mode; desktop shows
// ChatTableMode/ToolbarLeftPanel instead. Breakpoint drives that, so pin it.
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'phone' }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
// toolbarPanel:'search' renders the search pane via shared/ToolbarPaneRenderer -> SearchPanel;
// stub the whole module so its store-dependent internals never mount.
vi.mock('../edge-browser/SearchPanel', () => ({
  SearchPanel: () => null,
  TaxonomyInputArea: () => null,
  matchesSemanticFilters: () => true,
}));
vi.mock('./ChatWorkspace', () => ({ ChatWorkspace: () => <div data-testid="chat-workspace" /> }));
vi.mock('./ChatGettingStarted', () => ({ ChatGettingStarted: () => null }));
vi.mock('../shared/LibraryListPage', () => ({ LibraryListPage: () => <div data-testid="library-list-page" /> }));
vi.mock('./NewChatDialog', () => ({
  NewChatDialog: (p: { initialCamp?: string; initialMode?: string; initialTopic?: string }) => (
    <div data-testid="new-chat-dialog" data-camp={p.initialCamp ?? ''} data-mode={p.initialMode ?? ''} data-topic={p.initialTopic ?? ''} />
  ),
}));

import { ChatTab } from './ChatTab';

// A two-camp pack topic (the fixture pattern from NodeDetailSteelmanTab.camps.test.tsx).
const twoCampTopic = () => {
  const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown }; // another topic has no AI field names
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};

const emptyList = (): Record<string, unknown> => ({
  sessions: [], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
  activeChatId: null, loadChat: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn(),
  chatGenerating: false, chatActivity: null, chatError: null, chatLoading: false,
  pendingNewChat: null, clearPendingNewChat,
});

describe('ChatTab empty-list copy names the topic\'s camps (t/3353)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { cleanup(); });

  it('the built-in AI topic keeps its three-perspective copy', () => {
    chatStoreState = emptyList();
    render(<ChatTab />, { wrapper: topicWrapper() });
    fireEvent.click(screen.getByRole('button', { name: 'My (0)' })); // the list view starts on Community
    expect(screen.getByText(/Talk AI policy through with one of three perspectives\./)).toBeTruthy();
  });

  it('a pack topic names its own camps', () => {
    chatStoreState = emptyList();
    render(<ChatTab />, { wrapper: topicWrapper(twoCampTopic()) });
    fireEvent.click(screen.getByRole('button', { name: 'My (0)' }));
    expect(screen.getByText(/Talk it through with Utilities or Regulators\./)).toBeTruthy();
  });
});