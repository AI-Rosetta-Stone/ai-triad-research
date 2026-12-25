// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';

let mockAccNode: Record<string, unknown> = { id: 'acc-belief-001', label: 'Growth belief' };
let mockSafNodes: Record<string, unknown>[] = [];
let mockLoadMode: 'ok' | 'fail' | 'hang' | 'partial' = 'ok';

const recorded: { level: string; message: string }[] = [];
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (e: { level: string; message: string }) => { recorded.push(e); } }) }));
vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: (name: string) =>
      mockLoadMode === 'fail' || (mockLoadMode === 'partial' && name === 'safetyist') ? Promise.reject(new Error('HTTP 500'))
      : mockLoadMode === 'hang' ? new Promise(() => {})
      : name === 'accelerationist'
        ? Promise.resolve({ nodes: [mockAccNode] })
        : name === 'safetyist'
          ? Promise.resolve({ nodes: mockSafNodes })
          : Promise.resolve({ nodes: [] }),
  },
}));

const { GroundingPanel } = await import('./GroundingPanel');

function debateWith(transcript: unknown[]): DebateSession {
  return { id: 'd1', transcript } as unknown as DebateSession;
}

describe('GroundingPanel (t/1025)', () => {
  // A warn recorded by one test's late-settling load must never be seen by another test, whatever the order (t/1999 flake).
  beforeEach(() => { recorded.length = 0; });
  afterEach(() => {
    vi.restoreAllMocks();
    recorded.length = 0;
    mockAccNode = { id: 'acc-belief-001', label: 'Growth belief' };
    mockSafNodes = [];
    mockLoadMode = 'ok';
    vi.useRealTimers();
  });

  it('shows an empty state when no taxonomy refs exist', () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: [], metadata: {} },
    ])} />);
    expect(screen.getByText(/No taxonomy references found/)).toBeInTheDocument();
  });

  it('aggregates references into rows with counts and resolves labels', async () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'because reasons' }], metadata: {} },
      { id: 'e2', speaker: 'system', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: '' }], metadata: {} },
    ])} />);
    // Aggregated count is synchronous from the transcript.
    expect(screen.getByText('2')).toBeInTheDocument();
    // Once the label resolves, the id column and label column diverge.
    await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
    expect(screen.getByText('acc-belief-001')).toBeInTheDocument();
  });

  it('expands a row to show per-statement reference detail on click', () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'because reasons' }], metadata: {} },
    ])} />);
    // Click the id cell (label column also shows the id until the async load resolves).
    fireEvent.click(screen.getAllByText('acc-belief-001')[0]);
    expect(screen.getByText('because reasons')).toBeInTheDocument();
    expect(screen.getByText('Moderator')).toBeInTheDocument();
  });

  it('reads the Testing badge from the taxonomy node\'s historical debate_tested.tier, not current-debate evidence', async () => {
    // Historical tier says contested, but the current debate has a single citing
    // statement with no attack and no cross-speaker corroboration — proves the
    // badge is sourced from the taxonomy file, not derived from this debate.
    mockAccNode = {
      id: 'acc-belief-001',
      label: 'Growth belief',
      graph_attributes: { debate_tested: { tier: 'contested' } },
    };
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata: {} },
    ])} />);
    await waitFor(() => expect(screen.getByText('Contested')).toBeInTheDocument());
  });

  it('renders Well-tested for a node with debate_tested.tier of well_tested', async () => {
    mockAccNode = {
      id: 'acc-belief-001',
      label: 'Growth belief',
      graph_attributes: { debate_tested: { tier: 'well_tested' } },
    };
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata: {} },
    ])} />);
    await waitFor(() => expect(screen.getByText('Well-tested')).toBeInTheDocument());
  });

  it('renders Cited for a node with debate_tested.tier of cited', async () => {
    mockAccNode = {
      id: 'acc-belief-001',
      label: 'Growth belief',
      graph_attributes: { debate_tested: { tier: 'cited' } },
    };
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata: {} },
    ])} />);
    await waitFor(() => expect(screen.getByText('Cited')).toBeInTheDocument());
  });

  it('omits the Testing badge for a node with no debate_tested data (untested)', async () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata: {} },
    ])} />);
    await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
    expect(screen.queryByText('Cited')).not.toBeInTheDocument();
    expect(screen.queryByText('Well-tested')).not.toBeInTheDocument();
    expect(screen.queryByText('Contested')).not.toBeInTheDocument();
  });

  it('shows the POV camp description in the detail header for an acc- node (e/259)', () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata: {} },
    ])} />);
    fireEvent.click(screen.getAllByText('acc-belief-001')[0]);
    expect(screen.getByText('Accelerationist — advocates rapid AI development')).toBeInTheDocument();
  });

  it('omits the POV camp description for a node with no camp owner (sit-*)', () => {
    render(<GroundingPanel debate={debateWith([
      { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'sit-001', relevance: 'r' }], metadata: {} },
    ])} />);
    fireEvent.click(screen.getAllByText('sit-001')[0]);
    expect(screen.queryByText(/advocates rapid AI development/)).not.toBeInTheDocument();
    expect(screen.queryByText(/prioritizes AI safety/)).not.toBeInTheDocument();
    expect(screen.queryByText(/questions assumptions/)).not.toBeInTheDocument();
  });

  describe('ids with no label (t/1999)', () => {
    const refs = (...ids: string[]) => debateWith([
      { id: 'e1', speaker: 'system', type: 'statement', taxonomy_refs: ids.map((node_id) => ({ node_id, relevance: '' })), metadata: {} },
    ]);
    const unlabelledWarns = () => recorded.filter((e) => e.level === 'warn' && e.message.includes('have no label'));

    it('shows the label for the id that resolves, the raw id for the one that does not, and warns once about the miss', async () => {
      render(<GroundingPanel debate={refs('acc-belief-001', 'saf-beliefs-012', 'saf-beliefs-013')} />);
      await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
      // The unresolved ids stay as raw ids in the table.
      expect(screen.getAllByText('saf-beliefs-012').length).toBeGreaterThan(0);
      // One warn for the panel, not one per row, naming the count and the ids.
      await waitFor(() => expect(unlabelledWarns()).toHaveLength(1));
      expect(unlabelledWarns()[0].message).toMatch(/2 of 3 node ids/);
      expect(unlabelledWarns()[0].message).toContain('saf-beliefs-012');
      expect(unlabelledWarns()[0].message).toMatch(/4 of 4 taxonomy files returned a node list/);
    });

    it('resolves a published-format id from the safetyist file and keeps a missing one as a raw id (t/1999)', async () => {
      // Ids in the form the published taxonomy uses ({pov}-{category}-{NNN}); the numbering has gaps, so
      // saf-beliefs-012 is absent from the file while saf-desires-001 is present.
      mockSafNodes = [{ id: 'saf-desires-001', label: "Humanity's Survival Above All Else" }, { id: 'saf-beliefs-013', label: 'Another belief' }];
      render(<GroundingPanel debate={refs('saf-desires-001', 'saf-beliefs-012')} />);
      await waitFor(() => expect(screen.getByText("Humanity's Survival Above All Else")).toBeInTheDocument());
      expect(screen.getAllByText('saf-beliefs-012').length).toBeGreaterThan(0);
      await waitFor(() => expect(unlabelledWarns()).toHaveLength(1));
      expect(unlabelledWarns()[0].message).toMatch(/1 of 2 node ids/);
      expect(unlabelledWarns()[0].message).toContain('saf-beliefs-012');
    });

    it('does not warn when every id resolves', async () => {
      render(<GroundingPanel debate={refs('acc-belief-001')} />);
      await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
      // Wait for the load to have settled (not just the label to be visible) before asserting that nothing was warned.
      await waitFor(() => expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('Names loaded'));
      expect(unlabelledWarns()).toHaveLength(0);
    });

    it('shows "Loading names…" in the label column until the taxonomy files have loaded, then the label', async () => {
      render(<GroundingPanel debate={refs('acc-belief-001')} />);
      // Synchronously after mount the loads have not settled: no raw id posing as a label.
      expect(screen.getByText('Loading names…')).toBeInTheDocument();
      expect(screen.queryByText('Growth belief')).toBeNull();
      await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
      expect(screen.queryByText('Loading names…')).toBeNull();
    });

    it('after the load, a missing label shows the raw id (not "Loading names…")', async () => {
      render(<GroundingPanel debate={refs('saf-beliefs-012')} />);
      await waitFor(() => expect(screen.queryByText('Loading names…')).toBeNull());
      expect(screen.getAllByText('saf-beliefs-012').length).toBeGreaterThan(1); // id column and label column
    });

    it('announces the load once: a hidden status says "Loading names", then "Names loaded"; tbody carries aria-busy', async () => {
      render(<GroundingPanel debate={refs('acc-belief-001', 'saf-desires-001')} />);
      expect(screen.getByRole('status', { name: '' , hidden: true }).textContent).toBe('Loading names');
      const tbody = document.querySelector('tbody')!;
      expect(tbody).toHaveAttribute('aria-busy', 'true');
      expect(document.querySelectorAll('td[aria-busy]').length).toBe(0); // not per cell
      await waitFor(() => expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('Names loaded'));
      expect(tbody).toHaveAttribute('aria-busy', 'false');
    });

    it('when every taxonomy request fails: raw ids, one explanation line with Try again, no endless "Loading names…"', async () => {
      mockLoadMode = 'fail';
      render(<GroundingPanel debate={refs('acc-belief-001')} />);
      await waitFor(() => expect(screen.getByText(/Names could not be loaded\. Showing ids\./)).toBeInTheDocument());
      expect(screen.queryByText('Loading names…')).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.getAllByText('acc-belief-001').length).toBeGreaterThan(1); // id and label columns
      expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('');
    });

    it('Try again reloads, and the labels appear when the retry succeeds', async () => {
      mockLoadMode = 'fail';
      render(<GroundingPanel debate={refs('acc-belief-001')} />);
      const tryAgain = await screen.findByRole('button', { name: 'Try again' });
      mockLoadMode = 'ok'; // the next load succeeds
      fireEvent.click(tryAgain);
      await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
      expect(screen.queryByText(/Names could not be loaded/)).toBeNull();
      expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('Names loaded');
    });

    it('a load that never settles becomes the failed state after 15 s', async () => {
      vi.useFakeTimers();
      mockLoadMode = 'hang';
      render(<GroundingPanel debate={refs('acc-belief-001')} />);
      expect(screen.getByText('Loading names…')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
      expect(screen.queryByText(/Names could not be loaded/)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
      expect(screen.getByText(/Names could not be loaded\. Showing ids\./)).toBeInTheDocument();
      expect(screen.queryByText('Loading names…')).toBeNull();
    });

    it('when 1 to 3 of the 4 files fail: an accurate partial note with Try again, labels from the files that loaded, raw ids for the rest', async () => {
      mockLoadMode = 'partial'; // safetyist rejects; accelerationist, skeptic, situations answer
      render(<GroundingPanel debate={refs('acc-belief-001', 'saf-desires-001')} />);
      await waitFor(() => expect(screen.getByText('Some names could not be loaded. Those rows show ids.')).toBeInTheDocument());
      expect(screen.queryByText(/^Names could not be loaded/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.getByText('Growth belief')).toBeInTheDocument(); // from the file that loaded
      expect(screen.getAllByText('saf-desires-001').length).toBeGreaterThan(1); // id and label columns: raw id for the failed file
      expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('');
      // One WARN, naming the file count.
      await waitFor(() => expect(unlabelledWarns()).toHaveLength(1));
      expect(unlabelledWarns()[0].message).toMatch(/3 of 4 taxonomy files returned a node list/);
    });

    it('a single missing label after a good load shows the raw id with no failure note', async () => {
      render(<GroundingPanel debate={refs('acc-belief-001', 'saf-beliefs-012')} />);
      await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
      expect(screen.queryByText(/Names could not be loaded/)).toBeNull();
    });

    it('does not warn while the labels are still loading', async () => {
      render(<GroundingPanel debate={refs('saf-beliefs-012')} />);
      expect(unlabelledWarns()).toHaveLength(0);
      // Let the load settle before the test ends, so its late warn cannot land in a later test.
      await waitFor(() => expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('Names loaded'));
    });
  });

  describe('filter, sort and testing tier (t/1999, surviving mutants)', () => {
    // saf-desires-001 x3, saf-desires-002 x2, acc-belief-001 x1. By count desc: s1, s2, acc. By id asc: acc, s1, s2.
    // By label asc (Alpha s2, Beta acc, Gamma s1): s2, acc, s1. The three orders differ, so each sort is pinned.
    const entries = (...ids: string[]) => debateWith(ids.map((node_id, i) => (
      { id: `e${i}`, speaker: 'system', type: 'statement', taxonomy_refs: [{ node_id, relevance: '' }], metadata: {} }
    )));
    const sortDebate = () => entries('saf-desires-001', 'saf-desires-001', 'saf-desires-001', 'saf-desires-002', 'saf-desires-002', 'acc-belief-001');
    const loadSortFixtures = () => {
      mockAccNode = { id: 'acc-belief-001', label: 'Beta belief' };
      mockSafNodes = [{ id: 'saf-desires-001', label: 'Gamma desire' }, { id: 'saf-desires-002', label: 'Alpha desire' }];
    };
    const order = () => Array.from(document.querySelectorAll('.grounding-table tbody tr.grounding-row td.grounding-cell-id')).map((td) => td.textContent);
    const settled = () => waitFor(() => expect(document.querySelector('.grounding-sr-only')?.textContent).toBe('Names loaded'));

    it('sorts by count, descending by default, and ascending after a click on Count', async () => {
      loadSortFixtures();
      render(<GroundingPanel debate={sortDebate()} />);
      await settled();
      expect(order()).toEqual(['saf-desires-001', 'saf-desires-002', 'acc-belief-001']);
      fireEvent.click(screen.getByText(/^Count/));
      expect(order()).toEqual(['acc-belief-001', 'saf-desires-002', 'saf-desires-001']);
    });

    it('sorts by id: ascending on the first click on ID, descending on the second', async () => {
      loadSortFixtures();
      render(<GroundingPanel debate={sortDebate()} />);
      await settled();
      fireEvent.click(screen.getByText(/^ID/));
      expect(order()).toEqual(['acc-belief-001', 'saf-desires-001', 'saf-desires-002']);
      fireEvent.click(screen.getByText(/^ID/));
      expect(order()).toEqual(['saf-desires-002', 'saf-desires-001', 'acc-belief-001']);
    });

    it('sorts by label: ascending on the first click on Label', async () => {
      loadSortFixtures();
      render(<GroundingPanel debate={sortDebate()} />);
      await settled();
      fireEvent.click(screen.getByText(/^Label/));
      expect(order()).toEqual(['saf-desires-002', 'acc-belief-001', 'saf-desires-001']);
    });

    it('filters by id alone and by label alone (either one matches)', async () => {
      loadSortFixtures();
      render(<GroundingPanel debate={sortDebate()} />);
      await settled();
      const box = screen.getByPlaceholderText('Filter by node ID or label...');
      fireEvent.change(box, { target: { value: 'acc-belief' } }); // matches an id, not any label
      expect(order()).toEqual(['acc-belief-001']);
      fireEvent.change(box, { target: { value: 'alpha desire' } }); // matches a label, not any id
      expect(order()).toEqual(['saf-desires-002']);
      fireEvent.change(box, { target: { value: 'ALPHA' } }); // case-insensitive
      expect(order()).toEqual(['saf-desires-002']);
      fireEvent.change(box, { target: { value: 'no such thing' } });
      expect(order()).toEqual([]);
    });

    it('a node with a tier but no id gets no Testing badge (the tier guard needs an id)', async () => {
      mockAccNode = { id: '', label: 'No id', graph_attributes: { debate_tested: { tier: 'well_tested' } } };
      render(<GroundingPanel debate={entries('')} />);
      await settled();
      expect(screen.queryByText('Well-tested')).toBeNull();
    });
  });
});

