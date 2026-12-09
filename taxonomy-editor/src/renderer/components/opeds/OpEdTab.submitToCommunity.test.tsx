// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1741 (Quality must-adds, #6489): OpEdTab's wiring of Submit to Community and the newest-first default order.
// LibraryListPage is mocked to hand back its config; handleShare is the real one.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
const loadOpEdSet = vi.fn();
vi.mock('@bridge', () => ({
  api: { loadOpEdSet: (...a: unknown[]) => loadOpEdSet(...a), loadCommunityOpEd: vi.fn(), listOpEdSets: vi.fn() },
  isElectronMode: () => false,
}));
vi.mock('../../navigation', () => ({ replaceCurrentView: vi.fn() }));
vi.mock('./OpEdReader', () => ({ OpEdReader: () => <div /> }));
vi.mock('./NewOpEdDialog', () => ({ NewOpEdDialog: () => null }));
vi.mock('./OpEdGettingStarted', () => ({ OpEdGettingStarted: () => null }));
vi.mock('../perspectiveProfile/openPerspectiveProfile', () => ({ openPerspectiveProfile: vi.fn() }));

let opEdStoreState: Record<string, unknown>;
vi.mock('../../hooks/useOpEdStore', () => ({
  useOpEdStore: (selector: (s: Record<string, unknown>) => unknown) => selector(opEdStoreState),
}));
const submitItem = vi.fn();
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ opeds: [], communityLoading: false, fetchOpeds: vi.fn().mockResolvedValue(undefined), submitItem, copyItem: vi.fn() }),
}));

interface Cfg {
  submitToCommunity?: boolean;
  defaultSortKey?: (variant: 'my' | 'community') => string | undefined;
  columns: Array<{ key: string }>;
  onShare: (row: unknown) => Promise<void>;
}
let cfg: Cfg;
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ config }: { config: Cfg }) => { cfg = config; return <div data-testid="library-list-page" />; },
}));

import { OpEdTab } from './OpEdTab';

describe('OpEdTab Submit to Community wiring (t/1741)', () => {
  beforeEach(() => {
    localStorage.clear();
    opEdStoreState = {
      sets: [], loading: false, editMode: false, selectedIds: new Set<string>(), selectedSetId: null, pendingOpen: null,
      loadSets: vi.fn().mockResolvedValue(undefined), selectSet: vi.fn(), renameSet: vi.fn(),
      setEditMode: vi.fn(), toggleSelected: vi.fn(), clearSelected: vi.fn(), deleteSelected: vi.fn(), clearPendingOpen: vi.fn(),
    };
    loadOpEdSet.mockResolvedValue({ set_id: 's1' });
    submitItem.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

  it('opts the row action into Submit to Community', () => {
    render(<OpEdTab />);
    expect(cfg.submitToCommunity).toBe(true);
  });

  it('with no saved order, My op-eds and Community both default to newest first, by the date column key', () => {
    render(<OpEdTab />);
    expect(cfg.defaultSortKey?.('my')).toBe('date');
    expect(cfg.defaultSortKey?.('community')).toBe('date');
    expect(cfg.columns.some(c => c.key === 'date')).toBe(true);
  });

  it('an empty saved order is no order: still newest first', () => {
    localStorage.setItem('oped-custom-order', '[]');
    render(<OpEdTab />);
    expect(cfg.defaultSortKey?.('my')).toBe('date');
  });

  it('a saved custom order stands for My, and Community stays newest first', () => {
    localStorage.setItem('oped-custom-order', JSON.stringify(['b', 'a']));
    render(<OpEdTab />);
    expect(cfg.defaultSortKey?.('my')).toBeUndefined();
    expect(cfg.defaultSortKey?.('community')).toBe('date');
  });

  it('onShare loads the full set and submits it, resolving only after the submit finishes', async () => {
    let finish!: () => void;
    submitItem.mockImplementation(() => new Promise<void>(r => { finish = r; }));
    render(<OpEdTab />);
    let done = false;
    const p = cfg.onShare({ set_id: 's1' }).then(() => { done = true; });
    await vi.waitFor(() => expect(submitItem).toHaveBeenCalledWith('oped', { set_id: 's1' }));
    await Promise.resolve();
    expect(done).toBe(false); // awaited: LibraryListPage toasts success only after this resolves
    finish();
    await p;
    expect(done).toBe(true);
  });

  it('a failed submit rejects onShare, so the page toasts the error and not Submitted for review', async () => {
    submitItem.mockRejectedValue(new Error('Quota reached'));
    render(<OpEdTab />);
    await expect(cfg.onShare({ set_id: 's1' })).rejects.toThrow('Quota reached');
  });
});
