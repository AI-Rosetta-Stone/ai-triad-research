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
 *   camp_default   baseline, not a stage of the pipeline: a fixed sense per term (see `baselineSense`)
 *   phrase         characteristic-phrase signal alone; settles when it clears the routing thresholds
 *   ensemble       embedding + phrase (the pipeline's local ensemble) on what the phrase stage left
 *   llm_fallback   OFF here: nothing is sent to a model. A WARN is logged when it is skipped, and the leftover is
 *                  reported instead.
 *
 * $0: no model call. The only compute is the local MiniLM embedding of each context.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import type { DictionaryLoader } from '../dictionary/loader.js';
import type { SenseEmbeddingEntry } from '../dictionary/types.js';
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
}

export interface ResolverDeps {
  loader: DictionaryLoader;
  senseEmbeddings: Map<string, SenseEmbeddingEntry>;
  /** Embeds a context string; null disables the embedding stage (it then settles nothing). */
  embedContext: ((text: string) => Promise<number[]>) | null;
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

/** Run one occurrence through the local stages. The LLM fallback is never called from here. */
export async function resolveOccurrence(o: Occurrence, deps: ResolverDeps): Promise<Resolution> {
  const ensemble = deps.ensemble ?? DEFAULT_ENSEMBLE;
  const routing = deps.routing ?? DEFAULT_ROUTING;
  const { senses } = candidates(deps.loader, o.term);
  if (senses.length === 0) return { sense: null, method: 'unresolved', confidence: 'ambiguous', margin: 0 };
  const occurrence = asLocation(o);

  const phrase = resolveWithEnsemble({ occurrence, candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: null, config: { ...ensemble, w_e: 0, w_p: 1 }, routing });
  if (!phrase.needs_fallback) return { sense: phrase.resolved_to, method: 'phrase', confidence: 'high', margin: phrase.margin };

  let emb: number[] | null = null;
  if (deps.embedContext) {
    try {
      emb = await deps.embedContext(`${o.contextBefore} ${o.term} ${o.contextAfter}`);
    } catch (e) {
      deps.warn?.(`WARN translation: embedding failed for ${o.id}, the ensemble stage is skipped for it: ${(e as Error).message}`);
    }
  }
  const ens = resolveWithEnsemble({ occurrence, candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: emb, config: ensemble, routing });
  if (!ens.needs_fallback) return { sense: ens.resolved_to, method: 'ensemble', confidence: 'high', margin: ens.margin };
  return { sense: null, method: 'unresolved', confidence: 'ambiguous', margin: ens.margin };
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
    const rand = mulberry32(opts.seed ?? 1381);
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
    if (prec.length > 0) precisionCI = [quantile(prec, 0.025), quantile(prec, 0.975)];
    recallCI = [quantile(rec, 0.025), quantile(rec, 0.975)];
  }
  return { n, settled, correct, precision: ratio(correct, settled), recall: ratio(correct, n), leftoverRate: n === 0 ? 0 : (n - settled) / n, precisionCI, recallCI, documents: docs.length };
}

// ── resolver version ──

const SOURCE_FILES = ['ensemble.ts', 'phraseMatch.ts', 'validationScore.ts'];

/** Code hash (the stage sources and the config) plus the embedding model ids, for the rerun policy (t/1381#8). */
export function resolverVersion(opts: { embeddingModelId: string; ensemble?: EnsembleConfig; routing?: RoutingConfig; sourceDir?: string }): string {
  const dir = opts.sourceDir ?? path.dirname(fileURLToPath(import.meta.url));
  const h = createHash('sha256');
  for (const f of SOURCE_FILES) {
    const p = path.join(dir, f);
    h.update(f).update(fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : '(missing)');
  }
  h.update(JSON.stringify([opts.ensemble ?? DEFAULT_ENSEMBLE, opts.routing ?? DEFAULT_ROUTING]));
  return `code:${h.digest('hex').slice(0, 12)}|embed:${opts.embeddingModelId}`;
}

// ── the scoring run ──

export interface StageScore {
  stage: string;
  /** What this row counts: 'baseline' stands alone; 'cumulative' means the stages up to and including this one. */
  kind: 'baseline' | 'cumulative' | 'standalone';
  metric: Metric;
}

