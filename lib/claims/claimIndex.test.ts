// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { buildClaimIndex, CLAIM_INDEX_DIM, isIndexable, loadClaimIndex, tokenize, type RawClaim } from './claimIndex.js';
import { parseCliArgs, readCurrentRunClaims } from './claimIndexCli.js';

/** A deterministic fake embedder: the text's words hashed into a 384-dim bag of words, so similar texts have a high cosine. */
function hashWord(w: string): number {
  let h = 2166136261;
  for (const ch of w) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h;
}
const embedOne = (text: string): number[] => {
  const v = new Array<number>(CLAIM_INDEX_DIM).fill(0);
  for (const w of tokenize(text)) v[hashWord(w) % CLAIM_INDEX_DIM] += 1;
  return v;
};
const embed = async (texts: string[]): Promise<number[][]> => texts.map(embedOne);

const claim = (id: string, proposition: string, over: Partial<RawClaim> = {}): RawClaim => ({
  claim_id: id, doc_id: id.split('@')[0], proposition, proposition_sha256: `hash-${id}`,
  evidence: [{ segment_id: 's1', start: 0, end: 10, text_sha256: 'e' }], type: 'empirical', speech_act: 'assertion', attribution: 'document', flags: [], status: 'accepted', ...over,
});

const CLAIMS: RawClaim[] = [
  claim('d1@0#0', 'Open weights models can be fine tuned by anyone who downloads them.'),
  claim('d1@1#0', 'A compute threshold of ten to the twenty six operations triggers reporting duties.'),
  claim('d2@0#0', 'Frontier labs should publish safety frameworks before deployment.', { type: 'normative' }),
  claim('d2@1#0', 'Open weights release makes misuse harder to prevent.', { attribution: 'reported_neutral' }),
  claim('d3@0#0', 'The weather in Lisbon is sunny in July.'),
];

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-index-')); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const build = async (records: RawClaim[] = CLAIMS) => buildClaimIndex(records, embed, { outDir: tmp, warn: () => undefined });

describe('tokenize', () => {
  it('lowercases, NFC-normalises and splits on anything that is not a letter or digit; keeps digits and non-Latin words', () => {
    expect(tokenize('Open-weights, 10^26 FLOPs; Café')).toEqual(['open', 'weights', '10', '26', 'flops', 'café']);
    expect(tokenize('Café')).toEqual(['café']);
    expect(tokenize('')).toEqual([]);
    expect(tokenize('人工智能 safety')).toEqual(['人工智能', 'safety']);
  });
});

describe('isIndexable', () => {
  it('takes unjudged and accepted assertions without low_quality_source, nothing else', () => {
    expect(isIndexable(claim('a', 'x', { status: 'accepted' }))).toBe(true);
    expect(isIndexable(claim('a', 'x', { status: 'unjudged' }))).toBe(true);
    for (const status of ['rejected', 'unresolved', 'proposed']) expect(isIndexable(claim('a', 'x', { status })), status).toBe(false);
    for (const speech_act of ['assumption', 'hypothetical', 'definition', 'question']) expect(isIndexable(claim('a', 'x', { speech_act })), speech_act).toBe(false);
    expect(isIndexable(claim('a', 'x', { flags: ['pointing_word_start', 'low_quality_source'] }))).toBe(false);
    expect(isIndexable(claim('a', 'x', { flags: ['pointing_word_start', 'negation_dropped'] }))).toBe(true);
    expect(isIndexable(claim('a', 'x', { flags: undefined }))).toBe(true);
  });

  it('type and attribution are not filters: an empirical, normative or reported claim is indexed', () => {
    for (const type of ['empirical', 'normative', 'definitional', 'predictive']) expect(isIndexable(claim('a', 'x', { type })), type).toBe(true);
    for (const attribution of ['document', 'reported_neutral', 'reported_endorsed']) expect(isIndexable(claim('a', 'x', { attribution })), attribution).toBe(true);
  });
});

