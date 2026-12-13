// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1443 (PI, Design t/1443#2; amends t/1369): in the debate Why tab the BDI / Situations / Policy actions headings are plain,
// always-open headings with their count, and each ROW is a disclosure: a caret button at its start toggles the explanation, closed
// by default, hidden while closed, rows independent, not remembered. The id + label still open the node popup.
// Mocks as in TaxonomyRefs.compactWhy.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const { mockGoToPath } = vi.hoisted(() => ({ mockGoToPath: vi.fn() }));
vi.mock('../../navigation/restore', () => ({ goToPath: mockGoToPath }));
import { screen, fireEvent } from '@testing-library/react';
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
  { node_id: 'sit-003', relevance: 'situation reason', relevance_score: 0.6 },
];

const caret = (id: string) => screen.getByRole('button', { name: new RegExp(`^(Show|Hide) explanation: Label for ${id}$`) });
const rowButton = (id: string) => screen.queryByRole('button', { name: new RegExp(`^${id}\\b`) });

describe('Why rows are disclosures, group headings are plain (t/1443)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('headings are plain text with the count: no button, no caret, no preview line', () => {
    const { container } = renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001', 'pol-002']} collapsibleGroups />);
    expect(screen.getByText('BDI (2)')).toBeInTheDocument();
    expect(screen.getByText('Situations (1)')).toBeInTheDocument();
    expect(screen.getByText('Policy actions (2)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(BDI|Situations|Policy actions) \(/ })).toBeNull();
    expect(container.querySelector('.debate-why-group-toggle, .debate-why-group-preview, .debate-why-group-caret')).toBeNull();
  });

  it('every title line is shown at once; every explanation starts closed and hidden from the accessibility tree', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} collapsibleGroups />);
    expect(rowButton('acc-beliefs-007')).not.toBeNull();
    expect(rowButton('sit-003')).not.toBeNull();
    for (const id of ['acc-beliefs-007', 'acc-desires-042', 'sit-003']) {
      const c = caret(id);
      expect(c.getAttribute('aria-expanded')).toBe('false');
      expect(c.querySelector('.debate-why-row-caret-glyph')?.textContent).toBe('▸');
      expect(document.getElementById(c.getAttribute('aria-controls')!)?.hidden).toBe(true);
    }
    expect(screen.getByText('belief reason')).not.toBeVisible(); // hidden: not in the accessibility tree
  });

  it('the caret opens and closes its own explanation only; the other rows stay as they were', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(caret('acc-beliefs-007'));
    expect(caret('acc-beliefs-007').getAttribute('aria-expanded')).toBe('true');
    expect(caret('acc-beliefs-007').getAttribute('aria-label')).toBe('Hide explanation: Label for acc-beliefs-007');
    expect(screen.getByText('belief reason')).toBeVisible();
    expect(screen.getByText('desire reason')).not.toBeVisible();
    fireEvent.click(caret('acc-desires-042')); // opening another does not close the first
    expect(screen.getByText('belief reason')).toBeVisible();
    expect(screen.getByText('desire reason')).toBeVisible();
    fireEvent.click(caret('acc-beliefs-007'));
    expect(screen.getByText('belief reason')).not.toBeVisible();
    expect(screen.getByText('desire reason')).toBeVisible();
  });

  it('the caret is a real button before the id/label button in the tab order, and a different target', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const c = caret('sit-003');
    const r = rowButton('sit-003')!;
    expect(c.tagName).toBe('BUTTON');
    expect(c.getAttribute('type')).toBe('button');
    expect(c).not.toBe(r);
    expect(c.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the id and label still open the node popup, whether or not the explanation is open', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(rowButton('sit-003')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(caret('sit-003').getAttribute('aria-expanded')).toBe('false');
  });

  it('closing a row\'s explanation closes a node popup opened from that row; closing another row leaves it', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(caret('sit-003'));
    fireEvent.click(caret('acc-beliefs-007'));
    fireEvent.click(rowButton('sit-003')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(caret('acc-beliefs-007')); // another row: popup stays
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(caret('sit-003'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("expanding a row's explanation leaves that row's node popup open (only closing it closes the popup)", () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(rowButton('sit-003')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(caret('sit-003')); // closed -> open
    expect(caret('sit-003').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a policy action row is a disclosure too: closed by default, its caret opens its own explanation', () => {
    renderWithTopic(<BdiGroundingView refs={[]} policyRefs={[{ policy_id: 'pol-001', relevance: 'policy reason' }, 'pol-002'] as never} collapsibleGroups />);
    const carets = screen.getAllByRole('button', { name: /^Show explanation: Some policy action$/ });
    expect(carets).toHaveLength(2);
    expect(screen.getByText('policy reason')).not.toBeVisible();
    fireEvent.click(carets[0]);
    expect(carets[0].getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('policy reason')).toBeVisible();
    expect(carets[1].getAttribute('aria-expanded')).toBe('false');
  });

  it('a row with no explanation text has no caret', () => {
    renderWithTopic(<BdiGroundingView refs={[{ node_id: 'acc-beliefs-001', relevance: '' }]} collapsibleGroups />);
    expect(rowButton('acc-beliefs-001')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /explanation/ })).toBeNull();
  });

  it('is not remembered: a fresh mount starts closed again', () => {
    const { unmount } = renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(caret('acc-beliefs-007'));
    unmount();
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    expect(caret('acc-beliefs-007').getAttribute('aria-expanded')).toBe('false');
  });

  it('without collapsibleGroups (Chat\'s own replies) the t/1308 layout is unchanged: rows with the sentence always shown, no caret', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} />);
    expect(screen.queryByRole('button', { name: /explanation/ })).toBeNull();
    expect(screen.getByText('BDI (2)')).toBeInTheDocument();
    expect(rowButton('acc-beliefs-007')).not.toBeNull();
    expect(screen.getByText('belief reason')).toBeVisible();
  });
});

