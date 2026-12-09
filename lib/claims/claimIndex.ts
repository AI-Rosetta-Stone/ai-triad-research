// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The claim index (claim-extraction spec r5 step 5/7, plan W8; t/1272, t/1762): a dense embedding plus BM25 over the
 * proposition of every claim that may be retrieved for a taxonomy node. Debate Engine's node-first mapping queries it
 * (lib/debate/claimMapping) and fuses the two ranked lists itself; this module only builds, stores, loads and queries.
 *
 * Eligible claims: status 'unjudged' or 'accepted', speech act 'assertion', and no `low_quality_source` flag. `type`
 * (empirical, normative, ...) and `attribution` are record fields, never filters: an empirical claim can oppose an
 * Intention node, and a reported claim is served with its holder's stance.
 *
 * It is a derived artifact, rebuildable from the claims.jsonl files and never a source of truth:
 *   <dir>/<indexVersion>/records.jsonl   one IndexedClaim per line, sorted by claimId (row order = vector order)
 *   <dir>/<indexVersion>/vectors.f32     N x 384 little-endian float32, each row L2-normalised
 *   <dir>/<indexVersion>/manifest.json   counts, embedding model, builder version, sha256 of the two files above
 * BM25 postings are rebuilt from the records at load (about as fast as reading them, and they cannot drift from the
 * records). indexVersion = a hash of the builder version, the embedding model and every (claimId, claimHash), so the
 * same claims and model always give the same directory, and a changed claim gives a new one.
 *
 * Search is brute force: dense is one dot product per claim (about 1.5 KB of vectors each; fine to about 150k claims),
 * BM25 walks the postings of the query terms. Pure and synchronous after load: no network, no model.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../debate/errors.js';

export const CLAIM_INDEX_DIM = 384;
export const CLAIM_INDEX_BUILDER_VERSION = 1;
export const DEFAULT_EMBEDDING_MODEL = 'all-MiniLM-L6-v2';
const BM25_K1 = 1.2;
const BM25_B = 0.75;

export interface IndexedClaim {
  claimId: string;
  docId: string;
  /** The claim's proposition_sha256. */
  claimHash: string;
  proposition: string;
  evidence: { segmentId: string; start: number | null; end: number | null; textSha256: string }[];
  type: string;
  speechAct: string;
  attribution: string;
  status: 'unjudged' | 'accepted';
  flags: string[];
}

export interface ClaimHit { claimId: string; score: number }

export interface ClaimIndex {
  readonly size: number;
  readonly indexVersion: string;
  readonly embeddingModel: string;
  /** Top `k` claims by cosine to `vector` (384 numbers, any length: it is normalised here), best first, ties by claimId. */
  dense(vector: readonly number[], k: number): ClaimHit[];
  /** Top `k` claims by BM25 for `text`, best first, ties by claimId; claims sharing no term with the text are not returned. */
  bm25(text: string, k: number): ClaimHit[];
  get(claimId: string): IndexedClaim | undefined;
  /** Cosine of two indexed claims (for the 0.88 near-duplicate collapse); undefined when either is not in the index. */
  similarity(claimIdA: string, claimIdB: string): number | undefined;
}

/** A claim record as claims.jsonl has it (snake_case). Only the fields the index reads. */
export interface RawClaim {
  claim_id: string;
  doc_id: string;
  proposition: string;
  proposition_sha256: string;
  evidence?: { segment_id: string; start: number | null; end: number | null; text_sha256: string }[];
  type?: string;
  speech_act?: string;
  attribution?: string;
  flags?: string[];
  status: string;
}

export interface ClaimIndexFiles { dir: string; indexVersion: string; size: number; reused: boolean }

export interface ClaimIndexManifest {
  builderVersion: number;
  indexVersion: string;
  embeddingModel: string;
  dim: number;
  count: number;
  recordsSha256: string;
  vectorsSha256: string;
  vectorsBytes: number;
  documents: number;
}

const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** True when the claim may be retrieved: status unjudged or accepted, an assertion, not from a low-quality source. */
export function isIndexable(c: RawClaim): boolean {
  return (c.status === 'unjudged' || c.status === 'accepted') && c.speech_act === 'assertion' && !(c.flags ?? []).includes('low_quality_source');
}

