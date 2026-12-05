// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI for the judge gate (t/1267): items.json -> verdicts.json + verdicts-detail.json, with the REAL model call.
 *
 *   npx tsx lib/extraction/claimJudgeCli.ts --items <items.json> --out-dir <dir> [--model gemini-3.1-pro-preview]
 *        [--cache <cache.json>] [--max-usd <n>] [--repo-root <dir>] --confirm-spend
 *
 * --max-usd caps spend: the cost so far is checked before every batch; the run stops at the cap, still writes what it
 * judged, and exits 3. A capped run is refused when the model has no price in ai-models.json (unpriced calls cannot be
 * capped). The cache file is saved after every batch, so a stop or crash keeps paid results.
 *
 * A real run spends money and needs the TL's go (t/1269). Without --confirm-spend it only validates the file and
 * prints how many calls it would make. The cache file (optional) lets a re-run cost nothing for unchanged claims.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createAIClient } from '../ai-client/client.js';
import { loadModelRegistry, resolveModel, resolvePricingKey, type ModelRegistry } from '../ai-client/registry.js';
import { batchByWindow, createMemoryJudgeCache, STOPPED_REASON, type JudgeCache, type JudgeCall, type JudgeVerdict } from './claimJudge.js';
import { gateItemsOf, judgeGateItems } from './claimJudgeGate.js';

const DEFAULT_MODEL = 'gemini-3.1-pro-preview';
const ENV_KEYS: Record<string, string> = { gemini: 'GEMINI_API_KEY', claude: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(msg: string): never {
  console.error(`claimJudgeCli: ${msg}`);
  process.exit(2);
}

/** A cache persisted to one JSON file (written after the run). */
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

function apiKeyFor(registry: ModelRegistry, model: string): string {
  const { backend } = resolveModel(registry, model);
  const envName = ENV_KEYS[backend];
  const key = envName ? process.env[envName] : undefined;
  return key ?? fail(`no API key for backend ${backend}: set ${envName ?? 'its key variable'}`);
}

/** The --max-usd cap, or undefined when none was given. Refuses a bad number and a model with no price (an unpriced
 *  call adds nothing to the running cost, so a cap on it would never trip). */
function spendCap(registry: ModelRegistry, model: string): number | undefined {
  const raw = arg('max-usd');
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!(n > 0)) fail(`--max-usd must be a positive number, got ${raw}`);
  if (!resolvePricingKey(registry, model)) {
    fail(`model ${model} has no price in ai-models.json, so a --max-usd cap cannot be enforced; add its pricing or drop --max-usd`);
  }
  return n;
}

async function main(): Promise<void> {
  const itemsPath = arg('items');
  const outDir = arg('out-dir');
  if (!itemsPath || !outDir) fail('usage: --items <items.json> --out-dir <dir> [--model m] [--cache f] [--repo-root d] --confirm-spend');
  const model = arg('model') ?? DEFAULT_MODEL;
  let items;
  try {
    items = gateItemsOf(JSON.parse(fs.readFileSync(itemsPath, 'utf8')));
  } catch (e) {
    fail((e as Error).message);
  }
  const batches = batchByWindow(items.map((it) => ({ proposition: it.claim, evidence: it.evidence, windowId: it.window }))).length;
  console.log(`claimJudgeCli: ${items.length} items, ${batches} window batches, model ${model}`);
  if (!process.argv.includes('--confirm-spend')) {
    console.log('claimJudgeCli: dry run (no --confirm-spend); no model call made.');
    return;
  }

  const registry = loadModelRegistry(path.resolve(arg('repo-root') ?? process.cwd()));
  const key = apiKeyFor(registry, model);
  const maxUsd = spendCap(registry, model);
  const client = createAIClient({ fetch: globalThis.fetch, resolveApiKey: () => key, onRetryLog: (m) => console.warn(`WARN ${m}`) }, registry);
  const call: JudgeCall = async (req) => {
    const r = await client.generateText(req.user, req.model, { temperature: 0, jsonMode: true, systemMessage: req.system, maxTokens: 8192, ...(maxUsd !== undefined ? { maxCostUsd: maxUsd } : {}) });
    return r.text;
  };

  const { cache, save } = fileCache(arg('cache'));
  const overCap = (): boolean => maxUsd !== undefined && client.getCostSummary().accumulatedCostUsd >= maxUsd;
  let result;
  try {
    result = await judgeGateItems(items, { model, call, cache, shouldStop: overCap, onBatch: save });
  } finally {
    save();
  }
  const stopped = Object.values(result.detail).filter((d) => d.verdict === 'error' && d.reason === STOPPED_REASON).length;
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'verdicts.json'), JSON.stringify(result.verdicts, null, 1));
  fs.writeFileSync(path.join(outDir, 'verdicts-detail.json'), JSON.stringify(result.detail, null, 1));
  const cost = client.getCostSummary();
  console.log(`claimJudgeCli: ${Object.keys(result.verdicts).length} judged, ${result.errors} errors, cost $${cost.accumulatedCostUsd.toFixed(4)} (${cost.unpricedCalls} unpriced calls) -> ${outDir}`);
  if (stopped > 0) {
    console.error(`claimJudgeCli: STOPPED at the --max-usd cap ($${maxUsd}); ${stopped} items not judged. Results so far are written and cached.`);
    process.exitCode = 3;
  }
}

main().catch((e: unknown) => fail((e as Error).stack ?? String(e)));
