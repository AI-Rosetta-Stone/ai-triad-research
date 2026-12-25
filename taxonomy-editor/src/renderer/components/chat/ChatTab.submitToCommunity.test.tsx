// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1745 (Quality must-add, #6508): ChatTab's handleShareChat loads the session, submits it as a 'chat', and lets a failure reject (after recording it),
// so LibraryListPage's confirm flow toasts the error instead of 'Submitted for review'. LibraryListPage's own handling is covered by its tests;
// here we check what ChatTab hands it (same shape as OpEdTab.submitToCommunity.test.tsx).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { topicWrapper } from '../../topic/testing';

const { mockApi, recordMock } = vi.hoisted(() => ({
  mockApi: {
    openChatWindow: vi.fn().mockResolvedValue(undefined),
    loadChatSession: vi.fn(),
    loadCommunityChatSession: vi.fn().mockResolvedValue({ found: false }),
    exportChatToFile: vi.fn(),
    submitToCommunity: vi.fn(),
  },
  recordMock: vi.fn(),
}));

vi.mock('@bridge', () => ({ api: mockApi, isElectronMode: () => false }));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: recordMock }),
}));

let chatStoreState: Record<string, unknown>;

vi.mock('../../hooks/useChatStore', () => ({
  useChatStore: Object.assign(() => chatStoreState, {
    getState: () => chatStoreState,
    setState: (partial: Record<string, unknown>) => Object.assign(chatStoreState, partial),
  }),
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({ toolbarPanel: null }), {
    getState: () => ({ toolbarPanel: null }),
  }),
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash-lite-latest', label: 'Flash Lite' }] },
  getStoredModel: () => 'gemini-flash-lite-latest',
  backendForModel: () => 'gemini',
}));

let removeItemMock: ReturnType<typeof vi.fn>;
vi.mock('../../hooks/useCommunityStore', () => {
  const state = () => ({ chats: [{ id: 'cc-1', title: 'A shared chat' }], loading: false, fetchChats: vi.fn(), copyItem: vi.fn(), removeItem: removeItemMock, renameItem: vi.fn() });
  return { useCommunityStore: Object.assign(state, { getState: state }) };
});

vi.mock('./ChatWorkspace', () => ({ ChatWorkspace: () => null }));
vi.mock('./NewChatDialog', () => ({ NewChatDialog: () => null }));
vi.mock('./ChatGettingStarted', () => ({ ChatGettingStarted: () => null }));

type OnShare = (row: { id: string }) => Promise<void>;
let capturedOnShare: OnShare | undefined;
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ config }: { config: { onShare?: OnShare } }) => {
    capturedOnShare = config.onShare;
    return null;
  },
}));

import { ChatTab } from './ChatTab';

describe('ChatTab share: submits the loaded session to the community (t/1745)', () => {
  beforeEach(() => {
    removeItemMock = vi.fn();
    chatStoreState = {
      sessions: [], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined),
      activeChatId: null, loadChat: vi.fn(), deleteChat: vi.fn(), renameChat: vi.fn(),
      chatGenerating: false, chatActivity: null, chatError: null, chatLoading: false,
      activeCommunityChat: null, setActiveCommunityChat: vi.fn(),
    };
    capturedOnShare = undefined;
    mockApi.loadChatSession.mockReset().mockResolvedValue({ id: 's1', title: 'Full session' });
    mockApi.submitToCommunity.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('loads the row session and submits it as a chat, resolving only after the submit finishes', async () => {
    let finish!: () => void;
    mockApi.submitToCommunity.mockImplementation(() => new Promise<void>((r) => { finish = r; }));
    render(<ChatTab />, { wrapper: topicWrapper() });
    let done = false;
    const p = capturedOnShare!({ id: 's1' }).then(() => { done = true; });
    await vi.waitFor(() => expect(mockApi.submitToCommunity).toHaveBeenCalledTimes(1));
    expect(mockApi.loadChatSession).toHaveBeenCalledWith('s1');
    expect(mockApi.submitToCommunity).toHaveBeenCalledWith('chat', { id: 's1', title: 'Full session' });
    await Promise.resolve();
    expect(done).toBe(false); // awaited: the page toasts success only after this resolves
    finish();
    await p;
    expect(done).toBe(true);
    expect(recordMock).not.toHaveBeenCalled();
  });

  it('rejects with the original error when the submit fails, after recording it', async () => {
    const err = new Error('Quota reached');
    mockApi.submitToCommunity.mockRejectedValue(err);
    render(<ChatTab />, { wrapper: topicWrapper() });
    await expect(capturedOnShare!({ id: 's1' })).rejects.toBe(err);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'chat-tab', message: 'Share failed' }));
  });

  it('rejects, and never submits, when the session cannot be loaded', async () => {
    const err = new Error('not found');
    mockApi.loadChatSession.mockRejectedValue(err);
    render(<ChatTab />, { wrapper: topicWrapper() });
    await expect(capturedOnShare!({ id: 's1' })).rejects.toBe(err);
    expect(mockApi.submitToCommunity).not.toHaveBeenCalled();
  });
});