describe('GroundingPanel — Well-Tested Exclusion box', () => {
  afterEach(() => {
    mockAccNode = { id: 'acc-belief-001', label: 'Growth belief' };
  });

  const citing = (metadata: Record<string, unknown> = {}) => [
    { id: 'e1', speaker: 'accelerationist', type: 'statement', taxonomy_refs: [{ node_id: 'acc-belief-001', relevance: 'r' }], metadata },
  ];

  it('is hidden when the debate ran without the exclusion', () => {
    render(<GroundingPanel debate={debateWith(citing())} />);
    expect(screen.queryByText('Well-Tested Exclusion')).not.toBeInTheDocument();
  });

  it('shows manifest pre-filter counts and warns when cited grounding is still mostly well-tested', async () => {
    mockAccNode = { id: 'acc-belief-001', label: 'Growth belief', graph_attributes: { debate_tested: { tier: 'well_tested' } } };
    const manifest = { injection_manifest: { povNodeIds: ['acc-belief-001'], testing_selection: { well_tested_excluded: 73, greatest_hits_excluded: 12, under_tested_promoted_ids: ['acc-belief-009'] } } };
    const debate = { ...debateWith(citing(manifest)), exclude_greatest_hits: true } as DebateSession;
    render(<GroundingPanel debate={debate} />);
    expect(screen.getByText('Well-Tested Exclusion')).toBeInTheDocument();
    expect(screen.getByText('73')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Well-tested nodes still dominate/)).toBeInTheDocument());
  });

  it('notes a pre-feature debate that has no exclusion diagnostics, without a warning for untested grounding', async () => {
    const debate = { ...debateWith(citing()), exclude_greatest_hits: true } as DebateSession;
    render(<GroundingPanel debate={debate} />);
    expect(screen.getByText(/No exclusion diagnostics recorded/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Growth belief')).toBeInTheDocument());
    expect(screen.queryByText(/Well-tested nodes still dominate/)).not.toBeInTheDocument();
  });

});
