// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1369 (Design t/1369#1, human request; amends t/1308): in the debate Why tab the BDI / Situations / Policy actions
// groups are disclosures, closed by default and not remembered. Chat keeps the t/1308 layout until t/1371 opts in.
// Mocks as in TaxonomyRefs.compactWhy.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
const { mockGoToPath } = vi.hoisted(() => ({ mockGoToPath: vi.fn() }));
vi.mock('../../navigation/restore', () => ({ goToPath: mockGoToPath }));
import { render, screen, fireEvent } from '@testing-library/react';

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
  { node_id: 'sit-003', relevance: 'situation reason', relevance_score: 0.6 },
];

const groupToggle = (name: RegExp) => screen.getByRole('button', { name });
const rowButton = (id: string) => screen.queryByRole('button', { name: new RegExp(`^${id}\\b`) });

describe('Why groups collapsed by default (t/1369)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('every group starts closed: a header with caret, name and count, a one-line title preview, and no rows shown', () => {
    const { container } = render(<BdiGroundingView refs={REFS} policyRefs={['pol-001', 'pol-002']} collapsibleGroups />);
    const bdi = groupToggle(/^BDI \(2\)/);
    const sit = groupToggle(/^Situations \(1\)/);
    const pol = groupToggle(/^Policy actions \(2\)/);
    for (const t of [bdi, sit, pol]) {
      expect(t.getAttribute('aria-expanded')).toBe('false');
      expect(t.querySelector('.debate-why-group-caret')?.textContent).toBe('▸');
      expect(document.getElementById(t.getAttribute('aria-controls')!)?.hidden).toBe(true);
    }
    expect(bdi.querySelector('.debate-why-group-preview')?.textContent).toBe('Label for acc-desires-042, Label for acc-beliefs-007'); // the rows' D-I-B order
    expect(pol.querySelector('.debate-why-group-preview')?.textContent).toBe('Some policy action, Some policy action');
    expect(rowButton('acc-beliefs-007')).toBeNull();
    expect(container.querySelectorAll('.debate-why-group--open')).toHaveLength(0);
  });

  it('a ref with its own label previews that label, not the taxonomy lookup', () => {
    render(<BdiGroundingView refs={[{ node_id: 'sit-009', label: 'Own label', relevance: 'r' }]} collapsibleGroups />);
    expect(groupToggle(/^Situations \(1\)/).querySelector('.debate-why-group-preview')?.textContent).toBe('Own label');
  });

  it('opening a group shows its rows as t/1308 built them and drops the preview; the others stay closed', () => {
    render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const bdi = groupToggle(/^BDI \(2\)/);
    fireEvent.click(bdi);
    expect(bdi.getAttribute('aria-expanded')).toBe('true');
    expect(bdi.querySelector('.debate-why-group-preview')).toBeNull();
    expect(document.getElementById(bdi.getAttribute('aria-controls')!)?.hidden).toBe(false);
    expect(rowButton('acc-beliefs-007')).not.toBeNull();
    expect(screen.getByText('belief reason')).toBeVisible();
    expect(rowButton('sit-003')).toBeNull();
    fireEvent.click(bdi);
    expect(bdi.getAttribute('aria-expanded')).toBe('false');
    expect(rowButton('acc-beliefs-007')).toBeNull();
  });

  it('the header is a real button, so Enter and Space work and it sits in the tab order', () => {
    render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const sit = groupToggle(/^Situations \(1\)/);
    expect(sit.tagName).toBe('BUTTON');
    expect(sit.getAttribute('type')).toBe('button');
  });

  it('closing a group closes a node popup opened from one of its rows', () => {
    render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const sit = groupToggle(/^Situations \(1\)/);
    fireEvent.click(sit);
    fireEvent.click(rowButton('sit-003')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(sit);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closing a different group leaves the popup open', () => {
    render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const bdi = groupToggle(/^BDI \(2\)/);
    const sit = groupToggle(/^Situations \(1\)/);
    fireEvent.click(bdi);
    fireEvent.click(sit);
    fireEvent.click(rowButton('sit-003')!);
    fireEvent.click(bdi);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('is not remembered: a fresh mount starts closed again', () => {
    const { unmount } = render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(groupToggle(/^BDI \(2\)/));
    unmount();
    render(<BdiGroundingView refs={REFS} collapsibleGroups />);
    expect(groupToggle(/^BDI \(2\)/).getAttribute('aria-expanded')).toBe('false');
  });

  it('without collapsibleGroups (Chat until t/1371) the t/1308 layout is unchanged: plain headings, rows shown', () => {
    render(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} />);
    expect(screen.queryByRole('button', { name: /^(BDI|Situations|Policy actions)/ })).toBeNull();
    expect(screen.getByText('BDI (2)')).toBeInTheDocument();
    expect(screen.getByText('Situations (1)')).toBeInTheDocument();
    expect(screen.getByText('Policy actions (1)')).toBeInTheDocument();
    expect(rowButton('acc-beliefs-007')).not.toBeNull();
    expect(document.querySelector('.debate-why-group-toggle')).toBeNull();
  });
});
