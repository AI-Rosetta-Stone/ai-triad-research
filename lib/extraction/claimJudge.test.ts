// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JUDGE_PROMPT,
  JUDGE_PROMPT_HASH,
  JUDGE_SYSTEM_PROMPT,
  batchByWindow,
  buildJudgeUserMessage,
  cacheKey,
  claimHash,
  createMemoryJudgeCache,
  judgeClaims,
  judgeWithRepair,
  parseJudgeResponse,
  unwrappedArrayCount,
  STOPPED_REASON,
  USER_TEMPLATE_HASH,
  TEMPLATE_SAMPLE_CLAIM,
  keyVariant,
  type JudgeCall,
  type JudgeClaim,
} from './claimJudge.js';

const claim = (p: string, windowId = 'w1', text = 'Evidence text.'): JudgeClaim => ({
  proposition: p,
  evidence: [{ id: 's1', text }],
  windowId,
});

const reply = (...v: object[]): string => JSON.stringify({ verdicts: v.map((x, i) => ({ n: i + 1, ...x })) });

describe('prompt', () => {
  it('keeps the Appendix A text and a stable hash', () => {
    expect(JUDGE_SYSTEM_PROMPT).toContain('decide whether the evidence supports exactly what it says');
    expect(JUDGE_SYSTEM_PROMPT).toContain('a reason of at most 20 words that quotes the deciding words');
    expect(JUDGE_PROMPT.startsWith(JUDGE_SYSTEM_PROMPT)).toBe(true);
    expect(JUDGE_PROMPT_HASH).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('claimHash and cacheKey', () => {
  it('changes with proposition, evidence text and referent tag; ignores flags and window', () => {
    const base = claim('A.');
    expect(claimHash(base)).toBe(claimHash({ ...base, flags: ['negation'], windowId: 'other' }));
    expect(claimHash(base)).not.toBe(claimHash(claim('B.')));
    expect(claimHash(base)).not.toBe(claimHash(claim('A.', 'w1', 'Other text.')));
    expect(claimHash(base)).not.toBe(claimHash({ ...base, evidence: [{ id: 's1', text: 'Evidence text.', referent: true }] }));
  });
  it('keys on model and prompt hash', () => {
    expect(cacheKey('h', 'm1')).not.toBe(cacheKey('h', 'm2'));
    expect(cacheKey('h', 'm', 'p1')).not.toBe(cacheKey('h', 'm', 'p2'));
  });
});

describe('buildJudgeUserMessage', () => {
  it('numbers claims, tags referent context, lists flags', () => {
    const msg = buildJudgeUserMessage([
      { proposition: 'X.', windowId: 'w', flags: ['negation'], evidence: [{ id: 's1', text: 'a' }, { id: 's0', text: 'b', referent: true }] },
      claim('Y.'),
    ]);
    expect(msg).toContain('Claim 1: X.');
    expect(msg).toContain('evidence [s1] a');
    expect(msg).toContain('referent_context [s0] b');
    expect(msg).toContain('flags: negation');
    expect(msg).toContain('Claim 2: Y.');
  });
});

describe('parseJudgeResponse', () => {
  it('reads accept and fail, tolerating text around the JSON', () => {
    const m = parseJudgeResponse(`Here: ${reply({ v: 'accept' }, { v: 'fail', label: 'wrong_polarity', reason: 'says not' })} done`, 2);
    expect(m.get(1)).toEqual({ verdict: 'accept' });
    expect(m.get(2)).toEqual({ verdict: 'fail', label: 'wrong_polarity', reason: 'says not' });
  });
  it('drops an unknown label, an out-of-range or duplicate n, and garbage', () => {
    const raw = JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'bad', reason: 'x' }, { n: 5, v: 'accept' }, { n: 2, v: 'accept' }, { n: 2, v: 'fail', label: 'unsupported', reason: 'y' }] });
    const m = parseJudgeResponse(raw, 2);
    expect(m.has(1)).toBe(false);
    expect(m.get(2)).toEqual({ verdict: 'accept' });
    expect(parseJudgeResponse('not json', 1).size).toBe(0);
    expect(parseJudgeResponse('{"verdicts": 3}', 1).size).toBe(0);
  });
  it('cuts a reason to 20 words', () => {
    const long = Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ');
    const m = parseJudgeResponse(reply({ v: 'fail', label: 'unsupported', reason: long }), 1);
    const v = m.get(1);
    expect(v && v.verdict === 'fail' && v.reason.split(' ').length).toBe(20);
  });
});

