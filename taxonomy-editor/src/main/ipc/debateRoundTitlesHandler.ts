// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2292 (t/2252): the 'run-debate-round-titles' IPC channel, the desktop trigger of the round-titles pass. The renderer sends ONLY the debate id. Main loads
// the STORED debate, asks roundTitlesInput whether a run is due (a concluding entry, no round_titles, no round_titles_attempt), resolves the
// debate.round-titles usage (model, prices, maxTokens: never in the renderer), runs runRoundTitles, then writes `round_titles` (when produced) and
// `round_titles_attempt` through debateIO.saveServerOwnedFields (a locked re-read that writes only those fields) and answers them, so the renderer can merge them if it is still the same debate.
// Once per debate: an in-flight set refuses a concurrent call, the attempt record (written for every outcome) refuses every later one. A model failure is an
// attempt outcome, never a rejection; an unknown debate id rejects as a read does.

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { roundTitlesInput, runRoundTitles, type RoundTitles, type RoundTitlesAttempt, type RoundTitleEntry, type RoundTitlesInput } from '../../../../lib/debate/roundTitles.js';
import { loadDebateSession, saveServerOwnedFields } from '../debateIO.js';
import { generateViaRoundTitlesUsage, resolveRoundTitlesUsage, type RoundTitlesUsage } from '../roundTitlesUsage.js';
import { trustedHandle } from './trustedHandle.js';

import type { CampSlice } from '../../../../lib/debate/campSlice.js';
export interface RoundTitlesAnswer { round_titles?: RoundTitles; round_titles_attempt: RoundTitlesAttempt }

export interface RoundTitlesDeps {
  load(id: string): Promise<unknown>;
  /** Main's own write of the two server-owned fields (debateIO.saveServerOwnedFields): true when written, false when a record of this pass already existed. */
  writeFields(debateId: string, fields: Record<string, unknown>): Promise<boolean>;
  usage(): RoundTitlesUsage;
  generate: RoundTitlesInput['generate'];
  warn: RoundTitlesInput['warn'];
  now?: () => Date;
}

type StoredDebate = { id: string; topic?: { final?: string }; transcript: readonly RoundTitleEntry[]; round_titles?: unknown; round_titles_attempt?: unknown } & Record<string, unknown>;

const inFlight = new Set<string>();

/** Runs the round titles of debate `debateId` when due; see the header. Exported for the tests; the channel wraps it. */
export async function runDebateRoundTitles(debateId: unknown, deps: RoundTitlesDeps): Promise<RoundTitlesAnswer | null> {
  if (typeof debateId !== 'string') throw new TypeError(`runDebateRoundTitles: the debate id must be a string, got ${typeof debateId}`);
  if (inFlight.has(debateId)) return null;
  inFlight.add(debateId);
  try {
    const input = roundTitlesInput(await deps.load(debateId) as StoredDebate);
    if (!input || input.debateId !== debateId) return null;
    const usage = deps.usage();
    const result = await runRoundTitles({
      topic: input.topic, transcript: input.transcript, model: usage.model, pricing: usage.pricing, maxTokens: usage.maxTokens,
      generate: deps.generate, warn: deps.warn, ...(deps.now ? { now: deps.now } : {}),
    });
    // The write re-reads the stored debate under the write lock and skips when a record appeared while the pass ran; only our two fields are written.
    const fields: Record<string, unknown> = { round_titles_attempt: result.round_titles_attempt, ...(result.round_titles ? { round_titles: result.round_titles } : {}) };
    if (!await deps.writeFields(debateId, fields)) return null;
    return { ...(result.round_titles ? { round_titles: result.round_titles } : {}), round_titles_attempt: result.round_titles_attempt };
  } finally {
    inFlight.delete(debateId);
  }
}

const warn: RoundTitlesDeps['warn'] = (operation, error, recovery) => {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-round-titles', level: 'warn',
    message: `${operation}: ${error instanceof Error ? error.message : String(error)}; ${recovery}`,
  });
};

/** @param ctx The topic these handlers serve (t/2778): the round-titles save passes it to the harvest on save. */
export function registerDebateRoundTitlesHandler(ctx: CampSlice): void {
  trustedHandle('run-debate-round-titles', (_event, debateId: unknown) => runDebateRoundTitles(debateId, {
    load: loadDebateSession, writeFields: (id, fields) => saveServerOwnedFields(id, fields, 'run-debate-round-titles', ctx),
    usage: resolveRoundTitlesUsage, generate: generateViaRoundTitlesUsage, warn,
  }));
}
