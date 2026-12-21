// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2b-2 (t/2650): the situation interpretation tabs, the strongest-objection lines and the node labels read the camps of the topic: its keys, labels and order.
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { TaxonomyRefDetail, type TaxRefNode, type TaxRefEdge } from './TaxonomyRefDetail';

const storeState = vi.hoisted(() => ({ s: {} as Record<string, unknown> }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel?: (s: Record<string, unknown>) => unknown) => (sel ? sel(storeState.s) : storeState.s),
}));

const twoCamps = () => {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'two-camp' };
  manifest.camps = ['skeptic', 'safetyist'].map(k => manifest.camps.find(c => c.key === k)!);
  return createTopicContext(manifest, { packRoot: '<test>' });
};

const interp = (text: string) => ({ summary: text, belief: text, desire: text, intention: text });
const situation: TaxRefNode = {
  id: 'sit-001', label: 'A situation', description: 'd',
  interpretations: { accelerationist: interp('acc reading'), safetyist: interp('saf reading'), skeptic: interp('skp reading') },
};
const show = (node: TaxRefNode, nodeId: string, topic = BUILTIN_AI_CONTEXT) =>
  renderWithTopic(<TaxonomyRefDetail nodeId={nodeId} node={node} pov="" onClose={vi.fn()} />, topic);
const tabNames = () => [...document.querySelectorAll('.node-detail-tab')].map(b => b.textContent);

describe('TaxonomyRefDetail reads the camps of the topic (t/1970 S2b-2)', () => {
  it('the built-in topic: a situation shows the three camp tabs after Attributes, in the camps\' order', () => {
    show(situation, 'sit-001');
    expect(tabNames()).toEqual(['Content', 'Knowledge Graph', 'Attributes', 'Accelerationist', 'Safetyist', 'Skeptic']);
  });

  it('another topic: only its camps, in its order; a camp tab opens that camp\'s interpretation', () => {
    show(situation, 'sit-001', twoCamps());
    expect(tabNames()).toEqual(['Content', 'Knowledge Graph', 'Attributes', 'Skeptic', 'Safetyist']);
    fireEvent.click(screen.getByRole('button', { name: 'Skeptic' }));
    expect(screen.getAllByText(/skp reading/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/acc reading/)).toBeNull();
  });

  it('a camp with no interpretation on the node has no tab', () => {
    show({ ...situation, interpretations: { skeptic: interp('skp reading') } }, 'sit-001', twoCamps());
    expect(tabNames()).toEqual(['Content', 'Knowledge Graph', 'Attributes', 'Skeptic']);
  });

  it('the strongest objection lists "From <camp label>" for the camps of the topic that have one, in its order', () => {
    const node: TaxRefNode = { id: 'skp-beliefs-001', label: 'B', description: 'd', graph_attributes: { steelman_vulnerability: { from_accelerationist: 'acc objection', from_safetyist: 'saf objection', from_skeptic: 'skp objection' } } };
    show(node, 'skp-beliefs-001', twoCamps());
    fireEvent.click(screen.getByRole('button', { name: 'Attributes' }));
    const labels = [...document.querySelectorAll('.taxref-steelman-label')].map(e => e.textContent);
    expect(labels).toEqual(['From Skeptic:', 'From Safetyist:']);
    expect([...document.querySelectorAll('.taxref-steelman-block .taxref-italic')].map(e => e.textContent)).toEqual(['skp objection', 'saf objection']); // each line carries its own camp's text
    expect(screen.queryByText('acc objection')).toBeNull();
  });

  it('the interpretation tab of a camp carries the camp class and its colour, and is marked active when open', () => {
    show(situation, 'sit-001', twoCamps());
    const tab = screen.getByRole('button', { name: 'Skeptic' });
    expect(tab.className).toContain('taxref-tab-skp');
    expect(tab.className).not.toContain('node-detail-tab-active');
    fireEvent.click(tab);
    expect(screen.getByRole('button', { name: 'Skeptic' }).className).toContain('node-detail-tab-active');
    const box = document.querySelector('.taxref-pov-item, .taxref-pov-summary-box') as HTMLElement;
    expect(box.getAttribute('style')).toContain('var(--color-skp)');
  });

  it('every camp but the last of the topic carries the steelman item class; the last carries none', () => {
    const node: TaxRefNode = { id: 'skp-beliefs-001', label: 'B', description: 'd', graph_attributes: { steelman_vulnerability: { from_skeptic: 'skp objection', from_safetyist: 'saf objection' } } };
    show(node, 'skp-beliefs-001', twoCamps());
    fireEvent.click(screen.getByRole('button', { name: 'Attributes' }));
    const items = [...document.querySelectorAll('.taxref-steelman-block > div')].map(d => d.className);
    expect(items).toEqual(['taxref-steelman-item', '']);
  });

  it('the Knowledge Graph names a related node of a LATER camp of the topic (every camp file is read, not only the first)', () => {
    const edge: TaxRefEdge = { source: 'skp-beliefs-001', target: 'saf-beliefs-001', type: 'SUPPORTS', bidirectional: false, confidence: 0.9, rationale: 'r', status: 'approved' }; // above the default 0.75 threshold
    storeState.s = {
      skeptic: { nodes: [{ id: 'skp-beliefs-001', label: 'First camp node' }] },
      safetyist: { nodes: [{ id: 'saf-beliefs-001', label: 'Later camp node' }] },
      accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Not a camp of this topic' }] },
    };
    try {
      renderWithTopic(<TaxonomyRefDetail nodeId="skp-beliefs-001" node={{ id: 'skp-beliefs-001', label: 'First camp node', description: 'd' }} pov="" onClose={vi.fn()} edges={[edge]} />, twoCamps());
      fireEvent.click(screen.getByRole('button', { name: 'Knowledge Graph' }));
      fireEvent.click(screen.getByText('SUPPORTS')); // the edge group opens
      expect(screen.getByText('Later camp node')).toBeInTheDocument();
    } finally { storeState.s = {}; }
  });
});
