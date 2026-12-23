// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1142 (Cohesion P1-1): registry lookup (usage name -> model id -> pricing) and the Phase 1 budget guard.
// No model id and no price appears in this file: both come from the registry (ai-usages.json UsageID entries resolve to a model id,
// ai-models.json `pricing` is keyed by that id, USD per 1M tokens). The ledger is an append-only JSONL file; every line is flushed to disk
// before the model call it guards, so a crash mid-run leaves a `reserved` line that still counts (at its estimate) toward the cap.

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_OUT_DIR, TOOL_DIR, actionableError, readJson } from './util.mjs';

export const PHASE1_CAP_USD = 20; // PI t/1130#6, TL t/1130#7
export const DEFAULT_REGISTRY_DIR = path.resolve(TOOL_DIR, '..', '..', '..');
export const DEFAULT_LEDGER_PATH = path.join(DEFAULT_OUT_DIR, 'ledger.jsonl');
export const BUDGET_STOP_CODE = 'COHESION_BUDGET_STOP';
export const INVALID_BUDGET_CODE = 'COHESION_INVALID_BUDGET';

/** A cap is valid only as a finite number with 0 < cap <= PHASE1_CAP_USD: it may lower the Phase 1 cap, never raise it, and never falls back. */
export function assertValidCap(cap) {
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > PHASE1_CAP_USD) {
    const err = actionableError({ goal: 'Set the Phase 1 budget cap', problem: `cap ${JSON.stringify(cap)} is not a finite number with 0 < cap <= ${PHASE1_CAP_USD}`, location: 'operations/devops/cohesion/budget.mjs', nextSteps: [`Use a cap between 0 and ${PHASE1_CAP_USD} exclusive of 0 (only the PI can raise ${PHASE1_CAP_USD}, t/1130#6)`, 'Omit --cap to use the Phase 1 cap'] });
    err.code = INVALID_BUDGET_CODE;
    throw err;
  }
  return cap;
}
const LOC = 'operations/devops/cohesion/budget.mjs';

/** Loads the registry. `dir` holds ai-models.json and ai-usages.json (usages may also sit under `usages` in the models file). */
export function loadRegistry(dir = process.env.COHESION_REGISTRY_DIR ?? DEFAULT_REGISTRY_DIR) {
  const models = readJson(path.join(dir, 'ai-models.json'), 'Load the model registry');
  const usagesFile = path.join(dir, 'ai-usages.json');
  const usages = fs.existsSync(usagesFile) ? readJson(usagesFile, 'Load the usage registry') : (models.usages ?? {});
  return { models, usages, dir };
}

/**
 * Usage name -> { usage, modelId, pricing, maxTokens }. Follows `_extends`; the model is the usage's `model`, else the backend default
 * named by the usage's `backend`. Pricing is looked up by model id, then by the registry entry's apiModelId.
 */
export function resolveUsage(registry, name) {
  const fail = (problem, nextSteps) => actionableError({ goal: `Resolve the usage "${name}" through the registry`, problem, location: registry.dir ?? LOC, nextSteps });
  const merged = {};
  const chain = [];
  for (let n = name; n; n = registry.usages[n]?._extends) {
    if (chain.includes(n)) throw fail(`_extends cycle at "${n}"`, ['Fix the usage registry']);
    if (!registry.usages[n]) throw fail(`no usage named "${n}"`, ['Add the usage to ai-usages.json (t/1143 adds cohesion-judge-local, -small, -mid, -top)', 'Pass --usage with a name that exists']);
    chain.push(n);
  }
  for (const n of chain.reverse()) Object.assign(merged, registry.usages[n]);
  const modelId = merged.model ?? registry.models.defaults?.[merged.backend];
  if (!modelId) throw fail(`usage "${name}" names no model`, ['Set "model" on the usage in ai-usages.json']);
  const entry = (registry.models.models ?? []).find?.((m) => m.id === modelId) ?? null;
  const price = registry.models.pricing?.[modelId] ?? (entry ? registry.models.pricing?.[entry.apiModelId] : undefined);
  if (!price || typeof price.inputPer1M !== 'number' || typeof price.outputPer1M !== 'number') {
    throw fail(`no pricing for model "${modelId}"`, ['Add a pricing entry (inputPer1M, outputPer1M, cachedInputPer1M) for the model in ai-models.json', 'A run is never made without a price: the budget guard cannot estimate it']);
  }
  const pricing = { inputPer1M: price.inputPer1M, outputPer1M: price.outputPer1M, cachedInputPer1M: price.cachedInputPer1M ?? price.inputPer1M };
  return { name, usage: merged, modelId, backend: entry?.backend ?? null, apiModelId: entry?.apiModelId ?? modelId, pricing, maxTokens: merged.maxTokens ?? null };
}

