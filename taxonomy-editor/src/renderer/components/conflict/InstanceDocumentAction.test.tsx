// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3539 (D-291): each conflict instance offers the document it quotes.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { ConflictFile } from '../../types/taxonomy';

const h = vi.hoisted(() => ({ api: { discoverSources: vi.fn(), openExternal: vi.fn(() => Promise.resolve()), clipboardWriteText: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: h.api, isElectronMode: () => false }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (sel: never) => (sel as (s: unknown) => unknown)({ createConflictDebate: vi.fn() }) }));

const { ConflictDetail } = await import('./ConflictDetail');

const conflict = (docId: string): ConflictFile => ({
  claim_id: 'conflict-001', claim_label: 'Test conflict', description: '', status: 'open', human_notes: [], linked_taxonomy_nodes: [],
  instances: [{ doc_id: docId, stance: 'supports', assertion: 'Demand will double.', date_flagged: '2026-01-01' }],
}) as never;
const show = (docId = 'doc-1') => renderWithTopic(<ConflictDetail conflict={conflict(docId)} readOnly />);

beforeEach(() => {
  h.api.openExternal.mockClear();
  h.api.discoverSources.mockReset().mockResolvedValue([{ id: 'doc-1', title: 'Grid study', url: 'https://example.org/grid', authors: [] }, { id: 'doc-2', title: 'Load study', url: null, authors: [] }]);
});

describe('ConflictDetail — the quoted document (t/3539)', () => {
  it('opens the stored address', async () => {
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

  it('does not say "no link" when the source index cannot be read', async () => {
    h.api.discoverSources.mockRejectedValue(new Error('offline'));
    show();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent("The document's link could not be loaded."));
    expect(screen.queryByText(/No link is stored/)).toBeNull();
  });
});
