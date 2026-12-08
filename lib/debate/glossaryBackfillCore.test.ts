// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import {
  scanTopLevel, insertGlossary, verifyInsertion, priceFor, costUsd, memoryLedger, ledgerSummary, runBackfill,
  freezeDigest, pickFidelitySample, estimateRemaining, sha256, MAX_ATTEMPTS, PassFailure, carryForward, isSystemicFailure, CIRCUIT_BREAKER_FAILURES, lfSha,
  type BackfillTarget, type PassOutcome, type BackfillItem,
} from './glossaryBackfillCore.js';
import type { DebateGlossary } from './debateGlossary.js';

const glossary = (id = 'd1'): DebateGlossary => ({
  schema_version: 1, debate_id: id,
  entries: [{ id: 'g-merged-design', term: 'merged design', aliases: [], kind: 'text', definition: 'The shared proposal.', origin: 'ai', source_turns: [0], first_turn: 0, updated_at: '2026-12-08T00:00:00.000Z' }],
});

const doc = (extra = '', tail = '\n') => `{\n  "id": "d1",\n  "transcript": [{"content": "a \\"glossary\\": b"}]${extra}${tail}}\n`;

describe('scanTopLevel', () => {
  it('finds top-level keys only and the closing brace', () => {
    const r = scanTopLevel('{"a": {"glossary": 1}, "b": ["glossary", {"c": 2}], "d": "x"}');
    expect(r.ok && [...r.scan.keys]).toEqual(['a', 'b', 'd']);
  });
  it('is not fooled by "glossary" inside a string value', () => {
    const r = scanTopLevel(doc());
    expect(r.ok && r.scan.keys.has('glossary')).toBe(false);
  });
  it('rejects a non-object root, an unclosed object and trailing content', () => {
    expect(scanTopLevel('[1]').ok).toBe(false);
    expect(scanTopLevel('{"a": 1').ok).toBe(false);
    expect(scanTopLevel('{"a": 1} x').ok).toBe(false);
  });
});

describe('insertGlossary / verifyInsertion', () => {
  const cases: [string, string][] = [
    ['trailing newline', '{\n  "id": "d1"\n}\n'],
    ['no trailing newline', '{\n  "id": "d1"\n}'],
    ['trailing spaces before the brace', '{\n  "id": "d1"  \n  }\n'],
    ['four-space indentation', '{\n    "id": "d1",\n    "t": [1, 2]\n}\n'],
    ['a string containing the word glossary', doc()],
  ];
  for (const [name, old] of cases) {
    it(`inserts only the glossary key: ${name}`, () => {
      const r = insertGlossary(old, glossary());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const check = verifyInsertion(old, r.text);
      expect(check.problems).toEqual([]);
      expect(JSON.parse(r.text).glossary.debate_id).toBe('d1');
      // everything after the insertion is the old tail, byte for byte
      expect(r.text.endsWith(old.slice(old.search(/\s*\}\s*$/)))).toBe(true);
    });
  }
  it('keeps a CRLF-throughout file consistent (the Windows working tree)', () => {
    const old = '{\r\n  "id": "d1"\r\n}\r\n';
    const r = insertGlossary(old, glossary());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(verifyInsertion(old, r.text).problems).toEqual([]);
  });
  it('refuses mixed line endings and does not guess', () => {
    expect(insertGlossary('{\r\n  "id": "d1"\n}\n', glossary())).toMatchObject({ ok: false, status: 'mixed_eol' });
    expect(insertGlossary('{\n  "id": "d1"\r}\n', glossary())).toMatchObject({ ok: false, status: 'mixed_eol' });
  });
  it('skips a file that already has a top-level glossary key', () => {
    expect(insertGlossary('{\n  "glossary": {}\n}\n', glossary())).toMatchObject({ ok: false, status: 'already_has_glossary' });
  });
  it('verifyInsertion fails when anything else changed', () => {
    const old = '{\n  "id": "d1"\n}\n';
    const r = insertGlossary(old, glossary());
    if (!r.ok) throw new Error('setup');
    expect(verifyInsertion(old, r.text.replace('"id": "d1"', '"id": "d2"')).ok).toBe(false);
    expect(verifyInsertion(old, r.text + ' ').ok).toBe(false);
    expect(verifyInsertion(old, r.text.replace('"The shared proposal."', '"<b>x</b>"')).ok).toBe(false);
  });
});

