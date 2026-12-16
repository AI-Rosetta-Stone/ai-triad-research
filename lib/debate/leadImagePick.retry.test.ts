// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2365: a fetch-failed attempt at least 24 hours old is due again; nothing else with an attempt is.
import { describe, it, expect } from 'vitest';
import { FETCH_FAILED_RETRY_AFTER_MS, leadImagePickInput } from './leadImagePick.js';

const synth = [{ metadata: { synthesis: { cruxes: [] } } }];
const NOW = new Date('2026-12-17T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const debate = (attempt: unknown, extra: Record<string, unknown> = {}) => ({ id: 'd1', title: 'Legal limits', transcript: synth, lead_image_attempt: attempt, ...extra });

describe('leadImagePickInput: the stale fetch-failed retry', () => {
  it('is 24 hours', () => { expect(FETCH_FAILED_RETRY_AFTER_MS).toBe(86_400_000); });
  it('a fetch-failed attempt of exactly 24 hours or more is due again; a younger one is not', () => {
    expect(leadImagePickInput(debate({ outcome: 'fetch-failed', at: ago(FETCH_FAILED_RETRY_AFTER_MS) }), NOW)).toEqual({ debateId: 'd1', title: 'Legal limits' });
    expect(leadImagePickInput(debate({ outcome: 'fetch-failed', at: ago(FETCH_FAILED_RETRY_AFTER_MS - 1) }), NOW)).toBeNull();
  });
  it('no-match, stored and disabled are never due again, however old', () => {
    for (const outcome of ['no-match', 'stored', 'disabled']) expect(leadImagePickInput(debate({ outcome, at: ago(10 * FETCH_FAILED_RETRY_AFTER_MS) }), NOW), outcome).toBeNull();
  });
  it('a debate that already has a lead_image is never due, even with a stale fetch-failed attempt', () => {
    expect(leadImagePickInput(debate({ outcome: 'fetch-failed', at: ago(10 * FETCH_FAILED_RETRY_AFTER_MS) }, { lead_image: { source: 'openverse' } }), NOW)).toBeNull();
  });
  it('an attempt without a usable time is not retried', () => {
    for (const at of [undefined, 'not a date', 5, null]) expect(leadImagePickInput(debate({ outcome: 'fetch-failed', at }), NOW)).toBeNull();
    expect(leadImagePickInput(debate(null), NOW)).toBeNull();
  });
  it('still needs a synthesis and a title', () => {
    expect(leadImagePickInput({ id: 'd1', title: 'T', transcript: [], lead_image_attempt: { outcome: 'fetch-failed', at: ago(2 * FETCH_FAILED_RETRY_AFTER_MS) } }, NOW)).toBeNull();
  });
});
