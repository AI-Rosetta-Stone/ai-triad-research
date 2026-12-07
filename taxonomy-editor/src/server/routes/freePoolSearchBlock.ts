// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1496 (t/1494): the free pool gets no grounded web search in a debate (the t/3230 seed comment's "no fact-check search"
// item). Its own module so the many tests that mock routes/generationContext.ts with a fixed export list stay valid.

import type http from 'http';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

/** t/1496 (t/1494; the t/3230 seed comment's "no fact-check search" item): a debate call that asks for the grounded web search
 *  (the fact-check step; `search: true` with a debateId) is refused for the free pool. That search is the expensive, 429-prone
 *  call in the t/3230 incident. The renderer's two fact-check callers (synthesisSlice, argumentNetwork) already catch a failed
 *  search, show "Web search unavailable" and judge the claim from the debate's own data, so the visible effect for a guest is
 *  that warning and a fact-check without web evidence. Debate rounds, signed-in tiers and non-debate free calls are untouched.
 *  Returns true when it has already sent a response. */
export function enforceFreePoolSearchBlock(res: http.ServerResponse, isFree: boolean, debateId: string | undefined, search: boolean | undefined): boolean {
  if (!isFree || !debateId || search !== true) return false;
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'ai-generate', level: 'warn',
    message: 'Free-pool debate web search blocked (t/1496)',
    data: { tier_level: 'free', debateId: debateId.slice(0, 64), reason: 'free-pool-search-blocked' },
  });
  log.api.warn({ component: 'ai-generate', reason: 'free-pool-search-blocked', tier_level: 'free', debateId: debateId.slice(0, 64) }, 'free-pool debate web search blocked (t/1496)');
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: 'Web search is not available without your own API key. The claim is checked against the debate data only.',
    reason: 'free_pool_search_blocked', retryable: false,
  }));
  return true;
}
