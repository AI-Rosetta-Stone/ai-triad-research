// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2b-2 (t/2650): the situation interpretation tabs, the strongest-objection lines and the node labels read the camps of the topic: its keys, labels and order.
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { TaxonomyRefDetail, type TaxRefNode } from './TaxonomyRefDetail';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel?: (s: Record<string, unknown>) => unknown) => (sel ? sel({}) : {}),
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
});
