// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2687 (t/2380): the web half of `pickDebateLeadImage`. The hosted server decides whether a pick is due, runs it on its own usage and key,
// stores the server-owned fields and answers them. This asks with the id and nothing else. Null means nothing was due, the caller is anonymous,
// the debate is unknown/unavailable, or another pick is already running (409: do not POST again; the stored-image GET is the read path).
// Any other failure rejects; the caller records its non-critical warning and moves on. A separate file because web-bridge.ts is at its line ceiling.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { AppAPI } from './types';

type Post = <T>(path: string, body?: unknown, opts?: { timeoutMs?: number }) => Promise<T>;
interface LeadImageAnswer { lead_image?: unknown; lead_image_attempt?: unknown }

/** The route waits for searches and a model call; use the bridge's extended mutation budget explicitly. */
export const LEAD_IMAGE_PICK_TIMEOUT_MS = 180_000;
const QUIET_STATUSES = new Set([401, 404, 409]);

export function webLeadImagePick(post: Post): AppAPI['pickDebateLeadImage'] {
  return async (debateId) => {
    let answer: LeadImageAnswer | null;
    try {
      answer = await post<LeadImageAnswer | null>(`/api/debates/${encodeURIComponent(debateId)}/lead-image/pick`, undefined, { timeoutMs: LEAD_IMAGE_PICK_TIMEOUT_MS });
    } catch (err) {
      const status = (err as { httpStatus?: number })?.httpStatus ?? 0;
      const detail = { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack };
      if (QUIET_STATUSES.has(status)) {
        getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'web-lead-image-pick', level: 'warn', message: `Lead image pick not run (HTTP ${status}): answering null`, error: detail });
        return null;
      }
      getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'web-lead-image-pick', level: 'error', message: 'Lead image pick request failed', error: detail });
      throw err;
    }
    if (!answer) return null;
    return {
      ...(answer.lead_image !== undefined ? { lead_image: answer.lead_image } : {}),
      ...(answer.lead_image_attempt !== undefined ? { lead_image_attempt: answer.lead_image_attempt } : {}),
    };
  };
}
