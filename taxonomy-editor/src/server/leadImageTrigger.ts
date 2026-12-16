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
 * The write is the SERVER's own: it goes through saveDebateSession directly (the server-owned-field rule of t/2247 covers client routes only), with
 * `expectedVersion` read from the stored debate just before, so a client save that landed while the pick ran is never overwritten: on a version conflict
 * the stored debate is read once more and written again, then the result is dropped with a WARN (the stored copy stays beside the debate; deleting the
 * debate removes it).
 */

import { log } from './logger.js';
import { leadImagePickInput, type LeadImageFetch, type PickDeps, type PickResult } from '../../../lib/debate/leadImagePick.js';

type Stored = Record<string, unknown> & { _saveVersion?: number };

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
  pick: (deps: PickDeps, input: { debateId: string; title: string }) => Promise<PickResult>;
  /** The server's own write of the debate, with the version it was read at. Rejects with a code `WRITE_CONFLICT`/`VERSION_CONFLICT` on a lost race. */
  save: (session: Stored, expectedVersion: number) => Promise<unknown>;
  warn: (message: string) => void;
  now?: () => Date;
}

export interface LeadImageTrigger {
  /** Called after a client save of `debateId` succeeded. Returns at once; never throws. */
  after(debateId: string): void;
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
  const e = err as { code?: unknown; httpStatus?: unknown } | null;
  return e?.httpStatus === 409 || e?.code === 'WRITE_CONFLICT' || e?.code === 'VERSION_CONFLICT';
};

/** The fields a pick adds to a stored debate; a failed pick adds only the attempt. */
function withResult(stored: Stored, result: PickResult): Stored {
  return { ...stored, ...(result.lead_image ? { lead_image: result.lead_image } : {}), lead_image_attempt: result.attempt };
}

export function createLeadImageTrigger(deps: LeadImageTriggerDeps): LeadImageTrigger {
  const running = new Set<string>();

  /** Write the result onto the stored debate; one retry on a lost race; drops the result (WARN) after that. Never throws. */
  async function write(debateId: string, result: PickResult): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const stored = await deps.loadStored(debateId);
      if (stored === null) return; // deleted meanwhile
      if (stored.lead_image !== undefined || stored.lead_image_attempt !== undefined) return; // somebody else recorded one
      try { await deps.save(withResult(stored, result), stored._saveVersion ?? 0); return; } catch (err) {
        if (!isConflict(err)) { log.server.warn({ component: 'lead-image', code: codeOf(err) }, 'Lead image: the record could not be saved'); return; }
      }
    }
    deps.warn('Lead image: the debate changed twice while the pick ran; the result was dropped');
  }

  async function run(debateId: string, userId: string): Promise<void> {
    const stored = await deps.loadStored(debateId);
    const input = stored === null ? null : leadImagePickInput(stored as never);
    if (input === null) return;                       // not due: nothing to charge
    if (!deps.allow(userId)) { deps.warn('Lead image: the per-user pick limit was reached; this debate is not searched now'); return; }
    const result = await deps.pick({ fetch: deps.fetch, store: deps.storeFor(debateId), ...(deps.now ? { now: deps.now } : {}), warn: deps.warn }, input);
    await write(debateId, result);
  }

  return {
    inFlight: () => running.size,
    after(debateId: string): void {
      try {
        if (!deps.enabled() || deps.isAnonymous() || typeof debateId !== 'string' || !SAFE_ID.test(debateId)) return;
        const userId = deps.userId();
        const key = `${userId}\u0000${debateId}`;
        if (running.has(key)) return;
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

/** The pick's fetch over lib/url-fetch's `fetchUrlForPromptBinary` (the SSRF-guarded fetch): the same two arms, nothing added. */
export function leadImageFetchOver(
  binary: (url: string, opts: { maxBytes: number; timeoutMs: number }) => Promise<{ ok: true; bytes: Uint8Array; finalUrl: string } | { ok: false; reason: string }>,
): LeadImageFetch {
  return async (url, opts) => {
    const got = await binary(url, { maxBytes: opts.maxBytes, timeoutMs: opts.timeoutMs });
    return got.ok ? { ok: true, bytes: got.bytes, finalUrl: got.finalUrl } : { ok: false, reason: got.reason };
  };
}
