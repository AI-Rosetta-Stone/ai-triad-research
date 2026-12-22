// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789 (Design, #8222): nothing for the first second, then one plain line with the topic's name; never a search field or cards.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { HomeLoading } from './HomeLoading';

afterEach(() => { vi.useRealTimers(); });

describe('HomeLoading (t/2789)', () => {
  it('draws nothing for the first second, then says what is loading, with no search field', () => {
    vi.useFakeTimers();
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'orchard-trade', name: 'Orchard Trade' };
    const { container } = renderWithTopic(<HomeLoading />, createTopicContext(manifest, { packRoot: '<test>' }));
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { vi.advanceTimersByTime(900); });
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole('status')).toHaveTextContent('Loading Orchard Trade...');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});
