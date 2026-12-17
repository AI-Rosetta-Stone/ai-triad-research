// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513: the web bridge's aligned-items read: the item's own URL, a 404 as "none", any other failure thrown.
import { describe, it, expect, vi } from 'vitest';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
import { fetchAlignedItems } from './alignedItems';

const row = { id: 'saf-beliefs-002', label: 'L', pov: 'safetyist', category: 'Beliefs', score: 0.92, mutual: false, direction: 'out' as const, rationale: 'r' as string | null, sameCamp: false };

describe('fetchAlignedItems (t/2513)', () => {
  it('reads the node\'s aligned route with the id encoded, and returns the rows as they come', async () => {
    const get = vi.fn().mockResolvedValue([row]);
    await expect(fetchAlignedItems('acc/beliefs 001', get)).resolves.toEqual([row]);
    expect(get).toHaveBeenCalledWith('/api/nodes/acc%2Fbeliefs%20001/aligned');
  });

  it('a 404 is "nothing aligned", recorded as a warning', async () => {
    record.mockClear();
    const err = Object.assign(new Error('not found'), { httpStatus: 404 });
    await expect(fetchAlignedItems('nope', vi.fn().mockRejectedValue(err))).resolves.toEqual([]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'aligned-tab' }));
  });

  it('any other failure is thrown', async () => {
    const err = Object.assign(new Error('boom'), { httpStatus: 500 });
    await expect(fetchAlignedItems('x', vi.fn().mockRejectedValue(err))).rejects.toBe(err);
    await expect(fetchAlignedItems('x', vi.fn().mockRejectedValue(new Error('net')))).rejects.toThrow('net');
  });
});
