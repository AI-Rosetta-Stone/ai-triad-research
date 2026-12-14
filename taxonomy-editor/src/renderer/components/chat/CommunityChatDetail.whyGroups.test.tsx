// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1371 (Design, p/409#34): the read-only community chat view shows an answer's Why behind its own Why toggle, so
// its groups are NOT also closed: opening Why shows the rows at once, under plain group headings (the t/1308
// layout), with no group disclosure to open. Chat's own replies, where Why is shown directly, start closed
// (TaxonomyRefsSection.test.tsx). CommunityChatDetail.whyHow.test.tsx runs with the taxonomy store unloaded, so this
// loads it to reach the grouped view.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup, fireEvent } from '@testing-library/react';

const { mockApi } = vi.hoisted(() => ({
  mockApi: { loadCommunityChatSession: vi.fn() },
}));

vi.mock('@bridge', () => ({ api: mockApi, isElectronMode: () => false, setActiveDebateId: () => undefined }));

import { CommunityChatDetail } from './ChatTab';
import { renderWithTopic } from '../../topic/testing'; // t/2187: the Why rows read useTopic()
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import type { CommunityChat } from '../../hooks/useCommunityStore';
import type { ChatSession } from '../../types/chat';

const ROW = { id: 'cc-1', title: 'A shared chat', mode: 'brainstorm', created_at: '2026-06-30T09:21:45.448Z', updated_at: '2026-06-30T09:46:28.136Z' } as unknown as CommunityChat;

const FULL: ChatSession = {
  id: 'cc-1', title: 'A shared chat', created_at: ROW.created_at, updated_at: ROW.updated_at,
  mode: 'brainstorm', topic: 'Which policies matter most?', pover: 'accelerationist',
  transcript: [
    { id: 'u1', timestamp: '2026-06-30T09:22:00.000Z', speaker: 'user', content: 'A user question', taxonomy_refs: [] },
    {
      id: 'a1', timestamp: '2026-06-30T09:22:34.804Z', speaker: 'accelerationist', content: 'The answer text.',
      taxonomy_refs: [{ node_id: 'acc-desires-001', label: 'A desire', relevance: 'Why this desire applies.' }],
    },
  ],
} as ChatSession;

describe('CommunityChatDetail Why groups (t/1371)', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('with the taxonomy loaded, opening Why shows the rows at once: no closed group to open', async () => {
    useTaxonomyStore.setState({
      accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, situations: { nodes: [] },
    } as never);
    mockApi.loadCommunityChatSession.mockResolvedValue(FULL);
    renderWithTopic(<CommunityChatDetail chat={ROW} />);
    await screen.findByText('The answer text.');

    fireEvent.click(screen.getByRole('button', { name: 'Why (1)' }));
    expect(screen.queryByRole('button', { name: /^BDI \(/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^acc-desires-001\b/ })).toBeInTheDocument();
    expect(screen.getByText('Why this desire applies.')).toBeVisible();
  });
});
