// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1216 (Quality, #5917): the Acc / Saf / Skp legend sits in the Op-Ed list's intro, above the Camps column. Removing
// <PovShortLegend /> from OpEdTab used to pass every test; this pins it. Setup mirrors OpEdTab.communityTitle.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useEffect, useState } from 'react';
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({
  api: { loadOpEdSet: vi.fn(), loadCommunityOpEd: vi.fn().mockResolvedValue({ set_id: 'set-x' }), listOpEdSets: vi.fn() },
  isElectronMode: () => false,
}));
vi.mock('../../navigation', () => ({ replaceCurrentView: vi.fn() }));
vi.mock('./OpEdCampTags', () => ({ OpEdCampTags: () => null }));
vi.mock('./OpEdReader', () => ({ OpEdReader: () => <div data-testid="oped-reader" /> }));
vi.mock('./NewOpEdDialog', () => ({ NewOpEdDialog: () => null }));
vi.mock('./OpEdGettingStarted', () => ({ OpEdGettingStarted: () => null }));

let opEdStoreState: Record<string, unknown>;
vi.mock('../../hooks/useOpEdStore', () => ({
  useOpEdStore: (selector: (s: Record<string, unknown>) => unknown) => selector(opEdStoreState),
}));

let communityOpedsState: Array<{ id: string; topic: string }>;
// A real useState/useEffect, not a static object — starts EMPTY like the real store before
// fetchOpeds() resolves, then updates on a later tick. This is the exact timing window t/4888's
// stale closure missed: openCommunity's useCallback must have `communityOpeds` in its deps to
// pick up this update, or it keeps using the function reference captured from the empty render.
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: Record<string, unknown>) => unknown) => {
    const [opeds, setOpeds] = useState<Array<{ id: string; topic: string }>>([]);
    useEffect(() => { void Promise.resolve().then(() => setOpeds(communityOpedsState)); }, []);
    return selector({ opeds, communityLoading: false, fetchOpeds: vi.fn().mockResolvedValue(undefined), submitItem: vi.fn(), copyItem: vi.fn() });
  },
}));

vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ intro }: { intro?: React.ReactNode }) => <div data-testid="library-list-page">{intro}</div>,
}));

import { OpEdTab } from './OpEdTab';

describe('OpEdTab — the short-form legend (t/1216)', () => {
  beforeEach(() => {
    opEdStoreState = {
      sets: [], loading: false, editMode: false, selectedIds: new Set<string>(), selectedSetId: null,
      pendingOpen: null,
      loadSets: vi.fn().mockResolvedValue(undefined), selectSet: vi.fn(), renameSet: vi.fn(),
      setEditMode: vi.fn(), toggleSelected: vi.fn(), clearSelected: vi.fn(), deleteSelected: vi.fn(),
      clearPendingOpen: vi.fn(),
    };
    communityOpedsState = [];
  });

  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows the Acc Accelerationist, Saf Safetyist, Skp Skeptic legend in the list intro', () => {
    renderWithTopic(<OpEdTab />);
    expect(screen.getByText('Acc Accelerationist, Saf Safetyist, Skp Skeptic')).toBeInTheDocument();
  });
});
