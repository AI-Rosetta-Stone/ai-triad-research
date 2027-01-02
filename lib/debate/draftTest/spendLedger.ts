// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Node-only: the cost of each paid call of a command-line draft run, and the cap that stops it (t/3810).

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { ExtendedAIAdapter, GenerateOptions } from '../aiAdapter.js';
import type { TokenUsage } from '../../ai-client/types.js';
import { draftCacheMarks } from './cacheMarks.js';
import { DRAFT_TEMPERATURE } from './host.js';

/** A token is taken as this many characters, fewer than measured (3.1), so an estimate is high. */
const CHARS_PER_TOKEN = 2.5;
/** The most output a call is assumed to make when deciding whether to send it, and what a failed call is charged. */
const WORST_OUTPUT_TOKENS = 16_384;

/** A reply's token counts and, when the provider says, the model that answered. */
type Used = { inputTokens: number; outputTokens: number; cachedTokens?: number; cacheWriteTokens?: number; served?: string };

/** What a reply cost, from all its counts: Claude's input count leaves the stored and re-read text out (t/4017). */
const counts = (u: Used): TokenUsage => ({ promptTokens: u.inputTokens, completionTokens: u.outputTokens, cachedTokens: u.cachedTokens, cacheWriteTokens: u.cacheWriteTokens });

export function spendLedger(file: string, cap: number | undefined, price: (model: string, usage: TokenUsage, served?: string) => number | undefined) {
  let total = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).reduce((sum, line) => sum + (JSON.parse(line) as { usd: number }).usd, 0)
    : 0;
  const worst = (model: string, prompt: string, maxTokens = 0): number | undefined => {
    const input = Math.ceil(prompt.length / CHARS_PER_TOKEN);
    const completionTokens = Math.max(WORST_OUTPUT_TOKENS, maxTokens);
    const plain = price(model, { promptTokens: input, completionTokens });
    // A marked prompt may be stored whole, which Claude charges above the input price (t/4017).
    if (plain === undefined || draftCacheMarks(prompt).length === 0) return plain;
    return Math.max(plain, price(model, { promptTokens: 0, cacheWriteTokens: input, completionTokens }) ?? 0);
  };

  return {
    spent: (): number => total,
    /** Why this prompt must not be sent to this model, if it must not. */
    refuses(model: string, prompt: string, maxTokens?: number): string | undefined {
      if (cap === undefined) return undefined;
      const next = worst(model, prompt, maxTokens);
      if (next === undefined) return 'Not sent: the model has no price in ai-models.json, so the cap cannot be kept.';
      if (total + next > cap) return `Not sent: $${total.toFixed(4)} spent, and this call could cost $${next.toFixed(4)}, past the cap of $${cap}.`;
      return undefined;
    },
    /**
     * A call that was sent and has no token counts (it failed) is charged the worst case: the provider may still bill
     * it. One that failed before anything was sent (`sent` false) costs nothing.
     */
    record(
      call: object, model: string, prompt: string, used: Used | undefined,
      { maxTokens, sent = true }: { maxTokens?: number; sent?: boolean } = {},
    ): void {
      const usd = (used ? price(model, counts(used), used.served) : sent ? worst(model, prompt, maxTokens) : 0) ?? 0;
      total += usd;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ ...call, model, ...used, usd, failed: used ? undefined : true, sent: sent ? undefined : false, at: new Date().toISOString() })}\n`);
    },
  };
}

/** One call to the named model, refused if it could pass the cap, and written to the ledger whether it succeeds or not. */
export async function paidReply(
  prompt: string, model: string, adapter: Pick<ExtendedAIAdapter, 'generateText' | 'usageTotals'>,
  ledger: ReturnType<typeof spendLedger>, stop: AbortController, call: object, maxTokens?: number,
  limits?: Pick<GenerateOptions, 'timeoutMs' | 'retryTimeout'>,
): Promise<string> {
  const refusal = ledger.refuses(model, prompt, maxTokens);
  if (refusal) {
    console.error(refusal);
    stop.abort();
    throw new ActionableError({ goal: 'Run parts of a draft', problem: refusal, location: 'lib/debate/draftTest/spendLedger.ts', nextSteps: ['Raise --cap or run fewer parts.'] });
  }
  // Requests actually made: a call with no key, say, fails without making one.
  const requests = (): number | undefined => adapter.usageTotals?.().reduce((sum, row) => sum + row.calls, 0);
  const before = requests();
  let used: Used | undefined;
  try {
    // Only the named model: a fallback model may belong to a company the author did not keep.
    return await adapter.generateText(prompt, model, { noFallback: true, temperature: DRAFT_TEMPERATURE, maxTokens, ...limits, cachePrefixEnds: draftCacheMarks(prompt), onUsage: u => { used = u; } });
  } finally {
    ledger.record(call, model, prompt, used, { maxTokens, sent: before === undefined || requests() !== before });
  }
}
