// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Score the PI-labelled validation set against the translation stages (t/1401, phase 0 of t/1381).
 *
 * `resolveOccurrence` is the runnable entry point: a dictionary and one (term, context) occurrence in, a sense, the
 * method (the stage that settled it) and a confidence out. `scoreValidation` runs a baseline and the cumulative
 * stages over the validation set and reports precision and recall with n and a document-clustered interval.
 *
 * Stages, cumulative in this order:
 *   first-listed / camp-default   baselines, not stages of the pipeline (see `baselineFirstListed`, `campDefaultSense`)
 *   phrase                        characteristic phrases. Two selectable matchers: 'v1_token_sort' (the README rule: a
 *                                 token-sort ratio against the whole context) and 'v2_containment' (the phrase occurs
 *                                 contiguously in the context; see containment.ts). Resolver v2 uses the second.
 *   ensemble                      embedding + phrase (the pipeline's local ensemble) on what the phrase stage left
 *   llm_fallback                  OFF here: nothing is sent to a model. A WARN is logged when it is skipped, and the
 *                                 leftover is reported instead. The pilot enables it under its cap.
 *
 * $0: no model call. The only compute is the local MiniLM embedding of each context (once per occurrence).
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import type { DictionaryLoader } from '../dictionary/loader.js';
import type { SenseEmbeddingEntry } from '../dictionary/types.js';
import { resolveByContainment } from './containment.js';
import { resolveWithEnsemble } from './ensemble.js';
import type { EnsembleConfig, OccurrenceLocation, RoutingConfig } from './types.js';

/** The README defaults (dictionary/README.md, stage 2). */
export const DEFAULT_ENSEMBLE: EnsembleConfig = {
  w_e: 0.85,
  w_p: 0.15,
  phrase_match_function: 'token_sort_ratio',
  phrase_noise_floor: 0.5,
  phrase_aggregation: 'top_k_sum',
  phrase_top_k: 3,
};
export const DEFAULT_ROUTING: RoutingConfig = { top_score_threshold: 0.55, margin_threshold: 0.1, context_window_tokens: 50 };

/** The confidence level of every interval, and the default bootstrap seed. Pinned by tests. */
export const CI_LEVEL = 0.95;
export const DEFAULT_SEED = 1381;

export type PhraseMatcher = 'v1_token_sort' | 'v2_containment';
export type Stage = 'phrase' | 'ensemble';
export type Method = Stage | 'unresolved';

export interface Occurrence {
  id: string;
  document: string;
  term: string;
  contextBefore: string;
  contextAfter: string;
}

export interface Resolution {
  sense: string | null;
  /** The stage that settled it, or 'unresolved' (the leftover the local stages cannot settle). */
  method: Method;
  confidence: 'high' | 'ambiguous';
  margin: number;
  /** The best-scoring sense even when nothing settled (null when the term has no candidate senses). */
  topSense: string | null;
  /** The best sense's score: matched-phrase count for the v2 phrase stage, the combined score otherwise. */
  topScore: number;
}

export interface ResolverDeps {
  loader: DictionaryLoader;
  senseEmbeddings: Map<string, SenseEmbeddingEntry>;
  /** Embeds a context string; null disables the embedding stage (it then settles nothing). */
  embedContext: ((text: string) => Promise<number[]>) | null;
  /** Which phrase matcher the phrase stage uses. Default 'v2_containment'. */
  phraseMatcher?: PhraseMatcher;
  ensemble?: EnsembleConfig;
  routing?: RoutingConfig;
  /** Receives one WARN per run when the LLM fallback is skipped, and one per failed embedding. */
  warn?: (line: string) => void;
}

function asLocation(o: Occurrence): OccurrenceLocation {
  return { colloquial_term: o.term, offset: 0, length: o.term.length, context_before: o.contextBefore, context_after: o.contextAfter };
}

function candidates(loader: DictionaryLoader, term: string) {
  const col = loader.getColloquial(term);
  const senses = (col?.resolves_to ?? []).map((r) => loader.getStandardized(r.standardized_term)).filter((s): s is NonNullable<typeof s> => s !== null);
  return { col, senses };
}

/** The text a context is embedded and phrase-matched as. */
export const contextText = (o: Occurrence): string => `${o.contextBefore} ${o.term} ${o.contextAfter}`;

function topOf(signals: Record<string, { combined_score: number }>): { sense: string | null; score: number } {
  const best = Object.entries(signals).sort((a, b) => b[1].combined_score - a[1].combined_score)[0];
  return best ? { sense: best[0], score: best[1].combined_score } : { sense: null, score: 0 };
}

/** Run one occurrence through the local stages. The LLM fallback is never called from here. */
export async function resolveOccurrence(o: Occurrence, deps: ResolverDeps): Promise<Resolution> {
  const ensemble = deps.ensemble ?? DEFAULT_ENSEMBLE;
  const routing = deps.routing ?? DEFAULT_ROUTING;
  const matcher = deps.phraseMatcher ?? 'v2_containment';
  const { senses } = candidates(deps.loader, o.term);
  if (senses.length === 0) return { sense: null, method: 'unresolved', confidence: 'ambiguous', margin: 0, topSense: null, topScore: 0 };
  const occurrence = asLocation(o);

  if (matcher === 'v2_containment') {
    const c = resolveByContainment(senses, contextText(o));
    if (c.sense !== null) return { sense: c.sense, method: 'phrase', confidence: 'high', margin: c.matches[c.sense].length, topSense: c.sense, topScore: c.matches[c.sense].length };
  } else {
    const phrase = resolveWithEnsemble({ occurrence, candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: null, config: { ...ensemble, w_e: 0, w_p: 1 }, routing });
    if (!phrase.needs_fallback) return { sense: phrase.resolved_to, method: 'phrase', confidence: 'high', margin: phrase.margin, ...asTop(phrase.signals) };
  }

  let emb: number[] | null = null;
  if (deps.embedContext) {
    try {
      emb = await deps.embedContext(contextText(o));
    } catch (e) {
      deps.warn?.(`WARN translation: embedding failed for ${o.id}, the ensemble stage is skipped for it: ${(e as Error).message}`);
    }
  }
  const ens = resolveWithEnsemble({ occurrence, candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: emb, config: ensemble, routing });
  if (!ens.needs_fallback) return { sense: ens.resolved_to, method: 'ensemble', confidence: 'high', margin: ens.margin, ...asTop(ens.signals) };
  return { sense: null, method: 'unresolved', confidence: 'ambiguous', margin: ens.margin, ...asTop(ens.signals) };
}

function asTop(signals: Record<string, { combined_score: number }>): { topSense: string | null; topScore: number } {
  const t = topOf(signals);
  return { topSense: t.sense, topScore: t.score };
}

// ── validation set ──

export interface Gold extends Occurrence {
  goldSense: string;
  goldCamp: string;
  goldConfidence: string;
}

interface RawValidation {
  occurrences: {
    id: string;
    document: string;
    colloquial_term: string;
    context_before: string;
    context_after: string;
    gold_standardized_term: string;
    gold_camp: string;
    gold_confidence: string;
  }[];
}

export function parseValidationSet(raw: unknown): Gold[] {
  const v = raw as RawValidation;
  if (!v || !Array.isArray(v.occurrences)) {
    throw new ActionableError({
      goal: 'Read the translation validation set',
      problem: 'validation set must have an "occurrences" array',
      location: 'validationScore.parseValidationSet',
      nextSteps: ['Check the --validation-set path', 'Use dictionary/validation_set.json from the data repo'],
    });
  }
  return v.occurrences.map((o) => ({
    id: o.id,
    document: o.document,
    term: o.colloquial_term,
    contextBefore: o.context_before,
    contextAfter: o.context_after,
    goldSense: o.gold_standardized_term,
    goldCamp: o.gold_camp,
    goldConfidence: o.gold_confidence,
  }));
}

// ── baselines ──

/** Baseline A, no oracle: the first sense listed for the term (the dictionary's own primary reading). */
export function baselineFirstListed(loader: DictionaryLoader, term: string): string | null {
  return loader.getColloquial(term)?.resolves_to[0]?.standardized_term ?? null;
}

/** The sense a term resolves to for a camp (its `default_for_camp` entry). */
export function campDefaultSense(loader: DictionaryLoader, term: string, camp: string): string | null {
  return loader.getColloquial(term)?.resolves_to.find((r) => r.default_for_camp === camp)?.standardized_term ?? null;
}

/** Each document's camp as its most frequent gold camp (ties broken alphabetically). This reads the gold labels, so the
 *  camp-default baseline built on it is an ORACLE upper bound for "know the document's camp, use that camp's default". */
export function documentCamps(gold: readonly Gold[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const g of gold) {
    const m = counts.get(g.document) ?? new Map<string, number>();
    m.set(g.goldCamp, (m.get(g.goldCamp) ?? 0) + 1);
    counts.set(g.document, m);
  }
  const out = new Map<string, string>();
  for (const [doc, m] of counts) out.set(doc, [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]);
  return out;
}

// ── metrics ──

export interface Prediction {
  doc: string;
  /** null = the stage made no prediction for this occurrence. */
  predicted: string | null;
  correct: boolean;
}

export interface Metric {
  n: number;
  settled: number;
  correct: number;
  /** correct / settled; null when nothing was settled. */
  precision: number | null;
  /** correct / n. */
  recall: number | null;
  leftoverRate: number;
  /** 95% percentile bootstrap over documents (document-clustered), not claim-level. null when under 2 documents. */
  precisionCI: [number, number] | null;
  recallCI: [number, number] | null;
  documents: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den);

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))];
}

