import { describe, it, expect, vi, afterEach } from 'vitest';
import { getSyncStatus } from './syncApi';

afterEach(() => { vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).electronAPI; });

describe('getSyncStatus in the desktop app (t/3597)', () => {
  it('answers "off" without asking for /api/sync/status', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    (window as unknown as Record<string, unknown>).electronAPI = {};
    expect((await getSyncStatus()).enabled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
