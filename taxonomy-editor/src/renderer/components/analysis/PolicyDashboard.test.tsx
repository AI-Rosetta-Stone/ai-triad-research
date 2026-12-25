// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let policyRegistry: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let povNodes: any = {};
const setToolbarPanel = vi.fn();
vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { policyRegistry, edgesFile: null, setToolbarPanel, ...povNodes };
    return selector ? selector(state) : state;
  };
  // getState is only reached when edgesFile is set (not in these tests).
  hook.getState = () => ({});
  hook.setState = () => {};
  return { useTaxonomyStore: hook };
});
vi.mock('../policy/PolicySourcesPanel', () => ({
  getPolicySourceIndex: () => Promise.resolve({}),
  PolicySourcesPanel: ({ policyId }: { policyId: string }) => <div>sources-for-{policyId}</div>,
}));
vi.mock('../organizations/StakeholderSection', () => ({
  StakeholderSection: ({ nodeId, queryType }: { nodeId: string; queryType: string }) => <div>stakeholders-{queryType}-{nodeId}</div>,
}));

const { PolicyDashboard } = await import('./PolicyDashboard');
const { POLICY_ALIGNMENT_SECTION_ID } = await import('./PolicyAlignmentSection');

describe('PolicyDashboard (t/1025)', () => {
  beforeEach(() => {
    povNodes = {
      accelerationist: { nodes: [{ id: 'acc-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-1', framing: 'Build faster' }] } }] },
      safetyist: { nodes: [{ id: 'saf-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-1', framing: 'Build carefully' }] } }] },
    };
    policyRegistry = [
      { id: 'pol-1', action: 'Ban frontier training runs', member_count: 5, source_povs: ['accelerationist', 'safetyist'] },
      { id: 'pol-2', action: 'Open-source all weights', member_count: 2, source_povs: ['skeptic'] },
    ];
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows an empty state when the registry is not loaded', () => {
    policyRegistry = null;
    render(<PolicyDashboard />);
    expect(screen.getByText(/No policy registry loaded/)).toBeInTheDocument();
  });

  it('renders summary stats and the top-referenced list', () => {
    render(<PolicyDashboard />);
    expect(screen.getByText('Total Policies')).toBeInTheDocument();
    expect(screen.getByText('Cross-Perspective (registry)')).toBeInTheDocument();
    const top10 = screen.getByText('Top 10 Most-Referenced Policies').closest('.policy-dashboard-section') as HTMLElement;
    expect(within(top10).getByText('pol-1')).toBeInTheDocument();
    expect(within(top10).getByText('Ban frontier training runs')).toBeInTheDocument();
  });

  it('opens the sources detail when a policy row is clicked', () => {
    render(<PolicyDashboard />);
    const top10 = screen.getByText('Top 10 Most-Referenced Policies').closest('.policy-dashboard-section') as HTMLElement;
    fireEvent.click(within(top10).getByText('pol-1'));
    expect(screen.getByRole('heading', { level: 3, name: 'Ban frontier training runs pol-1' })).toBeInTheDocument();
    expect(screen.getByText('sources-for-pol-1')).toBeInTheDocument();
    // t/1230: stakeholders section renders for the selected policy.
    expect(screen.getByText('stakeholders-policy-pol-1')).toBeInTheDocument();
  });

  describe('Policy Alignment section (t/1405, D-44)', () => {
    it('renders the Policy Alignment section from the dashboard, built from the same store data', () => {
      render(<PolicyDashboard />);
      const region = screen.getByRole('region', { name: 'Policy Alignment' });
      expect(region.id).toBe(POLICY_ALIGNMENT_SECTION_ID);
      expect(region).toHaveTextContent('Ban frontier training runs');
      expect(region).toHaveTextContent('1 policies');
    });

    it('shows the plain empty sentence in the section when no policy is shared', () => {
      povNodes = {};
      render(<PolicyDashboard />);
      expect(screen.getByText(/No policy is referenced by more than one taxonomy node/)).toBeInTheDocument();
    });

    it('moves focus to the section heading and scrolls without smooth motion when reduced motion is set', () => {
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      render(<PolicyDashboard section={POLICY_ALIGNMENT_SECTION_ID} />);
      expect(screen.getByRole('heading', { name: 'Policy Alignment' })).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
      vi.unstubAllGlobals();
    });

    it('does not steal focus when no section is requested', () => {
      render(<PolicyDashboard />);
      expect(screen.getByRole('heading', { name: 'Policy Alignment' })).not.toHaveFocus();
    });

    it('"Jump to policy alignment" focuses the heading', () => {
      Element.prototype.scrollIntoView = vi.fn();
      render(<PolicyDashboard />);
      fireEvent.click(screen.getByRole('button', { name: 'Jump to policy alignment' }));
      expect(screen.getByRole('heading', { name: 'Policy Alignment' })).toHaveFocus();
    });
  });
});