/** Lowercase NFC runs of letters and digits. No stemming, no stop words: exact statutory terms must match. */
export function tokenize(text: string): string[] {
  return text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function toIndexed(c: RawClaim): IndexedClaim {
  return {
    claimId: c.claim_id, docId: c.doc_id, claimHash: c.proposition_sha256, proposition: c.proposition,
    evidence: (c.evidence ?? []).map((e) => ({ segmentId: e.segment_id, start: e.start ?? null, end: e.end ?? null, textSha256: e.text_sha256 })),
    type: c.type ?? 'unknown', speechAct: c.speech_act ?? 'unknown', attribution: c.attribution ?? 'unknown',
    status: c.status as 'unjudged' | 'accepted', flags: [...(c.flags ?? [])],
  };
}

const fail = (goal: string, problem: string, nextSteps: string[], location = 'lib/claims/claimIndex.ts'): never => {
  throw new ActionableError({ goal, problem, location, nextSteps });
};

function normalise(v: readonly number[], what: string): Float32Array {
  if (v.length !== CLAIM_INDEX_DIM) fail('Use an embedding in the claim index', `${what} has ${v.length} numbers, the index needs ${CLAIM_INDEX_DIM}`, ['Embed with all-MiniLM-L6-v2 (lib/embeddings computeEmbedding)']);
  let sum = 0;
  for (const x of v) {
    if (!Number.isFinite(x)) fail('Use an embedding in the claim index', `${what} has a number that is not finite`, ['Re-embed the text']);
    sum += x * x;
  }
  if (sum === 0) fail('Use an embedding in the claim index', `${what} is the zero vector`, ['Re-embed the text']);
  const norm = Math.sqrt(sum);
  const out = new Float32Array(CLAIM_INDEX_DIM);
  for (let i = 0; i < CLAIM_INDEX_DIM; i++) out[i] = v[i] / norm;
  return out;
}

export interface BuildOptions {
  /** Directory that receives <indexVersion>/ (usually <data root>/cache/claim-index). */
  outDir: string;
  embeddingModel?: string;
  /** Texts per embed call. Default 64. */
  batchSize?: number;
  /** Receives a WARN line for each fallback or skip. Default console.warn. */
  warn?: (line: string) => void;
}

/** The indexable claims of `records`, checked and sorted by claim id. */
function collectClaims(records: Iterable<RawClaim>): IndexedClaim[] {
  const claims: IndexedClaim[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (!isIndexable(r)) continue;
    if (typeof r.claim_id !== 'string' || r.claim_id === '' || typeof r.proposition !== 'string' || r.proposition.trim() === '') {
      fail('Build the claim index', `an eligible claim has no claim_id or no proposition (claim_id ${JSON.stringify(r.claim_id)})`, ['Fix the claims.jsonl record or drop it']);
    }
    if (seen.has(r.claim_id)) fail('Build the claim index', `claim_id ${r.claim_id} appears twice`, ['Pass one record per claim (the current run of each document only)']);
    seen.add(r.claim_id);
    claims.push(toIndexed(r));
  }
  return claims.sort((a, b) => (a.claimId < b.claimId ? -1 : a.claimId > b.claimId ? 1 : 0));
}

const versionOf = (claims: readonly IndexedClaim[], model: string): string =>
  sha256([`builder:${CLAIM_INDEX_BUILDER_VERSION}`, `model:${model}`, ...claims.map((c) => `${c.claimId}\t${c.claimHash}\t${c.status}`)].join('\n')).slice(0, 16);

/** One normalised row per claim, in claim order, embedded `batch` texts at a time. */
async function embedAll(claims: readonly IndexedClaim[], embed: (texts: string[]) => Promise<number[][]>, batch: number): Promise<Float32Array> {
  const vectors = new Float32Array(claims.length * CLAIM_INDEX_DIM);
  for (let start = 0; start < claims.length; start += batch) {
    const slice = claims.slice(start, start + batch);
    const out = await embed(slice.map((c) => c.proposition));
    if (out.length !== slice.length) fail('Build the claim index', `the embedder returned ${out.length} vectors for ${slice.length} texts`, ['Fix the embed function: one vector per text, in order']);
    out.forEach((v, i) => vectors.set(normalise(v, `the embedding of ${slice[i].claimId}`), (start + i) * CLAIM_INDEX_DIM));
  }
  return vectors;
}

/** Write the three files to a temp directory next to `dir`, then rename it into place: a reader never sees a half-written index. */
function writeIndexDir(outDir: string, dir: string, indexVersion: string, recordsText: string, vectorBytes: Uint8Array, manifest: ClaimIndexManifest): void {
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(outDir, `.tmp-${indexVersion}-`));
  try {
    fs.writeFileSync(path.join(tmp, 'records.jsonl'), recordsText, 'utf-8');
    fs.writeFileSync(path.join(tmp, 'vectors.f32'), vectorBytes);
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); // a stale or partial directory of the same version
    fs.renameSync(tmp, dir);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Build the index for every indexable claim of `records` and write it under `outDir/<indexVersion>/`.
 * Idempotent: an existing directory with the same version is reused (its manifest is checked, nothing is rewritten).
 * Two records with the same claim_id are an error (a claim id names one claim). Throws an ActionableError when an
 * embedding is the wrong size, not finite, or zero.
 */
export async function buildClaimIndex(
  records: Iterable<RawClaim>,
  embed: (texts: string[]) => Promise<number[][]>,
  opts: BuildOptions,
): Promise<ClaimIndexFiles> {
  const model = opts.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
  const claims = collectClaims(records);
  const indexVersion = versionOf(claims, model);
  const dir = path.join(opts.outDir, indexVersion);
  const manifestFile = path.join(dir, 'manifest.json');
  if (fs.existsSync(manifestFile)) {
    const m = JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as ClaimIndexManifest;
    if (m.indexVersion === indexVersion && m.count === claims.length) return { dir, indexVersion, size: claims.length, reused: true };
  }
  const vectors = await embedAll(claims, embed, Math.max(1, opts.batchSize ?? 64));
  const recordsText = claims.map((c) => JSON.stringify(c)).join('\n') + (claims.length > 0 ? '\n' : '');
  const vectorBytes = new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength);
  const manifest: ClaimIndexManifest = {
    builderVersion: CLAIM_INDEX_BUILDER_VERSION, indexVersion, embeddingModel: model, dim: CLAIM_INDEX_DIM, count: claims.length,
    recordsSha256: sha256(recordsText), vectorsSha256: sha256(vectorBytes), vectorsBytes: vectorBytes.byteLength,
    documents: new Set(claims.map((c) => c.docId)).size,
  };
  writeIndexDir(opts.outDir, dir, indexVersion, recordsText, vectorBytes, manifest);
  (opts.warn ?? ((l: string) => console.warn(l)))(`INFO claimIndex: built ${claims.length} claims, ${manifest.documents} documents, version ${indexVersion}`);
  return { dir, indexVersion, size: claims.length, reused: false };
}