export interface ValidationScore {
  resolver_version: string;
  n: number;
  documents: number;
  rows: StageScore[];
  /** Occurrences the local stages cannot settle; what the (off) LLM fallback would receive. */
  leftover: { count: number; rate: number; ids: string[] };
  llm_fallback: 'off';
  notes: string[];
}

export interface ScoreDeps extends ResolverDeps {
  embeddingModelId: string;
  iterations?: number;
}

export async function scoreValidation(gold: readonly Gold[], deps: ScoreDeps): Promise<ValidationScore> {
  const warn = deps.warn ?? ((l: string) => console.warn(l));
  warn('WARN translation: LLM fallback stage is OFF (no spend without a cap); occurrences the local stages cannot settle stay unresolved and are reported as the leftover.');
  const rdeps: ResolverDeps = { ...deps, warn };
  const resolutions = new Map<string, Resolution>();
  for (const g of gold) resolutions.set(g.id, await resolveOccurrence(g, rdeps));

  const camps = documentCamps(gold);
  const metric = (pick: (g: Gold) => string | null): Metric =>
    computeMetric(gold.map((g) => { const p = pick(g); return { doc: g.document, predicted: p, correct: p !== null && p === g.goldSense }; }), { iterations: deps.iterations });
  const stageOf = (g: Gold): Resolution => resolutions.get(g.id)!;

  const rows: StageScore[] = [
    { stage: 'camp_default (first listed sense, no oracle)', kind: 'baseline', metric: metric((g) => baselineFirstListed(deps.loader, g.term)) },
    { stage: "camp_default (document's camp from gold, oracle upper bound)", kind: 'baseline', metric: metric((g) => campDefaultSense(deps.loader, g.term, camps.get(g.document) ?? '')) },
    { stage: 'phrase', kind: 'cumulative', metric: metric((g) => (stageOf(g).method === 'phrase' ? stageOf(g).sense : null)) },
    { stage: 'phrase + ensemble', kind: 'cumulative', metric: metric((g) => stageOf(g).sense) },
    { stage: 'ensemble alone (the pipeline as shipped, no phrase-first)', kind: 'standalone', metric: await standaloneEnsemble(gold, rdeps, metric) },
  ];
  const left = gold.filter((g) => stageOf(g).method === 'unresolved');
  return {
    resolver_version: resolverVersion({ embeddingModelId: deps.embeddingModelId, ensemble: deps.ensemble, routing: deps.routing }),
    n: gold.length,
    documents: new Set(gold.map((g) => g.document)).size,
    rows,
    leftover: { count: left.length, rate: gold.length === 0 ? 0 : left.length / gold.length, ids: left.map((g) => g.id) },
    llm_fallback: 'off',
    notes: [
      'Intervals are document-clustered (95% bootstrap over documents), not occurrence-level; the effective n is the document count.',
      'precision = correct / settled; recall = correct / n. A camp_default row predicts whenever the term has a default for the sense it picks, so its precision and recall differ only by the occurrences with no default.',
      'The phrase noise floor (0.5) and the phrase aggregation are not in the README; they are documented defaults of this code, recorded in resolver_version.',
      'The oracle camp-default row reads the gold camp of each document and is an upper bound, not a usable baseline.',
    ],
  };
}

async function standaloneEnsemble(gold: readonly Gold[], deps: ResolverDeps, metric: (pick: (g: Gold) => string | null) => Metric): Promise<Metric> {
  const preds = new Map<string, string | null>();
  for (const g of gold) {
    const { senses } = candidates(deps.loader, g.term);
    let emb: number[] | null = null;
    if (deps.embedContext) {
      try {
        emb = await deps.embedContext(`${g.contextBefore} ${g.term} ${g.contextAfter}`);
      } catch {
        emb = null; // already warned once per occurrence in resolveOccurrence
      }
    }
    const r = senses.length === 0
      ? null
      : resolveWithEnsemble({ occurrence: asLocation(g), candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: emb, config: deps.ensemble ?? DEFAULT_ENSEMBLE, routing: deps.routing ?? DEFAULT_ROUTING });
    preds.set(g.id, r && !r.needs_fallback ? r.resolved_to : null);
  }
  return metric((g) => preds.get(g.id) ?? null);
}
