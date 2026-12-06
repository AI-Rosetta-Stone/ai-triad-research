// @vitest-environment node
// t/1331 (D-26, TL p/16#783): the per-session anonymous storage cap must hold the debates a visitor may save in a day.
// An anonymous visitor may save anonDebatesPerDay debates, each up to anonDebateSaveMaxBytes; the session cap
// (AnonymousSessionStore) bounds all of the session's files together, so it must cover them plus headroom.
import { describe, it, expect } from 'vitest';
import { getConfig } from '../runtimeConfig.js';

const HEADROOM = 4 * 1024 * 1024;

describe('anonymous session cap vs the debate save cap (t/1331)', () => {
  it('the defaults: session cap >= 2 x save cap + 4 MiB headroom', () => {
    const s = getConfig().sessions;
    expect(s.anonDebatesPerDay).toBe(2);
    expect(s.anonymousMaxSizeBytes).toBeGreaterThanOrEqual(2 * s.anonDebateSaveMaxBytes + HEADROOM);
  });
  it('the shipped numbers: 8 MiB per save, 20 MiB per session', () => {
    const s = getConfig().sessions;
    expect(s.anonDebateSaveMaxBytes).toBe(8_388_608);
    expect(s.anonymousMaxSizeBytes).toBe(20_971_520);
  });
});