describe('buildClaimIndex and loadClaimIndex', () => {
  it('indexes only the eligible claims, sorted by claim id, and loads them back', async () => {
    const records = [...CLAIMS, claim('d9@0#0', 'rejected', { status: 'rejected' }), claim('d9@1#0', 'assumption', { speech_act: 'assumption' }), claim('d9@2#0', 'bad source', { flags: ['low_quality_source'] })];
    const r = await build([...records].reverse());
    expect(r.size).toBe(5);
    expect(r.reused).toBe(false);
    const idx = loadClaimIndex(r.dir);
    expect(idx.size).toBe(5);
    expect(idx.get('d9@0#0')).toBeUndefined();
    expect(idx.get('d1@0#0')).toMatchObject({ claimId: 'd1@0#0', docId: 'd1', claimHash: 'hash-d1@0#0', type: 'empirical', speechAct: 'assertion', attribution: 'document', status: 'accepted', flags: [], proposition: CLAIMS[0].proposition });
    expect(idx.get('d1@0#0')!.evidence).toEqual([{ segmentId: 's1', start: 0, end: 10, textSha256: 'e' }]);
    expect(idx.get('d2@1#0')!.attribution).toBe('reported_neutral');
    expect(idx.get('nope')).toBeUndefined();
    expect(idx.embeddingModel).toBe('all-MiniLM-L6-v2');
    expect(idx.indexVersion).toBe(r.indexVersion);
  });

  it('is deterministic and idempotent: the same claims give the same version and are reused, in any input order', async () => {
    const a = await build();
    const b = await build([...CLAIMS].reverse());
    expect(b.indexVersion).toBe(a.indexVersion);
    expect(b.dir).toBe(a.dir);
    expect(b.reused).toBe(true);
    expect(fs.readdirSync(tmp)).toEqual([a.indexVersion]); // no temp directory left behind
  });

  it('a changed claim, a changed status, another model or a new claim gives a new version', async () => {
    const base = (await build()).indexVersion;
    const edited = CLAIMS.map((c, i) => (i === 0 ? { ...c, proposition_sha256: 'other' } : c));
    expect((await build(edited)).indexVersion).not.toBe(base);
    expect((await build(CLAIMS.map((c, i) => (i === 0 ? { ...c, status: 'unjudged' } : c)))).indexVersion).not.toBe(base);
    expect((await buildClaimIndex(CLAIMS, embed, { outDir: tmp, embeddingModel: 'other-model', warn: () => undefined })).indexVersion).not.toBe(base);
    expect((await build([...CLAIMS, claim('d4@0#0', 'new claim')])).indexVersion).not.toBe(base);
  });

  it('refuses a duplicate claim id and an eligible claim with no proposition', async () => {
    await expect(build([claim('a#0', 'x'), claim('a#0', 'y')])).rejects.toThrow(/appears twice/);
    await expect(build([claim('a#0', '   ')])).rejects.toThrow(/no claim_id or no proposition/);
    await expect(build([claim('', 'text')])).rejects.toThrow(/no claim_id or no proposition/);
  });

  it('an ineligible claim without a proposition is not an error (it is simply not indexed)', async () => {
    expect((await build([claim('a#0', 'ok'), claim('b#0', '', { status: 'rejected' })])).size).toBe(1);
  });

  it('refuses a wrong-size, non-finite or zero embedding, and a short batch, with an ActionableError', async () => {
    const bad = async (make: (t: string[]) => number[][]) => buildClaimIndex([claim('a#0', 'x')], async (t) => make(t), { outDir: tmp, warn: () => undefined });
    await expect(bad(() => [[1, 2, 3]])).rejects.toBeInstanceOf(ActionableError);
    await expect(bad(() => [[1, 2, 3]])).rejects.toThrow(/has 3 numbers, the index needs 384/);
    await expect(bad(() => [new Array<number>(CLAIM_INDEX_DIM).fill(Number.NaN)])).rejects.toThrow(/not finite/);
    await expect(bad(() => [new Array<number>(CLAIM_INDEX_DIM).fill(0)])).rejects.toThrow(/zero vector/);
    await expect(bad(() => [])).rejects.toThrow(/returned 0 vectors for 1 texts/);
    expect(fs.readdirSync(tmp).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('embeds in batches of the requested size, in order', async () => {
    const calls: number[] = [];
    await buildClaimIndex(CLAIMS, async (t) => { calls.push(t.length); return t.map(embedOne); }, { outDir: tmp, batchSize: 2, warn: () => undefined });
    expect(calls).toEqual([2, 2, 1]);
  });

  it('the manifest counts claims and documents, and the library clamps a batch size below 1 to 1 (Quality, #6521)', async () => {
    const calls: number[] = [];
    const r = await buildClaimIndex(CLAIMS, async (t) => { calls.push(t.length); return t.map(embedOne); }, { outDir: tmp, batchSize: 0, warn: () => undefined });
    expect(calls).toEqual([1, 1, 1, 1, 1]);
    const m = JSON.parse(fs.readFileSync(path.join(r.dir, 'manifest.json'), 'utf-8')) as { count: number; documents: number; builderVersion: number; embeddingModel: string };
    expect(m).toMatchObject({ count: 5, documents: 3, builderVersion: 1, embeddingModel: 'all-MiniLM-L6-v2' });
  });

  it('the index version is the hash of the builder version, the model and every (claim id, claim hash, status)', async () => {
    const r = await build();
    const lines = [...CLAIMS].sort((a, b) => (a.claim_id < b.claim_id ? -1 : 1)).map((c) => `${c.claim_id}\t${c.proposition_sha256}\t${c.status}`);
    const expected = createHash('sha256').update(['builder:1', 'model:all-MiniLM-L6-v2', ...lines].join('\n')).digest('hex').slice(0, 16);
    expect(r.indexVersion).toBe(expected);
  });

  it('an empty index builds and answers every query with nothing', async () => {
    const r = await build([claim('a#0', 'x', { status: 'rejected' })]);
    const idx = loadClaimIndex(r.dir);
    expect(idx.size).toBe(0);
    expect(idx.dense(embedOne('x'), 5)).toEqual([]);
    expect(idx.bm25('x', 5)).toEqual([]);
  });

  it('replaces a partial directory of the same version', async () => {
    const first = await build();
    fs.rmSync(path.join(first.dir, 'manifest.json'));
    const again = await build();
    expect(again.reused).toBe(false);
    expect(loadClaimIndex(again.dir).size).toBe(5);
  });
});

describe('loadClaimIndex: refusals', () => {
  it('names a missing file, a size mismatch, a count mismatch, another builder and (with verifyHashes) a changed file', async () => {
    const { dir } = await build();
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8'));
    const writeManifest = (m: object) => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));

    writeManifest({ ...manifest, builderVersion: 99 });
    expect(() => loadClaimIndex(dir)).toThrow(/built by builder 99/);
    writeManifest({ ...manifest, dim: 128 });
    expect(() => loadClaimIndex(dir)).toThrow(/128 dimensions/);
    writeManifest({ ...manifest, vectorsBytes: manifest.vectorsBytes + 4 }); // a manifest that disagrees with the file alone
    expect(() => loadClaimIndex(dir)).toThrow(/vectors.f32 is \d+ bytes; the manifest says/);
    writeManifest({ ...manifest, count: 4, vectorsBytes: 4 * CLAIM_INDEX_DIM * 4 });
    expect(() => loadClaimIndex(dir)).toThrow(/vectors.f32 is \d+ bytes; the manifest says/);
    writeManifest(manifest);

    const records = fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf-8');
    fs.writeFileSync(path.join(dir, 'records.jsonl'), records.split('\n').slice(1).join('\n'));
    expect(() => loadClaimIndex(dir)).toThrow(/records.jsonl has 4 claims; the manifest says 5/);
    fs.writeFileSync(path.join(dir, 'records.jsonl'), records.replace('Lisbon', 'Madrid')); // same count, other bytes
    expect(() => loadClaimIndex(dir)).not.toThrow();
    expect(() => loadClaimIndex(dir, { verifyHashes: true })).toThrow(/does not match its manifest hashes/);
    fs.writeFileSync(path.join(dir, 'records.jsonl'), records);
    expect(() => loadClaimIndex(dir, { verifyHashes: true })).not.toThrow();
    const vectors = fs.readFileSync(path.join(dir, 'vectors.f32'));
    const flipped = Buffer.from(vectors);
    flipped[0] ^= 0xff; // same size, other bytes
    fs.writeFileSync(path.join(dir, 'vectors.f32'), flipped);
    expect(() => loadClaimIndex(dir)).not.toThrow();
    expect(() => loadClaimIndex(dir, { verifyHashes: true })).toThrow(/does not match its manifest hashes/);
    fs.writeFileSync(path.join(dir, 'vectors.f32'), vectors);

    fs.rmSync(path.join(dir, 'vectors.f32'));
    expect(() => loadClaimIndex(dir)).toThrow(/vectors.f32 does not exist/);
    expect(() => loadClaimIndex(path.join(tmp, 'nothing-here'))).toThrow(/manifest.json does not exist/);
  });
});

describe('ClaimIndex.dense', () => {
  it('ranks by cosine: an identical text first with score 1, an unrelated one last', async () => {
    const idx = loadClaimIndex((await build()).dir);
    const hits = idx.dense(embedOne(CLAIMS[0].proposition), 5);
    expect(hits[0].claimId).toBe('d1@0#0');
    expect(hits[0].score).toBeCloseTo(1, 5);
    expect(hits.map((h) => h.claimId).slice(-1)).toEqual(['d3@0#0']);
    for (let i = 1; i < hits.length; i++) expect(hits[i - 1].score).toBeGreaterThanOrEqual(hits[i].score);
  });

  it('returns at most k, all of them when k exceeds the size, nothing for k 0, and is scale invariant', async () => {
    const idx = loadClaimIndex((await build()).dir);
    const q = embedOne('open weights');
    expect(idx.dense(q, 2)).toHaveLength(2);
    expect(idx.dense(q, 50)).toHaveLength(5);
    expect(idx.dense(q, 0)).toEqual([]);
    expect(idx.dense(q.map((x) => x * 7), 3)).toEqual(idx.dense(q, 3));
    expect(idx.dense(q, 5).slice(0, 3)).toEqual(idx.dense(q, 3));
  });

  it('breaks equal scores by claim id and returns the same list on every call', async () => {
    const same = [claim('b#0', 'identical words here'), claim('a#0', 'identical words here'), claim('c#0', 'identical words here')];
    const idx = loadClaimIndex((await build(same)).dir);
    expect(idx.dense(embedOne('identical words here'), 3).map((h) => h.claimId)).toEqual(['a#0', 'b#0', 'c#0']);
    expect(idx.dense(embedOne('identical words here'), 2).map((h) => h.claimId)).toEqual(['a#0', 'b#0']);
    expect(idx.dense(embedOne('identical words here'), 3)).toEqual(idx.dense(embedOne('identical words here'), 3));
  });

  it('refuses a query vector of the wrong size, not finite, or zero', async () => {
    const idx = loadClaimIndex((await build()).dir);
    expect(() => idx.dense([1, 2], 3)).toThrow(/needs 384/);
    expect(() => idx.dense(new Array<number>(CLAIM_INDEX_DIM).fill(0), 3)).toThrow(/zero vector/);
    expect(() => idx.dense(new Array<number>(CLAIM_INDEX_DIM).fill(Number.POSITIVE_INFINITY), 3)).toThrow(/not finite/);
  });

  it('top-k agrees with a full sort over many claims (the insertion path)', async () => {
    const many = Array.from({ length: 60 }, (_, i) => claim(`m@${String(i).padStart(3, '0')}#0`, `word${i % 7} word${i % 11} word${i % 13} shared`));
    const idx = loadClaimIndex((await build(many)).dir);
    const q = embedOne('word3 word5 shared');
    const all = idx.dense(q, 60);
    for (const k of [1, 2, 7, 25, 60]) expect(idx.dense(q, k)).toEqual(all.slice(0, k));
    const exact = many.map((c) => ({ claimId: c.claim_id, score: dot(norm(q), norm(embedOne(c.proposition))) })).sort((a, b) => b.score - a.score || (a.claimId < b.claimId ? -1 : 1));
    expect(all.map((h) => h.claimId)).toEqual(exact.map((h) => h.claimId));
  });
});

const norm = (v: number[]): number[] => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); return v.map((x) => x / n); };
const dot = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0);

