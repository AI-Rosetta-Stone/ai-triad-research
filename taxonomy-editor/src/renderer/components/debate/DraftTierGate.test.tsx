// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3859: an existing draft debate opened on the free tier shows the reason where its run controls were.

import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

const server = vi.hoisted(() => ({ level: 'free' }));
// The website's tiers: the parts switch is off in that build (t/3885), so no model rule applies.
vi.mock('./draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: false }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: { level: server.level }, loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn() }));

const { DraftRunGate, WithDraftRunOff, useOneAtATime } = await import('./DraftTierGate');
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

describe('one start at a time (t/3859)', () => {
  it.each([
    ['refused', () => Promise.resolve()],
    ['failed', () => Promise.reject(new Error('no'))],
  ])('Start works again after a %s start', async (_case, outcome) => {
    const run = vi.fn(outcome);
    const start = renderHook(() => useOneAtATime(run)).result.current;
    await start().catch(() => { /* the failure is the case under test */ });
    await start().catch(() => { /* as above */ });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('ignores a second click while the first is waiting', async () => {
    const run = vi.fn(() => new Promise<void>(() => {}));
    const start = renderHook(() => useOneAtATime(run)).result.current;
    void start();
    await start();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('what the draft page is told (t/3871)', () => {
  const page = () => render(<WithDraftRunOff>{off => <><span>{off ? 'off' : 'on'}</span>{off}</>}</WithDraftRunOff>);

  it.each([['free', 'off'], ['byok', 'on']])('on the %s tier the run buttons are %s', (level, state) => {
    vi.stubEnv('VITE_TARGET', 'web');
    server.level = level;
    page();
    expect(screen.getByText(state, { exact: true })).toBeTruthy();
    expect(!!screen.queryByText(DRAFT_NEEDS_KEY_TO_RUN, { exact: false })).toBe(state === 'off');
  });
});
