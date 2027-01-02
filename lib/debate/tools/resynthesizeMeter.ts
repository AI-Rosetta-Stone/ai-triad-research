// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2430 (TL p/32#922, CL p/183#311): METERED spend for `resynthesizeSaved.ts`. Per model call it records the tokens the provider reported and prices them from the
 * registry (`ai-models.json` pricing), so the run record says what was spent, not only the worst case.
 *
 *  - Tokens: the provider result's `usage` (prompt, completion, cached) and, for Gemini, `diagnostics.thoughtsTokenCount` (thinking). The completion count is the whole
 *    billed output, thinking included (t/3615), so the metered cost prices it alone at the output rate. The thinking share is recorded beside it, `null` when not reported.
 *  - A call whose provider reported no usable usage (or whose model has no pricing entry) is counted at its WORST case, with a WARN, and marked `worst-case`: it is
 *    never counted as free. The run's total is the sum of both kinds.
 */

import { resolvePricingKey, type ModelRegistry } from '../../ai-client/registry.js';
import { replyCost } from '../servedCost.js';

type Warn = (message: string) => void;

/** What the tool reads from a provider result. */
export interface MeterableResult {
  usage?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number; cacheWriteTokens?: number };
  diagnostics?: { thoughtsTokenCount?: number };
  providerReportedModel?: string;
}

export interface CallUsage {
  /** The synthesis phase (1 to 3) read from the call's label; null when the label names none. */
  phase: number | null;
  label: string;
  promptTokens: number | null;
  /** All billed output, thinking included. */
  completionTokens: number | null;
  /** The part of `completionTokens` that was Gemini's thinking; null when the provider did not report them. */
  thinkingTokens: number | null;
  cachedTokens: number | null;
  /** Claude only: the input it stored for re-use, which its prompt count leaves out (t/4017). */
  cacheWriteTokens: number | null;
  costUsd: number;
  source: 'metered' | 'worst-case';
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

export const phaseOf = (label: string): number | null => {
  const m = /Phase (\d)/.exec(label);
  return m ? Number(m[1]) : null;
};

/** One call's usage record: metered when the provider reported usage and the model is priced, else the worst case with a WARN. */
export function meterCall(registry: ModelRegistry, model: string, label: string, res: MeterableResult, worstCaseUsd: number, warn: Warn): CallUsage {
  const promptTokens = count(res.usage?.promptTokens);
  const completionTokens = count(res.usage?.completionTokens);
  const thinkingTokens = count(res.diagnostics?.thoughtsTokenCount);
  const cachedTokens = count(res.usage?.cachedTokens);
  const cacheWriteTokens = count(res.usage?.cacheWriteTokens);
  const base = { phase: phaseOf(label), label, promptTokens, completionTokens, thinkingTokens, cachedTokens, cacheWriteTokens };
  const priced = promptTokens !== null && completionTokens !== null
    ? replyCost(registry, model, res.providerReportedModel, { promptTokens, completionTokens, ...(cachedTokens !== null ? { cachedTokens } : {}), ...(cacheWriteTokens !== null ? { cacheWriteTokens } : {}) })
    : undefined;
  const metered = priced?.estimatedUsd;
  // An Azure reply from a model with no price (t/3912): not metered, and counted at the highest Azure price.
  if (metered === undefined && priced && priced.limitUsd > 0) {
    warn(`${label}: answered by ${res.providerReportedModel}, which has no price; this call is counted at the highest Azure price ($${priced.limitUsd.toFixed(5)})`);
    return { ...base, costUsd: priced.limitUsd, source: 'worst-case' };
  }
  if (metered === undefined) {
    warn(`${label}: the provider reported no usable usage or the model has no pricing entry; this call is counted at its worst case ($${worstCaseUsd.toFixed(5)})`);
    return { ...base, costUsd: worstCaseUsd, source: 'worst-case' };
  }
  return { ...base, costUsd: metered, source: 'metered' };
}

export interface UsageTotals {
  calls: number;
  meteredCalls: number;
  worstCaseCalls: number;
  promptTokens: number;
  completionTokens: number;
  /** Null when no call reported thinking tokens. */
  thinkingTokens: number | null;
  /** The spend the cap is checked against: metered calls at their metered cost plus worst-case calls at their worst case. */
  spentUsd: number;
  /** The metered calls only. */
  meteredUsd: number;
}

export function totalsOf(usage: readonly CallUsage[]): UsageTotals {
  const metered = usage.filter(u => u.source === 'metered');
  const thinking = usage.map(u => u.thinkingTokens).filter((t): t is number => t !== null);
  return {
    calls: usage.length,
    meteredCalls: metered.length,
    worstCaseCalls: usage.length - metered.length,
    promptTokens: usage.reduce((s, u) => s + (u.promptTokens ?? 0), 0),
    completionTokens: usage.reduce((s, u) => s + (u.completionTokens ?? 0), 0),
    thinkingTokens: thinking.length > 0 ? thinking.reduce((s, t) => s + t, 0) : null,
    spentUsd: usage.reduce((s, u) => s + u.costUsd, 0),
    meteredUsd: metered.reduce((s, u) => s + u.costUsd, 0),
  };
}

/** The cap test of a live run: true when the metered spend so far plus the worst case of the call about to be made would pass `--cap-usd` (equal does not pass), so no call is made. */
export const wouldPassCap = (spentUsd: number, worstCaseUsd: number, capUsd: number): boolean => spentUsd + worstCaseUsd > capUsd;

/** Says which prices were used (the registry key and rates), for the run record. */
export function priceSource(registry: ModelRegistry, model: string): string {
  const key = resolvePricingKey(registry, model);
  const p = key ? registry.pricing?.[key] : undefined;
  return key && p ? `ai-models.json pricing["${key}"]: $${p.inputPer1M}/1M input, $${p.outputPer1M}/1M output (output includes thinking tokens)` : 'none: the model has no pricing entry, so every call is counted at its worst case';
}
