// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2293: the collaborators of the hosted round titles route (routes/roundTitles.ts), and their real implementations. They live here, not in the
 * route file, because the trusted write of the server-owned fields (saveServerOwnedFields) is imported by NO route file (debateStoreServerOwned.test.ts):
 * a route handles a client body, and this one never writes one.
 */

import type { RoundTitleEntry } from '../../../lib/debate/roundTitles.js';
import { log } from './logger.js';
import { getConfig } from './runtimeConfig.js';
import { isHostedAnonymousRequest, getStorageUserId } from './security/userContext.js';
import * as fileIO from './storage/fileIO.js';
import { roundTitlesBudget } from './ai/roundTitlesBudget.js';
import { planRoundTitles, runRoundTitlesPass, type RoundTitlesPlan, type RoundTitlesPassOutput } from './ai/roundTitlesPass.js';

export type Stored = Record<string, unknown> & { _saveVersion?: number };

export interface RoundTitlesDeps {
  isAnonymous: () => boolean;
  userId: () => string;
  /** The caller's stored debate, or null when there is none. */
  loadStored: (debateId: string) => Promise<Stored | null>;
  plan: (input: { topic: string; transcript: readonly RoundTitleEntry[] }) => RoundTitlesPlan;
  run: (input: { topic: string; transcript: readonly RoundTitleEntry[] }, plan: RoundTitlesPlan, apiKey?: string) => Promise<RoundTitlesPassOutput>;
  admit: typeof roundTitlesBudget.admit;
  settle: typeof roundTitlesBudget.settle;
  limits: () => { perUserPerDay: number; dailyUsdCap: number };
  /** The trusted write of the server-owned fields only (ServerStorage's saveServerOwnedFields), at the version the debate was read at. Rejects with `version_conflict` (409) on a lost race. */
  saveFields: (debateId: string, fields: Record<string, unknown>, expectedVersion: number) => Promise<unknown>;
  now: () => Date;
}

export function createProductionRoundTitlesDeps(): RoundTitlesDeps {
  return {
    isAnonymous: isHostedAnonymousRequest,
    userId: getStorageUserId,
    loadStored: async (debateId) => {
      try { return await fileIO.loadDebateSession(debateId) as Stored; } catch (err) {
        log.api.warn({ component: 'round-titles', code: (err as { code?: unknown } | null)?.code }, 'Round titles: the stored debate could not be read; no run (a debate that is not stored is not asked for)');
        return null;
      }
    },
    plan: planRoundTitles,
    run: runRoundTitlesPass,
    admit: (id, limits, now) => roundTitlesBudget.admit(id, limits, now),
    settle: (reservation, actual, failed) => roundTitlesBudget.settle(reservation, actual, failed),
    limits: () => getConfig().roundTitles,
    saveFields: (debateId, fields, expectedVersion) => fileIO.saveServerOwnedFields(debateId, fields, expectedVersion),
    now: () => new Date(),
  };
}
