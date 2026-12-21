// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2489 (PI: "the user can't delete op-eds in Community view but is given the option to edit"): proof that Edit on Op-Ed Community works for an admin. Edit, select a row, Delete 1,
// confirm: the page's own `handleAdminDelete` runs, i.e. the community store's `removeItem('opeds', id, reason)`. Nothing selected shows the instruction and a disabled Delete.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useEffect, useState } from 'react';
import { screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('../../hooks/useIsAdmin', () => ({ useIsAdmin: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({
  api: { loadOpEdSet: vi.fn(), loadCommunityOpEd: vi.fn(), listOpEdSets: vi.fn() },
  isElectronMode: () => false,
}));
vi.mock('../../navigation', () => ({ replaceCurrentView: vi.fn() }));
vi.mock('./OpEdCampTags', () => ({ OpEdCampTags: () => null }));
vi.mock('./OpEdReader', () => ({ OpEdReader: () => null }));
vi.mock('./NewOpEdDialog', () => ({ NewOpEdDialog: () => null }));
vi.mock('./OpEdGettingStarted', () => ({ OpEdGettingStarted: () => null }));

const removeItem = vi.fn().mockResolvedValue(undefined);
const storeState = {
  opeds: [{ id: 'op-1', topic: 'A Shared Op-Ed', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', voice_count: 3, camps: [], community_metadata: { submitted_by_display: 'Pat', approved_at: '2026-12-02T00:00:00Z' } }],
  communityLoading: false, fetchOpeds: vi.fn().mockResolvedValue(undefined), submitItem: vi.fn(), copyItem: vi.fn(), removeItem, renameItem: vi.fn(),
};
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: Record<string, unknown>) => unknown) => selector(storeState),
}));
// A real piece of state behind the mocked store, so Edit actually turns edit mode on.
let editModeValue = false;
const editListeners = new Set<() => void>();
const setEditMode = (v: boolean) => { editModeValue = v; editListeners.forEach(f => f()); };
vi.mock('../../hooks/useOpEdStore', () => ({
  useOpEdStore: (selector: (s: Record<string, unknown>) => unknown) => {
    const [, force] = useState(0);
    useEffect(() => { const f = () => force(n => n + 1); editListeners.add(f); return () => { editListeners.delete(f); }; }, []);
    return selector({
      sets: [], loading: false, editMode: editModeValue, selectedIds: new Set<string>(), selectedSetId: null, pendingOpen: null,
      loadSets: vi.fn().mockResolvedValue(undefined), selectSet: vi.fn(), renameSet: vi.fn(), setEditMode, toggleSelected: vi.fn(), clearSelected: vi.fn(),
      deleteSelected: vi.fn(), clearPendingOpen: vi.fn(),
    });
  },
}));

import { OpEdTab } from './OpEdTab';

beforeEach(() => { removeItem.mockClear(); editModeValue = false; });
afterEach(cleanup);

describe('Op-Ed Studies > Community: Edit works for an admin (t/2489)', () => {
  it('Edit shows the instruction and a disabled Delete; selecting a row enables Delete 1; confirming calls the page\'s admin delete for that op-ed', async () => {
    renderWithTopic(<OpEdTab />);
    fireEvent.click(await screen.findByRole('tab', { name: /^Community/ }));
    await screen.findByText('A Shared Op-Ed');

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('status')).toHaveTextContent('Select items to delete.');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /A Shared Op-Ed/ }));
    expect(screen.getByRole('status')).toHaveTextContent('1 selected');
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove 1' }));
    await waitFor(() => expect(removeItem).toHaveBeenCalledTimes(1));
    expect(removeItem).toHaveBeenCalledWith('opeds', 'op-1', undefined);
  });
});
