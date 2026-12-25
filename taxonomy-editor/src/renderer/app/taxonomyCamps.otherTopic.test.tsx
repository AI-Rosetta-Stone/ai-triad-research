// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3346: taxonomy notices, loading and focus requests use the open topic's camps.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../topic/testing';
import { LoadingScreen } from './MainAppParts';
import { tabForFocusedNode } from './appHelpers';
import { PovMoveTagNotice } from '../components/taxonomy/PovMoveTagNotice';

const report = { toId: 'rat-beliefs-002', sourcePov: 'utilities', targetPov: 'ratepayers', strippedTags: ['grid'] };
vi.mock('../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ lastPovMoveReport: report, clearPovMoveReport: vi.fn() }),
}));

const { compat: _compat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown };
const energy = createPageTopicContext('energy-policy', {
  ...form,
  camps: [
    { ...form.camps[0], key: 'utilities', prefix: 'utl', label: 'Utilities', nodePrefix: 'utl-' },
    { ...form.camps[1], key: 'ratepayers', prefix: 'rat', label: 'Ratepayers', nodePrefix: 'rat-' },
  ],
});

describe("taxonomy screens on another topic (t/3346)", () => {
  it("names the topic's first camp while loading", () => {
    renderWithTopic(<LoadingScreen progress={{ completed: [], total: 2 }} />, energy);
    expect(screen.getByText('Loading Utilities Perspective...')).toBeInTheDocument();
  });

  it("names the topic's camps when a move strips tags", () => {
    renderWithTopic(<PovMoveTagNotice nodeId="rat-beliefs-002" />, energy);
    expect(screen.getByRole('status').textContent).toContain('Moved from Utilities to Ratepayers.');
  });

  it("opens the topic's camp tab for a focus request", () => {
    expect(tabForFocusedNode('rat-beliefs-002', energy)).toBe('ratepayers');
    expect(tabForFocusedNode('acc-beliefs-001', energy)).toBeNull();
  });
});