export function computeMetric(preds: readonly Prediction[], opts: { iterations?: number; seed?: number } = {}): Metric {
  const n = preds.length;
  const settled = preds.filter((p) => p.predicted !== null).length;
  const correct = preds.filter((p) => p.correct).length;
  const byDoc = new Map<string, { n: number; settled: number; correct: number }>();
  for (const p of preds) {
    const d = byDoc.get(p.doc) ?? { n: 0, settled: 0, correct: 0 };
    d.n++;
    if (p.predicted !== null) d.settled++;
    if (p.correct) d.correct++;
    byDoc.set(p.doc, d);
  }
  const docs = [...byDoc.values()];
  let precisionCI: [number, number] | null = null;
  let recallCI: [number, number] | null = null;
  if (docs.length >= 2) {
    const rand = mulberry32(opts.seed ?? DEFAULT_SEED);
    const prec: number[] = [];
    const rec: number[] = [];
    for (let i = 0; i < (opts.iterations ?? 2000); i++) {
      let nn = 0, ss = 0, cc = 0;
      for (let k = 0; k < docs.length; k++) {
        const d = docs[Math.floor(rand() * docs.length)];
        nn += d.n; ss += d.settled; cc += d.correct;
      }
      const p = ratio(cc, ss);
      if (p !== null) prec.push(p);
      rec.push(cc / nn);
    }
    prec.sort((a, b) => a - b);
    rec.sort((a, b) => a - b);
    const lo = (1 - CI_LEVEL) / 2;
    if (prec.length > 0) precisionCI = [quantile(prec, lo), quantile(prec, 1 - lo)];
    recallCI = [quantile(rec, lo), quantile(rec, 1 - lo)];
  }
  return { n, settled, correct, precision: ratio(correct, settled), recall: ratio(correct, n), leftoverRate: n === 0 ? 0 : (n - settled) / n, precisionCI, recallCI, documents: docs.length };
}

