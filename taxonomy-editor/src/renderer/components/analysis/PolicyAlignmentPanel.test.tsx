// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1405: the list, filter and framing cases now live in PolicyAlignmentSection.test.tsx. This keeps the old
// standalone frame covered until Rosetta Stone's redirect (t/1406) lets the panel be deleted.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let storeValue: any;
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => storeValue,
}));

const { PolicyAlignmentPanel } = await import('./PolicyAlignmentPanel');

describe('PolicyAlignmentPanel (t/1405 frame)', () => {
  beforeEach(() => {
    storeValue = {
      accelerationist: { nodes: [{ id: 'acc-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-001', framing: 'a' }] } }] },
      safetyist: { nodes: [{ id: 'saf-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-001', framing: 'b' }] } }] },
      skeptic: { nodes: [] },
      situations: { nodes: [] },
      policyRegistry: [{ id: 'pol-001', action: 'Regulate AI development' }],
      setToolbarPanel: vi.fn(),
    };
  });

  it('renders the shared policies through the section', () => {
    render(<PolicyAlignmentPanel />);
    expect(screen.getByText('pol-001')).toBeInTheDocument();
    expect(screen.getByText('Regulate AI development')).toBeInTheDocument();
  });

  it('says plainly when no policy is shared', () => {
    storeValue.policyRegistry = [];
    render(<PolicyAlignmentPanel />);
    expect(screen.getByText(/No policy is referenced by more than one taxonomy node/)).toBeInTheDocument();
  });

  it('calls setToolbarPanel(null) when Close is clicked', () => {
    render(<PolicyAlignmentPanel />);
    fireEvent.click(screen.getByText('Close'));
    expect(storeValue.setToolbarPanel).toHaveBeenCalledWith(null);
  });
});
