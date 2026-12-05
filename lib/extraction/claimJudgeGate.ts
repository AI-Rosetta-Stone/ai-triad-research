// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Gate-harness adapter for the faithfulness judge (t/1267): turns the items.json that Comp-Linguist's
 * `gate.py make` writes into judge input and the judge's outcomes into verdicts.json / verdicts-detail.json.
 * Pure of any provider; the CLI (claimJudgeCli.ts) supplies the real call.
 *
 * Contract (CL p/215#15): items.json is { mutations, paraphrases, skipped }. Each mutation or paraphrase has
 * id, type, claim, original, evidence [{id, text, referent?}], window, expected ('fail' | 'accept').
 * verdicts.json maps item id to 'accept' | 'fail'; an item whose outcome is an error is LEFT OUT (the scorer counts
 * it unjudged). verdicts-detail.json carries the label and reason per item.
 */

import { ActionableError } from '../debate/errors.js';
import { judgeClaims, type EvidenceItem, type JudgeDeps, type JudgeClaim } from './claimJudge.js';

export interface GateItem {
  id: string;
  type: string;
  claim: string;
  original?: string;
  evidence: EvidenceItem[];
  window: string;
  expected: 'fail' | 'accept';
}

export interface GateItemsFile {
  mutations: GateItem[];
  paraphrases: GateItem[];
  skipped?: unknown;
}

export type DetailEntry =
  | { verdict: 'accept'; cached: boolean }
  | { verdict: 'fail'; label: string; reason: string; cached: boolean }
  | { verdict: 'error'; reason: string };

export interface GateResult {
  /** item id -> 'accept' | 'fail'; error items are absent. */
  verdicts: Record<string, 'accept' | 'fail'>;
  detail: Record<string, DetailEntry>;
  errors: number;
}

const itemsError = (problem: string): ActionableError =>
  new ActionableError({
    goal: 'Read the judge gate items file',
    problem,
    location: 'claimJudgeGate.gateItemsOf',
    nextSteps: ['Regenerate items.json with gate.py make', 'Check the file against the contract in this file header'],
  });

/** Items from the file, mutations then paraphrases. Throws a plain message on a malformed file. */
export function gateItemsOf(file: unknown): GateItem[] {
  const f = file as Partial<GateItemsFile> | null;
  if (!f || !Array.isArray(f.mutations) || !Array.isArray(f.paraphrases)) {
    throw itemsError('items.json must be an object with arrays "mutations" and "paraphrases"');
  }
  const items = [...f.mutations, ...f.paraphrases];
  const seen = new Set<string>();
  for (const it of items) {
    const ok = it && typeof it.id === 'string' && typeof it.claim === 'string' && typeof it.window === 'string' && Array.isArray(it.evidence);
    if (!ok) throw itemsError(`items.json has a malformed item: ${JSON.stringify(it)?.slice(0, 120)}`);
    if (seen.has(it.id)) throw itemsError(`items.json has a duplicate item id: ${it.id}`);
    seen.add(it.id);
  }
  return items;
}

/** Judge every item in one run (batched by window by the judge) and shape the harness output. */
export async function judgeGateItems(items: readonly GateItem[], deps: JudgeDeps): Promise<GateResult> {
  const claims: JudgeClaim[] = items.map((it) => ({ proposition: it.claim, evidence: it.evidence, windowId: it.window }));
  const outcomes = await judgeClaims(claims, deps);
  const res: GateResult = { verdicts: {}, detail: {}, errors: 0 };
  items.forEach((it, i) => {
    const o = outcomes[i];
    if (o.verdict === 'error') {
      res.errors++;
      res.detail[it.id] = { verdict: 'error', reason: o.reason };
    } else if (o.verdict === 'accept') {
      res.verdicts[it.id] = 'accept';
      res.detail[it.id] = { verdict: 'accept', cached: o.cached };
    } else {
      res.verdicts[it.id] = 'fail';
      res.detail[it.id] = { verdict: 'fail', label: o.label, reason: o.reason, cached: o.cached };
    }
  });
  return res;
}
