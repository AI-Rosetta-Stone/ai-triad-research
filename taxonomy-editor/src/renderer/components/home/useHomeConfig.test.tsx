// t/1504 (Quality survivors, t/1487): the useHomeConfig refresh subscription.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const cfg = vi.hoisted(() => ({ home: undefined as unknown, listeners: [] as Array<() => void>, unsub: vi.fn() }));
vi.mock('../../lib/clientConfig', () => ({
  getClientConfig: () => ({ home: cfg.home }),
  onClientConfigRefresh: (fn: () => void) => { cfg.listeners.push(fn); return cfg.unsub; },
}));

import { useHomeConfig } from './useHomeConfig';

describe('useHomeConfig', () => {
  it('re-reads the config when the client config refreshes, and unsubscribes on unmount', () => {
    cfg.home = undefined;
    const { result, unmount } = renderHook(() => useHomeConfig());
    expect(result.current).toEqual({ synthesisDebateId: '', featuredDebateIds: [] });
    expect(cfg.listeners).toHaveLength(1);
    cfg.home = { synthesisDebateId: 'syn', featuredDebateIds: ['a', 'b'] };
    act(() => { cfg.listeners[0](); });
    expect(result.current).toEqual({ synthesisDebateId: 'syn', featuredDebateIds: ['a', 'b'] });
    unmount();
    expect(cfg.unsub).toHaveBeenCalledTimes(1);
  });
});
