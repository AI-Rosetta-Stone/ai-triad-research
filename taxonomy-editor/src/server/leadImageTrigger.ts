// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2279 (parent t/2243; TL p/32#730, t/2243#14): the HOSTED trigger of the lead image pick. The synthesis of a debate arrives at the server as a save
 * (PUT or PATCH /api/debates). After that save has succeeded, `after(debateId)` decides whether a pick is due and, when it is, runs it in the background:
 * Debate Engine's `pickAndStoreLeadImage` (lib/debate/leadImagePick.ts) searches Openverse, downloads one image through the SSRF-guarded fetch and stores the
 * copy next to the debate; the record (`lead_image`) or the outcome (`lead_image_attempt`) is then written into the stored debate.
 *
 * The conditions (t/2243#14), each pinned by a test:
 *  - FIRE AND FORGET: `after` returns at once and never throws; a failure anywhere is a WARN and nothing else. The save that triggered it has already answered.
 *  - the caller supplies ONLY the debate id; the title the pick searches for is the STORED debate's own (`leadImagePickInput`), never a request field;
 *  - a pick is due only when a synthesis exists and neither `lead_image` nor `lead_image_attempt` is stored (so a debate is searched once);
 *  - ONE IN FLIGHT per user and debate;
 *  - a PER-USER RATE LIMIT, charged only when a pick is due;
 *  - NOTHING FOR AN ANONYMOUS SESSION (the anonymous store keeps no binary items);
 *  - NOTHING on a local deployment: the desktop app picks in its own main process (t/2278).
 *
 * The write is the SERVER's own: ServerStorage's `saveServerOwnedFields` (the one trusted write of the four server-owned fields: it merges ONLY those fields
 * onto the stored copy under the versioned write, so a client save that landed while the pick ran is never overwritten and the trigger never rewrites the
 * debate). `expectedVersion` is the version read for the due check; on a version conflict the stored debate is read once more and written again, then the
 * result is dropped with a WARN (the stored copy stays beside the debate; deleting the debate removes it).
 */

import { log } from './logger.js';
import { leadImagePickInput, type LeadImageFetch, type PickDeps, type PickResult } from '../../../lib/debate/leadImagePick.js';

type Stored = Record<string, unknown> & { _saveVersion?: number };

/** What a finished pick can also say (lib's PickOutcome and PickWithPhrasesOutcome): the winning query step, the searches made, and the phrase call when one was made. */
export interface PickOutcomeFacts {
  step?: string;
  searches?: number;
  phraseCall?: { outcome?: string; reason?: string };
}

export interface LeadImageTriggerDeps {
  /** False on a local deployment: the desktop app has its own trigger. */
  enabled: () => boolean;
  isAnonymous: () => boolean;
  /** The storage user of the current request (the in-flight key and the rate-limit key). */
  userId: () => string;
  /** The stored debate of the current user, or null when there is none. */
  loadStored: (debateId: string) => Promise<Stored | null>;
  /** Charges one pick to the user; false when over the limit. */
  allow: (userId: string) => boolean;
  fetch: LeadImageFetch;
  /** Stores the image beside the debate (ServerStorage's storeOwnDebateLeadImage). */
  storeFor: (debateId: string) => PickDeps['store'];
  pick: (deps: PickDeps, input: { debateId: string; title: string }) => Promise<PickResult & PickOutcomeFacts>;
  /** The trusted write of the server-owned fields only (ServerStorage's saveServerOwnedFields), at the version the debate was read at. Rejects with `version_conflict` (409) on a lost race. */
  saveFields: (debateId: string, fields: Record<string, unknown>, expectedVersion: number) => Promise<unknown>;
  warn: (message: string) => void;
  /** t/2286 item 4 (Security): the most picks that may run at once ON THIS PROCESS, across all users (the per-user limit alone lets many users run many at once). Absent = no site cap. */
  maxConcurrent?: number;
  now?: () => Date;
}

/** What a pick answers with: the server-owned fields the stored debate now carries (the desktop's `PickAnswer`, t/2278). A stored record may hold `lead_image` alone (Debate Engine p/245#108), so the attempt is optional. */
export interface LeadImageAnswer { lead_image?: unknown; lead_image_attempt?: unknown }

/** The outcome of `pickNow` (t/2380): an answer, or why there is none. `not_due` = no synthesis yet; `failed` = the pick ran but its record could not be stored. */
export type PickNowResult =
  | { kind: 'answer'; answer: LeadImageAnswer }
  | { kind: 'not_due' } | { kind: 'not_found' } | { kind: 'busy' } | { kind: 'limited' } | { kind: 'unavailable' } | { kind: 'failed' };

export interface LeadImageTrigger {
  /** t/2380: the owner asks for the pick and WAITS for it (so a hosted user sees the image without a reload). Same guards, limits and write as `after`; idempotent: a debate that already
   *  carries `lead_image` or `lead_image_attempt` answers that stored state and runs no pick. Never throws. */
  pickNow(debateId: string): Promise<PickNowResult>;
  /** Called after a client save of `debateId` succeeded. Returns at once; never throws. `carriesSynthesis` (t/2296 item 2, t/2286 item 3): a cheap fact from the
   *  save's own body; when it is `false` the save cannot have made a pick due, so the stored debate is NOT read. Omitted = no gate (read and decide). */
  after(debateId: string, carriesSynthesis?: boolean): void;
  /** Picks running now (for tests and the readiness detail). */
  inFlight(): number;
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;
/** The error CODE (or name) only: never a message, which can carry a path. */
const codeOf = (err: unknown): string => {
  const e = err as { code?: unknown; name?: unknown } | null;
  return typeof e?.code === 'string' ? e.code : typeof e?.name === 'string' ? e.name : 'error';
};
const isConflict = (err: unknown): boolean => {
  const e = err as { code?: unknown; httpStatus?: unknown; statusCode?: unknown } | null;
  return e?.httpStatus === 409 || e?.statusCode === 409 || e?.code === 'version_conflict' || e?.code === 'WRITE_CONFLICT' || e?.code === 'VERSION_CONFLICT';
};

/** Does a saved body (a full PUT body, or a PATCH delta) carry a synthesis in its transcript? The only cheap fact that a pick may have become due. */
export function savedBodyCarriesSynthesis(body: unknown): boolean {
  const b = body as { transcript?: unknown; newTranscriptEntries?: unknown } | null;
  const entries = Array.isArray(b?.transcript) ? b.transcript : Array.isArray(b?.newTranscriptEntries) ? b.newTranscriptEntries : [];
  return entries.some((e) => { const syn = (e as { metadata?: { synthesis?: unknown } } | null)?.metadata?.synthesis; return typeof syn === 'object' && syn !== null; });
}

/** The server-owned record a stored debate carries: only `lead_image` and `lead_image_attempt`, never anything else of the debate. */
function recordOf(stored: Stored): LeadImageAnswer {
  return { ...(stored.lead_image !== undefined ? { lead_image: stored.lead_image } : {}), ...(stored.lead_image_attempt !== undefined ? { lead_image_attempt: stored.lead_image_attempt } : {}) };
}

/** The fields a pick writes; a failed pick writes only the attempt. */
function fieldsOf(result: PickResult): Record<string, unknown> {
  return { ...(result.lead_image ? { lead_image: result.lead_image } : {}), lead_image_attempt: result.attempt };
}

/**
 * t/2287 (b), Debate Engine p/245#97: ONE line per finished pick, so the first day can be read by counting (the phrase stage's hit rate, phrases refused for a
 * capital). Codes and counts only: the attempt outcome, the winning step, the searches made and, when the phrase call was reached, its outcome and reason.
 * Never the title, a phrase, a query, a debate id, a url or bytes.
 */
function logFinishedPick(result: PickResult & PickOutcomeFacts): void {
  const call = result.phraseCall;
  log.server.info({
    component: 'lead-image',
    outcome: result.attempt.outcome,
    ...(result.step !== undefined ? { step: result.step } : {}),
    ...(result.searches !== undefined ? { searches: result.searches } : {}),
    ...(call ? { phraseOutcome: call.outcome, ...(call.reason !== undefined ? { phraseReason: call.reason } : {}) } : {}),
  }, 'Lead image: pick finished');
}

export function createLeadImageTrigger(deps: LeadImageTriggerDeps): LeadImageTrigger {
  const running = new Set<string>();

  /** Write the result onto the stored debate; one retry on a lost race; drops the result (WARN) after that. Never throws.
   *  Returns the server-owned fields the stored debate now carries (ours, or another writer's), or undefined when nothing was stored. */
  async function write(debateId: string, result: PickResult): Promise<LeadImageAnswer | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const stored = await deps.loadStored(debateId);
      if (stored === null) return undefined; // deleted meanwhile
      if (stored.lead_image !== undefined || stored.lead_image_attempt !== undefined) return recordOf(stored); // somebody else recorded one
      try { await deps.saveFields(debateId, fieldsOf(result), stored._saveVersion ?? 0); return fieldsOf(result) as unknown as LeadImageAnswer; } catch (err) {
        if (!isConflict(err)) { log.server.warn({ component: 'lead-image', code: codeOf(err) }, 'Lead image: the record could not be saved'); return undefined; }
      }
    }
    deps.warn('Lead image: the debate changed twice while the pick ran; the result was dropped');
    return undefined;
  }

  async function run(debateId: string, userId: string): Promise<void> {
    const stored = await deps.loadStored(debateId);
    const input = stored === null ? null : leadImagePickInput(stored as never);
    if (input === null) return;                       // not due: nothing to charge
    if (!deps.allow(userId)) { deps.warn('Lead image: the per-user pick limit was reached; this debate is not searched now'); return; }
    const result = await deps.pick({ fetch: deps.fetch, store: deps.storeFor(debateId), ...(deps.now ? { now: deps.now } : {}), warn: deps.warn }, input);
    logFinishedPick(result);
    await write(debateId, result);
  }

  /** The guarded body of `pickNow`, after the cheap checks: the slot is held by the caller. */
  async function pickHeld(debateId: string, userId: string): Promise<PickNowResult> {
    const stored = await deps.loadStored(debateId);
    if (stored === null) return { kind: 'not_found' };
    if (stored.lead_image !== undefined || stored.lead_image_attempt !== undefined) return { kind: 'answer', answer: recordOf(stored) }; // idempotent: the stored state, no pick
    const input = leadImagePickInput(stored as never);
    if (input === null) return { kind: 'not_due' };
    if (!deps.allow(userId)) return { kind: 'limited' };
    const result = await deps.pick({ fetch: deps.fetch, store: deps.storeFor(debateId), ...(deps.now ? { now: deps.now } : {}), warn: deps.warn }, input);
    logFinishedPick(result);
    const answer = await write(debateId, result);
    return answer === undefined ? { kind: 'failed' } : { kind: 'answer', answer };
  }

  return {
    inFlight: () => running.size,
    async pickNow(debateId: string): Promise<PickNowResult> {
      try {
        if (!deps.enabled() || deps.isAnonymous() || typeof debateId !== 'string' || !SAFE_ID.test(debateId)) return { kind: 'unavailable' };
        const userId = deps.userId();
        const key = `${userId}\u0000${debateId}`;
        if (running.has(key)) return { kind: 'busy' };
        if (deps.maxConcurrent !== undefined && running.size >= deps.maxConcurrent) return { kind: 'limited' };
        running.add(key);
        try { return await pickHeld(debateId, userId); } finally { running.delete(key); }
      } catch (err) {
        log.server.warn({ component: 'lead-image', code: codeOf(err) }, 'Lead image: the requested pick failed');
        return { kind: 'failed' };
      }
    },
    after(debateId: string, carriesSynthesis?: boolean): void {
      try {
        if (carriesSynthesis === false) return; // nothing in this save can make a pick due: no stored read
        if (!deps.enabled() || deps.isAnonymous() || typeof debateId !== 'string' || !SAFE_ID.test(debateId)) return;
        const userId = deps.userId();
        const key = `${userId}\u0000${debateId}`;
        if (running.has(key)) return;
        if (deps.maxConcurrent !== undefined && running.size >= deps.maxConcurrent) { // nothing is charged and nothing is recorded: a later save asks again
          deps.warn('Lead image: the site-wide limit of concurrent picks was reached; this debate is not searched now');
          return;
        }
        running.add(key);
        void run(debateId, userId)
          .catch((err) => { log.server.warn({ component: 'lead-image', code: codeOf(err) }, 'Lead image: the pick failed'); })
          .finally(() => { running.delete(key); });
      } catch (err) {
        log.server.warn({ component: 'lead-image', code: codeOf(err) }, 'Lead image: the trigger could not start');
      }
    },
  };
}

