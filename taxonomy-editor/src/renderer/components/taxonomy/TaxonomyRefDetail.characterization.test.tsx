// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1573: characterization of TaxonomyRefDetail written BEFORE the complexity refactor (computeHasRelated, computeHasAttributes, computeHasGraphKV,
// TaxonomyRefDetail, ContentTab). It pins what the tab bar, header and Content tab do today, quirks included (React renders a bare `0` where a
// `length &&` guard yields 0).

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { TaxonomyRefDetail, type TaxRefNode, type TaxRefEdge } from './TaxonomyRefDetail';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel?: (s: Record<string, unknown>) => unknown) => (sel ? sel({}) : {}),
}));

const EDGE: TaxRefEdge = { source: 'acc-beliefs-001', target: 'saf-beliefs-001', type: 'SUPPORTS', bidirectional: false, confidence: 0.5, rationale: 'r', status: 'approved' };

function show(node: TaxRefNode | undefined, over: { nodeId?: string; pov?: string; edges?: TaxRefEdge[]; onClose?: () => void } = {}) {
  return renderWithTopic(
    <TaxonomyRefDetail nodeId={over.nodeId ?? 'acc-beliefs-001'} node={node} pov={over.pov ?? 'accelerationist'} onClose={over.onClose ?? vi.fn()} edges={over.edges} />,
  );
}
const tab = (name: string) => screen.getByRole('button', { name });

describe('selecting a tab scrolls the tab row so the tab shows fully (t/2506, Design p/25#1241)', () => {
  it('moves the tab row scroll to bring the clipped tab into view', () => {
    show({ id: 'acc-beliefs-001', label: 'L', children: ['acc-beliefs-002'] });
    const kg = tab('Knowledge Graph');
    const row = kg.parentElement as HTMLElement;
    Object.defineProperty(row, 'clientWidth', { value: 100, configurable: true });
    row.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    kg.getBoundingClientRect = () => ({ left: 90, width: 60 }) as DOMRect;
    row.scrollLeft = 0;
    fireEvent.click(kg);
    expect(row.scrollLeft).toBe(50);
  });
});

describe('the Related tab is enabled by any related-things field (computeHasRelated)', () => {
  const enabling: Array<[string, TaxRefNode]> = [
    ['children', { children: ['acc-beliefs-002'] }],
    ['situation_refs', { situation_refs: ['sit-001'] }],
    ['conflict_ids', { conflict_ids: ['c-1'] }],
    ['debate_refs', { debate_refs: ['d-1'] }],
    ['interpretations', { interpretations: { accelerationist: 'x' } }],
  ];
  it.each(enabling)('%s enables it', (_name, extra) => {
    show({ id: 'acc-beliefs-001', label: 'L', ...extra });
    expect(tab('Knowledge Graph')).toBeEnabled();
    expect(tab('Knowledge Graph').className).not.toContain('taxref-tab-disabled');
  });

  it('edges enable it; an empty edge list does not', () => {
    const { unmount } = show({ id: 'acc-beliefs-001', label: 'L' }, { edges: [EDGE] });
    expect(tab('Knowledge Graph')).toBeEnabled();
    unmount();
    show({ id: 'acc-beliefs-001', label: 'L' }, { edges: [] });
    expect(tab('Knowledge Graph')).toBeDisabled();
  });

  it('empty arrays and no data leave it disabled with the disabled class', () => {
    show({ id: 'acc-beliefs-001', label: 'L', children: [], situation_refs: [], conflict_ids: [], debate_refs: [] });
    expect(tab('Knowledge Graph')).toBeDisabled();
    expect(tab('Knowledge Graph').className).toContain('taxref-tab-disabled');
  });

  it('an empty interpretations object still counts (it is truthy)', () => {
    show({ id: 'acc-beliefs-001', label: 'L', interpretations: {} });
    expect(tab('Knowledge Graph')).toBeEnabled();
  });
});

