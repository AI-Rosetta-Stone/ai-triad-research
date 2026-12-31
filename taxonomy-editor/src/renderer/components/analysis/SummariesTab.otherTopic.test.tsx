// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3317: the Summaries view on a topic other than AI tags its sources with that topic's camps and opens that topic's nodes.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { SummariesTab, SummaryContentView } from './SummariesTab';

const store = vi.hoisted(() => ({ setActiveTab: vi.fn(), navigateToNode: vi.fn() }));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({
  api: {
    discoverSources: vi.fn(() => Promise.resolve([{ id: 's1', title: 'Harbour survey', tags: ['steward', 'ports'], authors: [], datePublished: '', dateIngested: '', hasSummary: true }])),
    loadSummary: vi.fn(() => Promise.resolve(null)),
    loadSnapshot: vi.fn(() => Promise.resolve(null)),
  },
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => ({ getLabelForId: () => 'Seabed limits', ...store, createPovNode: vi.fn(), updatePovNode: vi.fn() }),
}));
vi.mock('../../hooks/useResizablePanel', () => ({ useResizablePanel: () => ({ width: 300, onMouseDown: () => {} }) }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => true }));

function tidalTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Record<string, unknown>[] };
  manifest.id = 'tidal-power';
  manifest.camps[1] = { ...manifest.camps[1], key: 'steward', prefix: 'stw', label: 'Steward', shortLabel: 'Stw', cssVar: '--color-stw', nodePrefix: 'stw-' };
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('SummariesTab on another topic (t/3317)', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("tags a source with the topic's camp", async () => {
    renderWithTopic(<SummariesTab />, tidalTopic());
    expect((await screen.findByText('stw')).getAttribute('style')).toContain('--color-stw');
    expect(screen.getByText('por').getAttribute('style')).toContain('--text-muted');
  });

  const unmapped = (pov: string) => (
    <SummaryContentView
      viewMode="unmapped" keyPoints={[]} summary={{ unmapped_concepts: [{ concept: 'Fish passage', suggested_pov: pov, suggested_category: 'Beliefs' }] } as never}
      summariesFlag snapshot={null} snapshotLoading={false} snapshotSignIn={false}
      getLabelForId={() => ''} handleNodeClick={() => {}} addUnmappedToTaxonomy={() => {}}
    />
  );

  it('offers to add an unmapped concept to the topic\'s camp (t/3320)', () => {
    renderWithTopic(unmapped('steward'), tidalTopic());
    expect(screen.getByTitle('Add as steward Beliefs node')).toBeTruthy();
  });

  it('words a concept with no camp as that, and offers no add (t/3947)', () => {
    renderWithTopic(unmapped('none'));
    expect(screen.getByText('Perspective: no camp')).toBeTruthy();
    expect(screen.queryByText('+ Add to Taxonomy')).toBeNull();
  });

  it('offers it on the AI topic', () => {
    renderWithTopic(unmapped('safetyist'));
    expect(screen.getByTitle('Add as safetyist Beliefs node')).toBeTruthy();
  });
});
