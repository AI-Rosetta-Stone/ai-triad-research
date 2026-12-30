// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Node-only: the cost of each paid call of a command-line draft run, and the cap that stops it (t/3810).

import fs from 'node:fs';
import path from 'node:path';

/** A token is taken as this many characters, fewer than measured (3.1), so an estimate is high. */
const CHARS_PER_TOKEN = 2.5;
/** The most output a call is assumed to make when deciding whether to send it, and what a failed call is charged. */
const WORST_OUTPUT_TOKENS = 16_384;

export function spendLedger(file: string, cap: number | undefined, price: (tokensIn: number, tokensOut: number) => number | undefined) {
  let total = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).reduce((sum, line) => sum + (JSON.parse(line) as { usd: number }).usd, 0)
    : 0;
  const worst = (prompt: string, maxTokens = 0): number | undefined =>
    price(Math.ceil(prompt.length / CHARS_PER_TOKEN), Math.max(WORST_OUTPUT_TOKENS, maxTokens));

  return {
    spent: (): number => total,
    /** Why this prompt must not be sent, if it must not. */
    refuses(prompt: string, maxTokens?: number): string | undefined {
      if (cap === undefined) return undefined;
      const next = worst(prompt, maxTokens);
      if (next === undefined) return 'Not sent: the model has no price in ai-models.json, so the cap cannot be kept.';
      if (total + next > cap) return `Not sent: $${total.toFixed(4)} spent, and this call could cost $${next.toFixed(4)}, past the cap of $${cap}.`;
      return undefined;
    },
    /** A call with no token counts (it failed) is charged the worst case: the provider may still bill it. */
    record(call: object, prompt: string, used: { inputTokens: number; outputTokens: number } | undefined, maxTokens?: number): void {
      const usd = (used ? price(used.inputTokens, used.outputTokens) : worst(prompt, maxTokens)) ?? 0;
      total += usd;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ ...call, ...used, usd, failed: used ? undefined : true, at: new Date().toISOString() })}\n`);
    },
  };
}
