// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2279: the real collaborators of the hosted lead image trigger (leadImageTrigger.ts), in one place so server.ts only creates it.
 *  - the stored debate and its write are fileIO's, for the CURRENT request's storage user (the pick runs inside the request's context, which
 *    survives the response: AsyncLocalStorage follows the continuation);
 *  - the fetch is lib/url-fetch's SSRF-guarded `fetchUrlForPromptBinary` (every hop validated, IP pinned, a byte cap while streaming);
 *  - the store is ServerStorage's `storeOwnDebateLeadImage` (pattern-checked name, 2 MB and 2400 px caps, signature checked before the write);
 *  - the per-user limit is the shared generic window limiter: 10 due picks per user per hour (a debate is picked once, so a user needs few).
 * Not on a local deployment: the desktop app picks in its own main process (t/2278).
 */

import { pickLeadImageWithPhrases } from '../../../lib/debate/leadImagePickWithPhrases.js';
import { fetchUrlForPromptBinary } from '../../../lib/url-fetch/fetchUrlForPrompt.js';
import { isLocalDeployment } from './config.js';
import { log } from './logger.js';
import { checkRate } from './security/rateLimiter.js';
import { getStorageUserId, isAnonymousUser } from './security/userContext.js';
import * as fileIO from './storage/fileIO.js';
import { storeOwnDebateLeadImage } from './storage/debateLeadImage.js';
import { leadImageQueryBudget } from './ai/leadImageQueryBudget.js';
import { pickWithPhraseBudget } from './ai/leadImageQueryPick.js';
import { planLeadImageQuery, buildPhraseCallDeps } from './ai/leadImageQueryPhrasing.js';
import { getConfig } from './runtimeConfig.js';
import { createLeadImageTrigger, leadImageFetchOver, type LeadImageTrigger } from './leadImageTrigger.js';

/** Due picks one user may start per hour. */
export const LEAD_IMAGE_PICKS_PER_USER_PER_HOUR = 10;

/** Picks that may run at once on one process, across all users (t/2286 item 4). Each is one search plus one image download, so a handful is plenty. */
export const LEAD_IMAGE_MAX_CONCURRENT_PICKS = 4;

export function createHostedLeadImageTrigger(): LeadImageTrigger {
  return createLeadImageTrigger({
    enabled: () => !isLocalDeployment(),
    isAnonymous: isAnonymousUser,
    userId: getStorageUserId,
    loadStored: async (debateId) => {
      try { return await fileIO.loadDebateSession(debateId) as Record<string, unknown> & { _saveVersion?: number }; } catch (err) {
        log.server.warn({ component: 'lead-image', debateId, code: (err as { code?: unknown } | null)?.code }, 'Lead image: the stored debate could not be read; no pick for it (a debate that is not stored is not picked for)');
        return null;
      }
    },
    allow: (userId) => checkRate(`lead-image-pick:${userId}`, LEAD_IMAGE_PICKS_PER_USER_PER_HOUR, 3_600_000).allowed,
    fetch: leadImageFetchOver(fetchUrlForPromptBinary as never),
    storeFor: (debateId) => ({
      write: async (_blobKey, bytes, meta) => { await storeOwnDebateLeadImage(debateId, { bytes, contentType: meta.contentType, width: meta.width, height: meta.height }); },
    }),
    // t/2364 (PI D-188): the title cascade first; only when it finds nothing, ONE capped phrase call, behind its own daily budget (ai/leadImageQueryPick.ts).
    pick: (pickDeps, input) => pickWithPhraseBudget({
      userId: getStorageUserId,
      limits: () => getConfig().leadImageQuery,
      plan: planLeadImageQuery,
      admit: (id, limits, now) => leadImageQueryBudget.admit(id, limits, now),
      settle: (reservation, actual, failed) => leadImageQueryBudget.settle(reservation, actual, failed),
      buildPhrasing: buildPhraseCallDeps,
      pickWith: pickLeadImageWithPhrases,
      warn: (message) => log.server.warn({ component: 'lead-image' }, message),
    }, pickDeps, input),
    saveFields: (debateId, fields, expectedVersion) => fileIO.saveServerOwnedFields(debateId, fields, expectedVersion),
    warn: (message) => log.server.warn({ component: 'lead-image' }, message),
    maxConcurrent: LEAD_IMAGE_MAX_CONCURRENT_PICKS,
  });
}
