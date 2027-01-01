// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

let mockActiveDebate: { draft_test?: object } | null = null;
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (select: (s: { activeDebate: unknown }) => unknown) => select({ activeDebate: mockActiveDebate }) }));
let mockActiveTab = 'debate';

// Stub heavy child components to isolate SaveBar logic.
const mockDrawer = vi.fn(() => null);
vi.mock('./UnsyncedChangesDrawer', () => ({ UnsyncedChangesDrawer: (props: unknown) => mockDrawer(props) }));
vi.mock('./SyncDiagnosticsDialog', () => ({ SyncDiagnosticsDialog: () => null }));
vi.mock('./TaxonomyDiffPanel', () => ({ TaxonomyDiffPanel: () => null }));
vi.mock('./TaxonomyUpdateToast', () => ({ TaxonomyUpdateToast: () => null }));
vi.mock('../shared', () => ({ TheoryLink: () => null }));

let mockDesktop = false;
vi.mock('@bridge', () => ({ isElectronMode: () => mockDesktop, api: {} }));

// Stub hooks with controllable return values.
const mockUseFlag = vi.fn();
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: (flag: string) => mockUseFlag(flag) }));

const mockDismissSaveError = vi.fn();
const mockLoadAll = vi.fn();
let mockStaleBranchHint: { sessionBranch: string; behindBy: number; untouchedNodeIds: string[] } | null = null;
let mockSaveError: string | null = null;
let mockDirty = new Set<string>();
let mockValidationErrors: Record<string, string> = {};
let mockIntegrityIssues: unknown[] = [];

const mockReloadKeepingEdits = vi.fn();

vi.mock('../../hooks/useTaxonomyStore', () => {
  const state = () => ({
    activeTab: mockActiveTab,
    dirty: mockDirty,
    save: vi.fn(),
    saveError: mockSaveError,
    dismissSaveError: mockDismissSaveError,
    validationErrors: mockValidationErrors,
    integrityIssues: mockIntegrityIssues,
    fixIntegrityErrors: vi.fn(),
    staleBranchHint: mockStaleBranchHint,
    loadAll: mockLoadAll,
  });
  const useTaxonomyStore = (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state());
  useTaxonomyStore.getState = () => ({ reloadKeepingEdits: mockReloadKeepingEdits });
  return { useTaxonomyStore };
});

const mockRefreshSync = vi.fn();
const mockSyncActive = vi.fn();
let mockSyncNews: Record<string, unknown> = {};
vi.mock('../../hooks/useSyncStatus', () => ({
  useSyncStatus: (active?: boolean) => (mockSyncActive(active), {
    status: {
      enabled: false,
      unsynced_count: 0,
      session_branch: null,
      pr_number: null,
      pr_url: null,
      push_pending: false,
      github_configured: false,
      main_updated_available: false,
      rebase_in_progress: false,
      has_conflicts: false,
      ...mockSyncNews,
    },
    refresh: mockRefreshSync,
  }),
}));

let mockViewMode: 'simple' | 'advanced' = 'advanced';
vi.mock('../../store/preferencesStore', () => ({ usePreferencesStore: (sel: (st: { viewMode: string }) => unknown) => sel({ viewMode: mockViewMode }) }));
let mockOnline = true;
vi.mock('../../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => mockOnline }));

const mockResyncTracked = vi.fn();
vi.mock('../../utils/syncApi', async () => {
  const actual = await vi.importActual<typeof import('../../utils/syncApi')>('../../utils/syncApi');
  return { ...actual, resyncTracked: (mode: string) => mockResyncTracked(mode) };
});

const { SaveBar } = await import('./SaveBar');
const { useDiskReloadStore } = await import('../../hooks/useTaxonomyStore/slices/diskReload');

describe('SaveBar admin gate', () => {
  it('renders nothing for non-admin users', () => {
    mockUseFlag.mockReturnValue(false);
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the bar for admin users', () => {
    mockUseFlag.mockReturnValue(true);
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.querySelector('.save-bar')).not.toBeNull();
  });
});

