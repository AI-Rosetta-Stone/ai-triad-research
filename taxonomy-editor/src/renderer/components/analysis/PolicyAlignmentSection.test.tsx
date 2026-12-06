// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PolicyAlignmentSection, buildSharedPolicies, POLICY_ALIGNMENT_SECTION_ID } from './PolicyAlignmentSection';

// pol-001 is shared across acc + saf (cross-perspective); pol-002 is used twice within acc only.
const povFiles = {
  accelerationist: {
    nodes: [
      { id: 'acc-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-001', framing: 'Accelerate via pol-001' }] } },
      { id: 'acc-002', graph_attributes: { policy_actions: [{ policy_id: 'pol-002', framing: 'acc uses pol-002 first' }] } },
      { id: 'acc-003', graph_attributes: { policy_actions: [{ policy_id: 'pol-002', framing: 'acc uses pol-002 second' }] } },
    ],
  },
  safetyist: {
    nodes: [{ id: 'saf-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-001', framing: 'Safety perspective on pol-001' }] } }],
  },
  skeptic: null,
};
const registry = [
  { id: 'pol-001', action: 'Regulate AI development' },
  { id: 'pol-002', action: 'Fund AI research' },
];
const renderSection = () => render(<PolicyAlignmentSection policies={buildSharedPolicies(povFiles, registry)} />);
const showAll = () => fireEvent.change(screen.getByRole('combobox'), { target: { value: 'all-shared' } });

describe('buildSharedPolicies (t/1405)', () => {
  it('keeps only policies two or more nodes reference, most perspectives first', () => {
    const list = buildSharedPolicies(povFiles, registry);
    expect(list.map((p) => p.id)).toEqual(['pol-001', 'pol-002']);
    expect(list[0].povs).toEqual(['accelerationist', 'safetyist']);
  });

  it('drops a shared policy missing from the registry, and tolerates no registry', () => {
    expect(buildSharedPolicies(povFiles, [{ id: 'pol-002', action: 'Fund AI research' }]).map((p) => p.id)).toEqual(['pol-002']);
    expect(buildSharedPolicies(povFiles, null)).toEqual([]);
  });
});

describe('PolicyAlignmentSection (t/1405)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('renders as a section with the exported id, labelled by its heading', () => {
    renderSection();
    const region = screen.getByRole('region', { name: 'Policy Alignment' });
    expect(region.id).toBe(POLICY_ALIGNMENT_SECTION_ID);
    expect(screen.getByRole('heading', { name: 'Policy Alignment' })).toHaveAttribute('tabindex', '-1');
  });

  it('says plainly when no policy is shared', () => {
    render(<PolicyAlignmentSection policies={[]} />);
    expect(screen.getByText(/No policy is referenced by more than one taxonomy node/)).toBeInTheDocument();
  });

  it('labels the filter options by what they count, not "Cross-Perspective"', () => {
    renderSection();
    expect(screen.getByRole('option', { name: 'Used by 2+ perspectives (1)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Used by 2+ nodes (2)' })).toBeInTheDocument();
  });

  it('gives the select and the text input real labels', () => {
    renderSection();
    expect(screen.getByLabelText('Show')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter')).toBeInTheDocument();
  });

  it('defaults to cross-perspective policies, with a polite live count', () => {
    renderSection();
    expect(screen.getByRole('status')).toHaveTextContent('1 policies');
    expect(screen.getByText('pol-001')).toBeInTheDocument();
    expect(screen.queryByText('pol-002')).toBeNull();
  });

  it('shows every shared policy when the filter widens', () => {
    renderSection();
    showAll();
    expect(screen.getByRole('status')).toHaveTextContent('2 policies');
    expect(screen.getByText('pol-002')).toBeInTheDocument();
  });

  it('filters by policy id and by action text', () => {
    renderSection();
    showAll();
    fireEvent.change(screen.getByPlaceholderText('Filter policies...'), { target: { value: 'pol-001' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 policies');
    expect(screen.queryByText('pol-002')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Filter policies...'), { target: { value: 'fund' } });
    expect(screen.getByText('pol-002')).toBeInTheDocument();
    expect(screen.queryByText('pol-001')).toBeNull();
  });

  it('reads "No policies match" when the filter finds nothing', () => {
    renderSection();
    fireEvent.change(screen.getByPlaceholderText('Filter policies...'), { target: { value: 'zzz' } });
    expect(screen.getByRole('status')).toHaveTextContent('No policies match');
  });

  it('expands a row (aria-expanded, aria-controls) to show per-perspective framings, and collapses it', () => {
    renderSection();
    const row = screen.getByText('pol-001').closest('button')!;
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(row.getAttribute('aria-controls')!)).not.toBeNull();
    expect(screen.getByText('Accelerate via pol-001')).toBeInTheDocument();
    expect(screen.getByText('Safety perspective on pol-001')).toBeInTheDocument();
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Accelerate via pol-001')).toBeNull();
  });
});