// ── resolver version ──

/** The sources the version hashes: every file whose content decides a resolution. A missing one is an error. */
export const SOURCE_FILES = ['ensemble.ts', 'phraseMatch.ts', 'containment.ts', 'validationScore.ts'];

/** Code hash (the stage sources, the config and the phrase matcher) plus the embedding model ids, for the rerun
 *  policy (t/1381#8). Changing a hashed source, the config, the matcher or the model changes it. */
export function resolverVersion(opts: { embeddingModelId: string; phraseMatcher?: PhraseMatcher; ensemble?: EnsembleConfig; routing?: RoutingConfig; sourceDir?: string }): string {
  const dir = opts.sourceDir ?? path.dirname(fileURLToPath(import.meta.url));
  const h = createHash('sha256');
  for (const f of SOURCE_FILES) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) {
      throw new ActionableError({
        goal: 'Compute the translation resolver version',
        problem: `hashed source ${f} not found in ${dir}`,
        location: 'validationScore.resolverVersion',
        nextSteps: ['Run from a checkout that has lib/translation', 'Pass sourceDir pointing at it'],
      });
    }
    h.update(f).update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
  }
  h.update(JSON.stringify([opts.phraseMatcher ?? 'v2_containment', opts.ensemble ?? DEFAULT_ENSEMBLE, opts.routing ?? DEFAULT_ROUTING]));
  return `code:${h.digest('hex').slice(0, 12)}|embed:${opts.embeddingModelId}`;
}

