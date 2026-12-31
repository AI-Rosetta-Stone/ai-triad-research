// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI for the judge gate (t/1267, t/1282): items.json -> verdicts.json + verdicts-detail.json, with the REAL model call.
 *
 *   npx tsx lib/extraction/claimJudgeCli.ts --items <items.json> --out-dir <dir> [--model gemini-3.1-pro-preview]
 *        [--cache <cache.json>] [--repo-root <dir>] [--max-output-tokens <n>] --max-usd <n> --confirm-spend
 *
 * --confirm-spend REQUIRES --max-usd (exit 2 otherwise): a real run always has a cap. The cost so far is checked before
 * every batch; the run stops at the cap, still writes what it judged, and exits 3. A capped run is refused when the
 * model has no price in ai-models.json (unpriced calls cannot be capped). The cache file is saved after every batch,
 * so a stop or crash keeps paid results; its keys include the judge prompt's hash, so a changed prompt misses.
 *
 * --max-output-tokens (default 32768) is the model's output ceiling INCLUDING its thinking tokens. At 8192 the pilot's gemini
 * replies were cut off mid-JSON (t/1474: 120 claims in 7 windows, identical on retry); a reply that stops at the ceiling is
 * reported as truncated and never parsed (the ai-client rule for stopReason 'max_tokens'). It is part of the cache key.
 *
 * A real run spends money and needs the TL's go (t/1269). Without --confirm-spend the CLI only validates the file and
 * prints how many calls it would make: no client is created and no output directory is written.
 *
 * Exit codes: 0 done, 2 refused (bad input, missing flag or key), 3 stopped at the cap, 1 unexpected error.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../debate/errors.js';
import { createAIClient, type AIClient } from '../ai-client/client.js';
import { loadModelRegistry, resolveModel, resolvePricingKey, type ModelRegistry } from '../ai-client/registry.js';
import { batchByWindow, createMemoryJudgeCache, STOPPED_REASON, type JudgeCache, type JudgeCall, type JudgeVerdict } from './claimJudge.js';
import { gateItemsOf, judgeGateItems } from './claimJudgeGate.js';

const DEFAULT_MODEL = 'gemini-3.1-pro-preview';
const ENV_KEYS: Record<string, string> = { gemini: 'GEMINI_API_KEY', claude: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };
const USAGE = '--items <items.json> --out-dir <dir> [--model m] [--cache f] [--repo-root d] [--max-output-tokens n] --max-usd <n> --confirm-spend';

type Env = Record<string, string | undefined>;

/** What a test can replace. `createClient` is called only after every refusal check has passed. */
export interface CliDeps {
  createClient?: (registry: ModelRegistry, apiKey: string) => Pick<AIClient, 'generateText' | 'getCostSummary'>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const refuse = (problem: string, nextSteps: string[]): ActionableError =>
  new ActionableError({ goal: 'Run the claim judge gate', problem, location: 'claimJudgeCli', nextSteps });

const argOf = (argv: readonly string[], name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** A cache persisted to one JSON file (written after every batch and at the end). */
function fileCache(file: string | undefined): { cache: JudgeCache; save: () => void } {
  const mem = createMemoryJudgeCache();
  const store = new Map<string, JudgeVerdict>();
  if (file && fs.existsSync(file)) {
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, JudgeVerdict>)) store.set(k, v);
  }
  const cache: JudgeCache = {
    get: (k) => store.get(k) ?? mem.get(k),
    set: (k, v) => void store.set(k, v),
  };
  return { cache, save: () => file && fs.writeFileSync(file, JSON.stringify(Object.fromEntries(store), null, 1)) };
}

function apiKeyFor(registry: ModelRegistry, model: string, env: Env): string {
  const { backend } = resolveModel(registry, model);
  const envName = ENV_KEYS[backend];
  const key = envName ? env[envName] : undefined;
  if (!key) throw refuse(`no API key for backend ${backend}`, [`Set ${envName ?? 'its key variable'}`]);
  return key;
}

/** The required --max-usd cap. Refuses a missing or bad number and a model with no price (an unpriced call adds
 *  nothing to the running cost, so a cap on it would never trip). */
function spendCap(argv: readonly string[], registry: ModelRegistry, model: string): number {
  const raw = argOf(argv, 'max-usd');
  const n = Number(raw);
  if (!(n > 0)) throw refuse(`--max-usd must be a positive number, got ${raw ?? '(missing)'}`, ['Pass --max-usd <dollars>, for example --max-usd 3.90']);
  if (!resolvePricingKey(registry, model)) {
    throw refuse(`model ${model} has no price in ai-models.json, so a --max-usd cap cannot be enforced`, ['Add its pricing to ai-models.json', 'Use a priced model']);
  }
  return n;
}