describe('pricing', () => {
  it('doubles on 2027-01-01', () => {
    expect(priceFor('gemini-3.6-flash', '2026-12-31T23:59:59Z').inPer1M).toBe(0.75);
    expect(priceFor('gemini-3.6-flash', '2027-01-01T00:00:00Z').inPer1M).toBe(1.5);
  });
  it('refuses an unpriced model', () => { expect(() => priceFor('mystery', '2026-12-08')).toThrow(/No price/); });
  it('costs cached input at the cache rate and thinking tokens as output', () => {
    const p = priceFor('gemini-3.6-flash', '2026-12-08');
    expect(costUsd({ promptTokens: 1_000_000, cachedTokens: 1_000_000 }, p)).toBeCloseTo(0.075, 6);
    expect(costUsd({ promptTokens: 1000, completionTokens: 100, totalTokens: 1600 }, p)).toBeCloseTo((1000 * 0.75 + 600 * 3.75) / 1e6, 9);
  });
});

const target = (file: string, text = '{\n  "id": "x"\n}\n'): BackfillTarget => ({ file, text });
const outcome = (over: Partial<PassOutcome> = {}): PassOutcome => ({ glossary: glossary(), dropped: 0, usage: { promptTokens: 10_000, completionTokens: 500 }, transcriptLength: 5, ...over });
const base = (over: object = {}) => ({
  model: 'gemini-3.6-flash', capUsd: 15, now: () => new Date('2026-12-10T12:00:00Z'), maxOutputTokens: 4096,
  ...over,
});