// t/3558: the desktop never sets the admin flag, and hand edits are saved from this bar.
describe('SaveBar on the desktop, on the website as admin, and as a visitor (t/3558)', () => {
  beforeEach(() => { vi.clearAllMocks(); mockUseFlag.mockReturnValue(false); mockDirty = new Set(['accelerationist']); mockSaveError = null; mockStaleBranchHint = null; mockValidationErrors = {}; mockIntegrityIssues = []; });
  afterEach(() => { mockDesktop = false; mockDirty = new Set(); mockViewMode = 'advanced'; mockOnline = true; });

  it('desktop: what is unsaved and Save, with no admin button and no website-sync part', () => {
    mockDesktop = true;
    mockOnline = false; // a local save does not need the network
    const { container } = renderWithTopic(<SaveBar />);
    expect(screen.getByText('Unsaved: Accelerationist')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.queryByText('Offline')).toBeNull();
    expect(container.querySelectorAll('.save-bar-sync-diag')).toHaveLength(0);
    expect(mockDrawer).not.toHaveBeenCalled();
    expect(mockSyncActive).toHaveBeenCalledWith(false);
  });

  it('desktop: after a refused save, Reload is the only primary button and Save stays enabled', () => {
    mockDesktop = true; mockSaveError = 'Not saved: x changed on disk';
    useDiskReloadStore.setState({ refusedText: mockSaveError, notice: null });
    renderWithTopic(<SaveBar />);
    expect(screen.getByRole('button', { name: 'Reload and keep my edits' })).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    useDiskReloadStore.setState({ refusedText: null });
  });

  it('desktop: a save error shows', () => {
    mockDesktop = true; mockSaveError = 'Save failed: boom';
    renderWithTopic(<SaveBar />);
    expect(screen.getByText('Save failed: boom')).toBeInTheDocument();
  });

  it('desktop, Simple view: nothing while everything is saved, Save once something is not', () => {
    mockDesktop = true; mockViewMode = 'simple'; mockDirty = new Set();
    const { container, unmount } = renderWithTopic(<SaveBar />);
    expect(container.firstChild).toBeNull();
    unmount();
    mockDirty = new Set(['accelerationist']);
    renderWithTopic(<SaveBar />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('website admin: the bar with its admin buttons and sync parts', () => {
    mockUseFlag.mockReturnValue(true);
    const { container } = renderWithTopic(<SaveBar />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(container.querySelectorAll('.save-bar-sync-diag').length).toBeGreaterThan(0);
    expect(mockDrawer).toHaveBeenCalled();
    expect(mockSyncActive).toHaveBeenCalledWith(true);
  });

  it('website visitor: no bar, even with unsaved changes', () => {
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.firstChild).toBeNull();
  });
});

describe('SaveBar in Simple view (t/1305)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseFlag.mockReturnValue(true);
    mockStaleBranchHint = null; mockSaveError = null; mockDirty = new Set(); mockOnline = true; mockViewMode = 'simple'; mockValidationErrors = {}; mockIntegrityIssues = [];
  });
  afterEach(() => { mockViewMode = 'advanced'; mockOnline = true; mockValidationErrors = {}; mockIntegrityIssues = []; });

  it('shows only the slim admin bar while everything is saved (no save status, no Save button)', () => {
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.querySelector('.save-bar-slim')).not.toBeNull();
    expect(screen.queryByText('All changes saved')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  // t/1466 (PI): admins keep the dashboards in Simple view.
  it('the slim bar holds Usage and Engagement Analytics, and they open the dashboards', () => {
    renderWithTopic(<SaveBar />);
    expect(screen.getByRole('button', { name: 'Usage Analytics (admin)' })).toBeInTheDocument(); // aria-label, not only a title
    expect(screen.getByRole('button', { name: 'Engagement Analytics (admin)' })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Usage Analytics (admin)'));
    expect(window.location.hash).toBe('#analytics');
    fireEvent.click(screen.getByTitle('Engagement Analytics (admin)'));
    expect(window.location.hash).toBe('#engagement');
  });

  it('on desktop (no web analytics route) the slim bar has Engagement only', () => {
    mockUseFlag.mockImplementation((f: string) => f !== 'env-web-analytics-dashboard');
    renderWithTopic(<SaveBar />);
    expect(screen.queryByTitle('Usage Analytics (admin)')).toBeNull();
    expect(screen.getByTitle('Engagement Analytics (admin)')).toBeInTheDocument();
  });

  it('a non-admin sees nothing in Simple view', () => {
    mockUseFlag.mockReturnValue(false);
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.firstChild).toBeNull();
  });

  it.each([
    ['unsaved changes', () => { mockDirty = new Set(['accelerationist']); }, /Unsaved: Accelerationist/],
    ['a failed save', () => { mockSaveError = 'Save failed: boom'; }, /Save failed: boom/],
    ['a stale branch', () => { mockSaveError = 'behind main'; mockStaleBranchHint = { sessionBranch: 'f/x', behindBy: 2, untouchedNodeIds: [] }; }, /behind main/],
    ['being offline', () => { mockOnline = false; }, /Offline/],
    // t/1330 (Quality gaps on #6040): every other reason a problem must never be hidden in Simple view.
    ['a validation error', () => { mockValidationErrors = { 'nodes.acc-goal-001.label': 'Label is required' }; }, /Save/],
    ['an integrity issue', () => { mockIntegrityIssues = [{ id: 'acc-goal-001', message: 'dangling edge' }]; }, /\S/],
    ['a stale branch with no save error', () => { mockStaleBranchHint = { sessionBranch: 'f/x', behindBy: 2, untouchedNodeIds: [] }; }, /Save/],
  ])('still shows for %s', (_name, arrange, text) => {
    arrange();
    const { container } = renderWithTopic(<SaveBar />);
    expect(container.querySelector('.save-bar')).not.toBeNull();
    expect(container.textContent).toMatch(text);
  });

  it('t/1330: a resync note keeps the bar visible after the stale hint clears', async () => {
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
    mockReloadKeepingEdits.mockResolvedValue({ ok: true, message: 'Resync note text', counts: { refreshed: 0, kept: 0, added: 0, dropped: 0, keptDeleted: 0 }, conflicts: [] });
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'f/x', behindBy: 2, untouchedNodeIds: [] };
    const { container, rerender } = renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockReloadKeepingEdits).toHaveBeenCalled());
    await screen.findByText('Resync note text');
    mockSaveError = null; mockStaleBranchHint = null; // the store clears both; the note is all that is left
    rerender(<SaveBar />);
    expect(container.querySelector('.save-bar')).not.toBeNull(); // the note alone keeps the bar up (nothingToReport)
  });

  it('Advanced view keeps the permanent All changes saved line', () => {
    mockViewMode = 'advanced';
    renderWithTopic(<SaveBar />);
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
  });
});

