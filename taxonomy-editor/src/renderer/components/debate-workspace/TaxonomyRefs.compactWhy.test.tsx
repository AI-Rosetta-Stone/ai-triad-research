// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/778, t/1308: the Why panel (debate and Chat): no BDI group headings, the id and label as one button that opens
// the node popup, the relevance sentence always visible under it, no caret and no Expand all.

import { describe, it, expect, vi, beforeEach } from 'vitest';
const { mockGoToPath } = vi.hoisted(() => ({ mockGoToPath: vi.fn() }));
vi.mock('../../navigation/restore', () => ({ goToPath: mockGoToPath }));
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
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

const REFS: TaxonomyRef[] = [
  { node_id: 'acc-beliefs-007', relevance: 'belief reason', relevance_score: 0.9 },
  { node_id: 'acc-desires-042', relevance: 'desire reason', relevance_score: 0.5 },
  { node_id: 'acc-intentions-011', relevance: 'intention reason', relevance_score: 0.7 },
  { node_id: 'sit-003', relevance: 'situation reason', relevance_score: 0.6 },
];

const rowButton = (id: string) => screen.getByRole('button', { name: new RegExp(`^${id}\\b`) });

const DEFAULT_LOOKUP = lookupPinnedData.getMockImplementation()!;

describe('BdiGroundingView (t/778, t/1308)', () => {
  beforeEach(() => { vi.clearAllMocks(); lookupPinnedData.mockImplementation(DEFAULT_LOOKUP); });

  it('drops the Desires, Intentions and Beliefs headings but keeps Situations, in D-I-B order', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(screen.queryByText(/^Desires/)).toBeNull();
    expect(screen.queryByText(/^Intentions/)).toBeNull();
    expect(screen.queryByText(/^Beliefs/)).toBeNull();
    expect(screen.getByText('Situations (1)')).toBeInTheDocument();
    const ids = Array.from(container.querySelectorAll('.debate-reasoning-node')).map(b => b.textContent);
    expect(ids).toEqual(['acc-desires-042', 'acc-intentions-011', 'acc-beliefs-007', 'sit-003']);
  });

  it('the id and the label are ONE button; the relevance sentence is outside it and always visible', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} />);
    const btn = container.querySelector('.debate-why-row-trigger') as HTMLElement;
    expect(btn.querySelector('.debate-reasoning-node')?.textContent).toBe('acc-desires-042');
    expect(btn.querySelector('.debate-why-row-label')?.textContent).toBe('Label for acc-desires-042');
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const sentence = screen.getByText('desire reason');
    expect(sentence).toBeInTheDocument();
    expect(btn.contains(sentence)).toBe(false);
    for (const t of ['intention reason', 'belief reason', 'situation reason']) expect(screen.getByText(t)).toBeInTheDocument();
  });

  it('has no caret and no Expand all / Collapse all control', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} />);
    expect(container.querySelector('.debate-reasoning-caret')).toBeNull();
    expect(screen.queryByRole('button', { name: /Expand all|Collapse all/ })).toBeNull();
    expect(container.textContent).not.toMatch(/[▸▾]/);
  });

  it('pressing the row opens the node popup with aria-expanded; pressing it again closes it', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    const btn = rowButton('acc-desires-042');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog', { name: 'Test Node' })).toBeInTheDocument();
    // Nothing expanded in the list: the sentence is still the only copy.
    expect(screen.getAllByText('desire reason')).toHaveLength(1);
    fireEvent.click(btn);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });

  it('one popup at a time: opening another row replaces it', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    fireEvent.click(rowButton('acc-desires-042'));
    fireEvent.click(rowButton('acc-beliefs-007'));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog').textContent).toContain('acc-beliefs-007');
  });

  it('the popup holds id, title, camp tag, category, description and Open in Taxonomy', () => {
    lookupPinnedData.mockReturnValue({ type: 'pov', pov: 'accelerationist', node: { id: 'acc-desires-042', label: 'Speed matters', category: 'Desires', description: 'Move fast.' } } as never);
    renderWithTopic(<BdiGroundingView refs={[REFS[1]]} />);
    fireEvent.click(rowButton('acc-desires-042'));
    const dlg = screen.getByRole('dialog');
    expect(dlg.textContent).toContain('acc-desires-042');
    expect(dlg.textContent).toContain('Speed matters');
    expect(dlg.textContent).toContain('Desire');
    expect(dlg.textContent).toContain('Move fast.');
    expect(dlg.querySelector('.oped-camptag-acc')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Taxonomy' }));
    expect(mockGoToPath).toHaveBeenCalledWith(BUILTIN_AI_CONTEXT, '/taxonomy/acc?node=acc-desires-042');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Esc closes the popup and focus goes back to the row; focus moves into the card on open', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    const btn = rowButton('acc-desires-042');
    btn.focus();
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(btn).toHaveFocus();
  });

  it('a press outside the popup closes it; the Close button closes it too', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    fireEvent.click(rowButton('acc-desires-042'));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(rowButton('acc-desires-042'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a policy action opens a card with its text and no Open in Taxonomy link', () => {
    lookupPinnedData.mockReturnValue({ type: 'policy', policy: { id: 'pol-001', action: 'Fund research', description: 'Public money.', source_povs: [], member_count: 1 }, referencingNodes: [] } as never);
    renderWithTopic(<BdiGroundingView refs={[]} policyRefs={['pol-001']} />);
    fireEvent.click(rowButton('pol-001'));
    const dlg = screen.getByRole('dialog', { name: 'Fund research' });
    expect(dlg.textContent).toContain('Public money.');
    expect(screen.queryByRole('button', { name: 'Open in Taxonomy' })).toBeNull();
  });

  it('the first heading has no control beside it', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} />);
    const head = container.querySelector('.debate-why-head') as HTMLElement;
    expect(head.querySelector('.taxrefs-bdi-group-label')?.textContent).toBe('BDI (3)'); // t/1369, Design p/53#80: the plain heading carries its count like the others
    expect(head.querySelector('button')).toBeNull();
  });
});