describe('runBackfill', () => {
  it('stages completed debates and records them', async () => {
    const staged = new Map<string, string>();
    const ledger = memoryLedger();
    const res = await runBackfill({ ...base(), targets: [target('b.json'), target('a.json')], ledger, runPass: async () => outcome(), stage: (f, t) => { staged.set(f, t); } });
    expect(res.items.map(i => [i.file, i.status])).toEqual([['a.json', 'ok'], ['b.json', 'ok']]);
    expect([...staged.keys()]).toEqual(['a.json', 'b.json']);
    expect(res.items[0].outputSha).toBe(sha256(staged.get('a.json')!));
    expect(ledgerSummary(ledger.read()).spent).toBeGreaterThan(0);
  });

  it('stops before the call that could exceed the cap, leaving a coherent set', async () => {
    const calls: string[] = [];
    const ledger = memoryLedger();
    const big = 'x'.repeat(60_000);
    const res = await runBackfill({
      ...base({ capUsd: 0.03 }), ledger, stage: () => {},
      targets: [target('a.json', `{"p":"${big}"}`), target('b.json', `{"p":"${big}"}`), target('c.json', `{"p":"${big}"}`)],
      runPass: async t => { calls.push(t.file); return outcome({ usage: { promptTokens: 20_000, completionTokens: 1000 } }); },
    });
    expect(res.stoppedByCap).toBe(true);
    expect(calls.length).toBeLessThan(3);
    expect(res.items.filter(i => i.status === 'skipped_cap').length).toBeGreaterThan(0);
    expect(res.spentUsd).toBeLessThanOrEqual(0.03);
    // the digest covers completed debates only
    const done = res.items.filter(i => i.status === 'ok');
    expect(freezeDigest(res.items)).toBe(freezeDigest(done));
  });

  it('one failure is logged and skipped; the ledger limits a debate to two attempts across runs', async () => {
    const ledger = memoryLedger();
    let calls = 0;
    const run = () => runBackfill({ ...base(), targets: [target('a.json')], ledger, stage: () => {}, runPass: async () => { calls++; throw new Error('boom'); } });
    expect((await run()).items[0].status).toBe('failed');
    expect((await run()).items[0].status).toBe('failed');
    expect(calls).toBe(MAX_ATTEMPTS);
    expect((await run()).items[0].status).toBe('max_attempts');
    expect(calls).toBe(MAX_ATTEMPTS);
    // a new process reading the same ledger lines gets the same answer
    const again = memoryLedger(ledger.read());
    expect((await runBackfill({ ...base(), targets: [target('a.json')], ledger: again, stage: () => {}, runPass: async () => { calls++; return outcome(); } })).items[0].status).toBe('max_attempts');
    expect(calls).toBe(MAX_ATTEMPTS);
  });

  it('counts the tokens a failed pass already spent', async () => {
    const ledger = memoryLedger();
    await runBackfill({ ...base(), targets: [target('a.json')], ledger, stage: () => {}, runPass: async () => { throw new PassFailure('bad json', { promptTokens: 1_000_000, completionTokens: 0 }); } });
    expect(ledgerSummary(ledger.read()).spent).toBeCloseTo(0.75, 6);
  });

  it('does not call the model again for a debate already done', async () => {
    const ledger = memoryLedger();
    let calls = 0;
    const args = { ...base(), targets: [target('a.json')], ledger, stage: () => {}, runPass: async () => { calls++; return outcome(); } };
    await runBackfill(args);
    expect((await runBackfill(args)).items[0].status).toBe('already_done');
    expect(calls).toBe(1);
  });

  it('writes nothing for a debate with no terms and records no_terms', async () => {
    const staged: string[] = [];
    const res = await runBackfill({ ...base(), targets: [target('a.json')], ledger: memoryLedger(), stage: f => { staged.push(f); }, runPass: async () => outcome({ glossary: undefined, dropped: 2 }) });
    expect(res.items[0]).toMatchObject({ status: 'no_terms', dropped: 2 });
    expect(staged).toEqual([]);
  });

  it('refuses mixed-ending and existing-glossary files without a model call', async () => {
    let calls = 0;
    const res = await runBackfill({
      ...base(), ledger: memoryLedger(), stage: () => {}, runPass: async () => { calls++; return outcome(); },
      targets: [target('mixed.json', '{\r\n"a": 1\n}\n'), target('has.json', '{"glossary": {}}')],
    });
    expect(res.items.map(i => i.status)).toEqual(['refused', 'refused']);
    expect(calls).toBe(0);
  });

  it('records a failure when the generated glossary is invalid', async () => {
    const bad = glossary();
    bad.entries[0].source_turns = [99];
    const res = await runBackfill({ ...base(), targets: [target('a.json')], ledger: memoryLedger(), stage: () => {}, runPass: async () => outcome({ glossary: bad }) });
    expect(res.items[0].status).toBe('failed');
  });
});

describe('estimateRemaining', () => {
  it('prices the same work higher after 2027-01-01', () => {
    const targets = [target('a.json', `{"p":"${'x'.repeat(50_000)}"}`)];
    const args = { targets, model: 'gemini-3.6-flash', ledger: memoryLedger(), typicalOutputTokens: 1000 };
    const before = estimateRemaining({ ...args, now: () => new Date('2026-12-20T00:00:00Z') });
    const after = estimateRemaining({ ...args, now: () => new Date('2027-01-02T00:00:00Z') });
    expect(after).toBeCloseTo(before * 2, 9);
  });
});

