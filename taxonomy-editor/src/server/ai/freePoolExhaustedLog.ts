// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3737: one WARN when a free-pool request is refused because the day's limit is used up, so the watch on the live site
 * (t/3736) can see it. At most one line per limit per window; `refusals` counts what each line stands for. No user id,
 * address or prompt text goes in it.
 */

import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { isAnonymousUser } from '../security/userContext.js';
import type { FreePoolBudgetHeadroom } from '../storage/freePoolBudget.js';

export const EXHAUSTED_LOG_WINDOW_MS = 5 * 60_000;
type Limit = 'calls' | 'tokens' | 'unknown';

const lines = new Map<Limit, { at: number; unlogged: number }>();

function whichLimit(h: FreePoolBudgetHeadroom, request: { calls: number; tokens: number }): Limit {
  if (h.callsUsed + request.calls > h.callsCap) return 'calls';
  if (h.tokensCap !== null && h.tokensUsed + request.tokens > h.tokensCap) return 'tokens';
  return 'unknown';
}

/** Note one refusal for a used-up daily limit. `request` is what was asked for, which says which limit refused it. Never throws. */
export async function noteFreePoolExhausted(
  store: { headroom(): Promise<FreePoolBudgetHeadroom> }, request: { calls: number; tokens: number }, resetsAt: string,
): Promise<void> {
  const signedIn = !isAnonymousUser();
  let h: FreePoolBudgetHeadroom | null = null;
  try {
    h = await store.headroom();
  } catch (err) {
    // The line is still written, with the limit unknown.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'free-pool-budget', level: 'warn', message: 'Free-pool headroom unreadable while logging a refusal (t/3737)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  const limit: Limit = h ? whichLimit(h, request) : 'unknown';
  const now = Date.now();
  const last = lines.get(limit);
  if (last && now - last.at < EXHAUSTED_LOG_WINDOW_MS) { last.unlogged += 1; return; }
  lines.set(limit, { at: now, unlogged: 0 });
  const numbers = !h ? {}
    : limit === 'calls' ? { used: h.callsUsed, cap: h.callsCap }
    : limit === 'tokens' ? { used: h.tokensUsed, cap: h.tokensCap }
    : { callsUsed: h.callsUsed, callsCap: h.callsCap, tokensUsed: h.tokensUsed, tokensCap: h.tokensCap };
  const data = { event: 'free-pool-exhausted', limit, ...numbers, signed_in: signedIn, resets_at: resetsAt, refusals: (last?.unlogged ?? 0) + 1 };
  log.api.warn({ component: 'free-pool-budget', ...data }, 'Free-pool daily limit reached: request refused (t/3737)');
  getGlobalRecorder()?.record({ type: 'ai.error', component: 'free-pool-budget', level: 'warn', message: 'Free-pool daily limit reached', data });
}

/** Test seam. */
export function _resetFreePoolExhaustedLogForTest(): void { lines.clear(); }