describe('ClaimIndex.bm25', () => {
  it('finds exact technical terms, best first, and returns only claims that share a term', async () => {
    const idx = loadClaimIndex((await build()).dir);
    expect(idx.bm25('compute threshold', 5).map((h) => h.claimId)).toEqual(['d1@1#0']);
    const open = idx.bm25('open weights', 5);
    expect(open.map((h) => h.claimId).sort()).toEqual(['d1@0#0', 'd2@1#0']);
    expect(idx.bm25('zebra', 5)).toEqual([]);
    expect(idx.bm25('', 5)).toEqual([]);
    expect(idx.bm25('open weights', 0)).toEqual([]);
  });

  it('the score is the BM25 formula (k1 1.2, b 0.75, idf ln(1 + (N-df+0.5)/(df+0.5)))', async () => {
    const recs = [claim('a#0', 'alpha beta'), claim('b#0', 'alpha alpha gamma delta epsilon'), claim('c#0', 'gamma')];
    const idx = loadClaimIndex((await build(recs)).dir);
    const N = 3;
    const avg = (2 + 5 + 1) / 3;
    const score = (tf: number, len: number, df: number): number => Math.log(1 + (N - df + 0.5) / (df + 0.5)) * ((tf * 2.2) / (tf + 1.2 * (1 - 0.75 + (0.75 * len) / avg)));
    const hits = idx.bm25('alpha', 5);
    expect(hits.map((h) => h.claimId)).toEqual(['a#0', 'b#0']);
    expect(hits[0].score).toBeCloseTo(score(1, 2, 2), 10);
    expect(hits[1].score).toBeCloseTo(score(2, 5, 2), 10);
    expect(idx.bm25('alpha gamma', 5).find((h) => h.claimId === 'b#0')!.score).toBeCloseTo(score(2, 5, 2) + score(1, 5, 2), 10);
  });

  it('a rarer term outweighs a common one, repeated query words count once, case and accents are folded', async () => {
    const recs = [claim('a#0', 'common rare'), claim('b#0', 'common'), claim('c#0', 'common'), claim('d#0', 'common')];
    const idx = loadClaimIndex((await build(recs)).dir);
    expect(idx.bm25('common rare', 4)[0].claimId).toBe('a#0');
    expect(idx.bm25('RARE rare Rare', 4)).toEqual(idx.bm25('rare', 4));
    const accents = loadClaimIndex((await build([claim('x#0', 'Café policy')])).dir);
    expect(accents.bm25('CAFÉ', 3).map((h) => h.claimId)).toEqual(['x#0']);
  });

  it('breaks equal scores by claim id and returns at most k', async () => {
    const idx = loadClaimIndex((await build([claim('c#0', 'same'), claim('a#0', 'same'), claim('b#0', 'same')])).dir);
    expect(idx.bm25('same', 2).map((h) => h.claimId)).toEqual(['a#0', 'b#0']);
    expect(idx.bm25('same', 10)).toHaveLength(3);
  });
});

