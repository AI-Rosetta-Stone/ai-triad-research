// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2587: under a topic that does not offer the community routes the server refuses with 403 topic_route_unavailable. The list shows nothing and records a WARN; it is not an error.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ActionableError } from '@lib/debate/errors';

const bridgeGet = vi.fn();
const record = vi.fn();
vi.mock('@bridge', () => ({ api: { trackEvent: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../bridge/web-bridge', () => ({ bridgeGet, bridgePost: vi.fn() }));

const { useCommunityStore } = await import('./useCommunityStore');

const refusal = () => new ActionableError({ goal: 'g', problem: 'This topic does not offer that part of the site.', location: 'l', nextSteps: ['n'], httpStatus: 403, code: 'topic_route_unavailable' });

beforeEach(() => {
  bridgeGet.mockReset();
  record.mockReset();
  useCommunityStore.setState({ debates: [{ id: 'old' } as never], loading: false, error: null });
});

describe('useCommunityStore.fetchDebates under a topic that refuses the route (t/2587)', () => {
  it('shows an empty list with no error and records a WARN', async () => {
    bridgeGet.mockRejectedValue(refusal());
    await useCommunityStore.getState().fetchDebates();
    const s = useCommunityStore.getState();
    expect(s.debates).toEqual([]);
    expect(s.error).toBeNull();
    expect(s.loading).toBe(false);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  it('any other failure still sets the error and records at error level', async () => {
    bridgeGet.mockRejectedValue(new Error('boom'));
    await useCommunityStore.getState().fetchDebates();
    expect(useCommunityStore.getState().error).toBeTruthy();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });
});
