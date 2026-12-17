// @vitest-environment node
/** t/2291: the round-titles backfill (classify, dry run with a spend cap, plan, apply, rollback, resolveUsage) on the shared core. In-memory store with a real compare-and-swap; the model is a stub. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classify, applyRoundTitles, onlyRoundTitlesChanged, dryRun, apply, summaryLines, titlesHashOf, assertEntryBindsTitles,
  LISTED_DETAIL_MAX, emptyMeasure, measureReply, type TitlesPlan,
} from '../storage/roundTitlesBackfill.js';
import { resolveUsage, makeGenerate, ONE_ATTEMPT } from '../storage/roundTitlesBackfillCli.js';
import { BackupDir, rollback, sha256, planHashOf } from '../storage/dataMutationCore.js';
import { SpendMeter } from '../storage/debateTitleBackfill.js';
import { meteredGenerate } from '../storage/leadImageBackfill.js';

const KEY = (id: string) => `community/debates/debate-${id}.json`;
const transcript = (): unknown[] => [
  { id: 'o1', type: 'opening', speaker: 'a' },
  { id: 's1', type: 'statement', speaker: 'a', content: 'First point about safety.' },
  { id: 's2', type: 'statement', speaker: 'b', content: 'A reply about speed.' },
  { id: 's3', type: 'statement', speaker: 'a', content: 'Second point.' },
  { id: 'c1', type: 'concluding', speaker: 'a', content: 'Done.' },
];
const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, topic: { title: `T ${id}`, final: 'Should we?' }, source_type: 'topic', transcript: transcript(), ...extra });
const text = (o: unknown) => JSON.stringify(o, null, 2);
const reply = JSON.stringify({ titles: [{ round: 1, title: 'Safety against speed' }, { round: 2, title: 'The second point' }] });
const PRICE = { inputPer1M: 0.1, outputPer1M: 0.4 };

class Store {
  files = new Map<string, string>();
  async *list(): AsyncIterable<{ key: string; raw: string }> { for (const [key, raw] of [...this.files]) yield { key, raw }; }
  write = async (key: string, expected: string, next: string): Promise<boolean> => { if (this.files.get(key) !== expected) return false; this.files.set(key, next); return true; };
}

function deps(store: Store, cap = 0.6, gen: (p: string) => string = () => reply) {
  const meter = new SpendMeter(cap, PRICE);
  const m = { model: 'gemini-3.5-flash-lite', pricing: PRICE, maxTokens: 2048, timeoutMs: 30_000 };
  const generate = meteredGenerate(meter, m, async p => ({ text: gen(p), usage: { promptTokens: 1000, completionTokens: 100 } }), 'round-titles');
  return { meter, d: { files: store.list(), model: { model: m.model, pricing: PRICE, maxTokens: m.maxTokens }, generate, meterStopped: () => meter.isStopped, meter, ticket: 't/2291', store: 'test', now: () => new Date('2026-12-16T21:00:00.000Z') } };
}

describe('classify', () => {
  it('a debate with a concluding entry and no titles is a target', () => {
    const c = classify(KEY('d1'), text(item('d1')));
    expect(c.kind).toBe('target');
    if (c.kind === 'target') expect(c.target).toMatchObject({ communityId: 'd1', topic: 'Should we?', retryOfFailed: false, sourceType: 'topic' });
  });
  it('counts existing titles, a final attempt and a debate with no concluding entry as separate skips', () => {
    expect(classify(KEY('d1'), text(item('d1', { round_titles: { model: 'm', generated_at: 'x', items: [] } })))).toEqual({ kind: 'skip', reason: 'has_round_titles' });
    expect(classify(KEY('d1'), text(item('d1', { round_titles_attempt: { at: 'x', outcome: 'skipped' } })))).toEqual({ kind: 'skip', reason: 'attempt_final' });
    expect(classify(KEY('d1'), text(item('d1', { transcript: [] })))).toEqual({ kind: 'skip', reason: 'no_rounds' });
  });
  it('a stored debate with rounds but NO concluding entry is a target (Debate Engine p/260#47); one with no debate entries stays skipped', () => {
    const noConcluding = (transcript() as { type: string }[]).filter(e => e.type !== 'concluding');
    const c = classify(KEY('d1'), text(item('d1', { transcript: noConcluding })));
    expect(c.kind).toBe('target');
    if (c.kind === 'target') expect(c.target.rounds).toBe(2);
    expect(classify(KEY('d1'), text(item('d1', { transcript: [{ id: 'o1', type: 'opening', speaker: 'a' }, { id: 'c1', type: 'concluding', speaker: 'a' }] })))).toEqual({ kind: 'skip', reason: 'no_rounds' });
  });
  it('re-runs a failed attempt and says so', () => {
    const c = classify(KEY('d1'), text(item('d1', { round_titles_attempt: { at: 'x', outcome: 'failed', reason: 'timeout' } })));
    expect(c.kind === 'target' && c.target.retryOfFailed).toBe(true);
  });
  it('skips a file that is not a debate of its own id, or does not round trip', () => {
    expect(classify(KEY('d1'), text(item('other')))).toEqual({ kind: 'skip', reason: 'id_mismatch' });
    expect(classify(KEY('d1'), JSON.stringify(item('d1')))).toEqual({ kind: 'skip', reason: 'not_roundtrip' });
    expect(classify(KEY('d1'), '{nope')).toEqual({ kind: 'skip', reason: 'unparseable' });
  });
});

describe('applyRoundTitles', () => {
  const titles = { model: 'm', generated_at: 'x', items: [{ entry_id: 's1', round: 1, title: 'A' }] };
  const attempt = { at: 'x', outcome: 'stored' as const };
  it('adds the two keys last and changes nothing else; a failed attempt is replaced', () => {
    const before = text(item('d1', { round_titles_attempt: { at: 'y', outcome: 'failed' } }));
    const after = applyRoundTitles(before, titles, attempt);
    expect(onlyRoundTitlesChanged(before, after)).toBe(true);
    const keys = Object.keys(JSON.parse(after));
    expect(keys.slice(-2)).toEqual(['round_titles', 'round_titles_attempt']);
    expect(JSON.parse(after).round_titles_attempt.outcome).toBe('stored');
  });
  it('refuses an item that already has titles; a changed other key is not "only titles"', () => {
    expect(() => applyRoundTitles(text(item('d1', { round_titles: titles })), titles, attempt)).toThrow();
    const before = text(item('d1'));
    const after = applyRoundTitles(before, titles, attempt);
    expect(onlyRoundTitlesChanged(before, after.replace('T d1', 'T changed'))).toBe(false);
  });
});

describe('dry run', () => {
  it('plans a stored result, counts the spend, and binds the titles into the plan hash', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1'))); s.files.set(KEY('d2'), text(item('d2', { round_titles: { model: 'm', generated_at: 'x', items: [] } })));
    const { d, meter } = deps(s);
    const plan = await dryRun(d);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0].roundTitles.items.map(i => i.title)).toEqual(['Safety against speed', 'The second point']);
    expect(plan.entries[0].bindingSha256).toBe(titlesHashOf(plan.entries[0].roundTitles));
    expect(plan.skipCounts).toEqual({ has_round_titles: 1 });
    expect(plan.targets).toEqual({ fresh: 1, retryOfFailed: 0 });
    expect(meter.callCount).toBe(1);
    expect(plan.planSha256).toBe(planHashOf(plan.entries));
    expect(summaryLines(plan, meter).join('\n')).toMatch(/AI calls: 1, AI spend \$0\.\d{4} of \$0\.60/);
  });
  it('lists a failed result (no usable title) and writes nothing for it', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1')));
    const { d } = deps(s, 0.6, () => 'not json');
    const plan = await dryRun(d);
    expect(plan.entries).toHaveLength(0);
    expect(plan.listed).toEqual([expect.objectContaining({ communityId: 'd1', outcome: 'failed', reason: 'no-usable-title', rounds: 2 })]); // the round count is listed, to tell truncation from a bad reply
  });
  it('keeps a scrubbed, capped head of the failed reply in the plan listing, never in the frozen entries or the plan hash', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1')));
    const long = 'x'.repeat(500);
    const { d } = deps(s, 0.6, () => `{"oops": "AIzaSyA1234567890abcdefghijklmnopqrstuvwxyz ${long}`);
    const plan = await dryRun(d);
    const l = plan.listed[0];
    expect(l.reason).toBe('no-usable-title');
    expect(l.detail).toMatch(/no usable title in the reply \(head: \{"oops"/);
    expect(l.detail!.length).toBeLessThanOrEqual(LISTED_DETAIL_MAX);
    expect(l.detail).not.toContain('AIzaSyA1234567890');
    expect(plan.planSha256).toBe(planHashOf([])); // an empty plan: the detail is not part of any hash
  });
  it('stops before a call that would pass the cap and lists the rest as not attempted', async () => {
    const s = new Store();
    for (const i of ['d1', 'd2', 'd3']) s.files.set(KEY(i), text(item(i)));
    // Worst case of one call here is about $0.0008; a cap of $0.001 lets the first through only if spent+worst <= cap.
    const { d, meter } = deps(s, 0.001);
    const plan = await dryRun(d);
    expect(plan.stoppedEarly).toMatch(/would be passed/);
    expect(meter.spent).toBeLessThanOrEqual(0.001);
    expect(plan.entries.length + plan.listed.length + (plan.skipCounts.not_attempted ?? 0)).toBe(3);
    expect(plan.skipCounts.not_attempted ?? 0).toBeGreaterThanOrEqual(1);
  });
});

async function planned(): Promise<{ s: Store; plan: TitlesPlan }> {
  const s = new Store();
  s.files.set(KEY('d1'), text(item('d1'))); s.files.set(KEY('d2'), text(item('d2')));
  const { d } = deps(s);
  return { s, plan: await dryRun(d) };
}
const noSpend = { spent: 0, callCount: 0, cap: 0.6 };
const base = (s: Store, plan: TitlesPlan, dir: string) => ({ plan, expectSha256: plan.planSha256, frozenSha256: plan.planSha256, go: 't/2291#99', files: s.list(), write: s.write, backups: new BackupDir(dir), meter: noSpend });
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't2291-'));

describe('apply and rollback', () => {
  it('writes exactly the plan, is idempotent, and rollback restores the originals', async () => {
    const { s, plan } = await planned();
    const originals = new Map(s.files);
    const dir = tmp();
    const r = await apply(base(s, plan, dir));
    expect(r.written).toBe(2);
    expect(JSON.parse(s.files.get(KEY('d1'))!).round_titles.items).toHaveLength(2);
    expect((await apply({ ...base(s, plan, dir), files: s.list() })).alreadyDone).toBe(2);
    const back = await rollback({ backups: new BackupDir(dir), files: s.list(), write: s.write });
    expect(back.restored).toBe(2);
    expect(s.files).toEqual(originals);
  });
  it('--only applies one entry; a changed file is listed and never overwritten', async () => {
    const { s, plan } = await planned();
    const only = [plan.entries[0].keySha256];
    expect((await apply({ ...base(s, plan, tmp()), only })).written).toBe(1);
    const { s: s2, plan: p2 } = await planned();
    s2.files.set(KEY('d1'), s2.files.get(KEY('d1'))! + '\n');
    const r = await apply(base(s2, p2, tmp()));
    expect(r.written).toBe(1);
    expect(r.changedSincePlan).toHaveLength(1);
  });
  it('refuses a plan whose titles were edited after signing, before any write', async () => {
    const { s, plan } = await planned();
    const edited: TitlesPlan = JSON.parse(JSON.stringify(plan));
    edited.entries[0].roundTitles.items[0].title = 'Edited after signing';
    const r = await apply(base(s, edited, tmp()));
    expect(r.written).toBe(1); // the edited entry is refused (its binding hash fails); the other is untouched
    expect(r.failures[0].reason).toMatch(/signed hash/);
    expect(r.conflicts).toHaveLength(1);
  });
  it('refuses a round that is not in this debate', () => {
    const e = { roundTitles: { model: 'm', generated_at: 'x', items: [{ entry_id: 'zz', round: 1, title: 'A' }] }, bindingSha256: '' } as never as Parameters<typeof assertEntryBindsTitles>[0];
    (e as { bindingSha256: string }).bindingSha256 = titlesHashOf(e.roundTitles);
    expect(() => assertEntryBindsTitles(e, text(item('d1')))).toThrow(/not a round/);
  });
  it('refuses to start apply if a model call was counted', async () => {
    const { s, plan } = await planned();
    await expect(apply({ ...base(s, plan, tmp()), meter: { spent: 0.01, callCount: 1, cap: 0.6 } })).rejects.toThrow(/no AI call/);
    expect(sha256('x')).toHaveLength(64);
  });
});

describe('resolveUsage', () => {
  it('reads the model, limits and price from the registries (never literals)', () => {
    const u = resolveUsage();
    expect(u.phrase.model).toBe('gemini-3.5-flash-lite');
    expect(u.phrase.maxTokens).toBe(2048);
    expect(u.phrase.timeoutMs).toBe(30_000);
    expect(u.price.inputPer1M).toBeGreaterThan(0);
  });
});

describe('makeGenerate: the real call path with a fake provider (t/2291: the first dry run never reached the provider)', () => {
  const geminiReply = (text: string) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 40 }, modelVersion: 'gemini-test' });
  const respond = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(body) }) as unknown as Response;
  const setup = (fetchFn: typeof fetch) => {
    const { phrase, price } = resolveUsage();
    const meter = new SpendMeter(0.6, price);
    return { meter, generate: makeGenerate(meter, phrase, 'KEY-SECRET-123', fetchFn) };
  };

  it('ONE_ATTEMPT is one attempt: withRetry counts attempts in maxRetries, so 0 would never call the provider', () => {
    expect(ONE_ATTEMPT.maxRetries).toBe(1);
  });
  it('reaches the provider exactly once, returns its text, and charges the reported usage (not the worst case)', async () => {
    let calls = 0; let url = '';
    const { generate, meter } = setup((async (u: string) => { calls++; url = u; return respond(200, geminiReply('{"titles":[]}')); }) as never);
    const r = await generate('hello');
    expect(calls).toBe(1);
    expect(url).toContain('generateContent');
    expect(r.text).toBe('{"titles":[]}');
    expect(meter.callCount).toBe(1);
    expect(meter.spent).toBeGreaterThan(0);
    expect(meter.spent).toBeLessThan(0.001); // 500 in + 40 out tokens, far under the worst case of about $0.006
  });
  it('a failing provider is tried ONCE (no retry, no second charge) and the error reaches the caller', async () => {
    let calls = 0;
    const { generate, meter } = setup((async () => { calls++; return respond(503, { error: 'unavailable' }); }) as never);
    await expect(generate('hello')).rejects.toThrow();
    expect(calls).toBe(1);
    expect(meter.callCount).toBe(1);
  });
  it('a full dry run through the real call path plans the stored titles (the stub-only tests could not catch the retry bug)', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1')));
    const { generate, meter } = setup((async () => respond(200, geminiReply(reply))) as never);
    const plan = await dryRun({ files: s.list(), model: { model: 'gemini-3.5-flash-lite', pricing: PRICE, maxTokens: 2048 }, generate, meterStopped: () => meter.isStopped, meter, ticket: 't/2291', store: 'test' });
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0].roundTitles.items).toHaveLength(2);
    expect(plan.listed).toEqual([]);
  });
});

describe('measureReply: counts of what the model wrote, no text (t/2396 measurement)', () => {
  const m0 = () => { const m = emptyMeasure(); m.cap = 45; return m; };
  const t = (n: number) => 'x'.repeat(n);
  it('counts kept, dropped over the cap, missing and other, and the length of EVERY title the model wrote, kept or not', () => {
    const m = m0();
    const reply = JSON.stringify([{ round: 1, title: t(30) }, { round: 2, title: t(46) }, { round: 3, title: t(52) }, { round: 4, title: t(20) }]); // round 5 absent
    measureReply(m, reply, [1, 2, 3, 4, 5], 2); // the lib kept 2 (30 and 20 long); a 5th round has no title; 46 and 52 are over 45
    expect(m).toMatchObject({ roundsTotal: 5, kept: 2, dropped: 3, droppedBy: { overCap: 2, missing: 1, unparsed: 0, other: 0 } });
    expect(m.rawLengths).toEqual({ '30': 1, '46': 1, '52': 1, '20': 1 });
  });
  it('accepts the bare array and the {titles} shapes alike; an unreadable reply counts every dropped round as unparsed', () => {
    const a = m0(); measureReply(a, JSON.stringify([{ round: 1, title: t(10) }]), [1], 1);
    const b = m0(); measureReply(b, JSON.stringify({ titles: [{ round: 1, title: t(10) }] }), [1], 1);
    expect(a.rawLengths).toEqual(b.rawLengths);
    const c = m0(); measureReply(c, 'not json at all', [1, 2], 0);
    expect(c).toMatchObject({ roundsTotal: 2, dropped: 2, droppedBy: { unparsed: 2, overCap: 0 } });
  });
  it('a dropped title that is short (markup, a dangling end) is counted as other, and the counts sum to dropped', () => {
    const m = m0(); measureReply(m, JSON.stringify([{ round: 1, title: '<b>x</b>' }, { round: 2, title: t(10) }]), [1, 2], 1);
    expect(m.droppedBy).toEqual({ overCap: 0, missing: 0, unparsed: 0, other: 1 });
    expect(m.droppedBy.overCap + m.droppedBy.missing + m.droppedBy.unparsed + m.droppedBy.other).toBe(m.dropped);
  });
  it('a dry run records the measurement in the plan and prints it, and it is not part of the plan hash', async () => {
    const s = new Store(); s.files.set(KEY('d1'), text(item('d1')));
    const { d, meter } = deps(s, 0.6, () => JSON.stringify([{ round: 1, title: 'Safety against speed' }, { round: 2, title: 'y'.repeat(70) }]));
    const plan = await dryRun(d);
    expect(plan.measure.roundsTotal).toBe(2);
    expect(plan.measure.rawLengths).toMatchObject({ '20': 1, '70': 1 });
    expect(summaryLines(plan, meter).join(' ')).toMatch(/rounds: total 2, kept \d, dropped \d .*model title lengths before the cap/s);
    expect(plan.planSha256).toBe(planHashOf(plan.entries));
  });
});
