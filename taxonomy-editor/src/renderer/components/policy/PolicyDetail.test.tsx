// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3304: a policy's detail offers a debate on it, and not for a retired one. A merged id shows the kept policy.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, cleanup, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const h = vi.hoisted(() => ({ dialog: null as null | Record<string, unknown>, setToolbarPanel: vi.fn(), setActiveTab: vi.fn() }));
let state: any;

vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = (selector: (s: unknown) => unknown) => selector(state);
  hook.getState = () => state;
  return { useTaxonomyStore: hook };
});
vi.mock('../debate/NewDebateDialog', () => ({
  NewDebateDialog: (props: Record<string, unknown>) => { h.dialog = props; return <div>new-debate-open</div>; },
}));
vi.mock('./PolicySourcesPanel', () => ({ PolicySourcesPanel: ({ policyId }: { policyId: string }) => <div>sources-for-{policyId}</div> }));
vi.mock('../organizations/StakeholderSection', () => ({ StakeholderSection: () => null }));

const { PolicyDetail } = await import('./PolicyDetail');

describe('PolicyDetail (t/3304)', () => {
  beforeEach(() => {
    h.dialog = null;
    state = {
      setToolbarPanel: h.setToolbarPanel,
      setActiveTab: h.setActiveTab,
      policyRegistry: [
        { id: 'pol-001', action: 'Require audits.', member_count: 1, source_povs: [] },
        { id: 'pol-002', action: 'Ban everything', status: 'archived', member_count: 1, source_povs: [] },
        { id: 'pol-003', action: 'Audit rule, old wording', status: 'merged', merged_into: 'pol-001', member_count: 1, source_povs: [] },
      ],
      accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Audits help', graph_attributes: { policy_actions: [{ policy_id: 'pol-001', framing: 'Cheap.' }] } }] },
      safetyist: { nodes: [] },
      skeptic: { nodes: [] },
    };
  });
  afterEach(cleanup);

  it('opens New Debate filled from the policy, and returns focus to the button on close', () => {
    renderWithTopic(<PolicyDetail policyId="pol-001" onBack={() => {}} />);
    const button = screen.getByRole('button', { name: 'Debate this policy' });
    fireEvent.click(button);
    expect(h.dialog).toMatchObject({ initialTopic: 'Should we adopt this policy: Require audits?', policyId: 'pol-001' });
    expect(String(h.dialog!['initialBackground'])).toContain('Audits help. Cheap.');

    act(() => { (h.dialog!['onClose'] as () => void)(); });
    expect(screen.queryByText('new-debate-open')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('shows one plain sentence when the question cannot be made, not the error text', () => {
    state.accelerationist = null;
    state.safetyist = null;
    state.skeptic = null;
    state.policyRegistry = [{ id: 'pol-001', action: 'Require audits.', member_count: 1, source_povs: [] }];
    renderWithTopic(<PolicyDetail policyId="pol-001" onBack={() => {}} />);
    state.policyRegistry = []; // gone between the screen and the click
    fireEvent.click(screen.getByRole('button', { name: 'Debate this policy' }));
    expect(screen.getByRole('alert').textContent).toBe('A debate can\u2019t be started from this policy.');
    expect(screen.queryByText('new-debate-open')).toBeNull();
  });

  it('switches to the Debate tab once the debate is created', () => {
    renderWithTopic(<PolicyDetail policyId="pol-001" onBack={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Debate this policy' }));
    act(() => { (h.dialog!['onCreated'] as () => void)(); });
    expect(h.setToolbarPanel).toHaveBeenCalledWith(null);
    expect(h.setActiveTab).toHaveBeenCalledWith('debate');
  });

  it('offers no debate for a retired policy', () => {
    renderWithTopic(<PolicyDetail policyId="pol-002" onBack={() => {}} />);
    expect(screen.getByText('This policy is retired.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Debate this policy' })).toBeNull();
  });

  it('shows the kept policy for a merged id', () => {
    renderWithTopic(<PolicyDetail policyId="pol-003" onBack={() => {}} />);
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('Require audits.');
    expect(screen.getByText('sources-for-pol-001')).toBeTruthy();
  });
});
