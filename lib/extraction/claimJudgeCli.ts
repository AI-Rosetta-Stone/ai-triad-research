// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI for the judge gate (t/1267): items.json -> verdicts.json + verdicts-detail.json, with the REAL model call.
 *
 *   npx tsx lib/extraction/claimJudgeCli.ts --items <items.json> --out-dir <dir> [--model gemini-3.1-pro-preview]
 *        [--cache <cache.json>] [--repo-root <dir>] --confirm-spend
 *
 * A real run spends money and needs the TL's go (t/1269). Without --confirm-spend it only validates the file and
 * prints how many calls it would make. The cache file (optional) lets a re-run cost nothing for unchanged claims.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createAIClient } from '../ai-client/client.js';
import { loadModelRegistry, resolveModel } from '../ai-client/registry.js';
import { batchByWindow, createMemoryJudgeCache, type JudgeCache, type JudgeCall, type JudgeVerdict } from './claimJudge.js';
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
  const { backend } = resolveModel(registry, model);
  const envName = ENV_KEYS[backend];
  const key = envName ? process.env[envName] : undefined;
  if (!key) fail(`no API key for backend ${backend}: set ${envName ?? 'its key variable'}`);
  const client = createAIClient({ fetch: globalThis.fetch, resolveApiKey: () => key, onRetryLog: (m) => console.warn(`WARN ${m}`) }, registry);
  const call: JudgeCall = async (req) => {
    const r = await client.generateText(req.user, req.model, { temperature: 0, jsonMode: true, systemMessage: req.system, maxTokens: 8192 });
    return r.text;
  };

  const { cache, save } = fileCache(arg('cache'));
  const result = await judgeGateItems(items, { model, call, cache });
  save();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'verdicts.json'), JSON.stringify(result.verdicts, null, 1));
  fs.writeFileSync(path.join(outDir, 'verdicts-detail.json'), JSON.stringify(result.detail, null, 1));
  const cost = client.getCostSummary();
  console.log(`claimJudgeCli: ${Object.keys(result.verdicts).length} judged, ${result.errors} errors, cost $${cost.accumulatedCostUsd.toFixed(4)} (${cost.unpricedCalls} unpriced calls) -> ${outDir}`);
}

main().catch((e: unknown) => fail((e as Error).stack ?? String(e)));
