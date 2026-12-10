// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440: the limits on ANONYMOUS evidence reads (per address, GitHub quota guard, process-wide uncached budget) and their WARN.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { api: { warn, info: vi.fn(), error: vi.fn() } } }));

import { checkAnonEvidence, warnLimiter, resetAnonEvidenceLimitsForTest, QUOTA_GUARD_REMAINING } from '../routes/anonEvidenceLimits.js';

const CFG = { uncachedPerMinute: 15, perAddressPerMinute: 30, uncachedPerAddressPerMinute: 3 };
beforeEach(() => { resetAnonEvidenceLimitsForTest(); warn.mockReset(); });

describe('per address (every anonymous call, cached or not)', () => {
  it('30 a minute pass, the 31st is 429 EVIDENCE_ADDRESS_LIMIT with a Retry-After; another address is unaffected', () => {
    for (let i = 0; i < 30; i++) expect(checkAnonEvidence('1.1.1.1', true, null, CFG, 1000 + i).ok).toBe(true);
    const v = checkAnonEvidence('1.1.1.1', true, null, CFG, 1100);
    expect(v).toMatchObject({ ok: false, status: 429, code: 'EVIDENCE_ADDRESS_LIMIT' });
    expect((v as { retryAfterSec: number }).retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(checkAnonEvidence('2.2.2.2', true, null, CFG, 1100).ok).toBe(true);
  });
  it('the window slides: after a minute the address may call again', () => {
    for (let i = 0; i < 30; i++) checkAnonEvidence('1.1.1.1', true, null, CFG, 1000);
    expect(checkAnonEvidence('1.1.1.1', true, null, CFG, 1000 + 59_999).ok).toBe(false);
    expect(checkAnonEvidence('1.1.1.1', true, null, CFG, 1000 + 60_001).ok).toBe(true);
  });
  it('the window edge is exact: a call stamped exactly one minute ago no longer counts, one stamped 59.999 s ago still does', () => {
    for (let i = 0; i < 30; i++) checkAnonEvidence('edge', true, null, CFG, 1000);
    expect(checkAnonEvidence('edge', true, null, CFG, 1000 + 59_999).ok).toBe(false);
    expect(checkAnonEvidence('edge', true, null, CFG, 1000 + 60_000).ok).toBe(true);
  });
  it('the table of addresses is bounded: 6000 distinct addresses do not grow it past its cap (the oldest is forgotten)', () => {
    for (let i = 0; i < 6000; i++) checkAnonEvidence(`10.0.${i >> 8}.${i & 255}`, true, null, CFG, 1000);
    // the first address was evicted, so it has a fresh window: it can make 30 calls again
    for (let i = 0; i < 30; i++) expect(checkAnonEvidence('10.0.0.0', true, null, CFG, 1001).ok).toBe(true);
  });
});

describe('uncached budget (process-wide)', () => {
  it('15 uncached reads a minute pass across different addresses, the 16th is 429 EVIDENCE_BUSY; cached reads cost nothing', () => {
    for (let i = 0; i < 15; i++) expect(checkAnonEvidence(`a${i}`, false, null, CFG, 1000).ok).toBe(true);
    expect(checkAnonEvidence('a99', false, null, CFG, 1001)).toMatchObject({ ok: false, status: 429, code: 'EVIDENCE_BUSY' });
    expect(checkAnonEvidence('a98', true, null, CFG, 1001).ok).toBe(true); // a cache hit is free
    expect(checkAnonEvidence('a97', false, null, CFG, 1000 + 60_001).ok).toBe(true); // a minute later the budget is back
  });
  it('the budget is the configured number', () => {
    const small = { uncachedPerMinute: 2, perAddressPerMinute: 30, uncachedPerAddressPerMinute: 3 };
    expect(checkAnonEvidence('x1', false, null, small, 1000).ok).toBe(true);
    expect(checkAnonEvidence('x2', false, null, small, 1000).ok).toBe(true);
    expect(checkAnonEvidence('x3', false, null, small, 1000).ok).toBe(false);
  });
  it('a refused address call does not spend the budget (the address check comes first)', () => {
    const tight = { uncachedPerMinute: 15, perAddressPerMinute: 1, uncachedPerAddressPerMinute: 3 };
    expect(checkAnonEvidence('same', false, null, tight, 1000).ok).toBe(true);
    for (let i = 0; i < 20; i++) expect(checkAnonEvidence('same', false, null, tight, 1001).ok).toBe(false);
    for (let i = 0; i < 14; i++) expect(checkAnonEvidence(`other${i}`, false, null, tight, 1002).ok).toBe(true); // 14 left, none was burned by the refusals
  });
});

describe('GitHub quota guard', () => {
  it('an uncached read is 503 EVIDENCE_QUOTA_LOW with Retry-After 60 below 1500 remaining; at 1500 it passes; a cached read passes at any level', () => {
    expect(QUOTA_GUARD_REMAINING).toBe(1500);
    expect(checkAnonEvidence('q1', false, 1499, CFG, 1000)).toMatchObject({ ok: false, status: 503, code: 'EVIDENCE_QUOTA_LOW', retryAfterSec: 60 });
    expect(checkAnonEvidence('q2', false, 1500, CFG, 1000).ok).toBe(true);
    expect(checkAnonEvidence('q3', true, 0, CFG, 1000).ok).toBe(true);
  });
  it('an unknown remaining quota (null: a backend with no limit) never blocks', () => {
    expect(checkAnonEvidence('q4', false, null, CFG, 1000).ok).toBe(true);
  });
  it('a quota refusal does not spend the uncached budget', () => {
    for (let i = 0; i < 40; i++) checkAnonEvidence(`low${i}`, false, 10, CFG, 1000);
    for (let i = 0; i < 15; i++) expect(checkAnonEvidence(`ok${i}`, false, 5000, CFG, 1001).ok).toBe(true);
  });
});

describe('warnLimiter: one WARN per reason per minute, with the suppressed count', () => {
  it('logs the first, suppresses the rest within a minute, then logs again with the count', () => {
    expect(warnLimiter('EVIDENCE_BUSY', 1000)).toBe(true);
    expect(warnLimiter('EVIDENCE_BUSY', 2000)).toBe(false);
    expect(warnLimiter('EVIDENCE_BUSY', 3000)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warnLimiter('EVIDENCE_BUSY', 1000 + 60_000)).toBe(true);
    expect(warn.mock.calls[1][0]).toMatchObject({ reason: 'EVIDENCE_BUSY', suppressed_since_last: 2, component: 'document-evidence' });
  });
  it('reasons are independent, and a line carries no address or document id', () => {
    expect(warnLimiter('EVIDENCE_BUSY', 1000)).toBe(true);
    expect(warnLimiter('truncated', 1001)).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe('per-address share of uncached reads (Security and Second Opinion on #6536)', () => {
  it('one address may start 3 uncached reads a minute; the 4th is 429 EVIDENCE_ADDRESS_UNCACHED with a Retry-After', () => {
    for (let i = 0; i < 3; i++) expect(checkAnonEvidence('hog', false, null, CFG, 1000 + i).ok).toBe(true);
    const v = checkAnonEvidence('hog', false, null, CFG, 1010);
    expect(v).toMatchObject({ ok: false, status: 429, code: 'EVIDENCE_ADDRESS_UNCACHED' });
    expect((v as { retryAfterSec: number }).retryAfterSec).toBeGreaterThanOrEqual(1);
  });
  it('cached reads from the same address do not count against its share', () => {
    for (let i = 0; i < 10; i++) expect(checkAnonEvidence('hog', true, null, CFG, 1000 + i).ok).toBe(true);
    for (let i = 0; i < 3; i++) expect(checkAnonEvidence('hog', false, null, CFG, 1100 + i).ok).toBe(true);
  });
  it('a hog cannot starve the others: after it is refused, 12 other addresses still get all 12 remaining process-wide slots', () => {
    for (let i = 0; i < 3; i++) checkAnonEvidence('hog', false, null, CFG, 1000);
    for (let i = 0; i < 20; i++) expect(checkAnonEvidence('hog', false, null, CFG, 1001).ok).toBe(false); // refused: spends nothing of the budget
    for (let i = 0; i < 12; i++) expect(checkAnonEvidence(`other${i}`, false, null, CFG, 1002).ok).toBe(true);
    expect(checkAnonEvidence('other99', false, null, CFG, 1003)).toMatchObject({ ok: false, code: 'EVIDENCE_BUSY' }); // 3 + 12 = 15 used
  });
  it('the share is the configured number and slides after a minute', () => {
    const one = { ...CFG, uncachedPerAddressPerMinute: 1 };
    expect(checkAnonEvidence('a', false, null, one, 1000).ok).toBe(true);
    expect(checkAnonEvidence('a', false, null, one, 1001).ok).toBe(false);
    expect(checkAnonEvidence('a', false, null, one, 1000 + 60_000).ok).toBe(true);
  });
  it('a quota refusal does not spend the address share', () => {
    for (let i = 0; i < 10; i++) checkAnonEvidence('q', false, 10, CFG, 1000);
    for (let i = 0; i < 3; i++) expect(checkAnonEvidence('q', false, 5000, CFG, 1001).ok).toBe(true);
  });
});
