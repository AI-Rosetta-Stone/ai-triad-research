// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { gateItemsOf, judgeGateItems, type GateItem } from './claimJudgeGate.js';
import type { JudgeCall } from './claimJudge.js';

const item = (id: string, window: string, expected: 'fail' | 'accept' = 'fail'): GateItem => ({
  id,
  type: 'may_to_will',
  claim: `claim ${id}`,
  original: 'orig',
  evidence: [{ id: 's1', text: 'text', referent: undefined }],
  window,
  expected,
});

describe('gateItemsOf', () => {
  it('reads mutations then paraphrases', () => {
    const items = gateItemsOf({ mutations: [item('m1', 'w')], paraphrases: [item('p1', 'w', 'accept')], skipped: [] });
    expect(items.map((i) => i.id)).toEqual(['m1', 'p1']);
  });
  it('refuses a missing list, a malformed item and a duplicate id', () => {
    expect(() => gateItemsOf({ mutations: [] })).toThrow(/mutations/);
    expect(() => gateItemsOf({ mutations: [{ id: 'x' }], paraphrases: [] })).toThrow(/malformed/);
    expect(() => gateItemsOf({ mutations: [item('a', 'w')], paraphrases: [item('a', 'w')] })).toThrow(/duplicate/);
  });
});

describe('judgeGateItems', () => {
  it('maps verdicts by id, details with label and reason, and leaves out errors', async () => {
    const call: JudgeCall = async (r) =>
      r.user.includes('claim bad')
        ? 'garbage'
        : JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }, { n: 2, v: 'fail', label: 'wrong_polarity', reason: 'says not' }] });
    const items = [item('a', 'w1'), item('b', 'w1'), { ...item('bad', 'w2'), claim: 'claim bad' }];
    const res = await judgeGateItems(items, { model: 'm', call, warn: vi.fn() });
    expect(res.verdicts).toEqual({ a: 'accept', b: 'fail' });
    expect(res.detail.b).toMatchObject({ verdict: 'fail', label: 'wrong_polarity', reason: 'says not' });
    expect(res.detail.bad.verdict).toBe('error');
    expect(res.errors).toBe(1);
    expect('bad' in res.verdicts).toBe(false);
  });

  it('judges mutations and paraphrases in one run, one call per window', async () => {
    const call = vi.fn<JudgeCall>(async (r) => JSON.stringify({ verdicts: r.user.split('Claim ').slice(1).map((_x, i) => ({ n: i + 1, v: 'accept' })) }));
    await judgeGateItems([item('m1', 'w'), item('p1', 'w', 'accept'), item('m2', 'w2')], { model: 'm', call });
    expect(call).toHaveBeenCalledTimes(2);
  });
});
