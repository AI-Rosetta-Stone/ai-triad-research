// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2476 (Quality #7837): a node's Related tab uses the titled disclosure rows for Debate Refs and Conflicts, not the old raw-id chips.
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ sessions: [{ id: 'own-1', title: 'Audits debate', created_at: '2026-12-10T10:00:00Z' }], sessionsLoading: false, loadSessions: vi.fn() }) }));
vi.mock('../../hooks/useCommunityStore', () => ({ useCommunityStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ debates: [], loading: false, fetchDebates: vi.fn() }) }));
vi.mock('../../topic/TopicProvider', async () => { const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser'); return { useTopic: () => BUILTIN_AI_CONTEXT, TopicProvider: ({ children }: { children?: unknown }) => children }; });
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));

import { TaxonomyRefDetail } from './TaxonomyRefDetail';

describe('TaxonomyRefDetail Related tab (t/2476)', () => {
  it('lists debate refs and conflicts as titled disclosure rows, never as raw-id chips', () => {
    renderWithTopic(<TaxonomyRefDetail nodeId="saf-beliefs-206" pov="safetyist" onClose={vi.fn()} edges={[]} node={{ id: 'saf-beliefs-206', label: 'N', debate_refs: ['own-1'], conflict_ids: ['zz-missing'] } as never} />);
    fireEvent.click(screen.getByRole('button', { name: /^Knowledge Graph/ }));
    expect(screen.getByRole('button', { name: /Audits debate/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/Conflict not available ·/)).toBeTruthy();
    expect(document.querySelector('.taxref-chip')).toBeNull();
    expect(screen.queryByText('own-1')).toBeNull();
  });
});
