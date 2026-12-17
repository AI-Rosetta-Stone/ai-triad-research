// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2487: the web chat PDF prints through the hidden frame, with refs linked to this site's taxonomy pages and a ref saved with no label titled from the taxonomy store.
import { describe, it, expect, vi } from 'vitest';

const printed: Array<{ html: string; title: string }> = [];
vi.mock('./printHtmlInHiddenFrame', () => ({ printHtmlInHiddenFrame: (html: string, title: string) => { printed.push({ html, title }); } }));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ acc: { nodes: [{ id: 'acc-beliefs-001', label: 'Progress is good' }] } }) } }));
vi.mock('../hooks/useTaxonomyStore/superseded', () => ({
  allNodesById: (s: { acc: { nodes: Array<{ id: string; label: string }> } }) => new Map(s.acc.nodes.map(n => [n.id, n])),
}));

import { api } from './web-bridge';

const entry = { id: 'e1', timestamp: '2026-12-17T10:00:00Z', speaker: 'Accelerationist', content: 'Hello', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'high' }] };

describe('exportChatToFile, pdf, on the web (t/2487)', () => {
  it('prints through the hidden frame with the chat title', async () => {
    printed.length = 0;
    const r = await api.exportChatToFile([entry], 'pdf', { title: 'My chat', mode: 'inform', pov: 'accelerationist' });
    expect(r.cancelled).toBe(false);
    expect(printed).toHaveLength(1);
    expect(printed[0].title).toBe('My chat');
  });

  it('links a ref to this site and gives an unlabelled ref its taxonomy title', async () => {
    printed.length = 0;
    await api.exportChatToFile([entry], 'pdf', { title: 'T', mode: 'inform', pov: 'accelerationist' });
    expect(printed[0].html).toContain(`${window.location.origin}/taxonomy/`);
    expect(printed[0].html).toContain('Progress is good');
  });

  it('uses the caller\'s baseUrl when it sends one', async () => {
    printed.length = 0;
    await api.exportChatToFile([entry], 'pdf', { title: 'T', mode: 'inform', pov: 'accelerationist', baseUrl: 'https://community.example' });
    expect(printed[0].html).toContain('https://community.example/taxonomy/');
  });
});
