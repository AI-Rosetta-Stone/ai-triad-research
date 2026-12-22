// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Term-sense bridge for PowerShell (t/1459, t/1453#8, enrichment pass E5). One long-lived process per pass run:
 *
 *   npx tsx lib/translation/cli.ts [--dictionary <dir>] [--cpu | --gpu]        (default <data root>/dictionary)
 *
 * JSON lines on stdin and stdout (protocol: lib/claims/jsonLinesBridge.ts; every reply echoes the request id). $0: the
 * local stages only (phrase containment, then the embedding ensemble). The MODEL stage is PowerShell's, through its
 * ledger: it gets the leftover (`stage: "leftover"`) and the prompt from this lib (op `prompt`).
 *
 *   resolve  { "id", "term", "context_before", "context_after" }      (or "context" alone: all of it before the term)
 *     reply  { "id", "resolver_version", "config_hash", "stage": "phrase"|"ensemble"|"leftover", "sense_id": <string|null>,
 *              "top_sense", "score", "margin", "camp_default_sense": <string|null> }   sense_id is null for a leftover.
 *              Optional request field "camp" (e.g. "safetyist"): camp_default_sense is that camp's default sense for the term
 *              (the dictionary's default_for_camp), or null when no camp was given or the term has none for it.
 *   prompt   { "id", "op": "prompt", "term", "context_before", "context_after" }   the model-stage prompt, rendered
 *     reply  { "id", "resolver_version", "config_hash", "prompt", "senses", "prompt_sha256", "prompt_path" }
 *              `senses` = the candidate sense ids offered in the prompt; reject a model answer whose resolved_to is not one of them
 *   locate   { "id", "op": "locate", "text", "context_chars"?: 400 }   which dictionary terms occur in a text
 *     reply  { "id", "resolver_version", "config_hash", "lowercase_length_changed": bool, "occurrences": [ { "term", "start", "end",
 *              "quote", "context_before", "context_after" } ] }    UTF-16 offsets into `text`, end exclusive, sorted by start.
 *              Same rule as lib/translation/locator.ts (only terms with status do_not_use_bare; quoted spans and code are
 *              skipped; boundary characters needed on both sides). `resolve` accepts an occurrence as returned here
 *              ({term, context_before, context_after}); start, end and quote are ignored.
 *   info     { "id", "op": "info" }  -> versions, prompt_path, prompt_sha256 (the template as rendered for the topic, before the term, context and senses are added; one source file: lib/translation/fallbackPrompt.md. The built-in AI topic's value is the hash the file had before {{taxonomy_clause}})
 *
 * TOPIC: `--topic-pack <dir>` (a folder holding topic.json, relative to the cwd) names the topic the model-stage prompt is written for, through the one
 * selection the debate CLI uses (lib/debate/topicSelect.ts); a missing or invalid pack stops the start (exit 2) and is never swapped for the AI topic.
 * Without it the built-in AI topic. The dictionary is still the one --dictionary names.
 *
 * `resolver_version` = the stage source hash + config + the embedding model id from sense_embeddings.json + the ONNX model
 * file's sha256 (AI_TRIAD_ONNX_MODEL_DIR or ~/.cache/onnx-models/all-MiniLM-L6-v2), so an embedder change shows up.
 * EXECUTION PROVIDER: the embedder runs on the CPU by default (`--cpu`, accepted as the explicit default). It is then the same on every
 * machine and cannot die inside a GPU driver (on the pilot machine the DirectML session crashed the process silently on 7 documents, t/1476).
 * `--gpu` opts back into a GPU EP; resolver_version ends `|ep:cpu` or `|ep:gpu`, so the two never look the same.
 * `config_hash` is the dictionary version (version.json updated_at) plus a hash of sense_embeddings.json.
 * LAUNCHING: pass an ABSOLUTE path to this file (`npx tsx <relative path>` resolves against the pnpm workspace root, not the
 * cwd), and on Windows start npx.cmd by its full path (a bare name dies with MODULE_NOT_FOUND on npm-prefix.js; PowerShell p/95#60).
 * The first request is slow (the ONNX model loads once). Exit codes: 0 stdin closed, 2 refused at startup, 1 unexpected.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { argOf, BridgeRequestError, routeLogsToStderr, serveLines, type BridgeHandler } from '../claims/jsonLinesBridge.js';
import { ActionableError } from '../debate/errors.js';
import { selectTopic } from '../debate/topicSelect.js';
import { createLoader, type DictionaryLoader } from '../dictionary/loader.js';
import type { SenseEmbeddingEntry } from '../dictionary/types.js';
import { resolveWithEnsemble } from './ensemble.js';
import { lowerSameLength } from '../entities/lowerSameLength.js';
import { locateOccurrences } from './locator.js';
import { buildFallbackPrompt, FALLBACK_PROMPT_PATH, fallbackPromptSha256 } from './llmFallback.js';
import { campDefaultSense, DEFAULT_ENSEMBLE, DEFAULT_ROUTING, resolveOccurrence, resolverVersion, type Occurrence } from './validationScore.js';

export interface TranslationBridgeDeps {
  loader: DictionaryLoader;
  senseEmbeddings: Map<string, SenseEmbeddingEntry>;
  /** The local embedder; null disables the ensemble stage. */
  embedContext: ((text: string) => Promise<number[]>) | null;
  embeddingModelId: string;
  /** Extra identity of the embedder file (the ONNX model sha); folded into resolver_version. */
  onnxId?: string;
  configHash: string;
  /** Overrides the hashed-source directory (tests). */
  sourceDir?: string;
  warn?: (line: string) => void;
  /** The topic the model-stage prompt is for (runCli: --topic-pack, else the built-in AI topic). */
  topic: { id: string; domainPhrase: string };
}

/** Candidate senses shown to the model, as the pipeline's config default. */
const PROMPT_MAX_SENSES = 3;

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string') throw new BridgeRequestError('invalid_request', `the request needs a string "${name}"`);
  return v;
};
const optStr = (v: unknown): string => (typeof v === 'string' ? v : '');

export function createTranslationBridge(deps: TranslationBridgeDeps): { handler: BridgeHandler; resolverVersion: string; configHash: string } {
  const version = `${resolverVersion({ embeddingModelId: deps.embeddingModelId, sourceDir: deps.sourceDir })}${deps.onnxId ? `|onnx:${deps.onnxId}` : ''}`;
  const rdeps = { loader: deps.loader, senseEmbeddings: deps.senseEmbeddings, embedContext: deps.embedContext, warn: deps.warn };
  const base = { resolver_version: version, config_hash: deps.configHash };

  const occurrenceOf = (req: Record<string, unknown> & { id: string }): Occurrence => {
    const term = str(req.term, 'term');
    const hasSplit = req.context_before !== undefined || req.context_after !== undefined;
    if (!hasSplit && typeof req.context !== 'string') throw new BridgeRequestError('invalid_request', 'the request needs "context_before"/"context_after" (or "context")');
    return { id: req.id, document: '', term, contextBefore: hasSplit ? optStr(req.context_before) : optStr(req.context), contextAfter: hasSplit ? optStr(req.context_after) : '' };
  };

  type Req = Record<string, unknown> & { id: string };

  const opInfo = (): Record<string, unknown> => ({ ...base, prompt_path: FALLBACK_PROMPT_PATH, prompt_sha256: fallbackPromptSha256(deps.topic) });

  const opLocate = (req: Req): Record<string, unknown> => {
    const text = str(req.text, 'text');
    const contextChars = req.context_chars === undefined ? undefined : Number(req.context_chars);
    if (contextChars !== undefined && (!Number.isInteger(contextChars) || contextChars < 0 || contextChars > 5000)) throw new BridgeRequestError('invalid_request', '"context_chars" must be an integer from 0 to 5000');
    const found = locateOccurrences(text, deps.loader.listColloquial(), contextChars);
    return {
      ...base,
      // t/1763: the locator lowers per code point (lowerSameLength), which keeps the length, so this is false for every text and
      // PowerShell's guard (ClaimVocabularyPass) no longer refuses a document with a U+0130. Kept as a safety net: if the locator's
      // lowering ever changed the length again, offsets would shift and this flag would say so. (Whole-text toLowerCase() would be true
      // for one U+0130 and is NOT what the locator uses.)
      lowercase_length_changed: lowerSameLength(text).length !== text.length,
      occurrences: found.map((o) => ({ term: o.colloquial_term, start: o.offset, end: o.offset + o.length, quote: text.substring(o.offset, o.offset + o.length), context_before: o.context_before, context_after: o.context_after })),
    };
  };

  /** The context embedding for the prompt's local scores; a failed embedding is a WARN and the scores are phrase-only. */
  const embedFor = async (o: Occurrence): Promise<number[] | null> => {
    if (!deps.embedContext) return null;
    try {
      return await deps.embedContext(`${o.contextBefore} ${o.term} ${o.contextAfter}`);
    } catch (e) {
      deps.warn?.(`WARN translation: embedding failed for ${o.id}, the prompt shows phrase scores only: ${(e as Error).message}`);
      return null;
    }
  };

  const opPrompt = async (req: Req): Promise<Record<string, unknown>> => {
    const o = occurrenceOf(req);
    const col = deps.loader.getColloquial(o.term);
    const senses = (col?.resolves_to ?? []).map((r) => deps.loader.getStandardized(r.standardized_term)).filter((s): s is NonNullable<typeof s> => s !== null);
    if (senses.length === 0) throw new BridgeRequestError('unknown_term', `"${o.term}" has no candidate senses in the dictionary`);
    const emb = await embedFor(o);
    const loc = { colloquial_term: o.term, offset: 0, length: o.term.length, context_before: o.contextBefore, context_after: o.contextAfter };
    const ens = resolveWithEnsemble({ occurrence: loc, candidateSenses: senses, senseEmbeddings: deps.senseEmbeddings, contextEmbedding: emb, config: DEFAULT_ENSEMBLE, routing: DEFAULT_ROUTING });
    const prompt = buildFallbackPrompt({
      occurrence: loc,
      signals: ens.signals,
      candidateSenses: senses,
      config: { model: '', max_retries: 0, timeout_seconds: 0, max_candidate_senses: PROMPT_MAX_SENSES } as never,
      largerContext: `${o.contextBefore} ${o.term} ${o.contextAfter}`.trim(),
      topic: deps.topic,
    });
    // the sense ids the prompt offers (buildFallbackPrompt: top PROMPT_MAX_SENSES by local score): a model answer outside them is rejected by the caller
    const offered = Object.entries(ens.signals).sort((a, b) => b[1].combined_score - a[1].combined_score).slice(0, PROMPT_MAX_SENSES).map(([canonical]) => canonical); // the signals are built from this term's own senses only
    return { ...base, prompt, senses: offered, prompt_sha256: fallbackPromptSha256(deps.topic), prompt_path: FALLBACK_PROMPT_PATH };
  };

  const opResolve = async (req: Req): Promise<Record<string, unknown>> => {
    const o = occurrenceOf(req);
    const r = await resolveOccurrence(o, rdeps);
    const camp = typeof req.camp === 'string' && req.camp !== '' ? req.camp : null;
    return { ...base, stage: r.method === 'unresolved' ? 'leftover' : r.method, sense_id: r.sense, top_sense: r.topSense, score: r.topScore, margin: r.margin, camp_default_sense: camp ? campDefaultSense(deps.loader, o.term, camp) : null };
  };

  const handler: BridgeHandler = async (req) => {
    switch (req.op) {
      case 'info': return opInfo();
      case 'locate': return opLocate(req);
      case 'prompt': return opPrompt(req);
      case undefined:
      case 'resolve': return opResolve(req);
      default: throw new BridgeRequestError('unknown_op', `unknown op "${String(req.op)}" (resolve, locate, prompt or info)`);
    }
  };
  return { handler, resolverVersion: version, configHash: deps.configHash };
}

/** sha256 of the ONNX model file the embedder will load, or null when it cannot be found (then no onnx id is recorded). */
export function onnxModelId(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.AI_TRIAD_ONNX_MODEL_DIR ?? path.join(os.homedir(), '.cache', 'onnx-models', 'all-MiniLM-L6-v2');
  const file = path.join(dir, 'model.onnx');
  if (!fs.existsSync(file)) return null;
  const h = createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex').slice(0, 12);
}

function dictionaryDir(argv: readonly string[]): string {
  const given = argOf(argv, 'dictionary');
  if (given) return path.resolve(given);
  const root = process.env.AI_TRIAD_DATA_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../ai-triad-data');
  return path.join(root, 'dictionary');
}

/** The --topic-pack value, or undefined when the flag is absent. A flag with no value, a blank one or another flag in its place is refused: it must never start the AI topic by accident. */
function topicPackArg(argv: readonly string[]): string | undefined {
  if (!argv.includes('--topic-pack')) return undefined;
  const v = argOf(argv, 'topic-pack');
  if (v === undefined || v.trim() === '' || v.startsWith('--')) {
    throw new ActionableError({ goal: 'Start the translation bridge', problem: '--topic-pack has no pack directory', location: 'translation/cli', nextSteps: ['Pass --topic-pack <dir> (a folder holding topic.json)', 'Or leave --topic-pack out to run the built-in AI topic'] });
  }
  return v;
}

export type ExecutionProvider = 'cpu' | 'gpu';

/** The embedder's execution provider for this process (t/1476): CPU unless `--gpu`. Sets AI_TRIAD_ONNX_FORCE_CPU in `env`
 *  (read by lib/embeddings/onnxEmbedding.ts when the model loads), so call it BEFORE the first embedding. */
export function applyExecutionProvider(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ExecutionProvider {
  const gpu = argv.includes('--gpu');
  if (gpu && argv.includes('--cpu')) {
    throw new ActionableError({ goal: 'Start the translation bridge', problem: '--cpu and --gpu were both given', location: 'translation/cli', nextSteps: ['Pass at most one of them (CPU is the default)'] });
  }
  if (gpu) {
    delete env.AI_TRIAD_ONNX_FORCE_CPU;
    return 'gpu';
  }
  env.AI_TRIAD_ONNX_FORCE_CPU = '1';
  return 'cpu';
}

/** The embedder identity folded into resolver_version on the real-ONNX path: `<onnx model id>|ep:<cpu|gpu>` (t/1502). */
export function onnxIdentity(modelId: string | null | undefined, ep: ExecutionProvider): string {
  return `${modelId ?? 'unknown'}|ep:${ep}`;
}

export function dictionaryConfigHash(dir: string, embText: string): string {
  const versionPath = path.join(dir, 'schema', 'version.json');
  const updated = fs.existsSync(versionPath) ? (JSON.parse(fs.readFileSync(versionPath, 'utf8')) as { updated_at?: string }).updated_at ?? 'unknown' : 'unknown';
  return `dict:${updated}|emb:${createHash('sha256').update(embText).digest('hex').slice(0, 12)}`;
}

export async function runCli(
  argv: readonly string[],
  io: { input?: NodeJS.ReadableStream; write?: (line: string) => void; embedContext?: TranslationBridgeDeps['embedContext'] } = {},
): Promise<number> {
  try {
    const ep = applyExecutionProvider(argv);
    const dir = dictionaryDir(argv);
    const embPath = path.join(dir, 'sense_embeddings.json');
    for (const p of [dir, embPath]) {
      if (!fs.existsSync(p)) {
        throw new ActionableError({ goal: 'Start the translation bridge', problem: `${p} does not exist`, location: 'translation/cli', nextSteps: ['Pass --dictionary <dir>', 'Or set AI_TRIAD_DATA_ROOT to the data repo'] });
      }
    }
    const embText = fs.readFileSync(embPath, 'utf8');
    const embFile = JSON.parse(embText) as { model?: string; entries: Record<string, SenseEmbeddingEntry> };
    const warn = (l: string) => console.error(l);
    const embedContext = io.embedContext !== undefined ? io.embedContext : (await import('../embeddings/onnxEmbedding.js')).computeEmbedding;
    const bridge = createTranslationBridge({
      loader: createLoader(dir),
      senseEmbeddings: new Map(Object.entries(embFile.entries)),
      embedContext,
      embeddingModelId: embFile.model ?? 'unknown',
      onnxId: io.embedContext !== undefined ? undefined : onnxIdentity(onnxModelId(), ep),
      configHash: dictionaryConfigHash(dir, embText),
      warn,
      topic: (await selectTopic(topicPackArg(argv), process.cwd(), (_level, message) => warn(message))).ctx,
    });
    console.error(`translation/cli: ready, resolver_version ${bridge.resolverVersion}, config_hash ${bridge.configHash}`);
    const rl = readline.createInterface({ input: io.input ?? process.stdin, crlfDelay: Infinity });
    await serveLines(rl, io.write ?? ((l) => process.stdout.write(`${l}\n`)), bridge.handler);
    return 0;
  } catch (e) {
    if (e instanceof ActionableError) {
      console.error(`translation/cli: ${e.problem}. Next: ${e.nextSteps.join('; ')}`);
      return 2;
    }
    console.error(`translation/cli: ${(e as Error).stack ?? String(e)}`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  routeLogsToStderr(); // stdout is the protocol; a dependency's console.log must not corrupt it
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