describe('the Attributes tab is enabled by any attribute (computeHasAttributes)', () => {
  const stringFields = ['epistemic_type', 'rhetorical_strategy', 'falsifiability', 'audience', 'emotional_register', 'node_scope'] as const;
  it.each(stringFields)('%s enables it', (key) => {
    show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { [key]: 'v' } });
    expect(tab('Attributes')).toBeEnabled();
  });

  it('assumes, policy_actions and possible_fallacies enable it when non-empty', () => {
    const cases: Array<TaxRefNode['graph_attributes']> = [{ assumes: ['a'] }, { policy_actions: [{ action: 'x' }] }, { possible_fallacies: [{ fallacy: 'f' }] }];
    for (const ga of cases) {
      const { unmount } = show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: ga });
      expect(tab('Attributes')).toBeEnabled();
      unmount();
    }
  });

  it('empty values, empty lists and no graph_attributes leave it disabled', () => {
    const cases: Array<TaxRefNode['graph_attributes']> = [undefined, {}, { epistemic_type: '', audience: '' }, { assumes: [], policy_actions: [], possible_fallacies: [] }];
    for (const ga of cases) {
      const { unmount } = show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: ga });
      expect(tab('Attributes')).toBeDisabled();
      expect(tab('Attributes').className).toContain('taxref-tab-disabled');
      unmount();
    }
  });
});

describe('the Graph Attributes block shows only for the six key/value fields (computeHasGraphKV)', () => {
  const rows: Array<[keyof NonNullable<TaxRefNode['graph_attributes']>, string]> = [
    ['epistemic_type', 'Epistemic'], ['rhetorical_strategy', 'Rhetorical'], ['falsifiability', 'Falsifiability'],
    ['audience', 'Audience'], ['emotional_register', 'Register'], ['node_scope', 'Scope'],
  ];
  it.each(rows)('%s shows the header and its %s row', (key, label) => {
    show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { [key]: 'val-x' } });
    fireEvent.click(tab('Attributes'));
    expect(screen.getByText('Graph Attributes')).toBeInTheDocument();
    expect(screen.getByText(`${label}:`)).toBeInTheDocument();
    expect(screen.getByText(/val-x/)).toBeInTheDocument();
  });

  it('a list-only attribute shows its section but no Graph Attributes header', () => {
    show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { assumes: ['first', 'second'] } });
    fireEvent.click(tab('Attributes'));
    expect(screen.queryByText('Graph Attributes')).toBeNull();
    expect(screen.getByText('Assumes (2)')).toBeInTheDocument();
  });
});

