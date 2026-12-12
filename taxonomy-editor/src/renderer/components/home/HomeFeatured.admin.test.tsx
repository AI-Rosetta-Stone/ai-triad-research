// t/1708: the Edit button on Home's Featured debates: admins on the web build only (PI D-95).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const listCommunityDebates = vi.fn();
let electron = false;
vi.mock('@bridge', () => ({ api: { listCommunityDebates: () => listCommunityDebates(), openExternal: vi.fn() }, isElectronMode: () => electron }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
let admin = false;
vi.mock('../../hooks/useIsAdmin', () => ({ useIsAdmin: () => admin }));
const refreshClientConfig = vi.fn().mockResolvedValue(undefined);
vi.mock('../../lib/clientConfig', async (orig) => ({ ...(await orig<typeof import('../../lib/clientConfig')>()), refreshClientConfig: () => refreshClientConfig() }));
vi.mock('./useHomeConfig', () => ({ useHomeConfig: () => ({ synthesisDebateId: '', featuredDebateIds: ['a'] }) }));
vi.mock('./FeaturedEditor', () => ({
  FeaturedEditor: ({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) => (
    <div role="dialog" aria-label="Featured debates"><button type="button" onClick={onClose}>close</button><button type="button" onClick={onSaved}>saved</button></div>
  ),
}));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));
vi.mock('../../hooks/useChatStore', () => ({ useChatStore: () => undefined }));
vi.mock('../../hooks/useSettingsDialog', () => ({ useSettingsDialog: () => undefined }));
vi.mock('./homeDebateData', async (orig) => ({ ...(await orig<typeof import('./homeDebateData')>()), loadHomeDebate: vi.fn() }));

import { HomeFeatured } from './HomeSections';

const community = [{ id: 'a', title: 'Alpha', created_at: '2026-06-22T00:00:00Z', turn_count: 13 }];

beforeEach(() => { vi.clearAllMocks(); electron = false; admin = false; listCommunityDebates.mockResolvedValue(community); });

describe('HomeFeatured: the Edit button', () => {
  it('a non-admin sees the section exactly as before: no Edit button', async () => {
    renderWithTopic(<HomeFeatured />);
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', { name: 'Edit featured debates' })).toBeNull();
  });

  it('an admin on the web build sees Edit on the heading row', async () => {
    admin = true;
    renderWithTopic(<HomeFeatured />);
    await screen.findByText('Alpha');
    const edit = screen.getByRole('button', { name: 'Edit featured debates' });
    expect(edit.textContent).toBe('Edit');
    expect(edit.closest('.home-featured-head')?.querySelector('#home-featured-label')).toBeTruthy();
  });

  it('the desktop hides it even though the desktop user is the admin (D-95)', async () => {
    admin = true; electron = true;
    renderWithTopic(<HomeFeatured />);
    await screen.findByText('Alpha');
    expect(screen.queryByRole('button', { name: 'Edit featured debates' })).toBeNull();
  });

  it('an admin still sees the heading, the note and Edit when there are no featured debates; others see no section', async () => {
    listCommunityDebates.mockResolvedValue([]);
    admin = true;
    const { unmount } = renderWithTopic(<HomeFeatured />);
    await screen.findByText('No featured debates available. Use Edit to choose up to three.');
    expect(screen.getByRole('button', { name: 'Edit featured debates' })).toBeTruthy();
    unmount();
    admin = false;
    const { container } = renderWithTopic(<HomeFeatured />);
    await waitFor(() => expect(listCommunityDebates).toHaveBeenCalledTimes(2));
    expect(container.querySelector('section')).toBeNull();
  });

  it('Edit opens the dialog; closing it leaves Home as it was; a save refreshes the client config and announces it', async () => {
    admin = true;
    renderWithTopic(<HomeFeatured />);
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Edit featured debates' }));
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refreshClientConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit featured debates' }));
    fireEvent.click(screen.getByRole('button', { name: 'saved' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refreshClientConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Featured debates saved')).toBeTruthy();
  });
});
