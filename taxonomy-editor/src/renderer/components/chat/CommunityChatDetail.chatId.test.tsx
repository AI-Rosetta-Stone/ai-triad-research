// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2482 (Design): the raw chat id under a community chat's title is admin-only; other readers get nothing there.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';

const { mockApi, flags } = vi.hoisted(() => ({
  mockApi: { loadCommunityChatSession: vi.fn() },
  flags: { admin: false },
}));

vi.mock('@bridge', () => ({ api: mockApi, isElectronMode: () => false, setActiveDebateId: () => undefined }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: (name: string) => name === 'permission-admin-features' && flags.admin }));

import { CommunityChatDetail } from './ChatTab';
import { renderWithTopic } from '../../topic/testing';
import type { CommunityChat } from '../../hooks/useCommunityStore';

const ID = '0411791f-8ee7-4e0c-a965-8272125b2188';
const ROW = { id: ID, title: 'A shared chat', mode: 'brainstorm', created_at: '2026-06-30T09:21:45.448Z', updated_at: '2026-06-30T09:46:28.136Z' } as unknown as CommunityChat;

describe('CommunityChatDetail chat id (t/2482)', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); flags.admin = false; });

  it('shows no id to a regular reader', async () => {
    mockApi.loadCommunityChatSession.mockResolvedValue(null);
    renderWithTopic(<CommunityChatDetail chat={ROW} />);
    await screen.findByRole('heading', { name: 'A shared chat' });
    expect(screen.queryByText(ID)).toBeNull();
  });

  it('shows the id to an admin', async () => {
    flags.admin = true;
    mockApi.loadCommunityChatSession.mockResolvedValue(null);
    renderWithTopic(<CommunityChatDetail chat={ROW} />);
    expect(await screen.findByText(ID)).toBeInTheDocument();
  });
});
