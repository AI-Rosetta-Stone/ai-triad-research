// @vitest-environment node
/** t/2244: the lead-image backfill (dry run, plan, apply, rollback) on the shared core. In-memory store with a real compare-and-swap; no network, no model. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, COMMAND_SPECS, isItem, keepImageFile } from '../storage/leadImageBackfillCli.js';
import {
  classify, applyLeadImage, onlyLeadImageAdded, dryRun, apply, summaryLines, communityIdOfKey, uploadOrAcceptOrphan, meteredGenerate, deleteImageIfPlanned, denyImagesByHash, parseDenyHashes, parseQueryOverrides, pickWithOverride,
  type PickOutcome, type ImagePlan,
} from '../storage/leadImageBackfill.js';
import { BackupDir, rollback, sha256, sha256Bytes, planHashOf, writeFrozenRecord, assertNoAiSpend, aiSpendLine, assertGoRef } from '../storage/dataMutationCore.js';
import { SpendMeter, estimateInputTokens } from '../storage/debateTitleBackfill.js';
import type { LeadImage } from '../../../../lib/debate/leadImage.js';
/** PNG bytes with a real header (signature, IHDR with the size), for the shared storable check. Not a decodable image. */
function pngBytes(width: number, height: number, pad: number, fill: number): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'latin1'); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(pad, fill)]);
}

const KEY = (id: string) => `community/debates/debate-${id}.json`;
const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, topic: { title: `Title of ${id}`, final: 'x' }, source_type: 'topic', transcript: [], ...extra });
const text = (o: unknown) => JSON.stringify(o, null, 2);

function recordOf(id: string, b: Buffer): LeadImage {
  return {
    source: 'openverse', openverse_id: 'ov1', license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/',
    landing_url: 'https://example.org/p', query: 'q', matched_terms: ['a', 'b'], alt: 'alt', content_type: 'image/png', bytes: b.length, width: 800, height: 400,
    sha256: sha256Bytes(b), blob_key: `debate-${id}.lead.png`, stored_at: '2026-12-16T00:00:00.000Z',
  };
}

/** Items with a real CAS, and the blobs beside them. `beforeWrite` runs the instant before a write (a racing writer). */
class Store {
  files = new Map<string, string>();
  blobs = new Map<string, Uint8Array>();
  beforeWrite: ((key: string) => void) | null = null;
  async *list(): AsyncIterable<{ key: string; raw: string }> { for (const [key, raw] of [...this.files]) yield { key, raw }; }
  write = async (key: string, expected: string, next: string): Promise<boolean> => {
    if (this.beforeWrite) { const f = this.beforeWrite; this.beforeWrite = null; f(key); }
    if (this.files.get(key) !== expected) return false;
    this.files.set(key, next);
    return true;
  };
}

let tmp: string;
let store: Store;
let images: Map<string, Uint8Array>;
let deleted: { key: string; etag?: string }[];
const meter = () => new SpendMeter(0.4, { inputPer1M: 1, outputPer1M: 1 });
const BYTES = (n: number) => pngBytes(800, 400, 50, n);

function picker(map: Record<string, 'match' | 'no-match' | 'fail'>) {
  const calls: string[] = [];
  const pick = async (i: { debateId: string; title: string }): Promise<PickOutcome> => {
    calls.push(i.debateId);
    const m = map[i.debateId] ?? 'match';
    if (m === 'no-match') return { attempt: { at: 't', outcome: 'no-match', query: 'q' } };
    if (m === 'fail') return { attempt: { at: 't', outcome: 'fetch-failed', query: 'q' } };
    const bytes = BYTES(i.debateId.length);
    return { lead_image: recordOf(i.debateId, bytes), attempt: { at: 't', outcome: 'stored', query: 'q' }, bytes };
  };
  return { pick, calls };
}

async function plan(pickMap: Record<string, 'match' | 'no-match' | 'fail'> = {}, over: Partial<Parameters<typeof dryRun>[0]> = {}): Promise<ImagePlan> {
  return dryRun({ files: store.list(), pick: picker(pickMap).pick, saveImage: (s, b) => { images.set(s, b); }, meter: meter(), ticket: 't/2244', store: 'test', ...over });
}