describe('SaveBar resync button (t/4346)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseFlag.mockReturnValue(true);
    mockStaleBranchHint = null;
    mockSaveError = null;
    mockDirty = new Set();
    mockReloadKeepingEdits.mockResolvedValue({ ok: true, message: null, counts: { refreshed: 0, kept: 0, added: 0, dropped: 0, keptDeleted: 0 }, conflicts: [] });
  });

  it('does not render a Resync button without a stale-branch hint', () => {
    mockSaveError = 'Some other validation failure';
    renderWithTopic(<SaveBar />);
    expect(screen.queryByRole('button', { name: /^Resync/ })).toBeNull();
  });

  it('renders Resync when staleBranchHint is set alongside the save error', () => {
    mockSaveError = 'Your session branch (feature/x) is 3 commits behind main — resync to pick up the latest.';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    renderWithTopic(<SaveBar />);
    expect(screen.getByRole('button', { name: 'Resync' })).not.toBeNull();
  });

  it('on success, calls resyncTracked, dismisses the error, and refreshes', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockResyncTracked).toHaveBeenCalledWith('rebase'));
    expect(mockDismissSaveError).toHaveBeenCalledTimes(1);
    expect(mockRefreshSync).toHaveBeenCalledTimes(1);
  });

  it('t/4439: a successful Resync calls reloadKeepingEdits after refreshing sync status', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockReloadKeepingEdits).toHaveBeenCalledTimes(1));
    expect(mockRefreshSync).toHaveBeenCalledTimes(1);
  });

  it('t/4439: shows reloadKeepingEdits\' message (a conflict note or read-failure) when it reports one', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
    mockReloadKeepingEdits.mockResolvedValue({ ok: true, message: '1 node changed on both sides', counts: { refreshed: 1, kept: 1, added: 0, dropped: 0, keptDeleted: 0 }, conflicts: [{ id: 'acc-goal-003', kind: 'edited-also-changed-upstream' }] });
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    const note = await screen.findByText('1 node changed on both sides');
    expect(note.className).toBe('save-bar-resync-note');
  });

  it('p/580#25: a real failure keeps the red, clipped error style, not the neutral note style', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockRejectedValue(new Error('network down'));
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    const note = await screen.findByText('network down');
    expect(note.className).toBe('save-bar-resync-error');
  });

  it('fix-forward (#3731 comment 6335280772): a successful Resync never calls loadAll, so unsaved edits survive', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockDirty = new Set(['acc-goal-002']); // the node the user actually edited — distinct from the untouched one
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockResyncTracked).toHaveBeenCalledWith('rebase'));
    expect(mockDismissSaveError).toHaveBeenCalledTimes(1);
    expect(mockLoadAll).not.toHaveBeenCalled();
    expect(mockDirty.has('acc-goal-002')).toBe(true);
    expect(mockDirty.size).toBe(1);
  });

  it('on conflicts, opens the sync drawer, shows an inline message, and does not dismiss the error', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockResolvedValue({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: true, message: 'Conflicts' });
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockResyncTracked).toHaveBeenCalledTimes(1));
    expect(mockDismissSaveError).not.toHaveBeenCalled();
    expect(await screen.findByText(/resolve them in the sync panel/)).not.toBeNull();
    await waitFor(() => expect(mockDrawer).toHaveBeenLastCalledWith(expect.objectContaining({ open: true })));
  });

  it('on failure (the resync-failure arm), shows inline error text, does not auto-retry, and leaves the hint in place', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    mockResyncTracked.mockRejectedValue(new Error('network down'));
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(mockResyncTracked).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('network down')).not.toBeNull();
    expect(mockDismissSaveError).not.toHaveBeenCalled();
    expect(mockResyncTracked).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Resync' })).not.toBeNull();
  });

  it('disables Resync while a resync is in flight', async () => {
    mockSaveError = 'behind main';
    mockStaleBranchHint = { sessionBranch: 'feature/x', behindBy: 3, untouchedNodeIds: ['acc-goal-001'] };
    let resolveCall: (v: unknown) => void = () => {};
    mockResyncTracked.mockImplementation(() => new Promise(res => { resolveCall = res; }));
    renderWithTopic(<SaveBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resyncing…' })).toBeDisabled());
    resolveCall({ ok: true, mode: 'rebase', session_ahead: 0, main_sha: 'abc', conflicts: false, message: 'Resynced' });
  });
});