describe('parseJudgeResponse: a bare JSON array (t/1474)', () => {
  const entries = [{ n: 1, v: 'accept' }, { n: 2, v: 'fail', label: 'wrong_polarity', reason: 'says not' }];
  it('parses to the same verdicts as the wrapped form, and calls onUnwrapped once', () => {
    const onUnwrapped = vi.fn();
    const bare = parseJudgeResponse(JSON.stringify(entries), 2, onUnwrapped);
    expect([...bare]).toEqual([...parseJudgeResponse(JSON.stringify({ verdicts: entries }), 2)]);
    expect(bare.get(2)).toEqual({ verdict: 'fail', label: 'wrong_polarity', reason: 'says not' });
    expect(onUnwrapped).toHaveBeenCalledTimes(1);
  });
  it('does not call onUnwrapped for the wrapped form', () => {
    const onUnwrapped = vi.fn();
    parseJudgeResponse(JSON.stringify({ verdicts: entries }), 2, onUnwrapped);
    expect(onUnwrapped).not.toHaveBeenCalled();
  });
  it('tolerates a code fence or prose around the array, and a one-entry array', () => {
    expect(parseJudgeResponse(['```json', JSON.stringify(entries), '```'].join('\n'), 2).size).toBe(2);
    expect(parseJudgeResponse(`Sure: ${JSON.stringify([{ n: 1, v: 'accept' }])} done`, 1).get(1)).toEqual({ verdict: 'accept' });
  });
  it('handles a missing, duplicate, out-of-range or non-integer n, a bad label and a bad v exactly as the wrapped form does', () => {
    const bad = [{ n: 1, v: 'fail', label: 'bad', reason: 'x' }, { n: 5, v: 'accept' }, { n: 2, v: 'accept' }, { n: 2, v: 'fail', label: 'unsupported', reason: 'y' }, { v: 'accept' }, { n: 1.5, v: 'accept' }, { n: 3, v: 'maybe' }];
    const wrapped = parseJudgeResponse(JSON.stringify({ verdicts: bad }), 3);
    const bare = parseJudgeResponse(JSON.stringify(bad), 3);
    expect([...bare]).toEqual([...wrapped]);
    expect([...bare.keys()]).toEqual([2]);
  });
  it('an array that is not verdict entries (strings, numbers, nulls, nested arrays) is still unusable and not counted', () => {
    const onUnwrapped = vi.fn();
    for (const raw of ['["accept","fail"]', '[1,2,3]', '[null,null]', '[[1,2]]', '[]', '{"verdicts": 3}', '[{"n":1}]']) {
      expect(parseJudgeResponse(raw, 3, onUnwrapped).size, raw).toBe(0);
    }
    expect(onUnwrapped).not.toHaveBeenCalled();
  });
  it('cuts a long reason to 20 words in a bare array too', () => {
    const long = Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ');
    const v = parseJudgeResponse(JSON.stringify([{ n: 1, v: 'fail', label: 'unsupported', reason: long }]), 1).get(1);
    expect(v && v.verdict === 'fail' && v.reason.split(' ').length).toBe(20);
  });
  it('judgeClaims judges a batch whose reply is a bare array, WARNs, and counts it', async () => {
    const warn = vi.fn();
    const before = unwrappedArrayCount();
    const call = vi.fn(async () => JSON.stringify([{ n: 1, v: 'accept' }]));
    const out = await judgeClaims([claim('A.')], { model: 'm', call, warn });
    expect(out[0]).toMatchObject({ verdict: 'accept' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(unwrappedArrayCount()).toBe(before + 1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bare JSON array'));
  });
});

describe('parseJudgeResponse: where the JSON ends (t/1474 scanner)', () => {
  const entries = [{ n: 1, v: 'accept' }, { n: 2, v: 'fail', label: 'unsupported', reason: 'cites "x]" and {y} but not z' }];
  const wrapped = JSON.stringify({ verdicts: entries }, null, 2);
  const want = [...parseJudgeResponse(JSON.stringify({ verdicts: entries }), 2)];
  it('a bracket, brace or escaped quote inside a reason does not end the value early', () => {
    expect([...parseJudgeResponse(wrapped, 2)]).toEqual(want);
    expect(want).toHaveLength(2);
  });
  it('text AFTER the value that itself holds braces or brackets does not break it (the old first-{-to-last-} slice did)', () => {
    expect([...parseJudgeResponse(`${wrapped}\n\nNote: I used the {n, v} format [as asked].`, 2)]).toEqual(want);
    expect([...parseJudgeResponse(`${wrapped}\n${wrapped}`, 2)]).toEqual(want); // a repeated object: the first one counts
    expect([...parseJudgeResponse('```json\n' + wrapped + '\n```\n```json\n{"x": 1}\n```', 2)]).toEqual(want);
  });
  it('text BEFORE the value that holds brackets does not hide it', () => {
    expect([...parseJudgeResponse(`See [1] and {braces}. ${wrapped}`, 2)]).toEqual(want);
    expect([...parseJudgeResponse(`Results [for 2 claims]: ${JSON.stringify(entries)}`, 2)]).toEqual(want);
  });
  it('an unterminated value or a truncated reply yields nothing, not a throw', () => {
    expect(parseJudgeResponse(wrapped.slice(0, wrapped.length - 6), 2).size).toBe(0);
    expect(parseJudgeResponse('{"verdicts": [{"n": 1, "v": "acc', 1).size).toBe(0);
    expect(parseJudgeResponse('', 1).size).toBe(0);
  });
  it('onUnusable receives the whole raw reply when fewer verdicts than claims came back', async () => {
    const onUnusable = vi.fn();
    const raw = '{"verdicts": [{"n": 1, "v": "accept"}]}';
    const out = await judgeClaims([claim('A.'), claim('B.')], { model: 'm', call: async () => raw, warn: vi.fn(), onUnusable });
    expect(out[0]).toMatchObject({ verdict: 'accept' });
    expect(onUnusable).toHaveBeenCalledWith({ raw, count: 2, usable: 1, model: 'm' });
  });
});

describe('a REAL reply from the pilot that went unusable (t/1474)', () => {
  // Saved verbatim from the re-run of the 120 unjudged items (gemini-3.1-pro-preview, frozen prompt). It is a well-formed
  // {"verdicts": [...]} that STOPS mid-entry at n=11 of 20: the model's output was cut off, so no parser can read 20 verdicts
  // from it. The cause was the 8192 output ceiling (thinking included), not the parser.
  const real = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 't1474-truncated-reply.txt'), 'utf8');
  it('is cut off mid-JSON: it ends inside entry 11 and is not valid JSON', () => {
    expect(real.trimStart().startsWith('{')).toBe(true);
    expect(() => JSON.parse(real)).toThrow();
    expect(real.trimEnd().endsWith('"n": 11')).toBe(true);
  });
  it('yields no verdicts (a partial reply is never read), so the batch is re-asked rather than half-trusted', () => {
    expect(parseJudgeResponse(real, 20).size).toBe(0);
  });
});

describe('batchByWindow', () => {
  it('groups by window in first-seen order and splits big groups', () => {
    const cs = [claim('a', 'w1'), claim('b', 'w2'), claim('c', 'w1'), claim('d', 'w1')];
    expect(batchByWindow(cs)).toEqual([[0, 2, 3], [1]]);
    expect(batchByWindow(cs, 2)).toEqual([[0, 2], [3], [1]]);
  });
});

describe('judgeClaims', () => {
  it('makes one call per window and aligns outcomes with the input', async () => {
    const call = vi.fn<JudgeCall>(async (r) => (r.user.includes('Claim 2') ? reply({ v: 'accept' }, { v: 'accept' }) : reply({ v: 'fail', label: 'unsupported', reason: 'r' })));
    const out = await judgeClaims([claim('a', 'w1'), claim('b', 'w2'), claim('c', 'w1')], { model: 'm', call });
    expect(call).toHaveBeenCalledTimes(2);
    expect(out.map((o) => o.verdict)).toEqual(['accept', 'fail', 'accept']);
  });

  it('serves a repeat from the cache with no call, and a new model misses', async () => {
    const cache = createMemoryJudgeCache();
    const call = vi.fn<JudgeCall>(async () => reply({ v: 'accept' }));
    await judgeClaims([claim('a')], { model: 'm', call, cache });
    const again = await judgeClaims([claim('a')], { model: 'm', call, cache });
    expect(call).toHaveBeenCalledTimes(1);
    expect(again[0]).toEqual({ verdict: 'accept', cached: true });
    await judgeClaims([claim('a')], { model: 'm2', call, cache });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('flags change the cache key (shown to the judge, outside the claim hash)', async () => {
    const cache = createMemoryJudgeCache();
    const call = vi.fn<JudgeCall>(async () => reply({ v: 'accept' }));
    await judgeClaims([claim('a')], { model: 'm', call, cache });
    await judgeClaims([{ ...claim('a'), flags: ['negation'] }], { model: 'm', call, cache });
    expect(call).toHaveBeenCalledTimes(2);
    await judgeClaims([{ ...claim('a'), flags: ['negation'] }], { model: 'm', call, cache });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('flag order does not change the key', () => {
    expect(keyVariant({ ...claim('a'), flags: ['x', 'y'] }, undefined)).toBe(keyVariant({ ...claim('a'), flags: ['y', 'x'] }, undefined));
  });

  it('call parameters change the cache key', async () => {
    const cache = createMemoryJudgeCache();
    const call = vi.fn<JudgeCall>(async () => reply({ v: 'accept' }));
    await judgeClaims([claim('a')], { model: 'm', call, cache, callParams: { temperature: 0 } });
    await judgeClaims([claim('a')], { model: 'm', call, cache, callParams: { temperature: 0 } });
    expect(call).toHaveBeenCalledTimes(1);
    await judgeClaims([claim('a')], { model: 'm', call, cache, callParams: { temperature: 1 } });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('the user-message template hash is part of the variant: another template misses', () => {
    expect(USER_TEMPLATE_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(keyVariant(claim('a'), undefined)).not.toBe(keyVariant(claim('a'), {}));
    expect(keyVariant(claim('a'), undefined, 'template-v1')).not.toBe(keyVariant(claim('a'), undefined, 'template-v2'));
    // The composition is pinned: template hash, sorted flags, call parameters (a variant without the template differs).
    expect(keyVariant(claim('a'), undefined)).toBe(createHash('sha256').update(JSON.stringify([USER_TEMPLATE_HASH, [], null])).digest('hex'));
  });

  it('the template hash is of a message that shows every part of the layout: claim, evidence, referent context, flags', () => {
    expect(USER_TEMPLATE_HASH).toBe(createHash('sha256').update(buildJudgeUserMessage([TEMPLATE_SAMPLE_CLAIM])).digest('hex'));
    const msg = buildJudgeUserMessage([TEMPLATE_SAMPLE_CLAIM]);
    expect(msg).toContain('Claim 1: P');
    expect(msg).toContain('evidence [s1] E');
    expect(msg).toContain('referent_context [s0] R');
    expect(msg).toContain('flags: f');
  });

  it('with no promptHash dep, every cache key carries the module prompt hash (t/1282, Quality)', async () => {
    const keys: string[] = [];
    const cache = { get: (k: string) => { keys.push(k); return undefined; }, set: () => undefined };
    await judgeClaims([claim('a')], { model: 'm', call: async () => reply({ v: 'accept' }), cache });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBe(cacheKey(claimHash(claim('a')), 'm', JUDGE_PROMPT_HASH, keyVariant(claim('a'), undefined)));
    expect(keys[0]).toContain(`|${JUDGE_PROMPT_HASH}|`);
  });

  it('a changed prompt hash misses the cache; the same prompt hash hits (t/1282)', async () => {
    const cache = createMemoryJudgeCache();
    const call = vi.fn<JudgeCall>(async () => reply({ v: 'accept' }));
    await judgeClaims([claim('a')], { model: 'm', call, cache, promptHash: 'p1' });
    await judgeClaims([claim('a')], { model: 'm', call, cache, promptHash: 'p1' });
    expect(call).toHaveBeenCalledTimes(1);
    const changed = await judgeClaims([claim('a')], { model: 'm', call, cache, promptHash: 'p2' });
    expect(call).toHaveBeenCalledTimes(2);
    expect(changed[0]).toEqual({ verdict: 'accept', cached: false });
    expect(cache.size()).toBe(2);
  });

  it('re-asks a skipped claim once, then reports error and caches nothing', async () => {
    const cache = createMemoryJudgeCache();
    const call = vi.fn<JudgeCall>(async () => 'garbage');
    const out = await judgeClaims([claim('a')], { model: 'm', call, cache });
    expect(call).toHaveBeenCalledTimes(2);
    expect(out[0].verdict).toBe('error');
    expect(cache.size()).toBe(0);
  });

  it('treats a thrown call as no verdict and logs a WARN with the message', async () => {
    const call = vi.fn<JudgeCall>(async () => { throw new Error('boom'); });
    const warn = vi.fn();
    const out = await judgeClaims([claim('a')], { model: 'm', call, warn });
    expect(out[0].verdict).toBe('error');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^WARN claimJudge: judge call threw.*boom/));
  });

  it('logs a WARN with a raw-response prefix for an unparseable response', async () => {
    const warn = vi.fn();
    await judgeClaims([claim('a')], { model: 'm', call: async () => 'I cannot do that', warn });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"I cannot do that"'));
    expect(warn.mock.calls[0][0]).toContain('verdicts unusable');
  });
});

describe('judgeClaims spend stop', () => {
  it('stops before a batch when shouldStop is true, keeps earlier results, calls onBatch per batch', async () => {
    let calls = 0;
    const call = vi.fn<JudgeCall>(async () => { calls++; return reply({ v: 'accept' }); });
    const onBatch = vi.fn();
    const out = await judgeClaims([claim('a', 'w1'), claim('b', 'w2'), claim('c', 'w3')], { model: 'm', call, onBatch, shouldStop: () => calls >= 1 });
    expect(call).toHaveBeenCalledTimes(1);
    expect(out[0].verdict).toBe('accept');
    expect(out[1]).toEqual({ verdict: 'error', reason: STOPPED_REASON });
    expect(out[2]).toEqual({ verdict: 'error', reason: STOPPED_REASON });
    expect(onBatch).toHaveBeenCalledTimes(1);
  });

  it('does not re-ask a skipped claim once stopped', async () => {
    let calls = 0;
    const call = vi.fn<JudgeCall>(async () => { calls++; return 'garbage'; });
    const out = await judgeClaims([claim('a')], { model: 'm', call, warn: vi.fn(), shouldStop: () => calls >= 1 });
    expect(call).toHaveBeenCalledTimes(1);
    expect(out[0]).toEqual({ verdict: 'error', reason: STOPPED_REASON });
  });
});

describe('judgeWithRepair', () => {
  const failFirst = (): JudgeCall => {
    let n = 0;
    return async () => (n++ === 0 ? reply({ v: 'fail', label: 'strength_changed', reason: 'may became will' }) : reply({ v: 'accept' }));
  };

  it('repairs a failure and accepts after one more judge call', async () => {
    const repair = vi.fn(async (c: JudgeClaim) => ({ ...c, proposition: 'fixed' }));
    const out = await judgeWithRepair([claim('bad')], { model: 'm', call: failFirst(), repair });
    expect(repair).toHaveBeenCalledWith(expect.objectContaining({ proposition: 'bad' }), 'strength_changed', 'may became will');
    expect(out[0]).toMatchObject({ status: 'accepted', repaired: true });
    expect((out[0] as { claim: JudgeClaim }).claim.proposition).toBe('fixed');
  });

  it('rejects on a second failure with the second label', async () => {
    const call: JudgeCall = async () => reply({ v: 'fail', label: 'wrong_polarity', reason: 'r' });
    const repair = vi.fn(async (c: JudgeClaim) => ({ ...c, proposition: 'fixed' }));
    const out = await judgeWithRepair([claim('bad')], { model: 'm', call, repair });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(out[0]).toMatchObject({ status: 'rejected', label: 'wrong_polarity' });
  });

  it('rejects a drop, and a repair that fails the step 5 re-check, without a second judge call', async () => {
    const call = vi.fn<JudgeCall>(async () => reply({ v: 'fail', label: 'unsupported', reason: 'r' }));
    const dropped = await judgeWithRepair([claim('a')], { model: 'm', call, repair: async () => 'drop' });
    expect(dropped[0]).toMatchObject({ status: 'rejected' });
    const calls = call.mock.calls.length;
    const rechecked = await judgeWithRepair([claim('b')], { model: 'm', call, repair: async (c) => ({ ...c, proposition: 'x' }), recheck: () => false });
    expect(rechecked[0]).toMatchObject({ status: 'rejected', reason: expect.stringContaining('re-check') });
    expect(call.mock.calls.length).toBe(calls + 1);
  });

  it('does not repair an accepted claim and does not turn a judge error into a rejection', async () => {
    const repair = vi.fn();
    const ok = await judgeWithRepair([claim('a')], { model: 'm', call: async () => reply({ v: 'accept' }), repair });
    expect(ok[0]).toMatchObject({ status: 'accepted', repaired: false });
    const err = await judgeWithRepair([claim('a')], { model: 'm', call: async () => 'garbage', repair });
    expect(err[0].status).toBe('error');
    expect(repair).not.toHaveBeenCalled();
  });
});
