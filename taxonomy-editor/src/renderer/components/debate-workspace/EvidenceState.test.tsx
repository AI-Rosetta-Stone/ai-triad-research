// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169#6: a published community copy fetches its diagnostics only when the reader opens Evidence.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { renderWithTopic } from '../../topic/testing';

const load = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { loadCommunityDebateDiagnostics: load, openExternal: vi.fn(), getSourceCard: vi.fn(() => Promise.resolve({ available: false })) } }));

import { resetCommunityDiagnosticsCache } from '../debate-diagnostics/community/useCommunityDiagnostics';
import { EvidenceContext, useEvidenceState } from './EvidenceContext';
import { evidenceOfDebate } from './evidenceOfDebate';
import { EvidencePage } from './EvidencePage';
import { EvidenceLink } from './StatementEvidence';

const transcript = [{ id: 'a', speaker: 'sentinel' }];
const file = { diagnostics: { entries: { a: { stage_diagnostics: [{ stage: 'evidence', work_product: { facts: [{ claim: 'Grid load doubles', doc_id: 'd1' }], keyPoints: [] } }] } }, overview: {} } };
const published = (extra: object = {}) => ({ id: 'pub1', community_metadata: {}, diagnostics_status: 'published', transcript, ...extra });

function Harness({ debate }: { debate: object }) {
  const state = useEvidenceState(debate as never);
  const [open, setOpen] = useState(false);
  return (
    <EvidenceContext.Provider value={state}>
      <button type="button" onClick={() => setOpen(true)}>open evidence</button>
      <p data-testid="total">{state.evidence.total}</p>
      <EvidenceLink entryId="a" />
      {open && <EvidencePage debateId="pub1" transcript={transcript} />}
    </EvidenceContext.Provider>
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetCommunityDiagnosticsCache();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
});

describe('Evidence of a published community copy', () => {
  it('makes no diagnostics call on open and shows no link', async () => {
    renderWithTopic(<Harness debate={published()} />);
    await Promise.resolve();
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByTestId('total')).toHaveTextContent('0');
    expect(screen.queryByRole('button', { name: /^Evidence/ })).toBeNull();
  });

  it('opening Evidence makes one call, then the table and the statement link appear', async () => {
    load.mockResolvedValue({ published: true, file });
    renderWithTopic(<Harness debate={published()} />);
    fireEvent.click(screen.getByText('open evidence'));
    expect(screen.getByText('Loading evidence. This can take a moment for a long debate.')).toBeInTheDocument();
    expect(screen.queryByText(/No evidence was collected/)).toBeNull();
    await waitFor(() => expect(screen.getByText('Showing 1 of 1')).toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('total')).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: /Evidence \(1\)/ })).toBeInTheDocument();
  });

  it('a failed fetch says so and Retry loads it', async () => {
    load.mockRejectedValueOnce(new Error('500')).mockResolvedValue({ published: true, file });
    renderWithTopic(<Harness debate={published()} />);
    fireEvent.click(screen.getByText('open evidence'));
    await waitFor(() => expect(screen.getByText(/Couldn.t load this debate.s evidence/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Showing 1 of 1')).toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a file with no evidence says none was collected', async () => {
    load.mockResolvedValue({ published: true, file: { diagnostics: { entries: { a: { stage_diagnostics: [] } }, overview: {} } } });
    renderWithTopic(<Harness debate={published()} />);
    fireEvent.click(screen.getByText('open evidence'));
    await waitFor(() => expect(screen.getByText('No evidence was collected for this debate.')).toBeInTheDocument());
  });

  it('a file that is gone says the evidence is no longer available, not none collected', async () => {
    load.mockResolvedValue({ published: false });
    renderWithTopic(<Harness debate={published()} />);
    fireEvent.click(screen.getByText('open evidence'));
    await waitFor(() => expect(screen.getByText('This debate\'s evidence is no longer available.')).toBeInTheDocument());
    expect(screen.queryByText(/No evidence was collected/)).toBeNull();
  });

  it('before the fetch is requested, a published copy shows loading, never none-collected', () => {
    const state = { evidence: evidenceOfDebate(null), published: true, requested: false, fetch: 'idle', gone: false, request: vi.fn(), retry: vi.fn() };
    renderWithTopic(<EvidenceContext.Provider value={state as never}><EvidencePage debateId="pub1" transcript={transcript} /></EvidenceContext.Provider>);
    expect(screen.getByText(/^Loading evidence/)).toBeInTheDocument();
    expect(screen.queryByText(/No evidence was collected/)).toBeNull();
    expect(state.request).toHaveBeenCalled();
  });

  it('the owner\'s own debate needs no fetch', () => {
    renderWithTopic(<Harness debate={{ id: 'mine', transcript, diagnostics: file.diagnostics }} />);
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByTestId('total')).toHaveTextContent('1');
  });
});
