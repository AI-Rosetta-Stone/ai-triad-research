// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249, t/2278 (t/2243): the 'get-debate-lead-image' IPC channel, the desktop read of a debate's stored lead image. The renderer sends ONLY the
// debate id; the record (lead_image: type, size, hash, blob key) comes from the debate session on disk, never from the renderer. Read-only.
//
//   no lead_image on the debate, or an invalid record, or the stored file is gone  -> null (a warning is recorded for the last two)
//   a refusal (wrong key, size, content type or SHA-256)                           -> rejects with readLeadImage's ActionableError (recorded)
//   otherwise                                                                      -> { image } (a data URI; width, height, alt and credit come from the session's lead_image)
// Attribution text is the views' business: leadImageCredit(session.lead_image).
//
// t/2278: 'pick-debate-lead-image', the one trigger of the pick. The renderer sends ONLY the debate id (after a synthesis save, fire-and-forget). Main loads the
// STORED debate, asks leadImagePickInput whether a pick is due (synthesis present, no lead_image, no lead_image_attempt), runs pickAndStoreLeadImage with the
// guarded fetch and the desktop writer, then writes `lead_image` and `lead_image_attempt` into the freshly re-read stored debate. It answers
// { lead_image?, lead_image_attempt } (so the renderer can merge them into its in-memory copy, or its next save would drop them) or null when nothing was due.
// Once per debate: an in-flight set refuses a second concurrent call, and the attempt record (written for every outcome) refuses every later one. Never throws
// for a pick failure; a rejected load (unknown id) rejects as the read does.

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { readLeadImage } from '../../../../lib/debate/leadImage.js';
import { leadImagePickInput, pickAndStoreLeadImage, type LeadImageFetch, type LeadImageStoreWrite, type PickableDebate } from '../../../../lib/debate/leadImagePick.js';
import type { LeadImage, LeadImageAttempt } from '../../../../lib/debate/leadImageCredit.js';
import { fetchUrlForPromptBinary } from '../../../../lib/url-fetch/fetchUrlForPrompt.js';
import { validateLeadImage } from '../../../../lib/debate/leadImageCredit.js';
import { getDebatesDir, loadDebateSession, saveServerOwnedFields } from '../debateIO.js';
import { createDesktopLeadImageStore, createDesktopLeadImageWriter } from '../leadImageStore.js';
import { trustedHandle } from './trustedHandle.js';

import type { CampSlice } from '../../../../lib/debate/campSlice.js';
export interface DesktopLeadImage { image: string }

const warn = (message: string): void => {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-lead-image', level: 'warn', message });
};

/** The lead image of debate `debateId` read from `<debatesDir>`, or null. Exported for the tests; the channel wraps it. */
export async function getDebateLeadImage(debateId: unknown, debatesDir: string): Promise<DesktopLeadImage | null> {
  if (typeof debateId !== 'string') throw new TypeError(`getDebateLeadImage: the debate id must be a string, got ${typeof debateId}`);
  const session = await loadDebateSession(debateId) as { lead_image?: unknown } | null;
  const raw = session?.lead_image;
  if (raw === undefined || raw === null) return null;
  const checked = validateLeadImage(raw, debateId);
  if (!checked.ok) {
    warn(`get-debate-lead-image: the lead_image record of debate ${debateId} is invalid (${checked.problem}); showing no image`);
    return null;
  }
  const found = await readLeadImage(debateId, checked.value, createDesktopLeadImageStore(debatesDir));
  if (found === null) {
    warn(`get-debate-lead-image: the stored copy ${checked.value.blob_key} of debate ${debateId} is missing; showing no image`);
    return null;
  }
  return { image: `data:${found.contentType};base64,${Buffer.from(found.bytes).toString('base64')}` };
}

export interface PickAnswer { lead_image?: LeadImage; lead_image_attempt: LeadImageAttempt }

export interface PickDeps {
  load(id: string): Promise<unknown>;
  /** Main's own write of the two server-owned fields (debateIO.saveServerOwnedFields): true when written, false when a record already existed. */
  writeFields(debateId: string, fields: Record<string, unknown>): Promise<boolean>;
  fetch: LeadImageFetch;
  store: LeadImageStoreWrite;
  now?: () => Date;
}

/** The guarded fetch of lib/url-fetch, adapted to the pick's {ok, bytes, finalUrl} | {ok:false, reason} shape. Every hop is SSRF-validated there. */
export const guardedLeadImageFetch: LeadImageFetch = async (url, opts) => {
  // Security (#7492 item 4): the scheme, port and redirect limits are NOT url-fetch defaults; forward every one the pick asks for.
  const r = await fetchUrlForPromptBinary(url, {
    maxBytes: opts.maxBytes, timeoutMs: opts.timeoutMs, httpsOnly: opts.httpsOnly, allowedPorts: [...opts.allowedPorts], maxRedirects: opts.maxRedirects,
  });
  if (r.ok) return { ok: true, bytes: new Uint8Array(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength), finalUrl: r.finalUrl };
  // t/2412: keep the HTTP status url-fetch reports on an http-error, so the pick's warn can say HTTP 403. (A named object: LeadImageFetch gains the optional `status` with Debate Engine's lib change; until then it is not a fresh literal and compiles either way.)
  const failed = { ok: false as const, reason: String(r.reason), status: r.status };
  return failed;
};

const inFlight = new Set<string>();

/** Picks and stores the lead image of debate `debateId` when one is due; see the header. Exported for the tests; the channel wraps it. */
export async function pickDebateLeadImage(debateId: unknown, deps: PickDeps): Promise<PickAnswer | null> {
  if (typeof debateId !== 'string') throw new TypeError(`pickDebateLeadImage: the debate id must be a string, got ${typeof debateId}`);
  if (inFlight.has(debateId)) return null;
  inFlight.add(debateId);
  try {
    const input = leadImagePickInput(await deps.load(debateId) as PickableDebate);
    if (!input || input.debateId !== debateId) return null;
    const result = await pickAndStoreLeadImage({ fetch: deps.fetch, store: deps.store, ...(deps.now ? { now: deps.now } : {}), warn }, input);
    // The write re-reads the stored debate under the write lock and skips when a record appeared while the pick ran (a save may also have landed: only our two fields are written).
    const fields: Record<string, unknown> = { lead_image_attempt: result.attempt, ...(result.lead_image ? { lead_image: result.lead_image } : {}) };
    if (!await deps.writeFields(debateId, fields)) return null;
    return { ...(result.lead_image ? { lead_image: result.lead_image } : {}), lead_image_attempt: result.attempt };
  } finally {
    inFlight.delete(debateId);
  }
}

/** @param ctx The topic these handlers serve (t/2778): the lead-image save passes it to the harvest on save. */
export function registerDebateLeadImageHandler(ctx: CampSlice): void {
  trustedHandle('get-debate-lead-image', (_event, debateId: unknown) => getDebateLeadImage(debateId, getDebatesDir()));
  trustedHandle('pick-debate-lead-image', (_event, debateId: unknown) => {
    const debatesDir = getDebatesDir();
    return pickDebateLeadImage(debateId, {
      load: loadDebateSession, writeFields: (id, fields) => saveServerOwnedFields(id, fields, 'pick-debate-lead-image', ctx),
      fetch: guardedLeadImageFetch, store: createDesktopLeadImageWriter(debatesDir),
    });
  });
}