describe('scanner escapes, verification and run edge cases (Quality t/1535 review)', () => {
  it('skips an escaped quote and a trailing backslash pair inside a string', () => {
    const text = String.raw`{"t": "he said \"glossary\": 1 and \\", "glossary_x": 2}`;
    const r = scanTopLevel(text);
    expect(r.ok && [...r.scan.keys]).toEqual(['t', 'glossary_x']);
    const ins = insertGlossary(`${text}\n`, glossary());
    expect(ins.ok).toBe(true);
  });
  it('verifyInsertion fails on a changed head, a changed tail and an unparsed document', () => {
    const old = '{\n  "id": "d1"\n}\n';
    const r = insertGlossary(old, glossary());
    if (!r.ok) throw new Error('setup');
    expect(verifyInsertion(old, `X${r.text}`).ok).toBe(false);
    expect(verifyInsertion(old, r.text.replace(/\n$/, '')).ok).toBe(false);
    expect(verifyInsertion(old, r.text.replace('}\n', '')).ok).toBe(false);
    expect(verifyInsertion(old, r.text.replace('"id": "d1"', '"idx": "d1"')).ok).toBe(false);
  });
  const targets = [target('a.json')];
  it('marks no_terms done: the next run does not call the model', async () => {
    const ledger = memoryLedger();
    let calls = 0;
    const args = { ...base(), targets, ledger, stage: () => {}, runPass: async () => { calls++; return outcome({ glossary: undefined }); } };
    await runBackfill(args);
    expect((await runBackfill(args)).items[0].status).toBe('already_done');
    expect(calls).toBe(1);
  });
  it('treats an empty glossary as no_terms and stages nothing', async () => {
    const staged: string[] = [];
    const empty = { schema_version: 1 as const, debate_id: 'd1', entries: [] };
    const res = await runBackfill({ ...base(), targets, ledger: memoryLedger(), stage: f => { staged.push(f); }, runPass: async () => outcome({ glossary: empty }) });
    expect(res.items[0].status).toBe('no_terms');
    expect(staged).toEqual([]);
  });
  it('keeps the cap stop sticky: every later debate is skipped_cap, even a small one', async () => {
    const big = `{"p":"${'x'.repeat(80_000)}"}`;
    const calls: string[] = [];
    const res = await runBackfill({
      ...base({ capUsd: 0.02 }), ledger: memoryLedger(), stage: () => {},
      targets: [{ file: 'a.json', text: big }, { file: 'b.json', text: '{"p":1}', promptChars: 10 }, { file: 'c.json', text: '{"p":1}', promptChars: 10 }],
      runPass: async t => { calls.push(t.file); return outcome(); },
    });
    expect(res.stoppedByCap).toBe(true);
    expect(res.items.map(i => i.status)).toEqual(['skipped_cap', 'skipped_cap', 'skipped_cap']);
    expect(calls).toEqual([]);
  });
});

describe('systemic failures, circuit breaker, hash form, resume (SO t/1535#9)', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => target(`d${String(i).padStart(2, '0')}.json`));
  it('aborts on a billing/auth failure without spending an attempt, and runs nothing after it', async () => {
    const ledger = memoryLedger();
    let calls = 0;
    const res = await runBackfill({ ...base(), targets: many(4), ledger, stage: () => {}, runPass: async () => { calls++; throw new PassFailure('HTTP 402 credits are depleted', { promptTokens: 0 }, true); } });
    expect(calls).toBe(1);
    expect(res.items.map(i => i.status)).toEqual(['aborted', 'not_run', 'not_run', 'not_run']);
    expect(res.abortedReason).toMatch(/systemic/);
    expect(ledgerSummary(ledger.read()).attempts.size).toBe(0);
  });
  it('classifies billing, key and auth errors as systemic and an ordinary parse failure as not', () => {
    for (const m of ['HTTP 402 Payment Required', 'No gemini API key configured', '401 Unauthorized', 'insufficient quota']) expect(isSystemicFailure(new Error(m)), m).toBe(true);
    expect(isSystemicFailure(new Error('no "terms" list in the output'))).toBe(false);
  });
  it('treats an unmarked billing error thrown by the pass as systemic too', async () => {
    const res = await runBackfill({ ...base(), targets: many(2), ledger: memoryLedger(), stage: () => {}, runPass: async () => { throw new Error('401 Unauthorized'); } });
    expect(res.items[0].status).toBe('aborted');
  });
  it('stops after 5 consecutive failed calls (circuit breaker); a success resets the count', async () => {
    let calls = 0;
    const res = await runBackfill({ ...base(), targets: many(10), ledger: memoryLedger(), stage: () => {}, runPass: async () => { calls++; throw new Error('bad json'); } });
    expect(calls).toBe(CIRCUIT_BREAKER_FAILURES);
    expect(res.abortedReason).toMatch(/circuit breaker/);
    expect(res.items.filter(i => i.status === 'not_run')).toHaveLength(5);
    let n = 0;
    const res2 = await runBackfill({ ...base(), targets: many(10), ledger: memoryLedger(), stage: () => {}, runPass: async () => { n++; if (n % 5 === 0) return outcome(); throw new Error('bad json'); } });
    expect(res2.abortedReason).toBeUndefined();
    expect(res2.items.filter(i => i.status === 'failed')).toHaveLength(8);
  });
  it('hashes CRLF text as its LF form', () => {
    expect(lfSha('{\r\n"a": 1\r\n}\r\n')).toBe(lfSha('{\n"a": 1\n}\n'));
    expect(lfSha('a')).not.toBe(lfSha('b'));
  });
  it('resume after a cap stop: the digest covers both runs', async () => {
    const ledger = memoryLedger();
    const big = (f: string) => ({ file: f, text: `{"p":"x"}`, promptChars: 90_000 });
    const targets = [big('a.json'), big('b.json'), big('c.json')];
    const staged = new Map<string, string>();
    const args = (cap: number) => ({ ...base({ capUsd: cap }), targets, ledger, stage: (f: string, t: string) => { staged.set(f, t); }, runPass: async () => outcome() });
    const first = await runBackfill(args(0.045));
    expect(first.stoppedByCap).toBe(true);
    const second = await runBackfill(args(15));
    const merged = carryForward(second.items, first.items);
    expect(merged.lost).toEqual([]);
    expect(merged.items.filter(i => i.status === 'ok')).toHaveLength(3);
    expect(freezeDigest(merged.items)).not.toBe(freezeDigest(second.items.filter(i => i.status === 'ok')));
    expect(freezeDigest(merged.items, ['b.json'])).not.toBe(freezeDigest(merged.items));
  });
});