describe('on a Test my draft screen (t/3964)', () => {
  beforeEach(() => {
    mockDesktop = true;
    mockDirty = new Set<string>();
    mockSaveError = null;
    mockValidationErrors = {};
    mockIntegrityIssues = [];
    mockStaleBranchHint = null;
    mockUseFlag.mockReturnValue(false);
    mockActiveTab = 'debate';
    mockActiveDebate = { draft_test: {} };
  });
  afterEach(() => { mockActiveDebate = null; mockDesktop = false; mockSyncNews = {}; });
  const save = () => screen.queryByRole('button', { name: 'Save' });

  it('is gone while everything is saved', () => {
    renderWithTopic(<SaveBar />);
    expect(save()).toBeNull();
  });

  it('shows unsaved changes', () => {
    mockDirty = new Set(['safetyist']);
    renderWithTopic(<SaveBar />);
    expect(save()).not.toBeNull();
  });

  // The website, as an admin: the only place the bar has sync news.
  it.each([
    ['pending changes', { unsynced_count: 2 }],
    ['conflicts', { has_conflicts: true }],
    ['an upstream update', { main_updated_available: true }],
    ['a paused rebase', { rebase_in_progress: true }],
  ])('shows for %s to sync', (_name, news) => {
    mockDesktop = false;
    mockUseFlag.mockImplementation((flag: string) => flag === 'permission-admin-features');
    mockSyncNews = { enabled: true, ...news };
    renderWithTopic(<SaveBar />);
    expect(save()).not.toBeNull();
  });

  it('is gone on the website too when sync has no news', () => {
    mockDesktop = false;
    mockUseFlag.mockImplementation((flag: string) => flag === 'permission-admin-features');
    mockSyncNews = { enabled: true };
    renderWithTopic(<SaveBar />);
    expect(save()).toBeNull();
  });

  it('stays on other tabs and for an ordinary debate', () => {
    mockActiveTab = 'situations';
    const other = renderWithTopic(<SaveBar />);
    expect(save()).not.toBeNull();
    other.unmount();
    mockActiveTab = 'debate';
    mockActiveDebate = {};
    renderWithTopic(<SaveBar />);
    expect(save()).not.toBeNull();
  });
});