// ── the scoring run ──

export interface StageScore {
  stage: string;
  /** 'baseline' stands alone; 'cumulative' means the stages up to and including this one; 'standalone' is one stage alone. */
  kind: 'baseline' | 'cumulative' | 'standalone';
  metric: Metric;
}

/** One row per occurrence, so correct settlements can be compared with wrong ones (CL t/1401#4 item 6). */
export interface OccurrenceRow {
  matcher: PhraseMatcher;
  id: string;
  document: string;
  term: string;
  goldSense: string;
  /** The stage that settled it, or 'leftover'. */
  stage: Method | 'leftover';
  topSense: string | null;
  topScore: number;
  margin: number;
  correct: boolean;
}

export interface ValidationScore {
  /** The version of the headline resolver (v2, containment). */
  resolver_version: string;
  /** The version of the v1 (token-sort) resolver, kept reported. */
  resolver_version_v1: string;
  n: number;
  documents: number;
  rows: StageScore[];
  occurrences: OccurrenceRow[];
  /** Occurrences the v2 local stages cannot settle; what the (off) LLM fallback would receive. */
  leftover: { count: number; rate: number; ids: string[] };
  leftover_v1: { count: number; rate: number };
  llm_fallback: 'off';
  notes: string[];
}

export interface ScoreDeps extends ResolverDeps {
  embeddingModelId: string;
  iterations?: number;
  /** Where the hashed sources live (default: this directory). */
  sourceDir?: string;
}

/** Memoize the embedder by text: each distinct context is embedded once however many stages ask. */
function memoEmbed(f: ResolverDeps['embedContext']): ResolverDeps['embedContext'] {
  if (!f) return f;
  const cache = new Map<string, Promise<number[]>>();
  return (text) => {
    let p = cache.get(text);
    if (!p) {
      p = f(text);
      cache.set(text, p);
    }
    return p;
  };
}

const MATCHERS: PhraseMatcher[] = ['v1_token_sort', 'v2_containment'];

