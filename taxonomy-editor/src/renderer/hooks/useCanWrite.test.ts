// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1172: useCanWrite reads capabilities.write from /api/auth/me on the web, is always true on the desktop, hides
// controls until the answer arrives, and falls back to showing them (with a WARN) if the lookup fails.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const bridgeGet = vi.fn();
const record = vi.fn();
vi.mock('../bridge/web-bridge', () => ({ bridgeGet: (...a: unknown[]) => bridgeGet(...a) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { useCanWrite, useReadOnlyUnlessCanWrite, resetCanWriteForTests } from './useCanWrite';

describe('useCanWrite (t/1172)', () => {
  beforeEach(() => { resetCanWriteForTests(); bridgeGet.mockReset(); record.mockReset(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is true on the desktop and never calls the server', () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    const { result } = renderHook(() => useCanWrite());
    expect(result.current).toBe(true);
    expect(bridgeGet).not.toHaveBeenCalled();
  });

  it('web: hidden until known, then false for capabilities.write=false', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue({ capabilities: { ai: false, write: false } });
    const { result } = renderHook(() => useCanWrite());
    expect(result.current).toBe(false);
    await waitFor(() => expect(bridgeGet).toHaveBeenCalledWith('/api/auth/me'));
    expect(result.current).toBe(false);
  });

  it('web: true for capabilities.write=true', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue({ capabilities: { ai: true, write: true } });
    const { result } = renderHook(() => useCanWrite());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('web: an older server without a capabilities block keeps the controls', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue({ user: 'someone' });
    const { result } = renderHook(() => useCanWrite());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('web: a failed lookup shows the controls and logs one WARN', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useCanWrite());
    await waitFor(() => expect(result.current).toBe(true));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'useCanWrite' });
  });
});

describe('useReadOnlyUnlessCanWrite (t/1172)', () => {
  beforeEach(() => { resetCanWriteForTests(); bridgeGet.mockReset(); record.mockReset(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is read-only for a web reader whose capabilities.write is false', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue({ capabilities: { write: false } });
    const { result } = renderHook(() => useReadOnlyUnlessCanWrite(false));
    await waitFor(() => expect(bridgeGet).toHaveBeenCalled());
    expect(result.current).toBe(true);
  });

  it('is editable for a web reader who can write, unless the caller asks for read-only', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue({ capabilities: { write: true } });
    const editable = renderHook(() => useReadOnlyUnlessCanWrite(undefined));
    await waitFor(() => expect(editable.result.current).toBe(false));
    const forced = renderHook(() => useReadOnlyUnlessCanWrite(true));
    expect(forced.result.current).toBe(true);
  });

  it('is editable on the desktop', () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    const { result } = renderHook(() => useReadOnlyUnlessCanWrite(undefined));
    expect(result.current).toBe(false);
  });
});