const round9 = (x) => Math.round(x * 1e9) / 1e9;

/** USD for a token count. `inputTokens` is the TOTAL input; `cachedInputTokens` of it is billed at the cached rate. */
export function priceTokens(pricing, { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0 }) {
  const cached = Math.min(cachedInputTokens, inputTokens);
  return round9(((inputTokens - cached) * pricing.inputPer1M + cached * pricing.cachedInputPer1M + outputTokens * pricing.outputPer1M) / 1e6);
}

/** Upper bound before the call: all input at the full rate (no cache credit) plus every allowed output token. */
export const estimateCost = (pricing, { inputTokens, maxOutputTokens }) => priceTokens(pricing, { inputTokens, outputTokens: maxOutputTokens });
export const estimateTokens = (text) => Math.ceil(text.length / 3); // 3 chars/token over-counts source (about 4), so the guard errs high

/**
 * The ledger. One JSON line per event: { runId, status: 'reserved'|'done'|'error', ... }. A run's cost is its `done` actual, else its
 * reservation (a crashed or failed call is charged at its estimate: pessimistic on purpose).
 */
export class Ledger {
  constructor(file = DEFAULT_LEDGER_PATH, { warn = () => {} } = {}) { this.file = file; this.warn = warn; this.seq = 0; }

  append(entry) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = fs.openSync(this.file, 'a');
    try { fs.writeSync(fd, `${JSON.stringify(entry)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }

  entries() {
    if (!fs.existsSync(this.file)) return [];
    const out = [];
    fs.readFileSync(this.file, 'utf8').split('\n').forEach((line, i) => {
      if (!line.trim()) return;
      try { out.push(JSON.parse(line)); } catch { this.warn(`ledger ${this.file} line ${i + 1} is not valid JSON (a crash mid-write?): skipped`); }
    });
    return out;
  }

  /** Cumulative USD across all runs in the file. */
  total() {
    const byRun = new Map();
    for (const e of this.entries()) {
      const cur = byRun.get(e.runId);
      if (e.status === 'done') byRun.set(e.runId, e.costUsd);
      else if (cur === undefined) byRun.set(e.runId, e.estimateUsd ?? e.costUsd ?? 0);
    }
    return round9([...byRun.values()].reduce((a, b) => a + b, 0));
  }

  /**
   * Before a model call: refuses when total + estimate would cross the cap (throws an ActionableError with code BUDGET_STOP_CODE; the
   * caller stops and reports, it never asks). Otherwise writes the reservation and returns a handle to settle after the call.
   */
  reserve({ cap = PHASE1_CAP_USD, estimateUsd, label = {} }) {
    assertValidCap(cap);
    if (typeof estimateUsd !== 'number' || !Number.isFinite(estimateUsd) || estimateUsd < 0) {
      const err = actionableError({ goal: 'Reserve budget for a model call', problem: `estimate ${JSON.stringify(estimateUsd)} is not a finite number >= 0`, location: this.file, nextSteps: ['Check the usage maxTokens and the pricing in the registry', 'No call is made and nothing is written to the ledger'] });
      err.code = INVALID_BUDGET_CODE;
      throw err;
    }
    const spent = this.total();
    if (round9(spent + estimateUsd) > cap) {
      const err = actionableError({
        goal: `Make a model call for Phase 1 (cap $${cap} cumulative)`,
        problem: `refused: $${spent.toFixed(4)} already spent plus an estimated $${estimateUsd.toFixed(4)} for this call would cross the $${cap} cap`,
        location: this.file,
        nextSteps: ['Stop: the guard reports and does not ask', 'Report the spend per tier to the Tech Lead; only the PI can raise the cap (t/1130#6)'],
      });
      err.code = BUDGET_STOP_CODE; err.spentUsd = spent; err.estimateUsd = estimateUsd; err.capUsd = cap;
      throw err;
    }
    const runId = `${Date.now().toString(36)}-${process.pid}-${++this.seq}`;
    this.append({ runId, status: 'reserved', at: new Date().toISOString(), estimateUsd, ...label });
    return {
      runId,
      done: ({ inputTokens, cachedInputTokens = 0, outputTokens }, pricing) => {
        const costUsd = priceTokens(pricing, { inputTokens, cachedInputTokens, outputTokens });
        this.append({ runId, status: 'done', at: new Date().toISOString(), inputTokens, cachedInputTokens, outputTokens, costUsd, ...label });
        return costUsd;
      },
      error: (message) => this.append({ runId, status: 'error', at: new Date().toISOString(), estimateUsd, message, ...label }),
    };
  }
}

export const isBudgetStop = (err) => err?.code === BUDGET_STOP_CODE;
