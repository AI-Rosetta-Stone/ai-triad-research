// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { webLeadImagePick, LEAD_IMAGE_PICK_TIMEOUT_MS } from './webLeadImagePick';

const IMAGE = { source: 'openverse', sha256: 'a'.repeat(64) };
const ATTEMPT = { at: '2026-12-21T00:00:00.000Z', outcome: 'stored' };
const err = (httpStatus: number) => Object.assign(new Error('x'), { httpStatus });

describe('webLeadImagePick (t/2687)', () => {
  it('posts only the encoded id and answers both server-owned fields', async () => {
    const post = vi.fn().mockResolvedValue({ lead_image: IMAGE, lead_image_attempt: ATTEMPT });
    expect(await webLeadImagePick(post as never)('d 1')).toEqual({ lead_image: IMAGE, lead_image_attempt: ATTEMPT });
    expect(post).toHaveBeenCalledWith('/api/debates/d%201/lead-image/pick', undefined, { timeoutMs: LEAD_IMAGE_PICK_TIMEOUT_MS });
  });

  it('preserves an attempt-only answer', async () => {
    const post = vi.fn().mockResolvedValue({ lead_image_attempt: { ...ATTEMPT, outcome: 'no-match' } });
    expect(await webLeadImagePick(post as never)('d1')).toEqual({ lead_image_attempt: { ...ATTEMPT, outcome: 'no-match' } });
  });

  it('accepts an image-only stored answer without inventing an attempt', async () => {
    const post = vi.fn().mockResolvedValue({ lead_image: IMAGE });
    expect(await webLeadImagePick(post as never)('d1')).toEqual({ lead_image: IMAGE });
  });

  it('answers null when no pick is due', async () => {
    expect(await webLeadImagePick(vi.fn().mockResolvedValue(null) as never)('d1')).toBeNull();
  });

  it.each([401, 404, 409])('answers null for expected HTTP %i', async (status) => {
    expect(await webLeadImagePick(vi.fn().mockRejectedValue(err(status)) as never)('d1')).toBeNull();
  });

  it.each([429, 500])('rejects HTTP %i so the caller records the failed pick', async (status) => {
    await expect(webLeadImagePick(vi.fn().mockRejectedValue(err(status)) as never)('d1')).rejects.toThrow('x');
  });

  it('rejects a transport failure', async () => {
    await expect(webLeadImagePick(vi.fn().mockRejectedValue(new Error('offline')) as never)('d1')).rejects.toThrow('offline');
  });
});
