// t/2449: the Brief tab's grounding anchors and the old-schema node table show the node title and open the node inline, one row at a time.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../../../topic/testing';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../../taxonomy/TaxonomyRefDetail', () => ({
  TaxonomyRefDetail: ({ nodeId }: { nodeId: string }) => <div data-testid="detail">detail of {nodeId}</div>,
}));

import { BriefTab } from './BriefTab';

const NODES = new Map<string, Record<string, unknown>>([['saf-beliefs-012', { label: 'Alignment is tractable' }], ['acc-desires-003', { label: 'Speed saves lives' }]]);
const entry = { id: 'e1', type: 'statement', speaker: 'safetyist', content: 'x', taxonomy_refs: [{ node_id: 'saf-beliefs-012', relevance: 'r', relevance_score: 0.5 }] } as never;
const base = { model: 'm', temperature: 0, response_time_ms: 1000, prompt: '' };

function mount(workProduct: Record<string, unknown>) {
  return render(<BriefTab entry={entry} briefStage={{ ...base, work_product: workProduct }} briefAttempts={[]} turnValTrail={undefined} nodeWeights={new Map()} taxNodeMap={NODES} allEdges={[]} />);
}
const anchors = () => screen.getAllByRole('button', { name: /^Open node:/ });

describe('Brief tab grounding anchors', () => {
  const wp = {
    key_claims_to_address: [{ claim: 'C1', speaker: 'a', grounding: [{ node_id: 'saf-beliefs-012', why: 'w1' }, { node_id: 'acc-desires-003', why: 'w2' }] }],
    strongest_angles: [{ angle: 'A1', why: 'x', grounding: [{ node_id: 'saf-beliefs-012', why: 'w3' }] }],
  };

  it('shows the node title as the link text with the id as tooltip, no id/label pair', () => {
    const { container } = mount(wp);
    const [a, b] = anchors();
    expect(a.textContent).toBe('Alignment is tractable');
    expect(a.getAttribute('title')).toBe('saf-beliefs-012');
    expect(b.textContent).toBe('Speed saves lives');
    expect(container.textContent).not.toContain('saf-beliefs-012');
  });

  it('opens inline in its own row, one open across the whole tab, and a node cited in two rows opens only once', () => {
    const { container } = mount(wp);
    const [a, b, c] = anchors();
    fireEvent.click(a);
    const block = container.querySelector('.node-anchor-block')!;
    expect(a.closest('li')!.contains(block)).toBe(true);
    expect(a.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(c); // same node, other section
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(c.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.node-anchor-block')).toHaveLength(1);
    fireEvent.click(b);
    expect(c.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelectorAll('[data-testid="detail"]')).toHaveLength(1); // nothing rendered at the bottom of the card
  });

  it('Escape closes the block and returns focus to its anchor', () => {
    const { container } = mount(wp);
    const [a] = anchors();
    fireEvent.click(a);
    fireEvent.keyDown(screen.getByTestId('detail'), { key: 'Escape' });
    expect(container.querySelector('.node-anchor-block')).toBeNull();
    expect(document.activeElement).toBe(a);
  });
});

describe('Brief tab old-schema Relevant Taxonomy Nodes table', () => {
  const wp = { relevant_taxonomy_nodes: [{ node_id: 'saf-beliefs-012', why: 'w' }, { node_id: 'skp-beliefs-404', why: 'w' }] };

  it('shows the title, marks an unlabelled node as unknown, and opens the block in a full-width row under the clicked one', () => {
    const { container } = mount(wp);
    const [a, b] = anchors();
    expect(a.textContent).toBe('Alignment is tractable');
    expect(b.textContent).toBe('skp-beliefs-404');
    expect(container.textContent).toContain('unknown node');
    fireEvent.click(a);
    const row = a.closest('tr')!;
    const next = row.nextElementSibling!;
    expect(next.querySelector('.node-anchor-block')).not.toBeNull();
    expect(next.querySelector('td')!.getAttribute('colspan')).toBe('3');
    fireEvent.click(b);
    expect(container.querySelectorAll('.node-anchor-block')).toHaveLength(1);
    expect(a.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('node anchor block colours', () => {
  it('the block resets the colour a coloured row would pass down (Brief grounding rows are link-blue)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(__dirname, 'NodeAnchorRow.css'), 'utf-8');
    expect(css).toMatch(/\.node-anchor-block \{[^}]*color:\s*var\(--text-primary\)/);
  });
});