describe('caret focus ring stays off the row text (CSS pin, Design t/1443#7)', () => {
  const css = readFileSync(join(import.meta.dirname, 'TaxonomyRefs.css'), 'utf8');
  it('the ring is a 24px ::after box centred in the 44px target, not an outline on the whole button', () => {
    expect(css).toMatch(/\.debate-why-row-caret:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
    const rule = /\.debate-why-row-caret:focus-visible::after\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/width:\s*24px/);
    expect(rule).toMatch(/height:\s*24px/);
    expect(rule).toMatch(/outline:\s*3px solid var\(--focus-ring\)/);
  });
  it('a heading leaves room above the first row on a phone', () => {
    expect(css).toMatch(/@media \(max-width: 767px\)\s*\{[^@]*\.debate-why-head\s*\{\s*margin-bottom:\s*8px/);
  });
});

describe('Expand all / Collapse all (t/1615)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const control = () => screen.queryByRole('button', { name: /^(Expand|Collapse) all$/ });
  const open = (id: string) => caret(id).getAttribute('aria-expanded') === 'true';
  const ALL = ['acc-beliefs-007', 'acc-desires-042', 'sit-003'];

  it('one control, on the first group heading line, reading Expand all while any row is closed', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} collapsibleGroups />);
    expect(screen.getAllByRole('button', { name: /^(Expand|Collapse) all$/ })).toHaveLength(1);
    const c = control()!;
    expect(c.textContent).toBe('Expand all');
    expect(c.closest('.debate-why-head')?.textContent).toContain('BDI (2)');
    expect(c.getAttribute('aria-controls')).toBeTruthy();
  });

  it('Expand all opens every row in every group, and the label becomes Collapse all', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001', 'pol-002']} collapsibleGroups />);
    fireEvent.click(control()!);
    expect(ALL.every(open)).toBe(true);
    expect(screen.getAllByRole('button', { name: /^Hide explanation: Some policy action$/ })).toHaveLength(2);
    expect(control()!.textContent).toBe('Collapse all');
  });

  it('Collapse all closes every row and the label returns to Expand all', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} policyRefs={['pol-001']} collapsibleGroups />);
    fireEvent.click(control()!);
    fireEvent.click(control()!);
    expect(ALL.some(open)).toBe(false);
    expect(control()!.textContent).toBe('Expand all');
  });

  it('a mixed state reads Expand all; closing one row of an all-open panel flips Collapse all back to Expand all; opening the last flips it forward', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(caret('acc-beliefs-007'));
    expect(control()!.textContent).toBe('Expand all');
    fireEvent.click(caret('acc-desires-042'));
    fireEvent.click(caret('sit-003'));
    expect(control()!.textContent).toBe('Collapse all');
    fireEvent.click(caret('sit-003'));
    expect(control()!.textContent).toBe('Expand all');
  });

  it('from a mixed state Expand all opens the closed rows and keeps the open ones open', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(caret('sit-003'));
    fireEvent.click(control()!);
    expect(ALL.every(open)).toBe(true);
  });

  it('Collapse all closes a node popup opened from an expanded row, as that row\'s own toggle does', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    fireEvent.click(control()!);
    fireEvent.click(rowButton('sit-003')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(control()!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('focus stays on the control after a click, and it comes before the rows in the tab order', () => {
    renderWithTopic(<BdiGroundingView refs={REFS} collapsibleGroups />);
    const c = control()!;
    c.focus();
    fireEvent.click(c);
    expect(document.activeElement).toBe(control());
    expect(c.compareDocumentPosition(caret('acc-beliefs-007')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows nothing with fewer than two rows, and nothing where the groups are not collapsible', () => {
    const { unmount } = renderWithTopic(<BdiGroundingView refs={[REFS[0]]} collapsibleGroups />);
    expect(control()).toBeNull();
    unmount();
    renderWithTopic(<BdiGroundingView refs={REFS} />);
    expect(control()).toBeNull();
  });

  it('sits on the Situations heading when there is no BDI group, and on Policy actions when it is the only group', () => {
    const { unmount } = renderWithTopic(<BdiGroundingView refs={[REFS[2], { node_id: 'sit-004', relevance: 'another', relevance_score: 0.4 }]} collapsibleGroups />);
    expect(control()!.closest('.debate-why-head')?.textContent).toContain('Situations (2)');
    unmount();
    renderWithTopic(<BdiGroundingView refs={[]} policyRefs={['pol-001', 'pol-002']} collapsibleGroups />);
    expect(control()!.closest('.debate-why-head')?.textContent).toContain('Policy actions (2)');
  });
});
