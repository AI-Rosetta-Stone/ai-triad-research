// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4625: BdiGroundingView — the standalone "Why" tab's content (BdiSectionBody), with its own
// empty state (AC5) when a statement has no BDI refs. This used to also back a collapsible BDI
// section in How->Plan, removed as redundant with this always-visible view (t/4625#10).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

// t/4651: TaxNodeDetail (rendered unmocked here) now calls scrollIntoView on open — jsdom
// doesn't implement it.
Element.prototype.scrollIntoView = vi.fn();

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: {} }));
const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

vi.mock('./utils', () => ({
  nodeIdToTab: () => ({ tab: 'skp', colorVar: 'var(--color-skp)' }),
  getNodeLabel: (id: string) => `Label for ${id}`,
  getNodeWeight: () => null,
  focusMainWindowNode: vi.fn(),
  buildExplainPrompt: vi.fn(() => 'prompt'),
  buildSelectionExplainPrompt: vi.fn(() => 'selection prompt'),
  fixMarkdownLinks: (s: string) => s,
  resolvePolRef: (ref: string | { policy_id: string; relevance: string }) =>
    typeof ref === 'string' ? { id: ref, relevance: null } : { id: ref.policy_id, relevance: ref.relevance },
  getPolicyAction: () => 'Some policy action',
}));

vi.mock('../../utils/humanizeSpeakers', () => ({
  humanizeSpeakerIds: (ids: string) => ids,
}));

const lookupPinnedData = vi.fn((id: string) => ({
  type: 'pov' as const,
  pov: 'skeptic' as const,
  node: { id, label: 'Test Node', category: 'Beliefs', description: 'A description' },
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ lookupPinnedData }),
}));

// t/4654: a pov fixture now renders NodeDetail (via TaxNodeDetail's own wrapper), not
// TaxonomyRefDetail — kept mocked too for the policy/unresolved arm.
vi.mock('../taxonomy/NodeDetail', () => ({
  NodeDetail: ({ node }: { node: { id: string } }) => <div data-testid="ref-detail" data-node={node.id} />,
}));
vi.mock('../taxonomy/TaxonomyRefDetail', () => ({
  TaxonomyRefDetail: ({ nodeId, onClose }: { nodeId: string; onClose: () => void }) => (
    <div data-testid="ref-detail" data-node={nodeId}>
      <button onClick={onClose}>close-detail</button>
    </div>
  ),
}));

import { BdiGroundingView } from './TaxonomyRefs';
import type { TaxonomyRef } from '../../types/debate';

const NODE = 'skp-beliefs-164';
const REFS: TaxonomyRef[] = [{ node_id: NODE, relevance: 'why it matters', relevance_score: 0.66 }];

/** A row's button reads "<id> <label>" (t/1308: one button). */
const row = (id: string) => screen.getByRole('button', { name: new RegExp(`^${id} `) });

