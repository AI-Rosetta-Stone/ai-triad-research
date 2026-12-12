// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Tests for the mobile hamburger drawer's hash-route nav buttons (t/3678). Community Library was
// reachable on desktop (Toolbar's account popover) but absent here entirely; Admin Review already
// worked both places. Covers: the new Community Library button's flag gating, and that Admin
// Review is unaffected by the HashNavButton extraction.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const mockTaxonomyStore = {
  activeTab: 'accelerationist',
  setActiveTab: vi.fn(),
  toolbarPanel: null as string | null,
  setToolbarPanel: vi.fn(),
  selectedNodeId: null as string | null,
  clearSimilarSearch: vi.fn(),
  showRelatedEdges: vi.fn(),
  attributeFilter: null,
  runAttributeFilter: vi.fn(),
  clearAttributeFilter: vi.fn(),
  attributeInfo: null,
  showAttributeInfo: vi.fn(),
  clearAttributeInfo: vi.fn(),
  loadAll: vi.fn(),
  loading: false,
};
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => mockTaxonomyStore }));

vi.mock('@bridge', () => ({ isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ anonymous: false, user: 'test-user', loading: false }),
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

const { mockFlags } = vi.hoisted(() => ({ mockFlags: { value: {} as Record<string, boolean> } }));
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags.value[name] ?? false,
  useFeatureFlagStore: (selector: (s: { flags: Record<string, boolean> }) => unknown) =>
    selector({ flags: mockFlags.value }),
}));

let mockViewMode: 'simple' | 'advanced' = 'simple';
const mockSetViewMode = vi.fn();
vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (sel: (s: { viewMode: string; setViewMode: typeof mockSetViewMode }) => unknown) => sel({ viewMode: mockViewMode, setViewMode: mockSetViewMode }),
}));

vi.mock('../settings/HelpDialog', () => ({ HelpDialog: () => null }));
vi.mock('../settings/SettingsDialog', () => ({ SettingsDialog: () => null }));
vi.mock('./FeedbackPopover', () => ({ FeedbackPopover: () => null }));

const { HamburgerMenu } = await import('./HamburgerMenu');

describe('HamburgerMenu — Community Library + Admin Review hash-nav buttons (t/3678)', () => {
  beforeEach(() => { mockFlags.value = {}; window.location.hash = ''; });

  it('hides Community Library when env-web-community-library is off', () => {
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.queryByText('Community Library')).not.toBeInTheDocument();
  });

  it('shows Community Library when env-web-community-library is on', () => {
    mockFlags.value = { 'env-web-community-library': true };
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Community Library')).toBeInTheDocument();
  });

  it('hides Admin Review for a non-admin, non-Electron session', () => {
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.queryByText('Admin Review')).not.toBeInTheDocument();
  });

  it('shows Admin Review when permission-admin-features is on — unaffected by the HashNavButton extraction', () => {
    mockFlags.value = { 'permission-admin-features': true };
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Admin Review')).toBeInTheDocument();
  });

  it('shows both when both are enabled, in Community-then-Admin order', () => {
    mockFlags.value = { 'env-web-community-library': true, 'permission-admin-features': true };
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const items = screen.getAllByText(/Community Library|Admin Review/);
    expect(items.map(el => el.textContent)).toEqual(['Community Library', 'Admin Review']);
  });
});

describe('HamburgerMenu — the More sheet in Simple and Advanced view (t/1186, Design t/1186#2/#3)', () => {
  beforeEach(() => { mockFlags.value = {}; mockViewMode = 'simple'; mockSetViewMode.mockReset(); });

  it('Simple view shows the main entries with their hint as a second line, and none of the support tools', () => {
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.queryByText('Type your own question')).not.toBeInTheDocument(); // t/1283: Ask a Question is Advanced only
    expect(screen.getByText('Start here: what this is, with an example')).toBeInTheDocument(); // Debate and Taxonomy are in the bottom bar
    for (const tool of ['Situations', 'Cruxes', 'Conflicts', 'Edge Browser', 'Vocabulary']) {
      expect(screen.queryByText(tool)).not.toBeInTheDocument();
    }
  });

  it('Advanced view adds the support tools under their group headings', () => {
    mockViewMode = 'advanced';
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Type your own question')).toBeInTheDocument();
    for (const tool of ['Situations', 'Cruxes', 'Conflicts', 'Edge Browser', 'Vocabulary']) {
      expect(screen.getByText(tool)).toBeInTheDocument();
    }
  });

  it('has an Advanced switch row with its one-line explanation, which switches view; and says Simple in Advanced view', () => {
    const { unmount } = renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const row = screen.getByRole('button', { name: 'Switch to Advanced view' });
    expect(row.textContent).toContain('Adds tools for researchers');
    expect(row.querySelector('span')?.textContent).toBe('Advanced'); // the visible word, not only the aria-label
    fireEvent.click(row);
    expect(mockSetViewMode).toHaveBeenCalledWith('advanced');
    unmount();
    mockViewMode = 'advanced';
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    const back = screen.getByRole('button', { name: 'Switch to Simple view' });
    expect(back.querySelector('span')?.textContent).toBe('Simple');
    fireEvent.click(back);
    expect(mockSetViewMode).toHaveBeenCalledWith('simple');
  });

  it('has no Help row: Help is in the header bar on a phone', () => {
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument(); // Feedback and Settings stay
  });
});
