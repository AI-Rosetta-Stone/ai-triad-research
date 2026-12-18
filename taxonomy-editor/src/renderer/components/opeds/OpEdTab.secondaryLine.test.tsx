// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2520 (PI; Quality #7837 test-gap): an Op-Ed row has no second line at all: no 'N voices', no 'by <author>', on My or Community.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { LibraryListPageConfig } from '../shared/LibraryListPage.types';

let captured: LibraryListPageConfig<{ id: string }, { id: string }> | null = null;

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({ api: { loadOpEdSet: vi.fn(), loadCommunityOpEd: vi.fn(), listOpEdSets: vi.fn() }, isElectronMode: () => false }));
vi.mock('../../navigation', () => ({ replaceCurrentView: vi.fn() }));
vi.mock('./OpEdCampTags', () => ({ OpEdCampTags: () => null }));
vi.mock('./OpEdReader', () => ({ OpEdReader: () => null }));
vi.mock('./NewOpEdDialog', () => ({ NewOpEdDialog: () => null }));
vi.mock('./OpEdGettingStarted', () => ({ OpEdGettingStarted: () => null }));
vi.mock('../../hooks/useOpEdStore', () => ({
  useOpEdStore: (selector: (s: Record<string, unknown>) => unknown) => selector({
    sets: [], loading: false, editMode: false, selectedIds: new Set<string>(), selectedSetId: null, pendingOpen: null,
    loadSets: vi.fn().mockResolvedValue(undefined), selectSet: vi.fn(), renameSet: vi.fn(), setEditMode: vi.fn(), toggleSelected: vi.fn(), clearSelected: vi.fn(),
    deleteSelected: vi.fn(), clearPendingOpen: vi.fn(),
  }),
}));
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: Record<string, unknown>) => unknown) => selector({
    opeds: [], communityLoading: false, fetchOpeds: vi.fn().mockResolvedValue(undefined), submitItem: vi.fn(), copyItem: vi.fn(), removeItem: vi.fn(), renameItem: vi.fn(),
  }),
}));
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ config }: { config: LibraryListPageConfig<{ id: string }, { id: string }> }) => { captured = config; return <div data-testid="lib" />; },
}));

import { OpEdTab } from './OpEdTab';
afterEach(() => { cleanup(); captured = null; });

describe('Op-Ed rows have no second line (t/2520)', () => {
  const row = { id: 'op-1', topic: 'T', voice_count: 3, community_metadata: { submitted_by_display: 'Pat Example' } };

  it('a Community row with voices and an author has no second line', () => {
    render(<OpEdTab />);
    expect(captured!.secondaryLine(row as never, 'community')).toBeNull();
  });

  it('a My row with voices has none either', () => {
    render(<OpEdTab />);
    expect(captured!.secondaryLine({ ...row, set_id: 's1' } as never, 'my')).toBeNull();
  });
});
