// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import userEvent from '@testing-library/user-event';
import { GroundingSection } from './GroundingSection';
import type { GroundingEnvelope } from '@lib/inquiry';
import { BUILTIN_AI_MANIFEST, createTopicContext } from '@lib/topic/browser';

const KNOWN_NODE_IDS = new Set(['acc-beliefs-001', 'saf-beliefs-001', 'skp-beliefs-001']);
const KNOWN_SITUATION_LABELS: Record<string, string> = { 'cc-situations-live': 'Live Situation Label' };

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: (s: { lookupPinnedData: (id: string) => unknown; getLabelForId: (id: string) => string }) => unknown) =>
    selector({
      lookupPinnedData: (id: string) => (KNOWN_NODE_IDS.has(id) ? { type: 'pov', pov: 'accelerationist', node: { id, label: 'resolved' } } : null),
      getLabelForId: (id: string) => KNOWN_SITUATION_LABELS[id] ?? '',
    }),
}));
vi.mock('../shared/LinkedNodePreview', () => ({
  LinkedNodePreview: ({ nodeId }: { nodeId: string }) => <div data-testid="node-preview">{nodeId}</div>,
}));

describe('GroundingSection (t/4591)', () => {
  const mockGrounding: GroundingEnvelope = {
    nodesByCamp: {
      acc: [{ nodeId: 'acc-beliefs-001', label: 'AI acceleration belief node', camp: 'acc' }],
      saf: [{ nodeId: 'saf-beliefs-001', label: 'AI safety belief node', camp: 'saf' }],
      skp: [{ nodeId: 'skp-beliefs-001', label: 'AI skeptic belief node', camp: 'skp' }],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders camp tabs for camps with nodes', () => {
    render(<GroundingSection grounding={mockGrounding} />);
    expect(screen.getByRole('tab', { name: 'Accelerationist' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Safetyist' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Skeptic' })).toBeInTheDocument();
  });

  it('displays nodes for the active tab', () => {
    render(<GroundingSection grounding={mockGrounding} />);
    expect(screen.getByText('AI acceleration belief node')).toBeInTheDocument();
  });

  it('switches tabs when clicked', async () => {
    const user = userEvent.setup();
    render(<GroundingSection grounding={mockGrounding} />);

    const safetyistTab = screen.getByRole('tab', { name: 'Safetyist' });
    await user.click(safetyistTab);

    expect(screen.getByText('AI safety belief node')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Safetyist' })).toHaveAttribute('aria-selected', 'true');
  });

  it('still renders all 4 tabs when every camp is empty (t/4591 Design gap A)', () => {
    const emptyGrounding: GroundingEnvelope = { nodesByCamp: {} };
    render(<GroundingSection grounding={emptyGrounding} />);
    expect(screen.getByRole('tab', { name: 'Accelerationist' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Safetyist' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Skeptic' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Situation' })).toBeInTheDocument();
    expect(screen.getByText('No grounding items for Accelerationist')).toBeInTheDocument();
  });

  it('renders the Situation tab even without situationNodes (t/4591 Design gap A)', () => {
    render(<GroundingSection grounding={mockGrounding} />);
    expect(screen.getByRole('tab', { name: 'Situation' })).toBeInTheDocument();
  });

  it('falls back to anchorSummary when the anchor situation id does not resolve (t/4674)', async () => {
    const user = userEvent.setup();
    const groundingWithAnchorOnly: GroundingEnvelope = {
      nodesByCamp: {},
      anchorSituationId: 'cc-situations-999',
      anchorSummary: 'Anchor situation summary',
    };

    render(<GroundingSection grounding={groundingWithAnchorOnly} />);
    await user.click(screen.getByRole('tab', { name: 'Situation' }));
    expect(screen.getByText('Anchor situation summary')).toBeInTheDocument();
  });

  it('shows the resolved situation label instead of anchorSummary when the id resolves (t/4674)', async () => {
    const user = userEvent.setup();
    const groundingWithResolvableAnchor: GroundingEnvelope = {
      nodesByCamp: {},
      anchorSituationId: 'cc-situations-live',
      anchorSummary: 'A long paraphrased summary that should be overridden by the label',
    };

    render(<GroundingSection grounding={groundingWithResolvableAnchor} />);
    await user.click(screen.getByRole('tab', { name: 'Situation' }));
    expect(screen.getByText('Live Situation Label')).toBeInTheDocument();
    expect(screen.queryByText('A long paraphrased summary that should be overridden by the label')).not.toBeInTheDocument();
  });

  it('limits situation tab to top 3 nodes', async () => {
    const user = userEvent.setup();
    const groundingWithManyNodes: GroundingEnvelope = {
      nodesByCamp: { acc: [{ nodeId: 'acc-beliefs-001', label: 'AI acceleration belief node', camp: 'acc' }] },
      situationNodes: [
        { nodeId: 'cc-situations-001', label: 'Situation One' },
        { nodeId: 'cc-situations-002', label: 'Situation Two' },
        { nodeId: 'cc-situations-003', label: 'Situation Three' },
        { nodeId: 'cc-situations-004', label: 'Situation Four' },
      ],
    };

    render(<GroundingSection grounding={groundingWithManyNodes} />);
    await user.click(screen.getByRole('tab', { name: 'Situation' }));

    expect(screen.getByText('Situation One')).toBeInTheDocument();
    expect(screen.getByText('Situation Two')).toBeInTheDocument();
    expect(screen.getByText('Situation Three')).toBeInTheDocument();
    expect(screen.queryByText('Situation Four')).not.toBeInTheDocument();
  });

  it('supports keyboard navigation', async () => {
    const user = userEvent.setup();
    render(<GroundingSection grounding={mockGrounding} />);

    const firstRow = screen.getByText('AI acceleration belief node').closest('tr');
    expect(firstRow).not.toBeNull();
    firstRow!.focus();
    await user.keyboard('{Enter}');
    expect(firstRow).toHaveAttribute('aria-selected', 'true');
  });

  it('renders node preview on row selection', async () => {
    const user = userEvent.setup();
    render(<GroundingSection grounding={mockGrounding} />);

    const firstRow = screen.getByText('AI acceleration belief node').closest('tr');
    expect(firstRow).not.toBeNull();
    await user.click(firstRow!);
    expect(screen.getByTestId('node-preview')).toHaveTextContent('acc-beliefs-001');
  });

  it('selects the first row by default when a tab opens (t/4591 Design gap C)', () => {
    render(<GroundingSection grounding={mockGrounding} />);
    const firstRow = screen.getByText('AI acceleration belief node').closest('tr');
    expect(firstRow).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('node-preview')).toHaveTextContent('acc-beliefs-001');
  });

  it('shows missing node message when node not in taxonomy', async () => {
    const user = userEvent.setup();
    const groundingWithMissingNode: GroundingEnvelope = {
      nodesByCamp: {
        acc: [{ nodeId: 'acc-deleted-999', label: 'Stale label', camp: 'acc' }],
      },
    };

    render(<GroundingSection grounding={groundingWithMissingNode} />);
    const firstRow = screen.getByText('Stale label').closest('tr');
    expect(firstRow).not.toBeNull();
    await user.click(firstRow!);
    expect(screen.getByText('This item is no longer in the taxonomy (acc-deleted-999)')).toBeInTheDocument();
  });

  it('t/998: camp nodes with neither id nor label are not rows; an explanation shows instead of blank rows', () => {
    const blank = { nodesByCamp: { acc: [{}, {}, {}], saf: [{ nodeId: 'saf-beliefs-001', label: 'AI safety belief node', camp: 'saf' }] } } as unknown as GroundingEnvelope;
    render(<GroundingSection grounding={blank} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('The Accelerationist grounding items are not available on this shared result.')).toBeInTheDocument();
  });

  it('t/998: a row with a label but no id (public projection) still shows', async () => {
    const user = userEvent.setup();
    const g = { nodesByCamp: { saf: [{ label: 'AI safety belief node', camp: 'saf' }] } } as unknown as GroundingEnvelope;
    render(<GroundingSection grounding={g} />);
    await user.click(screen.getByRole('tab', { name: 'Safetyist' }));
    expect(screen.getByText('AI safety belief node')).toBeInTheDocument();
  });
});

/** A topic with two camps of its own, to check that no AI camp is named under it (t/2763). */
const TWO_CAMPS = (() => {
  const base = BUILTIN_AI_MANIFEST.camps[0];
  return createTopicContext({
    ...structuredClone(BUILTIN_AI_MANIFEST),
    camps: [
      { ...base, key: 'alpha', prefix: 'alp', label: 'Alpha' },
      { ...base, key: 'beta', prefix: 'bet', label: 'Beta' },
    ],
  }, { packRoot: '<fixture>' });
})();

describe('GroundingSection under another topic (t/2763)', () => {
  it("has a tab per camp of the topic and names no AI camp", () => {
    render(<GroundingSection grounding={{ nodesByCamp: {} }} />, TWO_CAMPS);
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Alpha', 'Beta', 'Situation']);
    expect(screen.getByText('No grounding items for Alpha')).toBeInTheDocument();
  });
});
