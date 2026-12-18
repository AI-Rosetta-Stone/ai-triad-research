// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2534 (t/2492#2): the phone chat list (ChatTab.tsx) shows the AI short title, with the full
// topic as the cell tooltip. `chatListTitle`/`chatListTooltip` are the single place the rule
// lives; the desktop Chats list (chatLibraryListConfig.tsx) applies the same rule via getTitle/
// getTitleTooltip. Importing ChatTab.tsx pulls the store/bridge graph, so the same mocks the
// other ChatTab.* tests use are here.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useChatStore', () => ({
  useChatStore: Object.assign(() => ({}), { getState: () => ({}), setState: () => {} }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => ({}), { getState: () => ({}), setState: () => {} }),
  MODELS_BY_BACKEND: {},
  getStoredModel: () => undefined,
  backendForModel: () => undefined,
}));
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: Object.assign(() => ({}), { getState: () => ({}), setState: () => {} }),
}));
vi.mock('./ChatWorkspace', () => ({ ChatWorkspace: () => null }));
vi.mock('./NewChatDialog', () => ({ NewChatDialog: () => null }));
vi.mock('./ChatGettingStarted', () => ({ ChatGettingStarted: () => null }));
vi.mock('../shared/LibraryListPage', () => ({ LibraryListPage: () => null }));

import { chatListTitle, chatListTooltip } from './ChatTab';

describe('chat list short title (t/2534, t/2492#2)', () => {
  const full = 'What requirements should communities place on datacenters?';

  it('shows the short title when there is one', () => {
    expect(chatListTitle({ title: full, short_title: 'Datacenter rules' })).toBe('Datacenter rules');
  });

  it('shows today\'s text when there is no short title (pending, failed or an old record)', () => {
    expect(chatListTitle({ title: full })).toBe(full);
    expect(chatListTitle({ title: full, short_title: '' })).toBe(full);
  });

  it('the tooltip is the full topic only when the row text is not already the full topic', () => {
    expect(chatListTooltip({ title: full, short_title: 'Datacenter rules' }, 'hint')).toBe(full);
    expect(chatListTooltip({ title: full }, 'hint')).toBe('hint');
    expect(chatListTooltip({ title: full, short_title: full }, 'hint')).toBe('hint');
    // A row with no tooltip fallback at all (Community list) gets undefined, not a blank attribute.
    expect(chatListTooltip({ title: full }, undefined)).toBeUndefined();
  });
});
