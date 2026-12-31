// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2284 (t/2243): the renderer's trigger of the lead-image pick. Once per debate, after its first synthesis is saved, and only when the
// debate has neither `lead_image` nor `lead_image_attempt`, this asks main/the server to pick and store one (`api.pickDebateLeadImage`,
// which takes the debate id and nothing else) and merges the answer into the in-memory debate, so the next save carries both fields
// (the full-object desktop save would otherwise drop them). Fire and forget: it never blocks or fails the synthesis; a failure is a WARN
// and changes nothing. A published community copy is skipped. Modelled on debateTitleRun.ts.
import { isDraftDebate } from '../../../bridge/draftConfinement';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** Debates this window has already asked for (once per debate); a failed ask is not retried until the debate is reopened. */
const asked = new Set<string>();

/** Test hook. */
export function __resetLeadImageAskedForTests(): void { asked.clear(); }

// t/2610: lib's rule (`leadImagePickInput`/the pick trigger): ANY entry with an object `metadata.synthesis`. Debates carry it on the `concluding` entry, not only on a `synthesis` one.
const hasSynthesis = (debate: any): boolean => Array.isArray(debate?.transcript) && debate.transcript.some((e: any) => typeof e?.metadata?.synthesis === 'object' && e.metadata.synthesis !== null);

/** t/2365: a `fetch-failed` attempt is worth one more try after this long (an outage, not a verdict). `no-match` and `stored` are never re-asked. */
export const FETCH_FAILED_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

/** True for a stored `fetch-failed` attempt older than the retry age; a missing or unreadable timestamp is not stale. */
export function isStaleFetchFailure(attempt: any, now: number): boolean {
  if (attempt?.outcome !== 'fetch-failed') return false;
  const at = typeof attempt.at === 'string' ? Date.parse(attempt.at) : NaN;
  return Number.isFinite(at) && now - at >= FETCH_FAILED_RETRY_AFTER_MS;
}

/**
 * The pick is wanted: this debate is open, is not a community copy, has a synthesis, was not asked for already, and either has neither field yet or
 * (t/2365) has no image and a stale `fetch-failed` attempt. `retryOnly` (the on-open ask) wants only that second case: an old debate that never had
 * an attempt is not picked for on open.
 */
function pickWanted(state: any, debateId: string, retryOnly: boolean, now: number): boolean {
  const debate = state.activeDebate;
  // t/3823: not asked for a draft debate; the call would send it to another company.
  if (state.communityReadOnly || !debate || debate.id !== debateId || isDraftDebate(debate)) return false;
  if (debate.lead_image || !hasSynthesis(debate) || asked.has(debateId)) return false;
  if (debate.lead_image_attempt) return isStaleFetchFailure(debate.lead_image_attempt, now);
  return !retryOnly;
}

/** The debate with the answer merged in: each server-owned field only when the answer carries it (an image-only stored record is valid). */
function mergeAnswer(debate: any, answer: { lead_image?: unknown; lead_image_attempt?: unknown }): any {
  return {
    ...debate,
    ...(answer.lead_image !== undefined ? { lead_image: answer.lead_image } : {}),
    ...(answer.lead_image_attempt !== undefined ? { lead_image_attempt: answer.lead_image_attempt } : {}),
  };
}

/**
 * Ask for the lead image of the active debate and merge the answer. Call without awaiting after the synthesis save. Never throws.
 */
export async function runLeadImagePick(get: () => any, set: (partial: any) => void, debateId: string, opts: { retryOnly?: boolean; now?: number } = {}): Promise<void> {
  try {
    if (!pickWanted(get(), debateId, opts.retryOnly === true, opts.now ?? Date.now())) return;
    asked.add(debateId);
    const answer = await api.pickDebateLeadImage(debateId);
    if (!answer) return;
    // The CURRENT debate, not the copy captured when the call started: the user may have switched debates, or the transcript moved on.
    const current = get().activeDebate;
    if (!current || current.id !== debateId) return;
    set({ activeDebate: mergeAnswer(current, answer) });
    await get().saveDebate('leadImage');
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn', message: 'Lead image pick: Non-critical, the debate has no lead image', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    console.warn('[LeadImage] Non-critical failure:', err);
  }
}
