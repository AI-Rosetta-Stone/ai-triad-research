// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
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

  // Rules carried over from the deleted PolicyAlignmentPanel test (Quality, #6124).
  const node = (id: string, ...policyIds: (string | undefined)[]) => ({
    id,
    graph_attributes: { policy_actions: policyIds.map((policy_id) => ({ policy_id, framing: `${id} on ${policy_id ?? 'none'}` })) },
  });
  const reg = (...ids: string[]) => ids.map((id) => ({ id, action: `Action ${id}` }));

  it('needs two or more node references: one reference is excluded, two are kept', () => {
    const files = { accelerationist: { nodes: [node('acc-1', 'pol-once'), node('acc-2', 'pol-twice'), node('acc-3', 'pol-twice')] } };
    expect(buildSharedPolicies(files, reg('pol-once', 'pol-twice')).map((p) => p.id)).toEqual(['pol-twice']);
  });

  it('counts two references from one node in one list as two uses', () => {
    const files = { accelerationist: { nodes: [node('acc-1', 'pol-a', 'pol-a')] } };
    const list = buildSharedPolicies(files, reg('pol-a'));
    expect(list).toHaveLength(1);
    expect(list[0].usages).toHaveLength(2);
  });

  it('skips a policy action with no policy_id: it is neither a policy nor a use', () => {
    const none = { accelerationist: { nodes: [node('acc-1', undefined), node('acc-2', undefined)] } };
    expect(buildSharedPolicies(none, reg('pol-a'))).toEqual([]);
    // An empty-string id is "no id" too, even when the registry has an entry with that empty id.
    const blank = { accelerationist: { nodes: [node('acc-1', ''), node('acc-2', '')] } };
    expect(buildSharedPolicies(blank, [{ id: '', action: 'Blank' }])).toEqual([]);
    // One real reference plus one missing id is one use, so it does not reach two.
    const mixed = { accelerationist: { nodes: [node('acc-1', 'pol-a'), node('acc-2', undefined)] } };
    expect(buildSharedPolicies(mixed, reg('pol-a'))).toEqual([]);
    // Missing ids do not add uses to a policy that is shared.
    const shared = { accelerationist: { nodes: [node('acc-1', 'pol-a', undefined), node('acc-2', 'pol-a')] } };
    expect(buildSharedPolicies(shared, reg('pol-a'))[0].usages.map((u) => u.nodeId)).toEqual(['acc-1', 'acc-2']);
  });

  it('sorts by number of perspectives first, then by number of uses', () => {
    const files = {
      accelerationist: { nodes: [node('acc-1', 'pol-3pov', 'pol-2pov-few', 'pol-2pov-many', 'pol-1pov'), node('acc-2', 'pol-2pov-many', 'pol-1pov'), node('acc-3', 'pol-2pov-many', 'pol-1pov', 'pol-1pov')] },
      safetyist: { nodes: [node('saf-1', 'pol-3pov', 'pol-2pov-few', 'pol-2pov-many')] },
      skeptic: { nodes: [node('skp-1', 'pol-3pov')] },
    };
    const list = buildSharedPolicies(files, reg('pol-3pov', 'pol-2pov-few', 'pol-2pov-many', 'pol-1pov'));
    // pol-1pov has the most uses (4) but one perspective, so it is last; pol-3pov leads with fewer uses than pol-2pov-many.
    expect(list.map((p) => p.id)).toEqual(['pol-3pov', 'pol-2pov-many', 'pol-2pov-few', 'pol-1pov']);
    expect(list.map((p) => p.povs.length)).toEqual([3, 2, 2, 1]);
    expect(list[1].usages.length).toBeGreaterThan(list[2].usages.length);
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

describe('buildSharedPolicies with a merged policy (t/3255)', () => {
  const registry = [{ id: 'pol-1', action: 'kept' }, { id: 'pol-2', action: 'copy', status: 'merged', merged_into: 'pol-1' }];
  const node = (id: string, ...ids: string[]) => ({ id, graph_attributes: { policy_actions: ids.map(policy_id => ({ policy_id, framing: 'f' })) } });

  it('counts a reference to the copy under the kept policy', () => {
    const [shared, ...rest] = buildSharedPolicies({ acc: { nodes: [node('a', 'pol-1')] }, saf: { nodes: [node('b', 'pol-2')] } }, registry);
    expect(rest).toEqual([]);
    expect(shared).toMatchObject({ id: 'pol-1', action: 'kept', povs: ['acc', 'saf'] });
  });

  it('does not call a policy shared because one node names it and its copy', () => {
    expect(buildSharedPolicies({ acc: { nodes: [node('a', 'pol-1', 'pol-2')] } }, registry)).toEqual([]);
  });
});