describe('ClaimIndex.similarity', () => {
  it('is the cosine of two indexed claims: 1 with itself, symmetric, undefined for an unknown id', async () => {
    const idx = loadClaimIndex((await build()).dir);
    expect(idx.similarity('d1@0#0', 'd1@0#0')).toBeCloseTo(1, 5);
    expect(idx.similarity('d1@0#0', 'd2@1#0')).toBeCloseTo(idx.similarity('d2@1#0', 'd1@0#0')!, 10);
    expect(idx.similarity('d1@0#0', 'd2@1#0')!).toBeGreaterThan(idx.similarity('d1@0#0', 'd3@0#0')!);
    expect(idx.similarity('d1@0#0', 'zzz')).toBeUndefined();
    expect(idx.similarity('zzz', 'd1@0#0')).toBeUndefined();
    expect(idx.similarity('d1@0#0', 'd2@1#0')!).toBeCloseTo(dot(norm(embedOne(CLAIMS[0].proposition)), norm(embedOne(CLAIMS[3].proposition))), 5);
  });
});

describe('the CLI reader (readCurrentRunClaims)', () => {
  const writeRun = (doc: string, over: { current?: unknown; manifest?: object | null; claims?: string | null; run?: string } = {}) => {
    const run = over.run ?? 'run1';
    const docDir = path.join(tmp, 'claims', 'v2', doc);
    fs.mkdirSync(path.join(docDir, 'runs', run), { recursive: true });
    if (over.current !== null) fs.writeFileSync(path.join(docDir, 'current.json'), JSON.stringify(over.current ?? { run_id: run }));
    if (over.manifest !== null) fs.writeFileSync(path.join(docDir, 'runs', run, 'manifest.json'), JSON.stringify(over.manifest ?? { finished_at: '2026-12-07T00:00:00Z', aborted: null, checks: { passed: true } }));
    if (over.claims !== null) fs.writeFileSync(path.join(docDir, 'runs', run, 'claims.jsonl'), over.claims ?? JSON.stringify(claim(`${doc}@0#0`, 'a claim')) + '\n');
  };

  it('reads the current run of each document and skips, with a WARN naming the document, a run that is missing, aborted, unfinished, unchecked or unreadable', () => {
    writeRun('good');
    writeRun('aborted', { manifest: { finished_at: 'x', aborted: 'budget', checks: { passed: true } } });
    writeRun('unfinished', { manifest: { aborted: null, checks: { passed: true } } });
    writeRun('unchecked', { manifest: { finished_at: 'x', aborted: null, checks: { passed: false } } });
    writeRun('nomanifest', { manifest: null });
    writeRun('noclaims', { claims: null });
    writeRun('nocurrent', { current: null });
    writeRun('badcurrent', { current: { nope: 1 } });
    writeRun('emptyrun', { current: { run_id: '' } });
    writeRun('garbled', { claims: '{not json\n' });
    const warned: string[] = [];
    const got = readCurrentRunClaims(tmp, (l) => warned.push(l));
    expect(got.map((c) => c.claim_id)).toEqual(['good@0#0']);
    expect(warned).toHaveLength(9);
    const reasons: Record<string, string> = { aborted: 'run run1 aborted', unfinished: 'has no finished_at', unchecked: 'did not pass its checks', nomanifest: 'has no manifest.json or claims.jsonl', noclaims: 'has no manifest.json or claims.jsonl', nocurrent: 'no current.json', badcurrent: 'current.json names no run_id', emptyrun: 'current.json names no run_id', garbled: 'unreadable (' };
    for (const [doc, why] of Object.entries(reasons)) expect(warned.some((w) => w.startsWith(`WARN claimIndex: skipping ${doc}: `) && w.includes(why)), `${doc}: ${why}`).toBe(true);
  });

  it('uses the run current.json names, not another run of the same document', () => {
    // run ids that sort the opposite way in the two documents, so neither "first" nor "last" run is accidentally right
    writeRun('doc', { run: 'a-old', claims: JSON.stringify(claim('doc@old#0', 'old')) + '\n' });
    writeRun('doc', { run: 'z-new', claims: JSON.stringify(claim('doc@new#0', 'new')) + '\n', current: { run_id: 'z-new' } });
    writeRun('doc2', { run: 'z-new', claims: JSON.stringify(claim('doc2@new#0', 'new')) + '\n' });
    writeRun('doc2', { run: 'a-old', claims: JSON.stringify(claim('doc2@old#0', 'old')) + '\n', current: { run_id: 'a-old' } });
    expect(readCurrentRunClaims(tmp, () => undefined).map((c) => c.claim_id)).toEqual(['doc@new#0', 'doc2@old#0']);
  });

  it('returns nothing when there is no claims directory', () => {
    expect(readCurrentRunClaims(path.join(tmp, 'empty'), () => undefined)).toEqual([]);
  });
});

describe('parseCliArgs', () => {
  it('requires --data-root, defaults the output next to the data, and names a bad argument', () => {
    expect(parseCliArgs([])).toBe('--data-root is required');
    expect(parseCliArgs(['--data-root', 'd', '--nope'])).toBe('unknown argument --nope');
    expect(parseCliArgs(['--data-root', 'd', '--batch-size', '0'])).toBe('--batch-size must be a positive integer');
    expect(parseCliArgs(['--data-root', 'd', '--batch-size', 'x'])).toBe('--batch-size must be a positive integer');
    expect(parseCliArgs(['--data-root', 'd'])).toEqual({ dataRoot: 'd', out: path.join('d', 'cache', 'claim-index'), batchSize: 64 });
    expect(parseCliArgs(['--data-root', 'd', '--out', 'o', '--batch-size', '8'])).toEqual({ dataRoot: 'd', out: 'o', batchSize: 8 });
  });
});
