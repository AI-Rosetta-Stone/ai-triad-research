// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1828 (spec docs/ux/debate-term-marks-everywhere.md §4-§5): a defined term in a diagnostics item's explanatory prose is marked;
// chips and tag lists stay plain.
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import { GlossaryProvider } from '../../debate-workspace/glossary/GlossaryContext';
import type { DebateGlossaryEntry } from '../../debate-workspace/glossary/types';
import type { DebateSession } from '../../../types/debate';
import { OverviewTabRouter } from './OverviewTabRouter';

vi.mock('../../debate-workspace/glossary/glossaryBridge', () => ({
  glossaryBridge: () => ({ loadDebateGlossary: vi.fn().mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [] }, version: 'v1', cards: {} }) }),
}));
vi.mock('@bridge', () => ({
  api: { loadTaxonomyFile: vi.fn().mockResolvedValue(null), getEntity: vi.fn(), clipboardWriteText: vi.fn() },
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const termEntry = (id: string, term: string): DebateGlossaryEntry => ({ ...TERM, id, term });
const TERM: DebateGlossaryEntry = {
  id: 'g-md', term: 'merged design', aliases: [], kind: 'text', definition: 'One design that combines both proposals.',
  origin: 'generated', source_turns: [1], updated_at: '2026-12-10T00:00:00Z',
} as DebateGlossaryEntry;

function debateWithScope(): DebateSession {
  return {
    id: 'd1', title: 'T', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', phase: 'debate',
    topic: {
      original: 'q', refined: null, final: 'q',
      scope: {
        core_proposition: 'Whether the merged design should ship.', relevant_disciplines: ['merged design'], key_tensions: ['merged design versus a rewrite'],
        off_scope_topics: ['merged design'], drift_signatures: ['arguing the merged design'], explicit_qualifiers: ['merged design'], excluded_scenarios: ['merged design was ruled out'],
        on_scope_evidence: ['evidence for the merged design'], example_ceiling: 'A merged design at scale', risk_level: 'low', constraint_confidence: 'explicit', domain: 'merged design',
      },
    },
    transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [] }],
    context_summaries: [],
  } as unknown as DebateSession;
}

const noop = () => {};
function renderTab(debate: DebateSession, tab: 'topic-scope' | 'lineage' = 'topic-scope') {
  return render(
    <GlossaryProvider debateId="d1" generated={[TERM, termEntry('g-cf', 'canonical forms'), termEntry('g-rb', 'relevance boosts')]} community={false}>
      <OverviewTabRouter
        debate={debate} an={undefined} commitments={undefined} effectiveOverviewTab={tab} selectedEntry={null}
        setSelectedEntry={noop} setOverviewTab={noop} setLocalOverride={noop} focusedNodeId={null} setFocusedNodeId={noop}
        anFilterMode="all" anFilterNodeId="" setAnFilterMode={noop} setAnFilterNodeId={noop} handleUpdateSubScore={noop}
        transcriptSpeakerFilter={null} setTranscriptSpeakerFilter={noop} perTurnUtilities={[]} nodeLabels={new Map()} searchQuery=""
      />
    </GlossaryProvider>,
  );
}

function renderScope() { return renderTab(debateWithScope()); }

describe('Topic Scope prose marks defined terms (t/1828)', () => {
  it('marks the term in the proposition, a tension, a drift signature and the example ceiling', async () => {
    const { container } = renderScope();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /merged design/i }).length).toBeGreaterThan(0));
    const host = (sel: string) => container.querySelector(sel)!;
    expect(host('.ovr-scope-prop').querySelector('button')?.textContent).toBe('merged design');
    expect(host('.ovr-example-ceiling').querySelector('button')?.textContent?.toLowerCase()).toBe('merged design');
    // tension, drift signature, excluded scenario and on-scope evidence: one mark in each list item
    const lis = [...container.querySelectorAll('li')];
    expect(lis).toHaveLength(4);
    for (const li of lis) expect(li.querySelectorAll('button')).toHaveLength(1);
  });

  it('leaves chips and tag lists plain (spec §5)', async () => {
    const { container } = renderScope();
    await waitFor(() => expect(container.querySelector('.ovr-scope-prop button')).not.toBeNull());
    expect(container.querySelector('.ovr-badge-row button')).toBeNull();
    expect(container.querySelector('.ovr-tag-row button')).toBeNull();
    expect(container.querySelector('.ovr-tag-warning')?.textContent).toBe('merged design');
  });
});

describe('static UI copy stays plain (t/1828, Design ruling on #6598)', () => {
  it('the Lineage and Vocabulary intro sentences carry no mark even when they contain a defined term', async () => {
    const d = debateWithScope() as unknown as Record<string, unknown>;
    (d.topic as Record<string, unknown>).critique = { lineage_frame: [{ cluster_id: 'c1', label: 'L', percentage: 60 }] };
    (d.transcript as Record<string, unknown>[])[0].metadata = { vocabulary_resolutions: [{ colloquial: 'x', canonical: 'y', confidence: 'high' }] };
    const { container } = renderTab(d as unknown as DebateSession, 'lineage');
    await waitFor(() => expect(container.querySelector('.ovr-intro')).not.toBeNull());
    const lineageIntro = container.querySelector('.ovr-intro')!;
    const vocabIntro = container.querySelector('.ovr-intro-8')!;
    expect(lineageIntro.textContent).toContain('relevance boosts');
    expect(vocabIntro.textContent).toContain('canonical forms');
    expect(lineageIntro.querySelector('button')).toBeNull();
    expect(vocabIntro.querySelector('button')).toBeNull();
  });
});
