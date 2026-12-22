// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789: which front page a topic gets. The AI topic's Home (offering every tool) is untouched; a topic that offers reading only gets its own page; and a topic page waits for
// the config's answer instead of drawing the AI Home first.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../topic/testing'; // the loading line reads the topic's name

const offered = vi.hoisted(() => ({ value: { tools: 'all' as 'all' | string[] | undefined, ready: true } }));
vi.mock('../hooks/useOfferedTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useOfferedTools')>()),
  useOfferedTools: () => offered.value,
}));
vi.mock('./home/ReadingTopicHome', () => ({ ReadingTopicHome: () => <div data-testid="reading-home" /> }));
vi.mock('./home/HomeStatusStrip', () => ({ HomeStatusStrip: () => <div data-testid="ai-home-strip" /> }));
vi.mock('./home/HomeHero', async () => {
  const { forwardRef } = await import('react');
  return { HomeHero: forwardRef(() => <div data-testid="ai-home-hero" />) };
});
vi.mock('./home/HomeSections', () => ({
  HomePerspectives: () => null, HomeSynthesis: () => null, HomeMoreWays: () => null, HomePersonas: () => null, HomeFeatured: () => null, HomeFooter: () => null,
}));

const { RosettaStoneTab } = await import('./RosettaStoneTab');

describe('RosettaStoneTab picks its front page by the topic\'s tools (t/2789)', () => {
  it('a topic that offers every tool (the AI topic) gets the existing Home', () => {
    offered.value = { tools: 'all', ready: true };
    render(<RosettaStoneTab />);
    expect(screen.getByTestId('ai-home-hero')).toBeInTheDocument();
    expect(screen.queryByTestId('reading-home')).toBeNull();
  });

  it('no tools list at all (the desktop app, an older server) keeps the existing Home', () => {
    offered.value = { tools: undefined, ready: true };
    render(<RosettaStoneTab />);
    expect(screen.getByTestId('ai-home-hero')).toBeInTheDocument();
  });

  it('a topic that offers reading only gets its own front page and none of the AI Home', () => {
    offered.value = { tools: [], ready: true };
    render(<RosettaStoneTab />);
    expect(screen.getByTestId('reading-home')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-home-hero')).toBeNull();
    expect(screen.queryByTestId('ai-home-strip')).toBeNull();
  });

  it('a topic that offers a real tool keeps the existing Home', () => {
    offered.value = { tools: ['chat'], ready: true };
    render(<RosettaStoneTab />);
    expect(screen.getByTestId('ai-home-hero')).toBeInTheDocument();
  });

  it('until the config has answered a topic page draws neither', () => {
    offered.value = { tools: undefined, ready: false };
    const { container } = render(<RosettaStoneTab />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByTestId('ai-home-hero')).toBeNull();
    expect(screen.queryByTestId('reading-home')).toBeNull();
  });
});
