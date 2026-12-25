// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3306: a published copy carries `evidence_counts`; the counts and statement links show on opening with no diagnostics request, and the items load when a link is opened.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const load = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { loadCommunityDebateDiagnostics: load, openExternal: vi.fn(), getSourceCard: vi.fn(() => Promise.resolve({ available: false })) } }));

import { resetCommunityDiagnosticsCache } from '../debate-diagnostics/community/useCommunityDiagnostics';
import { EvidenceContext, evidenceCountsOf, useEvidenceState } from './EvidenceContext';
import { EvidenceLink, EvidenceSlot, useEvidenceDisclosure } from './StatementEvidence';

const transcript = [{ id: 'a', speaker: 'sentinel' }, { id: 'b', speaker: 'sentinel' }];
const file = { diagnostics: { entries: { a: { stage_diagnostics: [{ stage: 'evidence', work_product: { facts: [{ claim: 'Grid load doubles', doc_id: 'd1' }, { claim: 'Peak demand rises', doc_id: 'd1' }], keyPoints: [] } }] } }, overview: {} } };
const published = (extra: object = {}) => ({ id: 'pub1', community_metadata: {}, diagnostics_status: 'published', transcript, ...extra });

function Harness({ debate }: { debate: object }) {
  const state = useEvidenceState(debate as never);
  const disclosure = useEvidenceDisclosure({ id: 'a' });
  return (
    <EvidenceContext.Provider value={state}>
      <p data-testid="total">{state.counts?.total ?? 'none'}</p>
      <EvidenceLink entryId="a" open={disclosure.open} onToggle={disclosure.toggle} />
      <EvidenceLink entryId="b" open={false} onToggle={() => {}} />
      <EvidenceSlot entry={{ id: 'a' }} disclosure={disclosure} />
    </EvidenceContext.Provider>
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetCommunityDiagnosticsCache();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
});

describe('evidenceCountsOf', () => {
  it('keeps positive whole numbers, drops the rest, and reads {} as no evidence', () => {
    expect(evidenceCountsOf({ evidence_counts: { a: 2, b: 0, c: -1, d: 1.5, e: '3' } } as never)).toEqual({ total: 2, byEntry: new Map([['a', 2]]) });
    expect(evidenceCountsOf({ evidence_counts: {} } as never)).toEqual({ total: 0, byEntry: new Map() });
  });
  it('is null when the field is absent or not an object', () => {
    expect(evidenceCountsOf({} as never)).toBeNull();
    expect(evidenceCountsOf({ evidence_counts: [1] } as never)).toBeNull();
    expect(evidenceCountsOf(null)).toBeNull();
  });
});

describe('a published copy with evidence_counts', () => {
  it('shows the statement link and count on opening, with no diagnostics request', async () => {
    renderWithTopic(<Harness debate={published({ evidence_counts: { a: 2 } })} />);
    await Promise.resolve();
    expect(screen.getByRole('button', { name: 'Evidence (2)' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Evidence/ })).toHaveLength(1); // b has none
    expect(screen.getByTestId('total')).toHaveTextContent('2');
    expect(load).not.toHaveBeenCalled();
  });

  it('opening the link fetches once, shows a loading line, then the list', async () => {
    load.mockResolvedValue({ published: true, file });
    renderWithTopic(<Harness debate={published({ evidence_counts: { a: 2 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Evidence (2)' }));
    expect(screen.getByText('Loading evidence. This can take a moment for a long debate.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Grid load doubles')).toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Evidence (2)' })).toBeInTheDocument();
  });

  it('a gone file keeps the list open with the no-longer-available line', async () => {
    load.mockResolvedValue({ published: false });
    renderWithTopic(<Harness debate={published({ evidence_counts: { a: 2 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Evidence (2)' }));
    expect(await screen.findByText('This debate\'s evidence is no longer available.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('a file with no items for the counted statement says the same', async () => {
    load.mockResolvedValue({ published: true, file: { diagnostics: { entries: {}, overview: {} } } });
    renderWithTopic(<Harness debate={published({ evidence_counts: { a: 2 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Evidence (2)' }));
    expect(await screen.findByText('This debate\'s evidence is no longer available.')).toBeInTheDocument();
  });

  it('a failed fetch says so and offers Retry', async () => {
    load.mockRejectedValueOnce(new Error('boom'));
    renderWithTopic(<Harness debate={published({ evidence_counts: { a: 2 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Evidence (2)' }));
    expect(await screen.findByText(/Couldn.t load this debate.s evidence/)).toBeInTheDocument();
    load.mockResolvedValue({ published: true, file });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Grid load doubles')).toBeInTheDocument());
  });
});

describe('a published copy without evidence_counts (published before the field)', () => {
  it('keeps the t/3169 behaviour: no counts, no link, no request', async () => {
    renderWithTopic(<Harness debate={published()} />);
    await Promise.resolve();
    expect(screen.getByTestId('total')).toHaveTextContent('none');
    expect(screen.queryByRole('button', { name: /^Evidence/ })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});
