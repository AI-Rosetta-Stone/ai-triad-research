// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const loadSyntheticCorpus = vi.hoisted(() => vi.fn());
const readResearchFile = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { loadSyntheticCorpus, readResearchFile } }));

const mockRecord = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));

const { PhrasesPanel, __resetPhrasesCacheForTests } = await import('./PhrasesPanel');

const syntheticEntry = (over: Partial<Record<string, unknown>> = {}) => ({
  node_id: 'acc-B-001', statement: 'Default statement', archetype: 'surface_claim',
  audience: null, model: 'test-model', pruned: false, prune_reason: null, rationale: '', ...over,
});

beforeEach(() => {
  loadSyntheticCorpus.mockReset();
  readResearchFile.mockReset();
  mockRecord.mockClear();
  __resetPhrasesCacheForTests();
});

describe('PhrasesPanel default-expand (t/4919)', () => {
  it('defaults the first archetype group open on the synthetic-corpus path, with aria-expanded set', async () => {
    loadSyntheticCorpus.mockResolvedValue({
      pov: 'acc',
      entries: [
        syntheticEntry({ statement: 'A surface claim', archetype: 'surface_claim' }),
        syntheticEntry({ statement: 'A policy implication', archetype: 'policy_implication' }),
      ],
    });
    render(<PhrasesPanel nodeId="acc-B-001" />);
    const surfaceHeader = await screen.findByText('Surface Claims');
    await waitFor(() => expect(surfaceHeader.closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByText('A surface claim')).toBeInTheDocument();
    expect(screen.queryByText('A policy implication')).toBeNull();
    expect(screen.getByText('Policy Implications').closest('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('collapsing the default-expanded archetype holds across a re-render for the same node (Quality condition)', async () => {
    loadSyntheticCorpus.mockResolvedValue({
      pov: 'acc',
      entries: [syntheticEntry({ statement: 'A surface claim', archetype: 'surface_claim' })],
    });
    const { rerender } = render(<PhrasesPanel nodeId="acc-B-001" />);
    const header = await screen.findByText('Surface Claims');
    await waitFor(() => expect(header.closest('button')).toHaveAttribute('aria-expanded', 'true'));
    fireEvent.click(header); // user collapses the default-opened archetype
    expect(header.closest('button')).toHaveAttribute('aria-expanded', 'false');

    // New (but equal-content) entries array for the SAME node — must not reopen the collapsed group.
    loadSyntheticCorpus.mockResolvedValue({
      pov: 'acc',
      entries: [syntheticEntry({ statement: 'A surface claim', archetype: 'surface_claim' })],
    });
    rerender(<PhrasesPanel nodeId="acc-B-001" />);
    expect(screen.getByText('Surface Claims').closest('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('a node switch re-applies the default to the new node\'s first archetype', async () => {
    // Both nodes share one POV corpus (loadSyntheticForPov caches per-POV, not per-node) —
    // the component filters client-side by node_id, so one mocked resolution covers both.
    loadSyntheticCorpus.mockResolvedValue({
      pov: 'acc',
      entries: [
        syntheticEntry({ node_id: 'acc-B-001', statement: 'A surface claim', archetype: 'surface_claim' }),
        syntheticEntry({ node_id: 'acc-B-002', statement: 'Another node\'s claim', archetype: 'surface_claim' }),
      ],
    });
    const { rerender } = render(<PhrasesPanel nodeId="acc-B-001" />);
    const header = await screen.findByText('Surface Claims');
    await waitFor(() => expect(header.closest('button')).toHaveAttribute('aria-expanded', 'true'));
    fireEvent.click(header);
    expect(header.closest('button')).toHaveAttribute('aria-expanded', 'false');

    rerender(<PhrasesPanel nodeId="acc-B-002" />);
    await waitFor(() => expect(screen.getByText('Surface Claims').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByText('Another node\'s claim')).toBeInTheDocument();
  });

  // Regression (TL review on #4648, p/356#162): the test above happens to use the SAME archetype
  // key for both nodes, so it can't distinguish "re-applied correctly" from "stale key coincidentally
  // matches". With DIFFERENT first archetypes, the stale render (before this node switch's reset
  // effect runs) defaults open the PREVIOUS node's archetype and marks the once-per-node guard
  // "applied" for the new node — permanently blocking the new node's real first archetype.
  it('a node switch with a DIFFERENT first archetype expands the new node\'s own first archetype, not the previous node\'s', async () => {
    loadSyntheticCorpus.mockResolvedValue({
      pov: 'acc',
      entries: [
        syntheticEntry({ node_id: 'acc-B-001', statement: 'Node A claim', archetype: 'surface_claim' }),
        syntheticEntry({ node_id: 'acc-B-002', statement: 'Node B implication', archetype: 'policy_implication' }),
      ],
    });
    const { rerender } = render(<PhrasesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(screen.getByText('Surface Claims').closest('button')).toHaveAttribute('aria-expanded', 'true'));

    rerender(<PhrasesPanel nodeId="acc-B-002" />);
    await waitFor(() => expect(screen.getByText('Policy Implications').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByText('Node B implication')).toBeInTheDocument();
  });

  it('the legacy-corpus fallback renders a flat list with nothing to default-expand', async () => {
    loadSyntheticCorpus.mockResolvedValue({ pov: 'acc', entries: [] });
    readResearchFile.mockResolvedValue({ pairs: [{ text: 'A legacy phrase', node_id: 'acc-B-001', source: 'x', weight: 1 }] });
    render(<PhrasesPanel nodeId="acc-B-001" />);
    await screen.findByText('A legacy phrase');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('t/2602: on the web the legacy corpus is desktop-only: the panel says so (not "no phrases") and records a WARN', async () => {
    const { desktopOnlyError } = await import('../../bridge/desktopOnly');
    loadSyntheticCorpus.mockResolvedValue({ pov: 'acc', entries: [] });
    readResearchFile.mockRejectedValue(desktopOnlyError('readResearchFile'));
    render(<PhrasesPanel nodeId="acc-B-001" />);
    await screen.findByText('Phrases for this node are available in the desktop app only.');
    expect(screen.queryByText('No synthetic phrases for this node.')).toBeNull();
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'phrases-panel' }));
  });

  it('t/2602: a desktop-only legacy corpus does not hide a node that HAS synthetic phrases (the note is only for the empty legacy fallback)', async () => {
    const { desktopOnlyError } = await import('../../bridge/desktopOnly');
    readResearchFile.mockRejectedValue(desktopOnlyError('readResearchFile'));
    loadSyntheticCorpus.mockResolvedValue({ pov: 'acc', entries: [syntheticEntry()] });
    render(<PhrasesPanel nodeId="acc-B-001" />);
    await screen.findByText('Default statement');
    expect(screen.queryByText(/available in the desktop app only/)).toBeNull();
  });

  it('t/2602: any other failure of the legacy corpus keeps the ordinary empty state and the error level', async () => {
    loadSyntheticCorpus.mockResolvedValue({ pov: 'acc', entries: [] });
    readResearchFile.mockRejectedValue(new Error('boom'));
    render(<PhrasesPanel nodeId="acc-B-001" />);
    await screen.findByText('No synthetic phrases for this node.');
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  it('an empty node renders the empty state without throwing (nothing to default-expand)', async () => {
    loadSyntheticCorpus.mockResolvedValue({ pov: 'acc', entries: [] });
    readResearchFile.mockResolvedValue({ pairs: [] });
    render(<PhrasesPanel nodeId="acc-B-999" />);
    await screen.findByText('No synthetic phrases for this node.');
  });
});
