// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI: score the PI-labelled validation set against the translation stages (t/1401). $0, no model call.
 *
 *   npx tsx lib/translation/scoreValidationCli.ts [--dictionary <dir>] [--validation-set <file>] [--out <file.json>] [--rows <file.csv>]
 *
 * Scores both phrase matchers once: resolver v2 (containment, the headline) and v1 (the README token-sort rule). --rows
 * writes one row per occurrence per matcher: matcher, document, id, term, gold sense, stage ('leftover' when nothing
 * settled), top sense, top score, margin, correct.
 *
 * The dictionary directory defaults to <data root>/dictionary (AI_TRIAD_DATA_ROOT or ../ai-triad-data). Embeddings
 * use the local MiniLM ONNX model (AI_TRIAD_ONNX_MODEL_DIR or ~/.cache/onnx-models/all-MiniLM-L6-v2).
 * Exit codes: 0 done, 2 refused (bad path or input), 1 unexpected error.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import { createLoader } from '../dictionary/loader.js';
import type { SenseEmbeddingEntry } from '../dictionary/types.js';
import { parseValidationSet, scoreValidation, type Metric, type OccurrenceRow, type ValidationScore } from './validationScore.js';

export interface CliDeps {
  /** Replaces the local ONNX embedder (tests). */
  embedContext?: ((text: string) => Promise<number[]>) | null;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

const argOf = (argv: readonly string[], name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const refuse = (problem: string, nextSteps: string[]): ActionableError =>
  new ActionableError({ goal: 'Score the translation validation set', problem, location: 'scoreValidationCli', nextSteps });

function dictionaryDir(argv: readonly string[]): string {
  const given = argOf(argv, 'dictionary');
  if (given) return path.resolve(given);
  const root = process.env.AI_TRIAD_DATA_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../ai-triad-data');
  return path.join(root, 'dictionary');
}

const pct = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const ci = (c: [number, number] | null): string => (c ? `[${pct(c[0])}, ${pct(c[1])}]` : 'n/a');

function describe(m: Metric): string {
  return `n=${m.n} settled=${m.settled} correct=${m.correct} precision=${pct(m.precision)} ${ci(m.precisionCI)} recall=${pct(m.recall)} ${ci(m.recallCI)} leftover=${pct(m.leftoverRate)} docs=${m.documents}`;
}

export function formatScore(s: ValidationScore): string[] {
  return [
    `resolver_version (v2) ${s.resolver_version}`,
    `resolver_version (v1) ${s.resolver_version_v1}`,
    `n=${s.n} documents=${s.documents} llm_fallback=${s.llm_fallback}`,
    ...s.rows.map((r) => `${r.kind.padEnd(10)} ${r.stage}: ${describe(r.metric)}`),
    `leftover v2 (local stages cannot settle): ${s.leftover.count} of ${s.n} (${pct(s.leftover.rate)}); v1: ${s.leftover_v1.count} (${pct(s.leftover_v1.rate)})`,
    ...s.notes.map((n) => `note: ${n}`),
  ];
}

async function execute(argv: readonly string[], deps: CliDeps): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const dir = dictionaryDir(argv);
  const vsPath = path.resolve(argOf(argv, 'validation-set') ?? path.join(dir, 'validation_set.json'));
  const embPath = path.join(dir, 'sense_embeddings.json');
  for (const p of [dir, vsPath, embPath]) {
    if (!fs.existsSync(p)) throw refuse(`${p} does not exist`, ['Pass --dictionary <dir> (and --validation-set <file>)', 'Set AI_TRIAD_DATA_ROOT to the data repo']);
  }
  const gold = parseValidationSet(JSON.parse(fs.readFileSync(vsPath, 'utf8')));
  const embFile = JSON.parse(fs.readFileSync(embPath, 'utf8')) as { model?: string; entries: Record<string, SenseEmbeddingEntry> };
  const embedContext = deps.embedContext !== undefined ? deps.embedContext : (await import('../embeddings/onnxEmbedding.js')).computeEmbedding;
  const score = await scoreValidation(gold, {
    loader: createLoader(dir),
    senseEmbeddings: new Map(Object.entries(embFile.entries)),
    embedContext,
    embeddingModelId: embFile.model ?? 'unknown',
    warn: deps.warn,
  });
  for (const l of formatScore(score)) log(l);
  const out = argOf(argv, 'out');
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(score, null, 1));
    log(`wrote ${out}`);
  }
  const rowsOut = argOf(argv, 'rows');
  if (rowsOut) {
    fs.mkdirSync(path.dirname(path.resolve(rowsOut)), { recursive: true });
    fs.writeFileSync(rowsOut, occurrenceCsv(score.occurrences));
    log(`wrote ${rowsOut}`);
  }
  return 0;
}

const csvCell = (v: string | number | boolean | null): string => {
  const t = v === null ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** One line per occurrence per matcher (CL t/1401#4 item 6). */
export function occurrenceCsv(rows: readonly OccurrenceRow[]): string {
  const head = 'matcher,document,id,term,gold_sense,stage,top_sense,top_score,margin,correct';
  const body = rows.map((r) => [r.matcher, r.document, r.id, r.term, r.goldSense, r.stage, r.topSense, r.topScore.toFixed(4), r.margin.toFixed(4), r.correct ? 'yes' : 'no'].map(csvCell).join(','));
  return `${[head, ...body].join('\n')}\n`;
}

/** Run the CLI; returns the exit code (never calls process.exit, so tests can drive it). */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  try {
    return await execute(argv, deps);
  } catch (e) {
    if (e instanceof ActionableError) {
      console.error(`scoreValidationCli: ${e.problem}. Next: ${e.nextSteps.join('; ')}`);
      return 2;
    }
    console.error(`scoreValidationCli: ${(e as Error).stack ?? String(e)}`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