const DEFAULT_OUTPUT_TOKENS = 32768;

/** The output ceiling, thinking tokens included. */
function outputCeiling(argv: readonly string[]): number {
  const raw = argOf(argv, 'max-output-tokens');
  if (raw === undefined) return DEFAULT_OUTPUT_TOKENS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65536) throw refuse(`--max-output-tokens must be an integer from 1024 to 65536, got ${raw}`, ['Pass for example --max-output-tokens 32768']);
  return n;
}

function readItems(itemsPath: string): ReturnType<typeof gateItemsOf> {
  try {
    return gateItemsOf(JSON.parse(fs.readFileSync(itemsPath, 'utf8')));
  } catch (e) {
    throw e instanceof ActionableError ? e : refuse(`cannot read ${itemsPath}: ${(e as Error).message}`, ['Check the path', 'Regenerate items.json with gate.py make']);
  }
}

const defaultClient = (registry: ModelRegistry, apiKey: string): ReturnType<NonNullable<CliDeps['createClient']>> =>
  createAIClient({ fetch: globalThis.fetch, resolveApiKey: () => apiKey, onRetryLog: (m) => console.warn(`WARN ${m}`) }, registry);

interface CallResult { text: string; stopReason?: string; rawStopReason?: string; usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }; diagnostics?: { thoughtsTokenCount?: number } }

const nn = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
const sub = (a: number | undefined, ...rest: (number | undefined)[]): number | null =>
  a === undefined || rest.some((x) => x === undefined) ? null : Math.max(0, a - rest.reduce<number>((n, x) => n + (x as number), 0));

/** One record per model call (t/1474): the provider's stop reason and token counts as reported, with thinking derived
 *  (`completion_tokens` here is the answer without the thinking), null wherever the provider said nothing. */
function callRecord(n: number, user: string, r: CallResult, maxTokens: number, cost: number | null): Record<string, unknown> {
  const u = r.usage ?? {};
  // The usage's completion count is billed output, thinking included (t/3615); the record keeps the two apart.
  const thoughts = r.diagnostics?.thoughtsTokenCount ?? 0;
  const visible = u.completionTokens === undefined ? undefined : Math.max(0, u.completionTokens - thoughts);
  const thinking = sub(u.totalTokens, u.promptTokens, visible);
  return {
    call: n,
    claims: (user.match(/^Claim \d+:/gm) ?? []).length,
    stop_reason: nn(r.stopReason),
    raw_stop_reason: nn(r.rawStopReason),
    max_tokens: maxTokens,
    prompt_tokens: nn(u.promptTokens),
    completion_tokens: nn(visible),
    total_tokens: nn(u.totalTokens),
    thinking_tokens_derived: thinking,
    output_tokens_incl_thinking: sub(u.totalTokens, u.promptTokens),
    reply_chars: r.text.length,
    cost_usd: cost == null ? null : Number(cost.toFixed(6)),
  };
}