function applyDeps(p: ImagePlan, over: Record<string, unknown> = {}) {
  return {
    plan: p, expectSha256: p.planSha256, frozenSha256: p.planSha256, go: 't/2244#99', files: store.list(), write: store.write,
    backups: new BackupDir(path.join(tmp, 'backups')), loadImage: (s: string) => images.get(s) ?? null,
    putImage: async (e: { leadImage: { blob_key: string } }, b: Uint8Array) => { store.blobs.set(e.leadImage.blob_key, b); return { how: 'uploaded' as const, etag: 'etag-1' }; },
    deleteImage: async (key: string, etag?: string) => { deleted.push({ key, etag }); store.blobs.delete(key); }, meter: meter(), ...over,
  };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2244-'));
  store = new Store(); images = new Map(); deleted = [];
  store.files.set(KEY('a1'), text(item('a1')));
  store.files.set(KEY('b2'), text(item('b2', { source_type: 'url' })));
  store.files.set(KEY('c3'), text(item('c3', { source_type: 'document' })));
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('classify', () => {
  it('a titled published debate without lead_image is a target, with its source type', () => {
    expect(classify(KEY('a1'), text(item('a1')))).toEqual({ kind: 'target', target: { communityId: 'a1', title: 'Title of a1', sourceType: 'topic' } });
  });
  it('skips with a reason: has lead_image, no title, id mismatch, not JSON, not round-trip, glossary key', () => {
    expect(classify(KEY('a1'), text(item('a1', { lead_image: {} })))).toEqual({ kind: 'skip', reason: 'has_lead_image' });
    expect(classify(KEY('a1'), text({ id: 'a1', topic: {} }))).toEqual({ kind: 'skip', reason: 'no_title' });
    expect(classify(KEY('zz'), text(item('a1')))).toEqual({ kind: 'skip', reason: 'id_mismatch' });
    expect(classify(KEY('a1'), 'nope')).toEqual({ kind: 'skip', reason: 'unparseable' });
    expect(classify(KEY('a1'), JSON.stringify(item('a1')))).toEqual({ kind: 'skip', reason: 'not_roundtrip' });
    expect(classify('community/debates/debate-a1-glossary.json', text(item('a1')))).toEqual({ kind: 'skip', reason: 'not_a_debate' });
    expect(communityIdOfKey('community/debates/debate-a1.lead.png')).toBeNull();
  });
});

describe('applyLeadImage / onlyLeadImageAdded', () => {
  it('adds one key and nothing else; rejects any other change', () => {
    const raw = text(item('a1'));
    const next = applyLeadImage(raw, recordOf('a1', BYTES(2)));
    expect(onlyLeadImageAdded(raw, next)).toBe(true);
    expect(JSON.parse(next)).toMatchObject({ id: 'a1', lead_image: { blob_key: 'debate-a1.lead.png' } });
    expect(onlyLeadImageAdded(raw, next.replace('Title of a1', 'Other'))).toBe(false);
    expect(() => applyLeadImage(next, recordOf('a1', BYTES(2)))).toThrow(/already has/);
  });
});

describe('dryRun', () => {
  it('plans one change per picked debate, lists no-match and errors, counts by source type and outcome, makes no AI call', async () => {
    const p = await plan({ b2: 'no-match', c3: 'fail' });
    expect(p.entries.map(e => e.communityId)).toEqual(['a1']);
    expect(p.listed.map(l => `${l.communityId}:${l.outcome}`).sort()).toEqual(['b2:no-match', 'c3:error']);
    expect(p.counts).toEqual({ 'topic:picked': 1, 'url:no-match': 1, 'document:error': 1 });
    expect(p.aiCalls).toBe(0); expect(p.aiSpendUsd).toBe(0);
    expect(summaryLines(p, meter())[0]).toBe('AI calls: 0, AI spend $0.00 of $0.40');
    expect(images.has(p.entries[0].imageSha256)).toBe(true);
    expect([...store.files.values()].join()).not.toContain('lead_image'); // the dry run writes nothing
  });
  it('writes no title, id or URL into the summary lines', async () => {
    const p = await plan();
    expect(summaryLines(p, meter()).join('\n')).not.toMatch(/Title of|a1|example\.org/);
  });
  it('the plan hash binds the image bytes, the file text and the key', async () => {
    const p = await plan();
    const e = p.entries[0];
    const base = planHashOf(p.entries);
    expect(planHashOf([{ ...e, bindingSha256: sha256('other bytes') }])).not.toBe(planHashOf([e]));
    expect(planHashOf([{ ...e, sha256After: sha256('x') }])).not.toBe(planHashOf([e]));
    expect(planHashOf([{ ...e, sha256Before: sha256('x') }])).not.toBe(planHashOf([e]));
    expect(planHashOf([{ ...e, keySha256: sha256('k') }])).not.toBe(planHashOf([e]));
    expect(p.planSha256).toBe(base);
  });
  it('the planned entry binds the image sha256, so a different picked image is a different plan', async () => {
    const p1 = await plan();
    expect(p1.entries.every(e => e.bindingSha256 === e.imageSha256 && e.bindingSha256 !== '')).toBe(true);
    const other = async (i: { debateId: string; title: string }): Promise<PickOutcome> => {
      const bytes = BYTES(200 + i.debateId.length);
      return { lead_image: recordOf(i.debateId, bytes), attempt: { at: 't', outcome: 'stored' }, bytes };
    };
    const p2 = await dryRun({ files: store.list(), pick: other, saveImage: () => {}, meter: meter(), ticket: 't', store: 'test' });
    expect(p2.planSha256).not.toBe(p1.planSha256);
  });
  it('stops after 3 failed fetches in a row and lists the rest as not attempted', async () => {
    for (const id of ['d4', 'e5', 'f6']) store.files.set(KEY(id), text(item(id)));
    const s = picker({ a1: 'fail', b2: 'fail', c3: 'fail' });
    const p = await dryRun({ files: store.list(), pick: s.pick, saveImage: () => {}, meter: meter(), ticket: 't', store: 'test' });
    expect(s.calls).toEqual(['a1', 'b2', 'c3']);
    expect(p.stoppedEarly).toMatch(/3 failed fetches/);
    expect(p.skipCounts.not_attempted).toBe(3);
  });
  it('paces between picks and honours a limit', async () => {
    const sleeps: number[] = [];
    const s = picker({});
    await dryRun({ files: store.list(), pick: s.pick, saveImage: () => {}, meter: meter(), ticket: 't', store: 'test', pacingMs: 2500, sleep: async ms => { sleeps.push(ms); }, limit: 2 });
    expect(s.calls.length).toBe(2); expect(sleeps).toEqual([2500]);
  });
  it('a pick whose record does not match its bytes is listed as an error, not planned', async () => {
    const bad = async (i: { debateId: string; title: string }): Promise<PickOutcome> => {
      const bytes = BYTES(1);
      return { lead_image: { ...recordOf(i.debateId, bytes), sha256: sha256('wrong') }, attempt: { at: 't', outcome: 'stored' }, bytes };
    };
    const p = await dryRun({ files: store.list(), pick: bad, saveImage: () => {}, meter: meter(), ticket: 't', store: 'test' });
    expect(p.entries).toEqual([]); expect(p.listed.length).toBe(3);
  });
  it('apply (no model call by design) aborts on any AI call or spend; the dry run aborts only past the cap', async () => {
    const m = new SpendMeter(0.4, { inputPer1M: 1, outputPer1M: 1 });
    m.record({ promptTokens: 10, completionTokens: 10 }, 10, 10);
    expect(() => assertNoAiSpend(m, 'x')).toThrow(/AI calls: 1/);
    await expect(plan({}, { meter: m })).resolves.toMatchObject({ aiCalls: 1 }); // within the cap: a counted call is allowed in the dry run
    const over = new SpendMeter(0.4, { inputPer1M: 1_000_000, outputPer1M: 1_000_000 });
    over.record({ promptTokens: 1, completionTokens: 1 }, 1, 1);
    await expect(plan({}, { meter: over })).rejects.toThrow(/passed the cap/);
    expect(aiSpendLine(meter())).toBe('AI calls: 0, AI spend $0.00 of $0.40');
    expect(aiSpendLine(m)).toMatch(/^AI calls: 1, AI spend \$0\.\d{4} of \$0\.40$/);
  });
});

describe('D-188 counted phrase spend', () => {
  const model = { model: 'gemini-3.5-flash-lite', pricing: { inputPer1M: 0.1, outputPer1M: 0.4 }, maxTokens: 256, timeoutMs: 15000 };
  const priced = (cap = 0.4) => new SpendMeter(cap, model.pricing);

  it('charges the provider usage after a call and counts it', async () => {
    const m = priced();
    const gen = meteredGenerate(m, model, async () => ({ text: '{"phrases":["x"]}', model: 'served', usage: { promptTokens: 1000, completionTokens: 100 } }));
    await expect(gen('p')).resolves.toEqual({ text: '{"phrases":["x"]}', model: 'served' });
    expect(m.callCount).toBe(1);
    expect(m.spent).toBeCloseTo((1000 * 0.1 + 100 * 0.4) / 1e6, 10);
  });
  it('charges the worst case when the reply has no usage, and when the call throws', async () => {
    const a = priced();
    await meteredGenerate(a, model, async () => ({ text: 'x' }))('p');
    const worst = a.worstCase(estimateInputTokens(1), 256);
    expect(a.spent).toBeCloseTo(worst, 12);
    const b = priced();
    await expect(meteredGenerate(b, model, async () => { throw new Error('timeout'); })('p')).rejects.toThrow('timeout');
    expect(b.callCount).toBe(1); expect(b.spent).toBeCloseTo(worst, 12);
  });
  it('refuses a call whose worst case would pass the cap: no call is made and the meter stays stopped', async () => {
    const m = priced(0.0000001);
    let calls = 0;
    const gen = meteredGenerate(m, model, async () => { calls++; return { text: 'x' }; });
    await expect(gen('p')).rejects.toThrow(/would be passed/);
    await expect(gen('p')).rejects.toThrow(/would be passed/);
    expect(calls).toBe(0); expect(m.callCount).toBe(0); expect(m.isStopped).toBe(true);
  });
  it('stops calling once the running total reaches the cap (a series of calls)', async () => {
    const m = priced(0.0008);
    let calls = 0;
    const gen = meteredGenerate(m, model, async () => { calls++; return { text: 'x', usage: { promptTokens: 1500, completionTokens: 256 } }; });
    for (let i = 0; i < 6; i++) await gen('p').catch(() => undefined);
    expect(calls).toBeGreaterThan(0); expect(calls).toBeLessThan(6);
    expect(m.spent).toBeLessThanOrEqual(0.0008);
  });
  it('the plan counts debates the phrase path was reached for, the calls made and the picks through it; the dry run asserts the cap', async () => {
    const m = priced();
    const phrased = async (i: { debateId: string; title: string }): Promise<PickOutcome> => {
      if (i.debateId === 'a1') { const bytes = BYTES(5); return { lead_image: recordOf('a1', bytes), attempt: { at: 't', outcome: 'stored' }, bytes, phraseCall: { outcome: 'ok' } }; }
      if (i.debateId === 'b2') return { attempt: { at: 't', outcome: 'no-match' }, phraseCall: { outcome: 'failed', reason: 'call-failed' } };
      return { attempt: { at: 't', outcome: 'no-match' }, phraseCall: { outcome: 'skipped', reason: 'no-price' } };
    };
    const p = await dryRun({ files: store.list(), pick: phrased, saveImage: () => {}, meter: m, ticket: 't', store: 'test' });
    expect(p.phrase).toEqual({ reached: 3, calls: 2, picked: 1 });
    expect(summaryLines(p, m)[1]).toBe('phrase path: reached 3, model calls made 2, picked through it 1');
    expect(p.entries.length).toBe(1);
  });
});

describe('apply', () => {
  it('uploads each image then writes only lead_image; backs up the original; idempotent on a re-run', async () => {
    const p = await plan({ c3: 'no-match' });
    const before = new Map(store.files);
    const r = await apply(applyDeps(p));
    expect(r).toMatchObject({ written: 2, conflicts: [], changedSincePlan: [], orphans: [] });
    for (const [k, raw] of store.files) if (before.get(k) !== raw) expect(onlyLeadImageAdded(before.get(k)!, raw)).toBe(true);
    expect(store.blobs.has('debate-a1.lead.png') && store.blobs.has('debate-b2.lead.png')).toBe(true);
    expect(store.files.get(KEY('c3'))).toBe(before.get(KEY('c3')));
    const again = await apply(applyDeps(p, { backups: new BackupDir(path.join(tmp, 'b2')) }));
    expect(again).toMatchObject({ written: 0, alreadyDone: 2 });
    expect(new BackupDir(path.join(tmp, 'backups')).list().length).toBe(2);
  });
  it('refuses a go for another hash, an empty go, a plan that does not match its hash; nothing is written', async () => {
    const p = await plan();
    const before = new Map(store.files);
    await expect(apply(applyDeps(p, { expectSha256: sha256('other') }))).rejects.toThrow(/different plan/);
    await expect(apply(applyDeps(p, { frozenSha256: sha256('other') }))).rejects.toThrow(/different plan/);
    await expect(apply(applyDeps(p, { go: ' ' }))).rejects.toThrow(/--go/);
    await expect(apply(applyDeps({ ...p, planSha256: sha256('x') }, { expectSha256: sha256('x'), frozenSha256: sha256('x') }))).rejects.toThrow(/own hash/);
    expect(store.files).toEqual(before); expect(store.blobs.size).toBe(0);
  });
  it('refuses other image bytes than the plan bound: the entry is a conflict, nothing is uploaded or written', async () => {
    const p = await plan();
    const sha = p.entries[0].imageSha256;
    images.set(sha, BYTES(99)); // different bytes under the planned sha
    const r = await apply(applyDeps(p));
    expect(r.conflicts).toContain(p.entries[0].keySha256);
    expect(store.blobs.has(p.entries[0].leadImage.blob_key)).toBe(false);
  });
  it('a file changed since the plan is listed and left alone', async () => {
    const p = await plan();
    store.files.set(KEY('a1'), text(item('a1', { edited: true })));
    const r = await apply(applyDeps(p));
    expect(r.changedSincePlan.length).toBe(1);
    expect(JSON.parse(store.files.get(KEY('a1'))!).lead_image).toBeUndefined();
  });
  it('a lost compare-and-swap deletes the image just uploaded and writes nothing', async () => {
    const p = await plan();
    store.beforeWrite = (k) => { store.files.set(k, text(item('racer', { raced: true }))); }; // another writer lands first
    const r = await apply(applyDeps(p));
    expect(r.conflicts.length).toBe(1);
    expect(r.written).toBe(2); // the other two went through; the raced one did not
    expect([...store.blobs.keys()].length).toBe(2);
  });
  it('an undo that fails is listed as an orphan', async () => {
    const p = await plan({ b2: 'no-match', c3: 'no-match' });
    store.beforeWrite = (k) => { store.files.set(k, text(item('racer'))); };
    const r = await apply(applyDeps(p, { deleteImage: async () => { throw new Error('boom'); } }));
    expect(r.orphans.length).toBe(1);
  });
  it('a swapped image under the planned sha, or a plan entry whose hashes disagree, is refused before anything is uploaded', async () => {
    const p = await plan();
    const e0 = p.entries[0];
    // 1) the kept file under the planned name holds other bytes
    images.set(e0.imageSha256, BYTES(99));
    let r = await apply(applyDeps(p));
    expect(r.failures.find(f => f.keySha256 === e0.keySha256)?.reason).toMatch(/signed hash/);
    expect(store.blobs.has(e0.leadImage.blob_key)).toBe(false);
    // 2) an edited plan that is re-hashed consistently but whose record sha256 differs from the binding (the go would name it, the entry is still refused)
    const forged = { ...p, entries: p.entries.map((e, i) => (i === 0 ? { ...e, leadImage: { ...e.leadImage, sha256: sha256('other') } } : e)) };
    forged.planSha256 = planHashOf(forged.entries);
    images.set(e0.imageSha256, BYTES(e0.communityId.length));
    r = await apply(applyDeps(forged, { expectSha256: forged.planSha256, frozenSha256: forged.planSha256 }));
    expect(r.failures.some(f => /signed hash|own/.test(f.reason))).toBe(true);
    // 2b) the binding the plan hash covers differs from the image hash (an edited plan that was re-hashed)
    const rebound = { ...p, entries: p.entries.map((e, i) => (i === 0 ? { ...e, bindingSha256: sha256('swapped') } : e)) };
    rebound.planSha256 = planHashOf(rebound.entries);
    const r2b = await apply(applyDeps(rebound, { expectSha256: rebound.planSha256, frozenSha256: rebound.planSha256 }));
    expect(r2b.failures.some(f => /signed hash/.test(f.reason))).toBe(true);
    // 3) a record whose blob key is another community debate's
    const other = { ...p, entries: p.entries.map((e, i) => (i === 0 ? { ...e, leadImage: { ...e.leadImage, blob_key: 'debate-zz.lead.png' } } : e)) };
    other.planSha256 = planHashOf(other.entries);
    const r3 = await apply(applyDeps(other, { expectSha256: other.planSha256, frozenSha256: other.planSha256 }));
    expect(r3.failures.length).toBeGreaterThan(0);
    expect(store.blobs.has('debate-zz.lead.png')).toBe(false);
  });
  it('a write error other than a lost swap (a removed debate, a 5xx) undoes that entry\'s upload, lists its reason, and the run continues', async () => {
    const p = await plan();
    const failKey = KEY('a1');
    const write = async (key: string, expected: string, next: string) => { if (key === failKey) throw Object.assign(new Error('The specified blob does not exist (404)'), { statusCode: 404 }); return store.write(key, expected, next); };
    const r = await apply(applyDeps(p, { write }));
    expect(r.written).toBe(2); expect(r.conflicts.length).toBe(1);
    expect(r.failures).toEqual([{ keySha256: sha256(failKey), reason: expect.stringContaining('404') }]);
    expect(store.blobs.has('debate-a1.lead.png')).toBe(false); // its upload was undone
    expect(deleted.filter(d => d.key === 'debate-a1.lead.png')).toEqual([{ key: 'debate-a1.lead.png', etag: 'etag-1' }]); // conditional on the upload's etag
  });
  it('an image that was ACCEPTED as an earlier run\'s orphan is not ours: a lost swap does not delete it', async () => {
    const p = await plan({ b2: 'no-match', c3: 'no-match' });
    store.beforeWrite = (k) => { store.files.set(k, text(item('racer'))); };
    const r = await apply(applyDeps(p, { putImage: async (e: { leadImage: { blob_key: string } }, b: Uint8Array) => { store.blobs.set(e.leadImage.blob_key, b); return { how: 'orphan_accepted' as const }; } }));
    expect(r.conflicts.length).toBe(1);
    expect(deleted).toEqual([]); expect(store.blobs.has('debate-a1.lead.png')).toBe(true);
  });
  it('--exclude must name a full key hash in the plan; an excluded entry is not written', async () => {
    const p = await plan();
    await expect(apply(applyDeps(p, { exclude: ['abc'] }))).rejects.toThrow(/full key hash/);
    const r = await apply(applyDeps(p, { exclude: [p.entries[0].keySha256] }));
    expect(r.excluded).toEqual([p.entries[0].keySha256]); expect(r.written).toBe(2);
  });
  it('--only applies just those entries of the same plan, never an entry outside the list, and a re-run skips what is applied', async () => {
    const p = await plan();
    const keys = p.entries.map(e => e.keySha256);
    const first = p.entries[0];
    const before = new Map(store.files);
    const r1 = await apply(applyDeps(p, { only: [first.keySha256] }));
    expect(r1).toMatchObject({ written: 1, conflicts: [], missing: [] });
    for (const e of p.entries) {
      const written = [...store.files.entries()].some(([k, raw]) => sha256(k) === e.keySha256 && raw !== before.get(k));
      expect(written).toBe(e.keySha256 === first.keySha256);
    }
    expect([...store.blobs.keys()]).toEqual([first.leadImage.blob_key]); // only the canary's image was uploaded
    // The rest under the same go: the canary is already applied and is skipped.
    const r2 = await apply(applyDeps(p, { backups: new BackupDir(path.join(tmp, 'b-rest')) }));
    expect(r2).toMatchObject({ written: keys.length - 1, alreadyDone: 1 });
  });
  it('--only refuses a key that is not in the plan, a short one and an empty list; nothing is written', async () => {
    const p = await plan();
    const before = new Map(store.files);
    await expect(apply(applyDeps(p, { only: [sha256('not in the plan')] }))).rejects.toThrow(/not a full key hash in this plan/);
    await expect(apply(applyDeps(p, { only: [p.entries[0].keySha256.slice(0, 16)] }))).rejects.toThrow(/full key hash/);
    await expect(apply(applyDeps(p, { only: [p.entries[0].keySha256, sha256('nope')] }))).rejects.toThrow(/full key hash/);
    await expect(apply(applyDeps(p, { only: [] }))).rejects.toThrow(/no key hash/);
    expect(store.files).toEqual(before); expect(store.blobs.size).toBe(0);
  });
  it('aborts when the run made an AI call', async () => {
    const p = await plan();
    const m = new SpendMeter(0.4, { inputPer1M: 1, outputPer1M: 1 }); m.record({ promptTokens: 1 }, 1, 1);
    await expect(apply(applyDeps(p, { meter: m }))).rejects.toThrow(/no AI call/);
  });
});

describe('uploadOrAcceptOrphan (a crash between the image upload and the item write)', () => {
  const conflict = () => Object.assign(new Error('exists'), { statusCode: 409 });
  it('uploads when nothing is there', async () => {
    let n = 0;
    await expect(uploadOrAcceptOrphan(async () => { n++; return { etag: 'e9' }; }, async () => null, BYTES(1))).resolves.toEqual({ how: 'uploaded', etag: 'e9' });
    expect(n).toBe(1);
  });
  it('accepts an existing blob that has exactly the planned bytes', async () => {
    await expect(uploadOrAcceptOrphan(async () => { throw conflict(); }, async () => BYTES(1), BYTES(1))).resolves.toEqual({ how: 'orphan_accepted' });
  });
  it('refuses an existing blob with other bytes, and rethrows any other error', async () => {
    await expect(uploadOrAcceptOrphan(async () => { throw conflict(); }, async () => BYTES(2), BYTES(1))).rejects.toThrow(/different bytes/);
    await expect(uploadOrAcceptOrphan(async () => { throw conflict(); }, async () => null, BYTES(1))).rejects.toThrow(/different bytes/);
    await expect(uploadOrAcceptOrphan(async () => { throw Object.assign(new Error('x'), { statusCode: 500 }); }, async () => BYTES(1), BYTES(1))).rejects.toThrow('x');
  });
});

describe('rollback', () => {
  it('an image delete that fails after a restore is listed; the item stays restored', async () => {
    const p = await plan({ b2: 'no-match', c3: 'no-match' });
    const orig = store.files.get(KEY('a1'));
    const backups = new BackupDir(path.join(tmp, 'backups'));
    await apply(applyDeps(p, { backups }));
    const r = await rollback({ backups, files: store.list(), write: store.write, afterRestore: async () => { throw new Error('boom'); } });
    expect(r).toMatchObject({ restored: 1, restoreFailures: [p.entries[0].keySha256] });
    expect(store.files.get(KEY('a1'))).toBe(orig);
  });
  it('restores a file that still equals what apply wrote; lists one changed since; leaves the image to the caller hook', async () => {
    const p = await plan();
    const orig = new Map(store.files);
    const backups = new BackupDir(path.join(tmp, 'backups'));
    await apply(applyDeps(p, { backups }));
    store.files.set(KEY('b2'), store.files.get(KEY('b2'))! + '\n'); // edited after apply
    const removed: string[] = [];
    const r = await rollback({ backups, files: store.list(), write: store.write, afterRestore: async k => { removed.push(k); } });
    expect(r.restored).toBe(2); expect(r.changedSinceApply).toEqual([p.entries.find(e => e.communityId === 'b2')!.keySha256]);
    expect(store.files.get(KEY('a1'))).toBe(orig.get(KEY('a1')));
    expect(store.files.get(KEY('c3'))).toBe(orig.get(KEY('c3')));
    expect(removed.length).toBe(2);
  });
});

describe('rollback image delete is conditional (t/2244#19)', () => {
  const planned = BYTES(5); const plannedSha = sha256Bytes(planned);
  it('deletes the image when it still holds the planned bytes, on the version it read', async () => {
    const removed: (string | undefined)[] = [];
    const r = await deleteImageIfPlanned(async () => ({ bytes: planned, etag: 'e1' }), async etag => { removed.push(etag); }, plannedSha);
    expect(r).toBe('deleted'); expect(removed).toEqual(['e1']);
  });
  it('an image that is already gone is fine and deletes nothing', async () => {
    const removed: unknown[] = [];
    expect(await deleteImageIfPlanned(async () => null, async e => { removed.push(e); }, plannedSha)).toBe('absent');
    expect(removed).toEqual([]);
  });
  it('an image that holds other bytes is NOT deleted and the call throws, so rollback lists it', async () => {
    const removed: unknown[] = [];
    await expect(deleteImageIfPlanned(async () => ({ bytes: BYTES(9), etag: 'e2' }), async e => { removed.push(e); }, plannedSha)).rejects.toThrow(/planned bytes/);
    expect(removed).toEqual([]);
  });
  it('through rollback: a replaced image is listed as a failed delete and the item is still restored', async () => {
    const p = await plan({ b2: 'no-match', c3: 'no-match' });
    const backups = new BackupDir(path.join(tmp, 'backups'));
    await apply(applyDeps(p, { backups }));
    const e = p.entries[0];
    store.blobs.set(e.leadImage.blob_key, BYTES(77)); // someone replaced it after apply
    const r = await rollback({
      backups, files: store.list(), write: store.write,
      afterRestore: async () => { await deleteImageIfPlanned(async () => ({ bytes: store.blobs.get(e.leadImage.blob_key)! }), async () => { store.blobs.delete(e.leadImage.blob_key); }, e.imageSha256); },
    });
    expect(r).toMatchObject({ restored: 1, restoreFailures: [e.keySha256] });
    expect(store.blobs.has(e.leadImage.blob_key)).toBe(true);
  });
});

describe('--go must be a ticket comment ref (t/2244#19)', () => {
  it('accepts t/N#M and refuses empty, free text, a bare ticket and a trailing word', () => {
    expect(() => assertGoRef('t/2244#43')).not.toThrow();
    for (const bad of ['', ' ', 'yes', 't/2244', 't/2244#', 't/2244#43 now', '#43', 'T/2244#43']) expect(() => assertGoRef(bad), bad).toThrow(/--go/);
  });
  it('apply refuses a non-ref go before any write', async () => {
    const p = await plan();
    await expect(apply(applyDeps(p, { go: 'looks good' }))).rejects.toThrow(/--go/);
    expect([...store.files.values()].join()).not.toContain('lead_image');
  });
});

describe('frozen record', () => {
  it('is written once, 0600, and its hash is the file hash; a second write is refused', async () => {
    const p = await plan();
    const h = { tool: 'leadImageBackfill', ticket: 't/2244', store: 'test', planSha256: p.planSha256, writes: p.entries.length, counts: p.counts, aiCalls: 0, aiSpendUsd: 0 };
    const f = writeFrozenRecord(tmp, 'frozen.json', h, p.entries);
    expect(sha256(fs.readFileSync(f.file, 'utf8'))).toBe(f.sha256);
    expect(() => writeFrozenRecord(tmp, 'frozen.json', h, p.entries)).toThrow(/already exists/);
  });
});

describe('parseArgs (every argument is checked against a fixed list)', () => {
  const H = 'a'.repeat(64);
  const apply = COMMAND_SPECS.apply;
  it('collects flags and every repeated --only / --exclude-key-sha256 value', () => {
    expect(parseArgs(['apply', '--go', 'x', '--only', H, '--only', 'b'.repeat(64)], apply)).toEqual({ go: ['x'], only: [H, 'b'.repeat(64)] });
    expect(parseArgs(['apply'], apply)).toEqual({});
  });
  it('refuses --only=<hash>, a mis-cased flag, an unknown flag and a stray word: a dropped --only would apply the whole plan', () => {
    expect(() => parseArgs(['apply', `--only=${H}`], apply)).toThrow(/unknown argument/);
    expect(() => parseArgs(['apply', '--Only', H], apply)).toThrow(/unknown argument/);
    expect(() => parseArgs(['apply', '--onlyy', H], apply)).toThrow(/unknown argument/);
    expect(() => parseArgs(['apply', '--go', 'x', 'stray'], apply)).toThrow(/unknown argument/);
    expect(() => parseArgs(['apply', H], apply)).toThrow(/unknown argument/);
  });
  it('refuses a flag with no value, a flag as its value, and a single-value flag given twice', () => {
    expect(() => parseArgs(['apply', '--only'], apply)).toThrow(/needs a value/);
    expect(() => parseArgs(['apply', '--only', '--go', 'x'], apply)).toThrow(/needs a value/);
    expect(() => parseArgs(['apply', '--go', 'x', '--go', 'y'], apply)).toThrow(/given twice/);
  });
  it('the dry run and rollback accept only their own flags', () => {
    expect(() => parseArgs(['dry-run', '--only', H], COMMAND_SPECS['dry-run'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['rollback', '--expect-sha256', H], COMMAND_SPECS.rollback)).toThrow(/unknown argument/);
  });
});

describe('isItem (direct children of community/debates only)', () => {
  it('accepts debate-<id>.json and refuses glossary, image, index and nested keys', () => {
    expect(isItem('community/debates/debate-a1.json')).toBe(true);
    expect(isItem('community/debates/debate-a1-glossary.json')).toBe(false);
    expect(isItem('community/debates/debate-a1-diagnostics.json')).toBe(false);
    expect(isItem('community/debates/debate-a1.lead.png')).toBe(false);
    expect(isItem('community/debates/_index.json')).toBe(false);
    expect(isItem('community/debates/old/debate-a1.json')).toBe(false);
    expect(isItem('users/u/debates/debate-a1.json')).toBe(false);
  });
});

describe('keepImageFile (t/2244: two debates may pick the same bytes)', () => {
  it('a second write of the same bytes under the same hash name is success, not EEXIST', () => {
    const bytes = BYTES(7); const sha = sha256Bytes(bytes); const file = path.join(tmp, sha);
    keepImageFile(file, sha, bytes);
    expect(() => keepImageFile(file, sha, bytes)).not.toThrow();
    expect(sha256Bytes(new Uint8Array(fs.readFileSync(file)))).toBe(sha);
  });
  it('a file that exists with different bytes under that name is refused, and left as it was', () => {
    const bytes = BYTES(7); const sha = sha256Bytes(bytes); const file = path.join(tmp, sha);
    fs.writeFileSync(file, 'something else');
    expect(() => keepImageFile(file, sha, bytes)).toThrow(/different bytes/);
    expect(fs.readFileSync(file, 'utf8')).toBe('something else');
  });
  it('a dry run where two debates pick the same image completes and keeps one file, both entries planned', async () => {
    const p = await dryRun({
      files: store.list(), pick: picker({}).pick, meter: meter(), ticket: 't/2244', store: 'test',
      saveImage: (sha, b) => { keepImageFile(path.join(tmp, sha), sha, b); },
    });
    expect(p.entries).toHaveLength(3);
    expect(new Set(p.entries.map(e => e.imageSha256)).size).toBe(1); // a1, b2, c3 all pick the same bytes
    expect(fs.readdirSync(tmp).filter(n => /^[0-9a-f]{64}$/.test(n))).toHaveLength(1);
  });
});

describe('--deny-image (TL p/50#456): a refused image is skipped and the pick takes the next candidate', () => {
  const refused = BYTES(11); const refusedSha = sha256Bytes(refused); const next = BYTES(12);
  const innerFetch = (urls: string[]) => (async (url: string) => { urls.push(url); return { ok: true as const, bytes: url.endsWith('/1') ? refused : next, finalUrl: url }; });
  const opts = { maxBytes: 2_000_000, timeoutMs: 1000, httpsOnly: true, allowedPorts: [443], maxRedirects: 3 } as never;

  it('reports a download that hashes to a denied value as failed (so the pick moves on), counts it, and passes any other image through', async () => {
    const urls: string[] = []; const counter = { hits: 0 };
    const f = denyImagesByHash(innerFetch(urls) as never, new Set([refusedSha]), counter);
    const a = await f('https://x/1', opts);
    expect(a).toEqual({ ok: false, reason: expect.stringContaining('denied image') });
    const b = await f('https://x/2', opts);
    expect(b.ok && b.bytes).toEqual(next);
    expect(counter.hits).toBe(1);
  });
  it('an empty deny list returns the same fetch, untouched', () => {
    const inner = innerFetch([]) as never;
    expect(denyImagesByHash(inner, new Set())).toBe(inner);
  });
  it('the pick through a real candidate loop: the refused image is skipped and the NEXT candidate is planned', async () => {
    // The pick tries ranked candidates in order and keeps the first download that passes; here candidate 1 is the refused image, candidate 2 another.
    const f = denyImagesByHash(innerFetch([]) as never, new Set([refusedSha]));
    let planned: Uint8Array | undefined;
    for (const url of ['https://x/1', 'https://x/2']) { const got = await f(url, opts); if (got.ok) { planned = got.bytes; break; } }
    expect(planned && sha256Bytes(planned)).toBe(sha256Bytes(next));
    expect(planned && sha256Bytes(planned)).not.toBe(refusedSha);
  });
  it('with only the refused image on offer nothing is planned (the debate is listed as an error)', async () => {
    const f = denyImagesByHash((async (url: string) => ({ ok: true as const, bytes: refused, finalUrl: url })) as never, new Set([refusedSha]));
    expect((await f('https://x/1', opts)).ok).toBe(false);
  });
  it('--deny-image is a repeatable dry-run flag; values must be full lowercase sha256 hashes; an unknown flag or a bad value stops the run', () => {
    const a = parseArgs(['dry-run', '--out-dir', 'd', '--deny-image', refusedSha, '--deny-image', sha256Bytes(next)], COMMAND_SPECS['dry-run']);
    expect(parseDenyHashes(a['deny-image']).size).toBe(2);
    expect(parseDenyHashes(undefined).size).toBe(0);
    for (const bad of ['abc', refusedSha.toUpperCase(), refusedSha.slice(1), `${refusedSha}0`, '']) expect(() => parseDenyHashes([bad])).toThrow(/sha256/);
    expect(() => parseArgs(['apply', '--out-dir', 'd', '--deny-image', refusedSha], COMMAND_SPECS.apply)).toThrow(/unknown argument/);
  });

  it('--query-override is a repeatable dry-run flag: <full key hash>=<2+ plain words>; anything else stops the run, and apply does not take it (t/2244#74)', () => {
    const k = sha256(KEY('a1'));
    const a = parseArgs(['dry-run', '--out-dir', 'd', '--query-override', `${k}=theatre  mask`], COMMAND_SPECS['dry-run']);
    expect([...parseQueryOverrides(a['query-override'])]).toEqual([[k, 'theatre mask']]);
    expect(parseQueryOverrides(undefined).size).toBe(0);
    for (const bad of ['theatre mask', `${k}`, `${k}=`, `${k}=mask`, `${k.slice(1)}=theatre mask`, `${k.toUpperCase()}=theatre mask`, `${k}=theatre/mask x`, `${k}=${'ab '.repeat(30)}`]) {
      expect(() => parseQueryOverrides([bad]), bad).toThrow(/query-override/);
    }
    expect(() => parseQueryOverrides([`${k}=theatre mask`, `${k}=video lens`])).toThrow(/twice/);
    expect(() => parseArgs(['apply', '--out-dir', 'd', '--query-override', `${k}=theatre mask`], COMMAND_SPECS.apply)).toThrow(/unknown argument/);
  });

  it('onlyKeys restricts a dry run to those debates: the pick gets the key hash, every other item counts as not_selected and is never picked', async () => {
    const seen: string[] = [];
    const base = picker({});
    const p = await plan({}, { onlyKeys: new Set([sha256(KEY('b2'))]), pick: async i => { seen.push(`${i.debateId}:${i.keySha256}`); return base.pick(i); } });
    expect(seen).toEqual([`b2:${sha256(KEY('b2'))}`]);
    expect(p.entries.map(e => e.communityId)).toEqual(['b2']);
    expect(p.skipCounts.not_selected).toBe(store.files.size - 1);
  });

  it('an override key that matches no stored debate stops the run instead of giving an empty plan (Quality, #7770)', async () => {
    await expect(plan({}, { onlyKeys: new Set([sha256(KEY('b2')), sha256('community/debates/debate-nope.json')]) })).rejects.toThrow(/match no debate/);
    await expect(plan({}, { onlyKeys: new Set([sha256(KEY('b2'))]) })).resolves.toBeDefined();
  });

  it('pickWithOverride searches ONLY the reviewed phrase: the search URL carries its words, never the title\'s, and exactly one search is made (Quality, #7770)', async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => { urls.push(url); return { ok: false as const, reason: 'down' }; };
    const out = await pickWithOverride(fetch as never, { debateId: 'x1', title: 'Nonconsensual deepfakes' }, 'theatre mask');
    expect(out.lead_image).toBeUndefined();
    expect(urls.length).toBe(1);
    const q = decodeURIComponent(urls[0]!).toLowerCase();
    expect(q).toContain('theatre');
    expect(q).toContain('mask');
    expect(q).not.toContain('deepfakes');
  });
});