describe('BdiGroundingView (t/4625 Why tab)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('AC5: shows the empty state when there are no BDI refs at all (e.g. a System entry)', () => {
    renderWithTopic(<BdiGroundingView refs={[]} />);
    expect(screen.getByText('No BDI grounding for this statement.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: NODE })).not.toBeInTheDocument();
  });

  it('renders the per-node entry for a statement with BDI refs, no outer BDI disclosure', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(screen.queryByText('No BDI grounding for this statement.')).not.toBeInTheDocument();
    // No <summary>BDI</summary> toggle — the Why tab selection IS the disclosure. The `BDI` eyebrow (t/778) is a plain heading.
    expect(screen.getByText(/^BDI \(\d+\)$/).closest('summary')).toBeNull();
    expect(screen.getAllByText(NODE).length).toBeGreaterThan(0);
    // t/1308: the explanation is always visible under the row.
    expect(screen.getByText('why it matters')).toBeInTheDocument();
  });

  it('t/4653: shows the node id, label, and relevance text, but no "Relevance ..." weight line', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(row(NODE)).toBeInTheDocument();
    expect(screen.getByText('Label for ' + NODE)).toBeInTheDocument();
    expect(screen.getByText('why it matters')).toBeInTheDocument();
    // Only the per-ref "(Relevance … ; Confidence/Priority/Operationality …)" line is removed.
    expect(screen.queryByText(/Relevance/)).not.toBeInTheDocument();
  });

  it('t/472: no chip row above the group; the id shows once and the relevance score is not shown', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(container.querySelector('.debate-taxonomy-pill')).toBeNull();
    expect(screen.queryByText(`${NODE} (0.66)`)).not.toBeInTheDocument();
    expect(screen.getAllByText(NODE)).toHaveLength(1);
    // PI decision (p/6#150): the score leaves the panel.
    expect(container.querySelector('.debate-reasoning-score')).toBeNull();
    expect(container.textContent).not.toContain('0.66');
  });

  it('t/472: the policy block has no chip row either; the policy id shows once, as its entry button', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={[]} policyRefs={['pol-001']} />);
    expect(container.querySelector('.debate-taxonomy-pill')).toBeNull();
    expect(screen.getAllByText('pol-001')).toHaveLength(1);
    expect(row('pol-001')).toHaveAttribute('aria-expanded', 'false');
  });

  it('t/1308: the open row keeps its marker class and aria-expanded; there is no caret', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} />);
    expect(container.querySelector('.debate-reasoning-caret')).toBeNull();
    fireEvent.click(row(NODE));
    expect(row(NODE)).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelectorAll('.debate-reasoning-item--open')).toHaveLength(1);
    fireEvent.click(row('pol-001'));
    expect(container.querySelector('.debate-reasoning-item--open')).toHaveClass('taxrefs-item-sit');
  });

  it('t/472: a primary ref keeps its marker', () => {
    renderWithTopic(<BdiGroundingView refs={[{ node_id: NODE, relevance: 'r', primary: true }]} />);
    expect(screen.getByLabelText('Primary reference')).toHaveTextContent('★');
  });

  it('t/1308: clicking a ref opens its popup card (nothing inline, not a navigation)', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(row(NODE));
    expect(screen.getByRole('dialog').textContent).toContain(NODE);
    expect(screen.queryByTestId('ref-detail')).not.toBeInTheDocument();
  });

  it('clicking the ref again closes the popup', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    fireEvent.click(row(NODE));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(row(NODE));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a statement with only policy refs (no taxonomy refs) is not treated as empty', () => {
    renderWithTopic(<BdiGroundingView refs={[]} policyRefs={['pol-001']} />);
    expect(screen.queryByText('No BDI grounding for this statement.')).not.toBeInTheDocument();
    expect(screen.getAllByText('pol-001').length).toBeGreaterThan(0);
  });

  it('prefers metaPolicyRefs over policyRefs, matching TaxonomyRefsSection scoping', () => {
    renderWithTopic(<BdiGroundingView refs={[]} policyRefs={['pol-ignored']} metaPolicyRefs={['pol-wins']} />);
    expect(screen.getAllByText('pol-wins').length).toBeGreaterThan(0);
    expect(screen.queryByText('pol-ignored')).not.toBeInTheDocument();
  });
});

