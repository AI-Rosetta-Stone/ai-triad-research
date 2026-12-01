// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const auth = vi.hoisted(() => ({ anonymous: true as boolean | undefined }));
vi.mock('./useAuthStatus', () => ({ useAuthStatus: () => (auth.anonymous === undefined ? null : { anonymous: auth.anonymous }) }));
vi.mock('@bridge', () => ({ api: { getFlags: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { useAnonDebatesOff } from './useAnonDebatesOff';
import { useFeatureFlagStore } from './useFeatureFlags';

const setFlags = (flags: Record<string, boolean>, loaded = true) => useFeatureFlagStore.setState({ flags, loaded });

describe('useAnonDebatesOff (t/961, t/968)', () => {
  beforeEach(() => { auth.anonymous = true; setFlags({}, false); });

  it('true only for an anonymous viewer when the flag is loaded and strictly false', () => {
    setFlags({ 'anon-debates': false });
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(true);
  });
  it('false when the flag is ON', () => {
    setFlags({ 'anon-debates': true });
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(false);
  });
  it('false while the flags are not loaded, and when the fetch failed (loaded, no flags): unknown is not OFF', () => {
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(false);
    setFlags({}, true);
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(false);
  });
  it('false for a signed-in viewer and while the auth status is unknown', () => {
    setFlags({ 'anon-debates': false });
    auth.anonymous = false;
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(false);
    auth.anonymous = undefined;
    expect(renderHook(() => useAnonDebatesOff()).result.current).toBe(false);
  });
});
