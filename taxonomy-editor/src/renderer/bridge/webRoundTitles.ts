// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2294 (t/2252): the web half of `runDebateRoundTitles`. The hosted server owns the pass (POST /api/debates/:id/round-titles, t/2293): it decides
// whether a run is due, runs it on its own usage and key, stores `round_titles` / `round_titles_attempt`, and answers them. This only asks, with the id
// and nothing else, and hands back the stored fields to merge into the open debate. Null: nothing was due, or a run for this debate is already in flight
// (409), or the session is anonymous (403, the route is for owners). Any other failure rejects (the caller WARNs and moves on). Its own file because
// web-bridge.ts is at its line ceiling.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { AppAPI } from './types';

type Post = <T>(path: string, body?: unknown, opts?: { timeoutMs?: number }) => Promise<T>;

interface RoundTitlesAnswer { due?: boolean; stored?: boolean; round_titles?: unknown; round_titles_attempt?: unknown }

/** A model call plus a store: longer than the default mutation timeout. */
export const ROUND_TITLES_TIMEOUT_MS = 120_000;
const QUIET_STATUSES = new Set([403, 409]);

export function webRoundTitles(post: Post): AppAPI['runDebateRoundTitles'] {
  return async (debateId) => {
    let answer: RoundTitlesAnswer;
    try {
      answer = await post<RoundTitlesAnswer>(`/api/debates/${encodeURIComponent(debateId)}/round-titles`, undefined, { timeoutMs: ROUND_TITLES_TIMEOUT_MS });
    } catch (err) {
      const status = (err as { httpStatus?: number })?.httpStatus ?? 0;
      const detail = { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack };
      if (QUIET_STATUSES.has(status)) {
        getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'web-round-titles', level: 'warn', message: `Round titles not run (HTTP ${status}): answering null`, error: detail });
        return null;
      }
      getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'web-round-titles', level: 'error', message: 'Round titles request failed', error: detail });
      throw err;
    }
    if (!answer || answer.round_titles_attempt === undefined) return null;
    return { ...(answer.round_titles ? { round_titles: answer.round_titles } : {}), round_titles_attempt: answer.round_titles_attempt };
  };
}