// t/187 (t/167#3), changed by t/778: Desires -> Intentions -> Beliefs run as one list with no
// group headings; Situations and policy actions keep theirs.
describe('BdiGroundingView ordering and groups (t/187, t/778)', () => {
  
  const MIXED: TaxonomyRef[] = [
    { node_id: 'acc-beliefs-001', relevance: 'b low', relevance_score: 0.2 },
    { node_id: 'saf-intentions-004', relevance: 'i only', relevance_score: 0.5 },
    { node_id: 'skp-beliefs-009', relevance: 'b high', relevance_score: 0.9 },
    { node_id: 'saf-desires-002', relevance: 'd only', relevance_score: 0.4 },
  ];
  const idsOf = (container: HTMLElement) => [...container.querySelectorAll('.debate-reasoning-node')].map(b => b.textContent);

  it('has no Desires, Intentions or Beliefs headings', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={MIXED} />);
    expect([...container.querySelectorAll('.taxrefs-bdi-group-label')].map(el => el.textContent)).toEqual(['BDI (4)']);
    expect(screen.queryByText(/^(Desires|Intentions|Beliefs)/)).not.toBeInTheDocument();
  });

  it('lists Desires, then Intentions, then Beliefs, sorted by relevance inside each category', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={MIXED} />);
    expect(idsOf(container)).toEqual(['saf-desires-002', 'saf-intentions-004', 'skp-beliefs-009', 'acc-beliefs-001']);
  });

  it('puts situation nodes under their own heading after the BDI list instead of dropping them', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={[...MIXED, { node_id: 'sit-176', relevance: 'context', relevance_score: 0.7 }]} />);
    const labels = [...container.querySelectorAll('.taxrefs-bdi-group-label')].map(el => el.textContent);
    expect(labels).toEqual(['BDI (4)', 'Situations (1)']);
    expect(idsOf(container)[4]).toBe('sit-176');
    expect(within(screen.getByRole('group', { name: 'Situations, 1 node' })).getByText('context')).toBeInTheDocument();
  });

  it('labels the policy block (Design p/14#20)', () => {
    renderWithTopic(<BdiGroundingView refs={MIXED} policyRefs={['pol-007', 'pol-008']} />);
    const pol = screen.getByRole('group', { name: 'Policy actions, 2 actions' });
    expect(within(pol).getByText('Policy actions (2)')).toBeInTheDocument();
  });

  it('shows an unrecognised node id under Situations and records a WARN', () => {
    mockRecord.mockClear();
    renderWithTopic(<BdiGroundingView refs={[{ node_id: 'zzz-unknown', relevance: 'odd', relevance_score: 0.1 }, { node_id: 'sit-001', relevance: 'ok', relevance_score: 0.2 }]} />);
    expect(within(screen.getByRole('group', { name: 'Situations, 2 nodes' })).getByText('odd')).toBeInTheDocument();
    expect(mockRecord).toHaveBeenCalled();
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'debate-workspace' });
    expect(String(mockRecord.mock.calls[0][0].message)).toContain('zzz-unknown');
  });

  it('renders policy refs after the BDI list and the Situations group', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={[...MIXED, { node_id: 'sit-001', relevance: 's', relevance_score: 0.1 }]} policyRefs={['pol-007']} />);
    const body = container.querySelector('.debate-reasoning-section-body') as HTMLElement;
    const blocks = [...body.children].map(c => c.className);
    expect(blocks[0]).toContain('taxrefs-bdi-group');
    expect(blocks[1]).toContain('taxrefs-bdi-group');
    expect(blocks[2]).toBe('taxrefs-policy-refs');
    expect(within(body.children[2] as HTMLElement).getAllByText('pol-007').length).toBeGreaterThan(0);
  });

  it('a click on a row opens the node popup', () => {
    renderWithTopic(<BdiGroundingView refs={MIXED} />);
    fireEvent.click(row('saf-intentions-004'));
    expect(screen.getByRole('dialog').textContent).toContain('saf-intentions-004');
  });

  it('uses the caller-provided emptyText, defaulting to the debate wording', () => {
    const { rerender } = renderWithTopic(<BdiGroundingView refs={[]} />);
    expect(screen.getByText('No BDI grounding for this statement.')).toBeInTheDocument();
    rerender(<BdiGroundingView refs={[]} emptyText="No taxonomy grounding recorded for this answer." />);
    expect(screen.getByText('No taxonomy grounding recorded for this answer.')).toBeInTheDocument();
    expect(screen.queryByText('No BDI grounding for this statement.')).not.toBeInTheDocument();
  });

  it('treats legacy cc- IDs like sit- (no WARN) and groups them under Situations', () => {
    mockRecord.mockClear();
    renderWithTopic(<BdiGroundingView refs={[{ node_id: 'cc-001', relevance: 'legacy cc', relevance_score: 0.5 }, { node_id: 'sit-001', relevance: 'modern sit', relevance_score: 0.6 }]} />);
    const situations = screen.getByRole('group', { name: 'Situations, 2 nodes' });
    expect(within(situations).getByText('legacy cc')).toBeInTheDocument();
    expect(within(situations).getByText('modern sit')).toBeInTheDocument();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('still records a WARN for truly unknown (non-BDI, non-sit, non-cc) node IDs', () => {
    mockRecord.mockClear();
    renderWithTopic(<BdiGroundingView refs={[{ node_id: 'unk-999', relevance: 'unknown', relevance_score: 0.1 }]} />);
    expect(within(screen.getByRole('group', { name: 'Situations, 1 node' })).getByText('unknown')).toBeInTheDocument();
    expect(mockRecord).toHaveBeenCalled();
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'debate-workspace' });
    expect(String(mockRecord.mock.calls[0][0].message)).toContain('unk-999');
  });
});
