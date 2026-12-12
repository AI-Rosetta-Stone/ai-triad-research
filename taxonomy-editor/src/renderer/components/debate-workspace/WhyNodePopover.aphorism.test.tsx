// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The Why view's node popup shows the node's aphorism, quoted, between the camp/category line and the description.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const { data } = vi.hoisted(() => ({ data: { aphorism: undefined as string | undefined } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({
    lookupPinnedData: (id: string) => ({ type: 'pov', pov: 'safetyist', node: { id, label: 'Title', category: 'Beliefs', description: 'Desc', graph_attributes: { aphorism: data.aphorism } } }),
  }),
}));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));

import { WhyNodePopover } from './WhyNodePopover';

function open() {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  return renderWithTopic(<WhyNodePopover nodeId="saf-beliefs-001" anchor={anchor} onClose={vi.fn()} />);
}

describe('WhyNodePopover aphorism', () => {
  it('shows the aphorism in quotes, above the description', () => {
    data.aphorism = 'Trust, but verify.';
    open();
    const aph = document.querySelector('.why-node-card-aphorism') as HTMLElement;
    expect(aph.textContent).toBe('“Trust, but verify.”');
    const desc = screen.getByText('Desc');
    // reading order: title, category, aphorism, description
    const order = [screen.getByText('Title'), screen.getByText('Belief'), aph, desc];
    for (let i = 0; i < order.length - 1; i++) expect(order[i].compareDocumentPosition(order[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(aph.compareDocumentPosition(desc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no aphorism line when the node has none', () => {
    data.aphorism = undefined;
    open();
    expect(document.querySelector('.why-node-card-aphorism')).toBeNull();
    expect(screen.getByText('Desc')).toBeTruthy();
  });
});