describe('the header', () => {
  it('shows the label, the id, the pov pill and the upper-cased category, and Close calls onClose', () => {
    const onClose = vi.fn();
    show({ id: 'acc-beliefs-001', label: 'My label', category: 'Beliefs' }, { onClose });
    expect(screen.getByText('My label')).toBeInTheDocument();
    expect(screen.getByText('acc-beliefs-001')).toBeInTheDocument();
    expect(screen.getByText('accelerationist')).toBeInTheDocument();
    expect(document.querySelector('.taxref-pov-pill')?.textContent).toBe('accelerationist');
    const cat = screen.getByText('BELIEFS');
    expect(cat).toHaveAttribute('data-cat', 'BELIEFS');
    fireEvent.click(screen.getByTitle('Close detail panel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('falls back to the node id as the title when the label is empty, and omits the pov pill and category when absent', () => {
    show({ id: 'acc-beliefs-001', label: '' }, { pov: '' });
    expect(screen.getAllByText('acc-beliefs-001')).toHaveLength(2); // title + id
    expect(screen.queryByText('accelerationist')).toBeNull();
    expect(document.querySelector('.taxref-pov-pill')).toBeNull();
    expect(document.querySelector('.nd-header-cat')).toBeNull();
  });

  it('a missing node titles by its id, and shows the not-found message instead of tabs', () => {
    show(undefined, { nodeId: 'zzz-1' });
    expect(screen.getAllByText('zzz-1')).toHaveLength(2);
    expect(screen.getByText(/Node not found in loaded Perspective files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Content' })).toBeNull();
  });

  it('a policy titles by its action with a "policy" pill instead of the pov pill', () => {
    renderWithTopic(<TaxonomyRefDetail nodeId="pol-001" node={undefined} pov="accelerationist" onClose={vi.fn()} policy={{ id: 'pol-001', action: 'Do the thing.', source_povs: [], member_count: 0 }} />);
    expect(screen.getByText('policy')).toBeInTheDocument();
    expect(screen.queryByText('accelerationist')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Content' })).toBeNull();
  });
});

describe('situation nodes get one button per present interpretation', () => {
  it('shows only the interpretations that exist, in Accelerationist / Safetyist / Skeptic order', () => {
    show({ id: 'sit-001', label: 'S', interpretations: { accelerationist: 'a', skeptic: 's' } }, { nodeId: 'sit-001', pov: '' });
    const names = screen.getAllByRole('button').map(b => b.textContent);
    expect(names).toEqual(expect.arrayContaining(['Content', 'Knowledge Graph', 'Attributes', 'Accelerationist', 'Skeptic']));
    expect(names).not.toContain('Safetyist');
    expect(names.indexOf('Accelerationist')).toBeLessThan(names.indexOf('Skeptic'));
  });

  it('a non-situation node never shows them, even with interpretations', () => {
    show({ id: 'acc-beliefs-001', label: 'S', interpretations: { accelerationist: 'a', safetyist: 'b', skeptic: 'c' } });
    expect(screen.queryByRole('button', { name: 'Accelerationist' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Safetyist' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skeptic' })).toBeNull();
  });

  it('the Safetyist button switches to that interpretation and marks itself active', () => {
    show({ id: 'sit-002', label: 'S', interpretations: { safetyist: 'safe view' } }, { nodeId: 'sit-002', pov: '' });
    fireEvent.click(tab('Safetyist'));
    expect(tab('Safetyist').className).toContain('node-detail-tab-active');
    expect(tab('Content').className).not.toContain('node-detail-tab-active');
  });
});

describe('the Content tab', () => {
  it('shows the description and nothing else for a bare node', () => {
    const { container } = show({ id: 'acc-beliefs-001', label: 'L', description: 'Plain description.' });
    expect(screen.getByText('Description')).toBeInTheDocument();
    expect(screen.getByText('Plain description.')).toBeInTheDocument();
    expect(screen.queryByText('Hierarchy')).toBeNull();
    expect(screen.queryByText('Strongest objection')).toBeNull();
    expect(screen.queryByText('Intellectual Lineage')).toBeNull();
    expect(container.querySelector('.taxref-tab-content')?.textContent).not.toMatch(/(^|\D)0$/);
  });

  it('shows the divergence block only for situation nodes with a divergence value', () => {
    const { unmount } = show({ id: 'sit-001', label: 'S', description: 'd', interpretation_divergence: 0.5 }, { nodeId: 'sit-001', pov: '' });
    expect(document.querySelector('.taxref-divergence-badge')).not.toBeNull();
    unmount();
    show({ id: 'acc-beliefs-001', label: 'L', description: 'd', interpretation_divergence: 0.5 });
    expect(document.querySelector('.taxref-divergence-badge')).toBeNull();
  });

  it('a situation node with no divergence value shows no block, and a divergence of 0 still shows it', () => {
    const { unmount } = show({ id: 'sit-001', label: 'S', description: 'd' }, { nodeId: 'sit-001', pov: '' });
    expect(document.querySelector('.taxref-divergence-badge')).toBeNull();
    unmount();
    show({ id: 'sit-001', label: 'S', description: 'd', interpretation_divergence: 0 }, { nodeId: 'sit-001', pov: '' });
    expect(document.querySelector('.taxref-divergence-badge')).not.toBeNull();
  });

  it('shows Hierarchy for a parent, for children, and not for neither', () => {
    const { unmount } = show({ id: 'acc-beliefs-001', label: 'L', parent_id: 'acc-beliefs-000' });
    expect(screen.getByText('Hierarchy')).toBeInTheDocument();
    expect(screen.getByText(/acc-beliefs-000/)).toBeInTheDocument();
    unmount();
    const second = show({ id: 'acc-beliefs-001', label: 'L', children: ['acc-beliefs-002'] });
    expect(screen.getByText('Hierarchy')).toBeInTheDocument();
    expect(screen.getByText(/acc-beliefs-002/)).toBeInTheDocument();
    second.unmount();
    show({ id: 'acc-beliefs-001', label: 'L', parent_id: null, children: undefined });
    expect(screen.queryByText('Hierarchy')).toBeNull();
  });

  it('quirk: an empty children list with an empty parent id renders a bare 0 (the length && guard)', () => {
    const { container } = show({ id: 'acc-beliefs-001', label: 'L', parent_id: '', children: [] });
    expect(screen.queryByText('Hierarchy')).toBeNull();
    expect(container.querySelector('.taxref-tab-content')?.textContent).toBe('0');
  });

  it('an empty parent id with no children list renders nothing for the guard', () => {
    const { container } = show({ id: 'acc-beliefs-001', label: 'L', parent_id: '' });
    expect(container.querySelector('.taxref-tab-content')?.textContent).toBe('');
  });

  it('shows the strongest objection (string and object forms) and the lineage, sorted', () => {
    const { unmount } = show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { steelman_vulnerability: { from_safetyist: 'safe objection' }, intellectual_lineage: ['Zeta', 'Alpha'] } });
    expect(screen.getByText('Strongest objection')).toBeInTheDocument();
    expect(screen.getByText('safe objection')).toBeInTheDocument();
    expect(screen.getByText('Intellectual Lineage')).toBeInTheDocument();
    const chips = Array.from(document.querySelectorAll('.taxref-chip-strong')).map(c => c.textContent);
    expect(chips).toEqual(['Alpha', 'Zeta']);
    unmount();
    show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { steelman_vulnerability: 'plain objection' } });
    expect(screen.getByText('plain objection')).toBeInTheDocument();
  });

  it('quirk: an empty lineage list renders a bare 0, and an empty objection string renders nothing', () => {
    const { container } = show({ id: 'acc-beliefs-001', label: 'L', graph_attributes: { intellectual_lineage: [], steelman_vulnerability: '' } });
    expect(screen.queryByText('Intellectual Lineage')).toBeNull();
    expect(screen.queryByText('Strongest objection')).toBeNull();
    expect(container.querySelector('.taxref-tab-content')?.textContent).toBe('0');
  });

  it('no description text shows no Description section', () => {
    show({ id: 'acc-beliefs-001', label: 'L', description: '' });
    expect(screen.queryByText('Description')).toBeNull();
  });
});

describe('the selected tab (t/1573, Quality p/57#720)', () => {
  const NODE: TaxRefNode = { id: 'acc-beliefs-001', label: 'L', description: 'D', debate_refs: ['d-1'] } as TaxRefNode;
  const props = { nodeId: 'acc-beliefs-001', pov: 'accelerationist', onClose: vi.fn() };

  it('survives a pass through the not-found view (the state lives in TaxonomyRefDetail, not the node body)', () => {
    const { rerender } = renderWithTopic(<TaxonomyRefDetail {...props} node={NODE} />);
    fireEvent.click(tab('Knowledge Graph'));
    expect(tab('Knowledge Graph').className).toContain('node-detail-tab-active');
    rerender(<TaxonomyRefDetail {...props} node={undefined} />);
    expect(screen.getByText(/Node not found/)).toBeInTheDocument();
    rerender(<TaxonomyRefDetail {...props} node={NODE} />);
    expect(tab('Knowledge Graph').className).toContain('node-detail-tab-active');
  });

  it('is kept when the node changes to another found node', () => {
    const { rerender } = renderWithTopic(<TaxonomyRefDetail {...props} node={NODE} />);
    fireEvent.click(tab('Knowledge Graph'));
    rerender(<TaxonomyRefDetail {...props} nodeId="acc-beliefs-002" node={{ ...NODE, id: 'acc-beliefs-002' }} />);
    expect(tab('Knowledge Graph').className).toContain('node-detail-tab-active');
  });
});
