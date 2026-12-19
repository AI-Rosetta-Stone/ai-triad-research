// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import userEvent from '@testing-library/user-event';
import { TabBar } from './TabBar';

// Mock the Zustand store hook
const mockSetActiveTab = vi.fn();
let mockActiveTab = 'accelerationist';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: () => ({
    activeTab: mockActiveTab,
    setActiveTab: mockSetActiveTab,
  }),
}));

describe('TabBar', () => {
  beforeEach(() => {
    mockActiveTab = 'accelerationist';
    mockSetActiveTab.mockClear();
  });

  it('renders all three POV tab buttons', () => {
    renderWithTopic(<TabBar />);
    expect(screen.getByText('Accelerationist')).toBeInTheDocument();
    expect(screen.getByText('Safetyist')).toBeInTheDocument();
    expect(screen.getByText('Skeptic')).toBeInTheDocument();
  });

  it('marks the active tab with the "active" class', () => {
    renderWithTopic(<TabBar />);
    expect(screen.getByText('Accelerationist')).toHaveClass('active');
    expect(screen.getByText('Safetyist')).not.toHaveClass('active');
    expect(screen.getByText('Skeptic')).not.toHaveClass('active');
  });

  it('calls setActiveTab when a tab is clicked', async () => {
    renderWithTopic(<TabBar />);
    await userEvent.click(screen.getByText('Safetyist'));
    expect(mockSetActiveTab).toHaveBeenCalledWith('safetyist');
  });

  it('sets the data-tab attribute on each button', () => {
    renderWithTopic(<TabBar />);
    expect(screen.getByText('Accelerationist')).toHaveAttribute(
      'data-tab',
      'accelerationist',
    );
    expect(screen.getByText('Safetyist')).toHaveAttribute(
      'data-tab',
      'safetyist',
    );
    expect(screen.getByText('Skeptic')).toHaveAttribute(
      'data-tab',
      'skeptic',
    );
  });

  it('reflects a different active tab correctly', () => {
    mockActiveTab = 'skeptic';
    renderWithTopic(<TabBar />);
    expect(screen.getByText('Skeptic')).toHaveClass('active');
    expect(screen.getByText('Accelerationist')).not.toHaveClass('active');
  });

  it('the tabs are the camps of the topic, in its order, with its labels (t/1970 S2b-1)', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map(k => ({ ...manifest.camps.find(c => c.key === k)!, label: `${k} (renamed)` }));
    renderWithTopic(<TabBar />, createTopicContext(manifest, { packRoot: '<test>' }));
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(t => t.getAttribute('data-tab'))).toEqual(['skeptic', 'safetyist']);
    expect(tabs.map(t => t.textContent)).toEqual(['skeptic (renamed)', 'safetyist (renamed)']);
  });
});
