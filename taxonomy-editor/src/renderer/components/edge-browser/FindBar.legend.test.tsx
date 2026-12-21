// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1216 (Quality, #5917): the Acc / Saf / Skp legend shows above FindBar's scope chips. Removing <PovShortLegend /> from
// FindBar used to pass every test; this pins it. The bar opens with Ctrl+F.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const store = {
  accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, situations: { nodes: [] },
  conflicts: [], setActiveTab: vi.fn(), setSelectedNodeId: vi.fn(),
  findQuery: '', findMode: 'wildcard', findCaseSensitive: false,
  setFindQuery: vi.fn(), setFindMode: vi.fn(), setFindCaseSensitive: vi.fn(),
};
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => store }));

const { FindBar } = await import('./FindBar');

describe('FindBar — the short-form legend (t/1216)', () => {
  it('is hidden until opened, then shows the legend above the scope chips', () => {
    renderWithTopic(<FindBar />);
    expect(screen.queryByText('Acc Accelerationist, Saf Safetyist, Skp Skeptic')).toBeNull();
    act(() => { fireEvent.keyDown(window, { key: 'f', ctrlKey: true }); });
    expect(screen.getByText('Acc Accelerationist, Saf Safetyist, Skp Skeptic')).toBeInTheDocument();
  });
});
