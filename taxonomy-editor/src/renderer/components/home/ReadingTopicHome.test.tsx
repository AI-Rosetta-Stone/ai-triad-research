// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789: the reading-only topic's front page is built from the topic's own name, summary and camps, shows no AI text and no link to an AI camp, and the AI topic's Home is not it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';

const goToPath = vi.fn();
vi.mock('@bridge', () => ({ api: {} })); // the web build has no topic list (t/3462)
vi.mock('../../navigation/restore', () => ({ goToPath: (...a: unknown[]) => goToPath(...a) }));
const setFindQuery = vi.fn();
const setToolbarPanel = vi.fn();
const orchardFile = (key: string) => ({ nodes: [
  { id: `${key}-beliefs-1`, category: 'Beliefs' }, { id: `${key}-beliefs-2`, category: 'Beliefs' }, { id: `${key}-desires-1`, category: 'Desires' },
] });
const storeState = { campKeys: ['grower', 'broker', 'critic'], grower: orchardFile('grw'), broker: null, critic: orchardFile('crt'), setFindQuery, setToolbarPanel };
vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = (selector: (s: typeof storeState) => unknown) => selector(storeState);
  hook.getState = () => storeState;
  return { useTaxonomyStore: hook };
});

const { ReadingTopicHome } = await import('./ReadingTopicHome');

function orchard() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'orchard-trade', name: 'Orchard Trade', issue: 'How cross-border trade in orchard fruit should be priced', summary: 'Pricing and inspecting orchard fruit' };
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: ['grower', 'broker', 'critic'][i], prefix: ['grw', 'brk', 'crt'][i], label: ['Grower', 'Broker', 'Critic'][i] })) as TopicManifest['camps'];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('ReadingTopicHome (t/2789)', () => {
  beforeEach(() => { goToPath.mockClear(); setFindQuery.mockClear(); setToolbarPanel.mockClear(); });

  it("shows the topic's name as the one h1 with its summary, and a card per camp with its own counts and a Browse link under the camp's prefix", () => {
    const topic = orchard();
    renderWithTopic(<ReadingTopicHome />, topic);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Orchard Trade');
    expect(screen.getByText('Pricing and inspecting orchard fruit')).toBeInTheDocument();
    expect(screen.getByText('Grower')).toBeInTheDocument();
    expect(screen.getAllByText('2 beliefs · 1 desire · 0 intentions')).toHaveLength(2); // grower and critic; broker has not loaded, so its line is blank, never a zero
    const browse = screen.getByRole('link', { name: 'Browse Broker' });
    expect(browse.getAttribute('href')).toMatch(/\/taxonomy\/brk$/);
    fireEvent.click(browse);
    expect(goToPath).toHaveBeenCalledWith(topic, '/taxonomy/brk');
  });

  it('names no AI camp and carries none of the AI Home\'s text', () => {
    renderWithTopic(<ReadingTopicHome />, orchard());
    const text = document.body.textContent ?? '';
    for (const word of ['Accelerationist', 'Safetyist', 'Skeptic', 'Start the debate', 'Chat with this camp', 'Berkman', 'AI Triad']) expect(text).not.toContain(word);
    expect(document.querySelector('a[href*="/taxonomy/acc"], a[href*="/taxonomy/saf"], a[href*="/taxonomy/skp"]')).toBeNull();
  });

  it('a search opens the first camp with the query in the taxonomy search; an empty one does nothing', () => {
    const topic = orchard();
    renderWithTopic(<ReadingTopicHome />, topic);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(goToPath).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' fruit grading ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(setFindQuery).toHaveBeenCalledWith('fruit grading');
    expect(goToPath).toHaveBeenCalledWith(topic, '/taxonomy/grw');
    expect(setToolbarPanel).toHaveBeenCalledWith('search');
  });

  it('says once, at the end, what is not available', () => {
    renderWithTopic(<ReadingTopicHome />, orchard());
    expect(screen.getByText(/In this topic you can browse the taxonomy, open an item with its sources, and search\. Debates, chat and op-eds are not available here\./)).toBeInTheDocument();
  });
});