async function execute(argv: readonly string[], env: Env, deps: CliDeps): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const itemsPath = argOf(argv, 'items');
  const outDir = argOf(argv, 'out-dir');
  if (!itemsPath || !outDir) throw refuse('--items and --out-dir are required', [`Usage: ${USAGE}`]);
  const model = argOf(argv, 'model') ?? DEFAULT_MODEL;
  const items = readItems(itemsPath);
  const batches = batchByWindow(items.map((it) => ({ proposition: it.claim, evidence: it.evidence, windowId: it.window }))).length;
  log(`claimJudgeCli: ${items.length} items, ${batches} window batches, model ${model}`);
  if (!argv.includes('--confirm-spend')) {
    log('claimJudgeCli: dry run (no --confirm-spend); no model call made.');
    return 0;
  }

  const maxTokens = outputCeiling(argv); // refused before any registry, key or client is touched
  const registry = loadModelRegistry(path.resolve(argOf(argv, 'repo-root') ?? process.cwd()));
  const maxUsd = spendCap(argv, registry, model);
  const key = apiKeyFor(registry, model, env);
  const client = (deps.createClient ?? defaultClient)(registry, key);
  const callParams = { temperature: 0, jsonMode: true, maxTokens };
  // One record per model call, for EVERY call (t/1474, TL p/35#317): truncation is measured, never inferred. Gemini reports
  // candidatesTokenCount WITHOUT its thinking tokens, so thinking is derived as total - prompt - completion and labelled so.
  const calls: Record<string, unknown>[] = [];
  const call: JudgeCall = async (req) => {
    const before = client.getCostSummary();
    const r = await client.generateText(req.user, req.model, { ...callParams, systemMessage: req.system, maxCostUsd: maxUsd });
    const after = client.getCostSummary();
    const callCost = after.unpricedCalls > before.unpricedCalls ? null : after.accumulatedCostUsd - before.accumulatedCostUsd;
    calls.push(callRecord(calls.length + 1, req.user, r, maxTokens, callCost));
    // a reply cut at the output ceiling is incomplete by definition: say so (the caller WARNs and re-asks), never parse it
    if (r.stopReason === 'max_tokens') {
      throw new ActionableError({
        goal: 'Judge a batch of claims',
        problem: `reply truncated at the output ceiling (maxTokens ${maxTokens}, thinking included)`,
        location: 'claimJudgeCli → call',
        nextSteps: ['Raise --max-output-tokens (up to 65536)'],
      });
    }
    return r.text;
  };

  // Every reply that gave fewer usable verdicts than claims is kept whole under <out-dir>/unusable/ (t/1474): the WARN line
  // carries only its first 200 characters, which is not enough to find the cause.
  let unusableN = 0;
  const keepUnusable = (info: { raw: string; count: number; usable: number; model: string }): void => {
    const dir = path.join(outDir, 'unusable');
    fs.mkdirSync(dir, { recursive: true });
    unusableN += 1;
    fs.writeFileSync(path.join(dir, `reply-${String(unusableN).padStart(3, '0')}-${info.usable}of${info.count}.txt`), info.raw);
  };
  const { cache, save } = fileCache(argOf(argv, 'cache'));
  const overCap = (): boolean => client.getCostSummary().limitCostUsd >= maxUsd;
  let result;
  try {
    result = await judgeGateItems(items, { model, call, cache, callParams, shouldStop: overCap, onBatch: save, warn: deps.error, onUnusable: keepUnusable });
  } finally {
    save();
  }
  const stopped = Object.values(result.detail).filter((d) => d.verdict === 'error' && d.reason === STOPPED_REASON).length;
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'verdicts.json'), JSON.stringify(result.verdicts, null, 1));
  fs.writeFileSync(path.join(outDir, 'verdicts-detail.json'), JSON.stringify(result.detail, null, 1));
  fs.writeFileSync(path.join(outDir, 'calls.json'), JSON.stringify(calls, null, 1));
  const peak = Math.max(0, ...calls.map((c) => Number(c.output_tokens_incl_thinking ?? 0)));
  log(`claimJudgeCli: ${calls.length} model calls; stop reasons ${JSON.stringify(Object.fromEntries([...new Set(calls.map((c) => String(c.stop_reason)))].map((k) => [k, calls.filter((c) => String(c.stop_reason) === k).length])))}; peak output tokens (thinking included) ${peak} of ${maxTokens}`);
  const cost = client.getCostSummary();
  // The machine-readable record of the spend (t/1460): the stdout line is not the only place the cost is written.
  // All calls unpriced means the spend is unknown, not $0 (t/3875).
  const usd = cost.pricedCalls === 0 && cost.unpricedCalls > 0 ? null : cost.accumulatedCostUsd;
  fs.writeFileSync(path.join(outDir, 'cost.json'), JSON.stringify({ usd, unpriced_calls: cost.unpricedCalls, priced_calls: cost.pricedCalls, model, max_usd: maxUsd, judged: Object.keys(result.verdicts).length, errors: result.errors, stopped, items: items.length }, null, 1));
  log(`claimJudgeCli: ${Object.keys(result.verdicts).length} judged, ${result.errors} errors, cost ${usd == null ? 'unknown' : `$${usd.toFixed(4)}`} (${cost.unpricedCalls} unpriced calls) -> ${outDir}`);
  if (stopped === 0) return 0;
  (deps.error ?? ((l: string) => console.error(l)))(`claimJudgeCli: STOPPED at the --max-usd cap ($${maxUsd}); ${stopped} items not judged. Results so far are written and cached.`);
  return 3;
}

/** Run the CLI; returns the exit code (never calls process.exit, so tests can drive it). */
export async function runCli(argv: readonly string[], env: Env, deps: CliDeps = {}): Promise<number> {
  const error = deps.error ?? ((l: string) => console.error(l));
  try {
    return await execute(argv, env, deps);
  } catch (e) {
    if (e instanceof ActionableError) {
      error(`claimJudgeCli: ${e.problem}. Next: ${e.nextSteps.join('; ')}`);
      return 2;
    }
    error(`claimJudgeCli: ${(e as Error).stack ?? String(e)}`);
    return 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