export async function scoreValidation(gold: readonly Gold[], deps: ScoreDeps): Promise<ValidationScore> {
  const warn = deps.warn ?? ((l: string) => console.warn(l));
  warn('WARN translation: LLM fallback stage is OFF (no spend without a cap); occurrences the local stages cannot settle stay unresolved and are reported as the leftover.');
  const embedContext = memoEmbed(deps.embedContext);
  const byMatcher = new Map<PhraseMatcher, Map<string, Resolution>>();
  for (const matcher of MATCHERS) {
    const rdeps: ResolverDeps = { ...deps, embedContext, phraseMatcher: matcher, warn };
    const m = new Map<string, Resolution>();
    for (const g of gold) m.set(g.id, await resolveOccurrence(g, rdeps));
    byMatcher.set(matcher, m);
  }

  const camps = documentCamps(gold);
  const metric = (pick: (g: Gold) => string | null): Metric =>
    computeMetric(gold.map((g) => { const p = pick(g); return { doc: g.document, predicted: p, correct: p !== null && p === g.goldSense }; }), { iterations: deps.iterations });
  const res = (m: PhraseMatcher, g: Gold): Resolution => byMatcher.get(m)!.get(g.id)!;

  const rows: StageScore[] = [
    { stage: 'baseline: first listed sense per term (no oracle)', kind: 'baseline', metric: metric((g) => baselineFirstListed(deps.loader, g.term)) },
    { stage: "baseline: camp default, the document's camp from the gold labels (oracle upper bound)", kind: 'baseline', metric: metric((g) => campDefaultSense(deps.loader, g.term, camps.get(g.document) ?? '')) },
  ];
  for (const m of MATCHERS) {
    const tag = m === 'v2_containment' ? 'v2 containment' : 'v1 token-sort';
    rows.push({ stage: `[${tag}] phrase`, kind: 'cumulative', metric: metric((g) => (res(m, g).method === 'phrase' ? res(m, g).sense : null)) });
    rows.push({ stage: `[${tag}] phrase + ensemble`, kind: 'cumulative', metric: metric((g) => res(m, g).sense) });
  }
  const alone = await ensembleAlone(gold, deps, embedContext);
  rows.push({ stage: 'ensemble alone (no phrase stage first)', kind: 'standalone', metric: metric((g) => alone.get(g.id) ?? null) });

  const occurrences: OccurrenceRow[] = [];
  for (const m of MATCHERS) {
    for (const g of gold) {
      const r = res(m, g);
      occurrences.push({ matcher: m, id: g.id, document: g.document, term: g.term, goldSense: g.goldSense, stage: r.method === 'unresolved' ? 'leftover' : r.method, topSense: r.topSense, topScore: r.topScore, margin: r.margin, correct: r.sense !== null && r.sense === g.goldSense });
    }
  }
  const leftOf = (m: PhraseMatcher) => gold.filter((g) => res(m, g).method === 'unresolved');
  const l2 = leftOf('v2_containment');
  const l1 = leftOf('v1_token_sort');
  const rate = (k: number): number => (gold.length === 0 ? 0 : k / gold.length);
  return {
    resolver_version: resolverVersion({ embeddingModelId: deps.embeddingModelId, phraseMatcher: 'v2_containment', ensemble: deps.ensemble, routing: deps.routing, sourceDir: deps.sourceDir }),
    resolver_version_v1: resolverVersion({ embeddingModelId: deps.embeddingModelId, phraseMatcher: 'v1_token_sort', ensemble: deps.ensemble, routing: deps.routing, sourceDir: deps.sourceDir }),
    n: gold.length,
    documents: new Set(gold.map((g) => g.document)).size,
    rows,
    occurrences,
    leftover: { count: l2.length, rate: rate(l2.length), ids: l2.map((g) => g.id) },
    leftover_v1: { count: l1.length, rate: rate(l1.length) },
    llm_fallback: 'off',
    notes: [
      'Intervals are document-clustered (95% bootstrap over documents), not occurrence-level; the effective n is the document count.',
      'precision = correct / settled; recall = correct / n. A baseline row predicts whenever the term has a default for the sense it picks, so its precision and recall differ only by the occurrences with no default.',
      'The oracle camp-default row reads the gold camp of each document and is an upper bound, not a usable baseline.',
      'The phrase noise floor (0.5) and the phrase aggregation are not in the README; they are documented defaults of this code, recorded in resolver_version.',
      'Resolver v2 is the v2 containment matcher (headline); v1 (the README token-sort rule) stays reported beside it. In the per-occurrence rows the phrase-stage score of v2 is the matched-phrase count, every other score is the combined ensemble score.',
    ],
  };
}

/** The pipeline as shipped, with no phrase stage first: the ensemble alone. Embeddings come through the memoized embedder,
 *  so each context is still embedded once. A sense is returned only when the ensemble settles it (thresholds met). */
async function ensembleAlone(gold: readonly Gold[], deps: ScoreDeps, embed: ResolverDeps['embedContext']): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const g of gold) {
    const { senses } = candidates(deps.loader, g.term);
    let emb: number[] | null = null;
    if (embed) {
      try {
        emb = await embed(contextText(g));
      } catch {
        emb = null; // already warned once per occurrence in resolveOccurrence
      }
    }
    const r = senses.length === 0
      ? null
      : resolveWithEnsemble({ occurrence: asLocation(g), candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: emb, config: deps.ensemble ?? DEFAULT_ENSEMBLE, routing: deps.routing ?? DEFAULT_ROUTING });
    out.set(g.id, r && !r.needs_fallback ? r.resolved_to : null);
  }
  return out;
}
