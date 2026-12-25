// t/2448 + t/2449: the Plan tab's anchors show the node's title and open the node's information inline, one row at a time.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../../../topic/testing';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../../../taxonomy/TaxonomyRefDetail', () => ({
  TaxonomyRefDetail: ({ nodeId, pov, onClose }: { nodeId: string; pov: string; onClose: () => void }) => <div data-testid="detail" data-pov={pov}><span>detail of {nodeId}</span><button onClick={onClose}>close detail</button></div>,
}));

import { PlanTab } from './PlanTab';

const planStage = {
  model: 'm', temperature: 0, response_time_ms: 1000, prompt: '',
  work_product: { argument_structure: [
    { point: 'P1', evidence: 'E1', taxonomy_anchor: 'saf-beliefs-012' },
    { point: 'P2', evidence: 'E2', taxonomy_anchor: 'acc-beliefs-999' },
    { point: 'P3', evidence: 'E3', taxonomy_anchor: 'saf-beliefs-012' }, // the same node cited again: its own row
  ] },
};
const NODES = new Map<string, Record<string, unknown>>([['saf-beliefs-012', { label: 'Alignment is tractable' }]]);

function el(map: Map<string, Record<string, unknown>>) {
  return <PlanTab planStage={planStage} planAttempts={[]} taxNodeMap={map} allEdges={[]} />;
}
const mount = (map = NODES) => render(el(map));
const anchors = () => screen.getAllByRole('button', { name: /^Open node:/ });

describe('Plan tab anchors (t/2448)', () => {
  beforeEach(() => record.mockClear());

  it('a resolved anchor shows the title, with the id as tooltip and in the accessible name, and no duplicate label', () => {
    const { container } = mount();
    const btn = anchors()[0];
    expect(btn.textContent).toBe('Alignment is tractable');
    expect(btn.getAttribute('title')).toBe('saf-beliefs-012');
    expect(btn.getAttribute('aria-label')).toBe('Open node: Alignment is tractable (saf-beliefs-012)');
    expect(container.textContent).not.toContain('saf-beliefs-012');
    expect(container.textContent).not.toContain('— Alignment is tractable');
  });

  it('an anchor with no label falls back to the id, says unknown node, and WARNs once', () => {
    const { container, rerender } = mount();
    expect(anchors()[1].textContent).toBe('acc-beliefs-999');
    expect(container.textContent).toContain('unknown node');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'node-anchor' });
    rerender(el(NODES));
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('while the taxonomy is still loading (empty map) ids show without an unknown-node mark or a WARN', () => {
    const { container } = mount(new Map());
    expect(container.textContent).not.toContain('unknown node');
    expect(record).not.toHaveBeenCalled();
  });
});

describe('Plan tab anchors open inline (t/2449)', () => {
  it('clicking opens the node right after its anchor row, with aria-expanded/controls; clicking again closes', () => {
    const { container } = mount();
    const btn = anchors()[0];
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.node-anchor-block')).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const region = container.querySelector('.node-anchor-block')!;
    expect(btn.getAttribute('aria-controls')).toBe(region.id);
    expect(btn.parentElement!.contains(region)).toBe(true); // inside the clicked anchor's own row, not a lower section
    expect(screen.getAllByTestId('detail')).toHaveLength(1);
    fireEvent.click(btn);
    expect(container.querySelector('.node-anchor-block')).toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });

  it('only one row is open: opening a second closes the first, and the same node in another row does not open twice', () => {
    const { container } = mount();
    const [a, b, c] = anchors();
    fireEvent.click(a);
    fireEvent.click(b);
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.node-anchor-block')).toHaveLength(1);
    fireEvent.click(a);
    expect(c.getAttribute('aria-expanded')).toBe('false'); // row 3 cites the same node as row 1 but is its own row
    expect(container.querySelectorAll('.node-anchor-block')).toHaveLength(1);
  });

  it('Escape inside the block closes it and returns focus to the anchor; the old lower section is gone', () => {
    const { container } = mount();
    const btn = anchors()[0];
    fireEvent.click(btn);
    fireEvent.keyDown(screen.getByText('close detail'), { key: 'Escape' });
    expect(container.querySelector('.node-anchor-block')).toBeNull();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    expect(container.querySelectorAll('[data-testid="detail"]')).toHaveLength(1); // not also rendered at the bottom of the card
    fireEvent.click(screen.getByText('close detail'));
    expect(container.querySelector('.node-anchor-block')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });
});

describe('node anchor block details', () => {
  const withIds = (ids: string[]) => ({ ...planStage, work_product: { argument_structure: ids.map((id, i) => ({ point: `P${i}`, evidence: 'E', taxonomy_anchor: id })) } });

  it('maps every id prefix to its taxonomy file, cc- (cross-cutting) included with sit-', () => {
    const want: Record<string, string> = { 'acc-beliefs-001': 'accelerationist', 'saf-beliefs-001': 'safetyist', 'skp-beliefs-001': 'skeptic', 'sit-001': 'situations', 'cc-001': 'situations', 'zzz-001': '' };
    for (const [id, pov] of Object.entries(want)) {
      const { unmount } = render(<PlanTab planStage={withIds([id])} planAttempts={[]} taxNodeMap={NODES} allEdges={[]} />);
      fireEvent.click(screen.getAllByRole('button', { name: /^Open node:/ })[0]);
      expect(screen.getByTestId('detail').getAttribute('data-pov')).toBe(pov);
      unmount();
    }
  });

  it("the opened region's accessible name is the node title, with the id as the fallback", () => {
    const { container } = mount();
    const [a, b] = anchors();
    fireEvent.click(a);
    expect(container.querySelector('[role="region"]')!.getAttribute('aria-label')).toBe('Node: Alignment is tractable');
    fireEvent.click(b);
    expect(container.querySelector('[role="region"]')!.getAttribute('aria-label')).toBe('Node: acc-beliefs-999');
  });
});