export interface LoadOptions {
  /** Re-hash records.jsonl and vectors.f32 against the manifest. Default false (size and count are always checked). */
  verifyHashes?: boolean;
}

/** Keep the best `k` of (score, claim row) pairs: higher score first, then lower claimId. */
function topK(scores: Iterable<[number, number]>, k: number, ids: readonly string[]): ClaimHit[] {
  const best: [number, number][] = [];
  const better = (a: [number, number], b: [number, number]): boolean => a[0] > b[0] || (a[0] === b[0] && ids[a[1]] < ids[b[1]]);
  for (const s of scores) {
    if (best.length < k) { best.push(s); if (best.length === k) best.sort((x, y) => (better(x, y) ? -1 : 1)); continue; }
    if (!better(s, best[k - 1])) continue;
    let lo = 0;
    let hi = k - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (better(s, best[mid])) hi = mid; else lo = mid + 1; }
    best.splice(lo, 0, s);
    best.pop();
  }
  if (best.length < k) best.sort((x, y) => (better(x, y) ? -1 : 1));
  return best.map(([score, row]) => ({ claimId: ids[row], score }));
}

class LoadedIndex implements ClaimIndex {
  readonly size: number;
  private readonly rowOf = new Map<string, number>();
  private readonly postings = new Map<string, [number, number][]>();
  private readonly docLen: Uint32Array;
  private readonly avgLen: number;

