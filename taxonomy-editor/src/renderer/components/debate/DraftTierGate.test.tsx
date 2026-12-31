// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3859: an existing draft debate opened on the free tier shows the reason where its run controls were.

import { cleanup, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

const server = vi.hoisted(() => ({ level: 'free' }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: { level: server.level }, loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn() }));

const { DraftRunGate } = await import('./DraftTierGate');
const { DRAFT_NEEDS_KEY_TO_RUN } = await import('../../bridge/draftFreeTier');

const show = (debate: object) => render(<DraftRunGate debate={debate}><button type="button">Continue</button></DraftRunGate>);

afterEach(() => { cleanup(); vi.unstubAllEnvs(); server.level = 'free'; });

describe('the run controls of a draft debate (t/3859)', () => {
  it('are replaced by the reason on the free tier', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    show({ use: 'test_draft' });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.getByText(DRAFT_NEEDS_KEY_TO_RUN, { exact: false })).toBeTruthy();
  });

  it.each([['your own key', 'byok', { use: 'test_draft' }], ['another kind of debate', 'free', { use: 'explore' }]])('stay with %s', (_case, level, debate) => {
    vi.stubEnv('VITE_TARGET', 'web');
    server.level = level;
    show(debate);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });
});
