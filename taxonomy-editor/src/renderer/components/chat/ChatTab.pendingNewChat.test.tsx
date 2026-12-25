// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1490: Home's 'Chat with this camp' sets pendingNewChat in the chat store and navigates to /chat; ChatTab opens
// New Chat with that camp (and mode and topic if given) and clears the request, so it fires once. Mocks follow
// ChatTab.editMode.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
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
vi.mock('./ChatWorkspace', () => ({ ChatWorkspace: () => <div data-testid="chat-workspace" /> }));
vi.mock('./ChatGettingStarted', () => ({ ChatGettingStarted: () => null }));
vi.mock('../shared/LibraryListPage', () => ({ LibraryListPage: () => <div data-testid="library-list-page" /> }));
// The dialog is replaced by a probe that shows exactly what ChatTab passes it.
vi.mock('./NewChatDialog', () => ({
  NewChatDialog: (p: { initialCamp?: string; initialMode?: string; initialTopic?: string }) => (
    <div data-testid="new-chat-dialog" data-camp={p.initialCamp ?? ''} data-mode={p.initialMode ?? ''} data-topic={p.initialTopic ?? ''} />
  ),
}));

import { ChatTab } from './ChatTab';

function baseState(pending: unknown): Record<string, unknown> {
  return {
    sessions: [], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
    activeChatId: null, loadChat: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn(),
    chatGenerating: false, chatActivity: null, chatError: null, chatLoading: false,
    pendingNewChat: pending, clearPendingNewChat,
  };
}

describe('ChatTab opens New Chat for a pending request (t/1490)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { cleanup(); });

  it('opens the dialog with the requested camp, then clears the request', () => {
    chatStoreState = baseState({ camp: 'safetyist' });
    render(<ChatTab />, { wrapper: topicWrapper() });
    expect(screen.getByTestId('new-chat-dialog')).toHaveAttribute('data-camp', 'safetyist');
    expect(clearPendingNewChat).toHaveBeenCalledTimes(1);
    expect(chatStoreState.pendingNewChat).toBeNull();
  });

  it('passes the mode and topic through too', () => {
    chatStoreState = baseState({ camp: 'skeptic', mode: 'decide', topic: 'Should we pause?' });
    render(<ChatTab />, { wrapper: topicWrapper() });
    const d = screen.getByTestId('new-chat-dialog');
    expect(d).toHaveAttribute('data-camp', 'skeptic');
    expect(d).toHaveAttribute('data-mode', 'decide');
    expect(d).toHaveAttribute('data-topic', 'Should we pause?');
  });

  it('with no request the dialog stays closed and nothing is cleared', () => {
    chatStoreState = baseState(null);
    render(<ChatTab />, { wrapper: topicWrapper() });
    expect(screen.queryByTestId('new-chat-dialog')).toBeNull();
    expect(clearPendingNewChat).not.toHaveBeenCalled();
  });

  it('a remount after the request was used does not reopen it', () => {
    chatStoreState = baseState({ camp: 'accelerationist' });
    const first = render(<ChatTab />, { wrapper: topicWrapper() });
    expect(screen.getByTestId('new-chat-dialog')).toBeInTheDocument();
    first.unmount();
    render(<ChatTab />, { wrapper: topicWrapper() });
    expect(screen.queryByTestId('new-chat-dialog')).toBeNull();
  });
});
