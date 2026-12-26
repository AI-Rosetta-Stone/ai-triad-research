// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({
  api: {
    discoverSources: vi.fn(() => Promise.resolve([])),
    loadSummary: vi.fn(() => Promise.resolve(null)),
    loadSnapshot: vi.fn(() => Promise.resolve(null)),
    openExternal: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => ({
    getLabelForId: () => '', navigateToNode: vi.fn(), setActiveTab: vi.fn(),
    createPovNode: vi.fn(), updatePovNode: vi.fn(),
  }),
}));
vi.mock('../../hooks/useResizablePanel', () => ({ useResizablePanel: () => ({ width: 300, onMouseDown: () => {} }) }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => true }));

const { SummariesTab, SummaryContentView } = await import('./SummariesTab');

describe('SummariesTab (t/1025)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('renders the source filter input', () => {
    renderWithTopic(<SummariesTab />);
    expect(screen.getByPlaceholderText('Filter sources...')).toBeInTheDocument();
  });

  it('shows the empty state when no summarized sources exist', async () => {
    renderWithTopic(<SummariesTab />);
    await waitFor(() => expect(screen.getByText('No sources with summaries found.')).toBeInTheDocument());
  });

  it('does not crash sorting by title when sources have null titles (t/2386)', async () => {
    const { api } = await import('@bridge');
    vi.mocked(api.discoverSources).mockResolvedValueOnce([
      { id: 'src-1', title: null as unknown as string, authors: [], tags: [], datePublished: '', dateIngested: '', summarized: true },
      { id: 'src-2', title: null as unknown as string, authors: [], tags: [], datePublished: '', dateIngested: '', summarized: true },
    ]);
    renderWithTopic(<SummariesTab />);
    await waitFor(() => expect(screen.queryByText('No sources with summaries found.')).toBeNull());
    expect(() => fireEvent.click(screen.getByText('Title'))).not.toThrow();
  });

  describe('verbatim rendering (t/1227, t/1222)', () => {
    const kp = (verbatim: string | string[] | undefined) => ({
      stance: 'neutral', taxonomy_node_id: null, category: 'Beliefs', point: 'A point', verbatim, pov: 'accelerationist',
    });
    const renderView = (verbatim: string | string[] | undefined) => renderWithTopic(
      <SummaryContentView
        viewMode="key-points" keyPoints={[kp(verbatim)]} summary={{ key_points: [] } as never}
        summariesFlag={false} snapshot={null} snapshotLoading={false} snapshotSignIn={false}
        getLabelForId={() => ''} handleNodeClick={() => {}} addUnmappedToTaxonomy={() => {}}
      />,
    );

    it('renders an array verbatim as typographic-quoted spans joined by " ... "', () => {
      const { container } = renderView(['first span', 'second span']);
      expect(container.querySelector('.sumt-verbatim')?.textContent?.trim()).toBe('“first span” ... “second span”');
    });

    it('renders a plain string verbatim as one quoted span', () => {
      const { container } = renderView('only span');
      expect(container.querySelector('.sumt-verbatim')?.textContent?.trim()).toBe('“only span”');
    });

    it('renders no verbatim block for undefined or an empty array', () => {
      expect(renderView(undefined).container.querySelector('.sumt-verbatim')).toBeNull();
      expect(renderView([]).container.querySelector('.sumt-verbatim')).toBeNull();
    });
  });
});

describe('the link to the quoted document (t/3483)', () => {
  const open = async (url: string | null) => {
    const { api } = await import('@bridge');
    vi.mocked(api.openExternal).mockClear();
    vi.mocked(api.discoverSources).mockResolvedValueOnce([
      { id: 'src-1', title: 'Grid study', url, authors: ['A. Author'], tags: [], datePublished: '', dateIngested: '', hasSummary: true },
    ]);
    vi.mocked(api.loadSummary).mockResolvedValueOnce({ pov_summaries: {} });
    renderWithTopic(<SummariesTab />);
    fireEvent.click(await screen.findByText('Grid study'));
    await screen.findByRole('heading', { name: 'Grid study' });
    return api;
  };

  it('opens the stored address', async () => {
    const api = await open('https://example.org/grid');
    fireEvent.click(screen.getByRole('button', { name: /Open document/ }));
    expect(api.openExternal).toHaveBeenCalledWith('https://example.org/grid');
    expect(screen.queryByText(/No link is stored/)).toBeNull();
  });

  it.each([null, 'file:///c:/x.pdf'])('says there is no link and offers a search when the address is %s', async (url) => {
    const api = await open(url);
    expect(screen.getByText(/No link is stored for this document/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open document/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Search for it/ }));
    expect(api.openExternal).toHaveBeenCalledWith(expect.stringContaining('Grid%20study'));
  });
});
