// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1347: a weight-history field is an array of entries, but 26 nodes hold one entry object. Readers normalize it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { normalizeWeightHistory, needsHistoryNormalizing, warnNormalizedHistory, resetHistoryWarning } from './normalizeHistory';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const e = { date: '2026-06-11', value: 0.5, delta: 0, reason: 'r' };

describe('normalizeWeightHistory', () => {
  it('an array passes unchanged', () => expect(normalizeWeightHistory([e, e])).toEqual([e, e]));
  it('an array drops non-object elements', () => expect(normalizeWeightHistory([null, e, 'x', 3, [e]])).toEqual([e]));
  it('a single object with a date becomes [obj]', () => expect(normalizeWeightHistory(e)).toEqual([e]));
  it('a single object with only a value becomes [obj]', () => expect(normalizeWeightHistory({ value: 1 })).toEqual([{ value: 1 }]));
  it.each([[null], [undefined], ['str'], [5], [true], [{}], [{ reason: 'x' }]])('%j becomes []', (v) => {
    expect(normalizeWeightHistory(v)).toEqual([]);
  });
});

describe('needsHistoryNormalizing', () => {
  it('only a present non-array counts', () => {
    expect(needsHistoryNormalizing([e])).toBe(false);
    expect(needsHistoryNormalizing(undefined)).toBe(false);
    expect(needsHistoryNormalizing(null)).toBe(false);
    expect(needsHistoryNormalizing(e)).toBe(true);
    expect(needsHistoryNormalizing('s')).toBe(true);
  });
});

describe('warnNormalizedHistory: one WARN per load', () => {
  beforeEach(() => { record.mockClear(); resetHistoryWarning(); });
  it('says nothing for zero', () => { warnNormalizedHistory(0); expect(record).not.toHaveBeenCalled(); });
  it('warns once with the count, not on every call', () => {
    warnNormalizedHistory(26); warnNormalizedHistory(26); warnNormalizedHistory(26);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', error: { message: '26' } });
  });
  it('warns again only if the count changes', () => {
    warnNormalizedHistory(26); warnNormalizedHistory(3);
    expect(record).toHaveBeenCalledTimes(2);
  });
});