  constructor(readonly indexVersion: string, readonly embeddingModel: string, private readonly claims: IndexedClaim[], private readonly vectors: Float32Array, private readonly ids: string[]) {
    this.size = claims.length;
    this.docLen = new Uint32Array(claims.length);
    let total = 0;
    claims.forEach((c, row) => {
      this.rowOf.set(c.claimId, row);
      const tokens = tokenize(c.proposition);
      this.docLen[row] = tokens.length;
      total += tokens.length;
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const [t, n] of tf) { const list = this.postings.get(t); if (list) list.push([row, n]); else this.postings.set(t, [[row, n]]); }
    });
    this.avgLen = claims.length > 0 ? total / claims.length : 0;
  }

  dense(vector: readonly number[], k: number): ClaimHit[] {
    if (k <= 0 || this.size === 0) return [];
    const q = normalise(vector, 'the query vector');
    const rows = (function* (self: LoadedIndex): Generator<[number, number]> {
      for (let row = 0; row < self.size; row++) {
        let dot = 0;
        const base = row * CLAIM_INDEX_DIM;
        for (let i = 0; i < CLAIM_INDEX_DIM; i++) dot += q[i] * self.vectors[base + i];
        yield [dot, row];
      }
    })(this);
    return topK(rows, Math.min(k, this.size), this.ids);
  }

  bm25(text: string, k: number): ClaimHit[] {
    if (k <= 0 || this.size === 0) return [];
    const scores = new Map<number, number>();
    for (const term of new Set(tokenize(text))) {
      const list = this.postings.get(term);
      if (!list) continue;
      const idf = Math.log(1 + (this.size - list.length + 0.5) / (list.length + 0.5));
      for (const [row, tf] of list) {
        const norm = tf + BM25_K1 * (1 - BM25_B + (BM25_B * this.docLen[row]) / this.avgLen);
        scores.set(row, (scores.get(row) ?? 0) + (idf * tf * (BM25_K1 + 1)) / norm);
      }
    }
    return topK([...scores].map(([row, score]): [number, number] => [score, row]), Math.min(k, scores.size), this.ids);
  }

  get(claimId: string): IndexedClaim | undefined {
    const row = this.rowOf.get(claimId);
    return row === undefined ? undefined : this.claims[row];
  }

  similarity(a: string, b: string): number | undefined {
    const ra = this.rowOf.get(a);
    const rb = this.rowOf.get(b);
    if (ra === undefined || rb === undefined) return undefined;
    let dot = 0;
    for (let i = 0; i < CLAIM_INDEX_DIM; i++) dot += this.vectors[ra * CLAIM_INDEX_DIM + i] * this.vectors[rb * CLAIM_INDEX_DIM + i];
    return dot;
  }
}

/**
 * Load an index directory (the <indexVersion> directory buildClaimIndex wrote). Throws an ActionableError naming the
 * problem when a file is missing, the manifest does not match the files, or the manifest was written for another
 * builder or vector size.
 */
export function loadClaimIndex(dir: string, opts: LoadOptions = {}): ClaimIndex {
  const read = (name: string): Buffer => {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) return fail('Load the claim index', `${p} does not exist`, ['Build it: node lib/claims/claimIndexCli.ts --data-root <dir>'], 'lib/claims/claimIndex.ts loadClaimIndex');
    return fs.readFileSync(p);
  };
  const manifest = JSON.parse(read('manifest.json').toString('utf-8')) as ClaimIndexManifest;
  if (manifest.builderVersion !== CLAIM_INDEX_BUILDER_VERSION || manifest.dim !== CLAIM_INDEX_DIM) {
    fail('Load the claim index', `${dir} was built by builder ${manifest.builderVersion} with ${manifest.dim} dimensions; this reader is builder ${CLAIM_INDEX_BUILDER_VERSION} with ${CLAIM_INDEX_DIM}`, ['Rebuild the index']);
  }
  const recordsBuf = read('records.jsonl');
  const vectorsBuf = read('vectors.f32');
  if (vectorsBuf.byteLength !== manifest.vectorsBytes || vectorsBuf.byteLength !== manifest.count * CLAIM_INDEX_DIM * 4) {
    fail('Load the claim index', `vectors.f32 is ${vectorsBuf.byteLength} bytes; the manifest says ${manifest.vectorsBytes} for ${manifest.count} claims`, ['Rebuild the index']);
  }
  if (opts.verifyHashes && (sha256(recordsBuf) !== manifest.recordsSha256 || sha256(vectorsBuf) !== manifest.vectorsSha256)) {
    fail('Load the claim index', `${dir} does not match its manifest hashes`, ['Rebuild the index']);
  }
  const claims = recordsBuf.toString('utf-8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as IndexedClaim);
  if (claims.length !== manifest.count) fail('Load the claim index', `records.jsonl has ${claims.length} claims; the manifest says ${manifest.count}`, ['Rebuild the index']);
  // Copy into a fresh, aligned buffer: a Buffer from readFileSync may not start on a 4-byte boundary.
  const vectors = new Float32Array(manifest.count * CLAIM_INDEX_DIM);
  new Uint8Array(vectors.buffer).set(vectorsBuf);
  return new LoadedIndex(manifest.indexVersion, manifest.embeddingModel, claims, vectors, claims.map((c) => c.claimId));
}
