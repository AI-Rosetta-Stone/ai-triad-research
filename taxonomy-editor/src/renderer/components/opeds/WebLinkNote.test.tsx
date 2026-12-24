import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const canReadWebLinks = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { canReadWebLinks } }));

import { useWebLinksBlocked } from './WebLinkNote';

describe('useWebLinksBlocked (t/3228)', () => {
  beforeEach(() => canReadWebLinks.mockReset());

  it('is true when this copy cannot read links', async () => {
    canReadWebLinks.mockResolvedValue(false);
    const { result } = renderHook(() => useWebLinksBlocked());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('stays false when it can', async () => {
    canReadWebLinks.mockResolvedValue(true);
    const { result } = renderHook(() => useWebLinksBlocked());
    await waitFor(() => expect(canReadWebLinks).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });
});
