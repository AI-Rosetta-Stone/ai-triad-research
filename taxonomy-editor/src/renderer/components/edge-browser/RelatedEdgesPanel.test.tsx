// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing'; // t/2651: the edge browser reads the topic's camps
import { usePreferencesStore } from '../../store/preferencesStore';

const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn() }));

vi.mock('@bridge', () => ({ api: { openExternal } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../shared/TheoryLink', () => ({
  TheoryLink: ({ text }: { text?: string }) => <a href="#doc">{text ?? 'theory-link'}</a>,
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let storeValue: any;
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel?: (s: unknown) => unknown) => sel ? sel(storeValue) : storeValue,
  // Static .getState() used in EdgeRow for getLabelForId
  // Vitest allows module-level property assignment on the mock object
}));

// Patch the static getState on the mock after module resolution
import * as TaxonomyStore from '../../hooks/useTaxonomyStore';

const { RelatedEdgesPanel } = await import('./RelatedEdgesPanel');

function makeEdge(over = {}) {
  return {
    source: 'acc-belief-001',
    target: 'saf-belief-002',
    type: 'SUPPORTS',
    bidirectional: false,
    confidence: 0.9,
    status: 'approved',
    discovered_at: '2026-01-01',
    model: 'test',
    ...over,
  };
}

describe('RelatedEdgesPanel (t/2446)', () => {
  beforeEach(() => {
    openExternal.mockReset();
    storeValue = {
      edgesFile: null,
      edgesLoading: false,
      relatedNodeId: null,
      showRelatedEdges: vi.fn(),
      selectedEdge: null,
      selectEdge: vi.fn(),
      getLabelForId: (id: string) => `L:${id}`,
      navigateToNode: vi.fn(),
      accelerationist: null,
      safetyist: null,
      skeptic: null,
    };
    // Wire static getState used by EdgeRow
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (TaxonomyStore.useTaxonomyStore as any).getState = () => storeValue;
  });

  it('renders nothing when no node is selected', () => {
    const { container } = render(<RelatedEdgesPanel />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the POV-edges TheoryLink bookmark in the panel header', () => {
    storeValue.relatedNodeId = 'acc-belief-001';
    storeValue.edgesFile = {
      edges: [makeEdge()],
      edge_types: [{ type: 'SUPPORTS', bidirectional: false, definition: 'A supports B.' }],
    };

    render(<RelatedEdgesPanel />);

    // The TheoryLink mock renders the text prop we passed (t/2153)
    expect(screen.getByRole('link', { name: 'About POV edges' })).toBeDefined();
  });

  it('t/1189: the header says Related links in Simple view and Related Edges in Advanced view, collapsed label included', () => {
    storeValue.relatedNodeId = 'acc-belief-001';
    storeValue.edgesFile = { edges: [makeEdge()], edge_types: [{ type: 'SUPPORTS', bidirectional: false, definition: 'A supports B.' }] };
    usePreferencesStore.setState({ viewMode: 'simple' });
    const { unmount } = render(<RelatedEdgesPanel />);
    expect(screen.getByRole('heading', { name: 'Related links' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Related Edges' })).toBeNull();
    unmount();
    usePreferencesStore.setState({ viewMode: 'advanced' });
    render(<RelatedEdgesPanel />);
    expect(screen.getByRole('heading', { name: 'Related Edges' })).toBeDefined();
    usePreferencesStore.setState({ viewMode: 'simple' });
  });

  it('t/1221: the collapsed strip says Related links with its expand tooltip in Simple view, Related Edges in Advanced', () => {
    storeValue.relatedNodeId = 'acc-belief-001';
    storeValue.edgesFile = { edges: [makeEdge()], edge_types: [{ type: 'SUPPORTS', bidirectional: false, definition: 'A supports B.' }] };
    for (const [mode, label, tip] of [['simple', 'Related links', 'Expand Related links'], ['advanced', 'Related Edges', 'Expand Related Edges']] as const) {
      usePreferencesStore.setState({ viewMode: mode });
      const { container, unmount } = render(<RelatedEdgesPanel />);
      fireEvent.click(screen.getByTitle('Collapse'));
      const strip = container.querySelector('.pane-collapsed') as HTMLElement;
      expect(strip.getAttribute('title')).toBe(tip);
      expect(strip.querySelector('.pane-collapsed-label')?.textContent).toBe(label);
      unmount();
    }
    usePreferencesStore.setState({ viewMode: 'simple' });
  });

  it('shows loading state', () => {
    storeValue.relatedNodeId = 'acc-belief-001';
    storeValue.edgesLoading = true;

    render(<RelatedEdgesPanel />);

    expect(screen.getByText(/Loading edges/)).toBeDefined();
  });

  describe('superseded "other" endpoint marker (t/4364)', () => {
    it('marks a superseded other-node and navigates to its replacement on click', () => {
      const edge = makeEdge(); // source acc-belief-001, target saf-belief-002
      storeValue.relatedNodeId = 'acc-belief-001';
      storeValue.selectedEdge = edge; // auto-expands this edge's group so the row renders
      storeValue.edgesFile = {
        edges: [edge],
        edge_types: [{ type: 'SUPPORTS', bidirectional: false, definition: 'A supports B.' }],
      };
      storeValue.accelerationist = { nodes: [{ id: 'acc-belief-001', label: 'Live' }] };
      storeValue.safetyist = {
        nodes: [
          { id: 'saf-belief-002', label: 'Old safety belief', superseded_by: 'saf-belief-003' },
          { id: 'saf-belief-003', label: 'New safety belief' },
        ],
      };

      render(<RelatedEdgesPanel />);

      const mark = screen.getByText('superseded');
      expect(mark).toBeInTheDocument();
      fireEvent.click(mark);
      expect(storeValue.navigateToNode).toHaveBeenCalledWith('safetyist', 'saf-belief-003');
    });

    it('shows no marker when the other node is not superseded', () => {
      const edge = makeEdge();
      storeValue.relatedNodeId = 'acc-belief-001';
      storeValue.selectedEdge = edge;
      storeValue.edgesFile = {
        edges: [edge],
        edge_types: [{ type: 'SUPPORTS', bidirectional: false, definition: 'A supports B.' }],
      };
      storeValue.safetyist = { nodes: [{ id: 'saf-belief-002', label: 'Live safety belief' }] };

      render(<RelatedEdgesPanel />);

      expect(screen.queryByText('superseded')).not.toBeInTheDocument();
    });
  });

  // t/4827 — jsdom doesn't apply the imported CSS or compute layout, so assert
  // the min-width:0/flex-wrap rules that let the toolbar shrink instead of
  // overflowing once the Related tab stacks to full width on a narrow pane.
  describe('toolbar filter-row shrink (t/4827)', () => {
    const css = readFileSync(join(import.meta.dirname, 'RelatedEdgesPanel.css'), 'utf8');

    it('lets the toolbar wrap instead of overflowing', () => {
      const block = css.slice(css.indexOf('.related-edges-toolbar {'), css.indexOf('.related-edges-threshold {'));
      expect(block).toMatch(/flex-wrap:\s*wrap;/);
    });

    it.each(['.related-edges-threshold', '.related-edges-threshold-slider', '.related-edges-filter'])(
      'removes the content-size floor on %s so it can shrink below its intrinsic width',
      (selector) => {
        const start = css.indexOf(`${selector} {`);
        expect(start).toBeGreaterThan(-1);
        const block = css.slice(start, css.indexOf('}', start));
        expect(block).toMatch(/min-width:\s*0;/);
      },
    );
  });
});