describe('carryForward', () => {
  const ok = (file: string, inputSha = 'i'): BackfillItem => ({ file, status: 'ok', inputSha, outputSha: `o-${file}` });
  it('carries earlier completed and no_terms items over already_done, so the digest does not shrink', () => {
    const first = [ok('a'), { file: 'b', status: 'no_terms' as const, inputSha: 'i' }, ok('c')];
    const second: BackfillItem[] = [{ file: 'a', status: 'already_done', inputSha: 'i' }, { file: 'b', status: 'already_done', inputSha: 'i' }, ok('c')];
    const merged = carryForward(second, first);
    expect(merged.lost).toEqual([]);
    expect(merged.items.map(i => i.status)).toEqual(['ok', 'no_terms', 'ok']);
    expect(freezeDigest(merged.items)).toBe(freezeDigest(first));
  });
  it('reports an already_done with no matching earlier item, or a changed input sha, as lost', () => {
    const merged = carryForward([{ file: 'a', status: 'already_done', inputSha: 'new' }, { file: 'z', status: 'already_done', inputSha: 'i' }], [ok('a', 'old')]);
    expect(merged.lost).toEqual(['a', 'z']);
  });
});

describe('freezeDigest / pickFidelitySample', () => {
  const item = (file: string, over: Partial<BackfillItem> = {}): BackfillItem => ({ file, status: 'ok', inputSha: 'i' + file, outputSha: 'o' + file, entries: 5, dropped: 0, ...over });
  it('is stable under order and ignores non-completed items', () => {
    const a = [item('a'), item('b'), item('c', { status: 'failed', outputSha: undefined })];
    expect(freezeDigest(a)).toBe(freezeDigest([a[1], a[0]]));
    expect(freezeDigest(a)).not.toBe(freezeDigest([item('a')]));
  });
  it('picks the seeded sample, the named case and the worst-dropped three', () => {
    const items = Array.from({ length: 40 }, (_, i) => item(`debate-${String(i).padStart(2, '0')}.json`, { dropped: i === 7 ? 9 : i === 8 ? 8 : i === 9 ? 7 : i === 10 ? 1 : 0 }));
    const s1 = pickFidelitySample(items, 42, { include: ['debate-33'] });
    expect(s1).toEqual(pickFidelitySample(items, 42, { include: ['debate-33'] }));
    expect(s1).not.toEqual(pickFidelitySample(items, 43, { include: ['debate-33'] }));
    for (const f of ['debate-07.json', 'debate-08.json', 'debate-09.json', 'debate-33.json']) expect(s1).toContain(f);
    expect(s1.length).toBeGreaterThanOrEqual(12);
  });
});