/**
 * The pick's fetch over lib/url-fetch's `fetchUrlForPromptBinary` (the SSRF-guarded fetch): the same two arms, nothing added. EVERY option the pick sends
 * is forwarded as it is (maxBytes, timeoutMs and, per Security's checklist, httpsOnly, allowedPorts and maxRedirects): the url-fetch options are not
 * defaults there, so an option dropped here would be a silent loosening of the fetch (Debate Engine p/245#68, #7509).
 */
export function leadImageFetchOver(
  binary: (url: string, opts: Parameters<LeadImageFetch>[1]) => Promise<{ ok: true; bytes: Uint8Array; finalUrl: string } | { ok: false; reason: string; status?: number }>,
): LeadImageFetch {
  return async (url, opts) => {
    const got = await binary(url, { ...opts });
    if (got.ok) return { ok: true, bytes: got.bytes, finalUrl: got.finalUrl };
    // t/2412 (Debate Engine p/245#99): the HTTP status of an `http-error` rides along, so the pick's warn can say 'HTTP 403'. Added by spread: the pick's
    // `LeadImageFetch` accepts an optional `status` once lib's half is on main, and this stays valid before and after.
    return { ok: false, reason: got.reason, ...(typeof got.status === 'number' ? { status: got.status } : {}) };
  };
}
