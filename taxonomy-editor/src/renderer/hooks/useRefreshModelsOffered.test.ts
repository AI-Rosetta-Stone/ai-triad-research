// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshSessionEndedLine, useRefreshModelsOffered } from './useRefreshModelsOffered';

const bridgeGet = vi.fn();
vi.mock('../bridge/web-bridge', () => ({ bridgeGet: (path: string) => bridgeGet(path) }));

const me = (anonymous: boolean) => ({ user: anonymous ? 'guest' : 'sam', anonymous, idp: anonymous ? 'anonymous' : 'github' });

beforeEach(() => { bridgeGet.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('Refresh Models offer (t/3733)', () => {
  it('is always offered on the desktop', () => {
    expect(renderHook(() => useRefreshModelsOffered()).result.current).toBe(true);
    expect(bridgeGet).not.toHaveBeenCalled();
  });

  it('stays hidden from a signed-out website visitor, while loading and after', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue(me(true));
    const { result } = renderHook(() => useRefreshModelsOffered());
    expect(result.current).toBe(false);
    await waitFor(() => expect(bridgeGet).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it('appears for a signed-in website user once the sign-in state is known', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    bridgeGet.mockResolvedValue(me(false));
    const { result } = renderHook(() => useRefreshModelsOffered());
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('words an ended website session itself and leaves other failures alone', () => {
    const refused = Object.assign(new Error('Sign in required'), { httpStatus: 401 });
    expect(refreshSessionEndedLine(refused)).toBeNull();
    vi.stubEnv('VITE_TARGET', 'web');
    expect(refreshSessionEndedLine(refused)).toBe('Your session has ended. Sign in to continue.');
    expect(refreshSessionEndedLine(Object.assign(new Error('boom'), { httpStatus: 500 }))).toBeNull();
  });
});
