// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1394 (Quality survivor, #6152): the Op-Ed Studies table's Camps column renders camp tags that open the 'About this perspective'
// card. Dropping `about` from OpEdTab's column used to pass every test (OpEdCampTags was tested, the column was not); this pins it.
// Setup mirrors OpEdTab.legend.test.tsx, except OpEdCampTags is the real component and LibraryListPage hands back its config.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { type ReactNode } from 'react';
import { screen, cleanup, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import userEvent from '@testing-library/user-event';

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({
  api: { loadOpEdSet: vi.fn(), loadCommunityOpEd: vi.fn(), listOpEdSets: vi.fn() },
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
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ opeds: [], communityLoading: false, fetchOpeds: vi.fn().mockResolvedValue(undefined), submitItem: vi.fn(), copyItem: vi.fn() }),
}));

interface Col { key: string; render: (row: unknown, variant: string) => ReactNode }
let capturedColumns: Col[] = [];
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ config }: { config: { columns: Col[] } }) => { capturedColumns = config.columns; return <div data-testid="library-list-page" />; },
}));

import { OpEdTab } from './OpEdTab';

describe('OpEdTab Camps column (t/1394)', () => {
  beforeEach(() => {
    capturedColumns = [];
    opEdStoreState = {
      sets: [], loading: false, editMode: false, selectedIds: new Set<string>(), selectedSetId: null, pendingOpen: null,
      loadSets: vi.fn().mockResolvedValue(undefined), selectSet: vi.fn(), renameSet: vi.fn(),
      setEditMode: vi.fn(), toggleSelected: vi.fn(), clearSelected: vi.fn(), deleteSelected: vi.fn(), clearPendingOpen: vi.fn(),
    };
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('each camp tag in the table is a chip button that opens the card for that camp', async () => {
    render(<OpEdTab />);
    const camps = capturedColumns.find(c => c.key === 'camps')!;
    expect(camps).toBeTruthy();
    render(<div>{camps.render({ camps: ['accelerationist', 'skeptic'] }, 'my')}</div>, undefined, { container: document.body.appendChild(document.createElement('div')) });
    const acc = screen.getByRole('button', { name: 'Acc Accelerationist about this perspective' });
    expect(acc.className).toContain('perspective-chip');
    expect(screen.getByRole('button', { name: 'Skp Skeptic about this perspective' })).toBeInTheDocument();
    await userEvent.click(acc);
    expect(within(screen.getByRole('dialog', { name: 'About this perspective' })).getByText('Accelerationist')).toBeInTheDocument();
  });
});
