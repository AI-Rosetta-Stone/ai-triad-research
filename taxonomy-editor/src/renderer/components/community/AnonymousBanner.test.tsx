// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1185: the merged first-load notice (anonymous mode + the free-AI disclosure) and its dismissal rules.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockUseAuthStatus = vi.fn();
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => mockUseAuthStatus() }));
const bridgeGet = vi.fn();
const openSettings = vi.fn();
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: (...a: unknown[]) => bridgeGet(...a) }));
vi.mock('../../hooks/useSettingsDialog', () => ({
  useSettingsDialog: (sel: (s: { open: typeof openSettings }) => unknown) => sel({ open: openSettings }),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { AnonymousBanner, ANONYMOUS_NOTICE_DISMISSED_KEY } = await import('./AnonymousBanner');
const { FREE_TIER_DISCLOSURE_STORAGE_KEY } = await import('../shared/FreeTierDisclosure');
const { ANONYMOUS_SHORT_LINE, FREE_TIER_SHORT_LINE, FREE_TIER_NOTICE, GEMINI_TERMS_URL } = await import('../shared/freeTierDisclosureCopy');

const ANON = { user: 'anon-123', anonymous: true, idp: 'anonymous' };
const FREE = { level: 'free', serverProvidedKey: true, limits: { requestsPerMinute: 1, tokensPerDay: 1 }, allowedBackends: ['gemini'], principalName: null };
const OWN_KEY = { ...FREE, level: 'byok', serverProvidedKey: false };

beforeEach(() => {
  vi.stubEnv('VITE_TARGET', 'web');
  localStorage.clear();
  sessionStorage.clear();
  mockUseAuthStatus.mockReset();
  bridgeGet.mockReset();
  openSettings.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe('AnonymousBanner — merged first-load notice (t/1185)', () => {
  it('renders nothing when auth is unknown or the user is signed in', () => {
    bridgeGet.mockResolvedValue(FREE);
    mockUseAuthStatus.mockReturnValue(null);
    expect(render(<AnonymousBanner />).container.innerHTML).toBe('');
    mockUseAuthStatus.mockReturnValue({ user: 'alice', anonymous: false, idp: 'github' });
    expect(render(<AnonymousBanner />).container.innerHTML).toBe('');
    expect(bridgeGet).not.toHaveBeenCalled(); // no tier fetch for a signed-in user: FreeTierDisclosure owns that case
  });

  it('shows the anonymous sentence and both sign-in links in one group after the message (t/844)', async () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockResolvedValue(OWN_KEY);
    const { container } = render(<AnonymousBanner />);
    expect(screen.getByText(new RegExp(ANONYMOUS_SHORT_LINE.slice(0, 20)))).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' }).getAttribute('href')).toBe('/api/auth/fresh-login/github');
    expect(screen.getByRole('link', { name: 'Sign in with Google' }).getAttribute('href')).toBe('/api/auth/fresh-login/google');
    const group = container.querySelector('.anonymous-banner-actions');
    expect(container.querySelector('.anonymous-banner-text')?.nextElementSibling).toBe(group);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dismiss notice' })).toBeTruthy());
  });

  it('shows the free-pool sentence only to a visitor served by the free pool', async () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockResolvedValue(OWN_KEY);
    const first = render(<AnonymousBanner />);
    await screen.findByRole('button', { name: 'Dismiss notice' });
    expect(first.container.textContent).toContain(ANONYMOUS_SHORT_LINE);
    expect(first.container.textContent).not.toContain(FREE_TIER_SHORT_LINE);
    first.unmount();

    bridgeGet.mockResolvedValue(FREE);
    const second = render(<AnonymousBanner />);
    await waitFor(() => expect(second.container.textContent).toContain(FREE_TIER_SHORT_LINE));
    expect(second.container.textContent).toContain(ANONYMOUS_SHORT_LINE);
  });

  it('offers no close until the tier answer is in', () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockReturnValue(new Promise(() => {}));
    render(<AnonymousBanner />);
    expect(screen.queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
  });

  it('on the free pool before acknowledging: "Got it" is on the collapsed bar and there is no close button', async () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockResolvedValue(FREE);
    render(<AnonymousBanner />);
    const gotIt = await screen.findByRole('button', { name: FREE_TIER_NOTICE.acknowledge });
    expect(screen.queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
    fireEvent.click(gotIt);
    expect(localStorage.getItem(FREE_TIER_DISCLOSURE_STORAGE_KEY)).toBe('ack');
    expect(screen.queryByRole('button', { name: FREE_TIER_NOTICE.acknowledge })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss notice' })).toBeTruthy(); // nothing left to acknowledge
  });

  it('the close hides the bar for this session only, and never hides an unacknowledged disclosure', async () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockResolvedValue(OWN_KEY);
    const first = render(<AnonymousBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss notice' }));
    expect(first.container.innerHTML).toBe('');
    expect(sessionStorage.getItem(ANONYMOUS_NOTICE_DISMISSED_KEY)).toBe('1');
    first.unmount();
    expect(render(<AnonymousBanner />).container.querySelector('.anonymous-banner')).toBeNull(); // same session
    sessionStorage.clear();
    expect(render(<AnonymousBanner />).container.querySelector('.anonymous-banner')).not.toBeNull(); // next visit

    // a dismissed flag left in the session does not hide a free-pool disclosure nobody acknowledged
    sessionStorage.setItem(ANONYMOUS_NOTICE_DISMISSED_KEY, '1');
    bridgeGet.mockResolvedValue(FREE);
    render(<AnonymousBanner />);
    expect(await screen.findByRole('button', { name: FREE_TIER_NOTICE.acknowledge })).toBeTruthy();
  });

  it('"Learn more" toggles aria-expanded and opens the full free-AI text, terms link and Add a key', async () => {
    mockUseAuthStatus.mockReturnValue(ANON);
    bridgeGet.mockResolvedValue(FREE);
    render(<AnonymousBanner />);
    const more = await screen.findByRole('button', { name: 'Learn more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.isConnected).toBe(true); // the same button: focus stays on it
    expect(screen.getByText(FREE_TIER_NOTICE.title + '.')).toBeTruthy();
    expect(screen.getByRole('link', { name: FREE_TIER_NOTICE.terms }).getAttribute('href')).toBe(GEMINI_TERMS_URL);
    fireEvent.click(screen.getByRole('button', { name: FREE_TIER_NOTICE.addKey }));
    expect(openSettings).toHaveBeenCalledWith('apiKeys');
    expect(localStorage.getItem(FREE_TIER_DISCLOSURE_STORAGE_KEY)).toBe('ack');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });
});
