// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3539 (D-291): each conflict instance offers the document it quotes.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { ConflictFile } from '../../types/taxonomy';

const h = vi.hoisted(() => ({ api: { discoverSources: vi.fn(() => Promise.resolve([])), getSourceCard: vi.fn(), openExternal: vi.fn(() => Promise.resolve()), clipboardWriteText: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: h.api, isElectronMode: () => false }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (sel: never) => (sel as (s: unknown) => unknown)({ createConflictDebate: vi.fn() }) }));

const { ConflictDetail } = await import('./ConflictDetail');
const { resetSourceCardCache } = await import('../debate-workspace/SourceCardDetails');

const conflict = (docId: string): ConflictFile => ({
  claim_id: 'conflict-001', claim_label: 'Test conflict', description: '', status: 'open', human_notes: [], linked_taxonomy_nodes: [],
  instances: [{ doc_id: docId, stance: 'supports', assertion: 'Demand will double.', date_flagged: '2026-01-01' }],
}) as never;
const show = (docId = 'doc-1') => renderWithTopic(<ConflictDetail conflict={conflict(docId)} readOnly />);

const CARDS: Record<string, unknown> = {
  'doc-1': { available: true, id: 'doc-1', title: 'Grid study', authors: [], date_published: null, url: 'https://example.org/grid', source_type: null, one_liner: null },
  'doc-2': { available: true, id: 'doc-2', title: 'Load study', authors: [], date_published: null, url: null, source_type: null, one_liner: null },
};

beforeEach(() => {
  resetSourceCardCache();
  h.api.openExternal.mockClear();
  h.api.getSourceCard.mockReset().mockImplementation((id: string) => Promise.resolve(CARDS[id] ?? { available: false }));
});

describe('ConflictDetail — the quoted document (t/3539)', () => {
  it('opens the stored address from the source card, with an empty source index (a guest on the site)', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Open document/ }));
    expect(h.api.openExternal).toHaveBeenCalledWith('https://example.org/grid');
    expect(screen.queryByText(/No link is stored/)).toBeNull();
  });

  it('says there is no link and offers a search', async () => {
    show('doc-2');
    fireEvent.click(await screen.findByRole('button', { name: /Search for it/ }));
    expect(screen.getByText(/No link is stored for this document/)).toBeInTheDocument();
    expect(h.api.openExternal).toHaveBeenCalledWith(expect.stringContaining('Load%20study'));
  });

  it('does not say "no link" when the card cannot be read, and offers a retry', async () => {
    h.api.getSourceCard.mockRejectedValueOnce(new Error('offline'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Try loading/ }));
    expect(await screen.findByRole('button', { name: /Open document/ })).toBeInTheDocument();
    expect(screen.queryByText(/No link is stored/)).toBeNull();
  });

  it.each(['debate:abc-123', '_seed'])('shows no action for %s, which is not a document', async (docId) => {
    show(docId);
    await waitFor(() => expect(screen.getByText('Demand will double.')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Open document|Search for it/ })).toBeNull();
    expect(h.api.getSourceCard).not.toHaveBeenCalled();
  });
});
