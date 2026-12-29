// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 / t/724 (PI decision 2026-11-26; design rev 2, t/724#4; Security t/724#3 and #5): a hosted ANONYMOUS visitor
// may run Quick Take debates only. The debate loop runs in the renderer and the server never sees a preset id, so the
// control is three checks, all for hosted anonymous callers only (signed-in users and the desktop are untouched):
//
//   B1. The shared '_local' arm (no cookie, or an unsigned, forged or rotated-out one) is refused before any read or
//       write: every such caller would otherwise share one saved session.
//   A.  A saved session must be Quick Take shaped. A positive allow-list: anything the check doesn't recognise is
//       refused, not ignored (Security B4).
//   B.  A debate AI call must belong to a saved Quick Take session under the CALLER'S OWN storage. The lookup is only
//       ever under the caller's own key, so another visitor's id, a signed-in user's id and a missing id all take the
//       same path and get the same answer (no existence leak).
//
// The per-debate call ceiling and the per-day debate limit (check C) are a separate, server-owned record and are not
// in this file yet. They are NOT the spend control: a client can leave `debateId` off. The per-visitor spend control
// is the daily token bucket (t/731) plus the free pool's daily cap.

import type { ServerResponse } from 'http';
import { getStorageUserId, isHostedAnonymousRequest, getAnonymousSessionId } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { admitAnonDebateCall, admitAnonIpDebate } from '../storage/anonDebateCounter.js';
import { getConfig } from '../runtimeConfig.js';
import { resolveBackend } from '../ai/aiBackends.js';
import { applyDebateDelta } from '../../../../lib/debate/applyDebateDelta.js';
import type { DebateDelta, DebateSession } from '../../../../lib/debate/types/session.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { isCampKey } from '../topicCamps.js';

/** The only protocol a Quick Take uses (NewDebateDialog PRESET_DEFAULTS.quick). */
export const ANON_DEBATE_PROTOCOL = 'structured';
/** Rounds per phase a Quick Take may ask for (confrontation / argumentation / concluding). */
export const ANON_DEBATE_MAX_ROUNDS_PER_PHASE = 1;
// The AI debaters are the camps of the request's TOPIC (t/1969 S4), passed in, never a list here. The visitor may also take a
// seat ('user' in active_povers); their own entries are not AI turns.
/** Every transcript entry type the debate code writes (lib/debate/types/session.ts TranscriptEntry.type). */
const KNOWN_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'clarification', 'answer', 'opening', 'statement', 'question', 'concluding', 'probing', 'fact-check', 'reflection',
  'system', 'intervention',
]);
const NON_DEBATER_SPEAKERS: ReadonlySet<string> = new Set(['user', 'system', 'moderator']);

/** The most transcript entries the AI debaters may have between them: the OBSERVED maximum of a finished Quick Take,
 *  not one more (TL p/16#455). Measured on saved Quick Take shaped debates (structured, rounds 1/1/1; t/724): with
 *  three debaters 24 of 29 finished at 12 and the longest at 13 (3 openings + 10 statements); with two debaters the
 *  longest was 10 (2 + 8). 3 x debaters + 4 gives exactly those two maxima; one debater (7) is extrapolated.
 *  This caps length; it does not by itself tell a Quick Take from a Deep dive (several Deep dives finish at 13).
 *  The declared protocol and rounds do that. */
export function anonDebateMaxDebaterEntries(debaters: number): number {
  return 3 * debaters + 4;
}
/** PROVISIONAL until the staging measurement (t/724#7): total transcript entries. The largest measured Quick Take
 *  shaped debate had 35 entries; Deep dive shaped ones reached 56. */
export const ANON_DEBATE_MAX_TOTAL_ENTRIES = 45;

let limitsWarned = false;
/** The three check-C numbers, read from the live config on every call (a reload takes effect with no restart). One WARN per
 *  process lists any that sit at their code default, so an unset value is visible at rollout (Security p/93#150 note 3). */
export function anonDebateLimitsConfig(): { perDebateCalls: number; debatesPerDay: number; debatesPerIpPerDay: number; saveMaxBytes: number } {
  const s = getConfig().sessions;
  if (!limitsWarned) {
    limitsWarned = true;
    log.api.warn({ component: 'anon-limits', perDebateCalls: s.anonDebateCallCeiling, debatesPerDay: s.anonDebatesPerDay, saveMaxBytes: s.anonDebateSaveMaxBytes },
      'Anonymous debate limits in effect (sessions.anonDebateCallCeiling, anonDebatesPerDay, anonDebateSaveMaxBytes); set them explicitly in runtime-config (t/811)');
  }
  return { perDebateCalls: s.anonDebateCallCeiling, debatesPerDay: s.anonDebatesPerDay, debatesPerIpPerDay: s.anonDebatesPerIpPerDay, saveMaxBytes: s.anonDebateSaveMaxBytes };
}
export function _resetAnonDebateLimitsWarnForTest(): void { limitsWarned = false; }

/** Check C, size: an anonymous save larger than the ceiling (after the strips) is refused as the debate being too long. */
function saveSizeViolation(session: unknown): AnonDebateViolation | null {
  const max = anonDebateLimitsConfig().saveMaxBytes;
  const bytes = Buffer.byteLength(JSON.stringify(session) ?? '', 'utf8');
  return bytes > max ? { code: 'anon_debate_turns', detail: 'bytes', limit: max, measured: bytes } : null;
}

/** True for the only callers these limits apply to. Synchronous, so a route can skip the async checks (and their
 *  extra await) for everyone else. */
export function anonDebateLimitsApply(): boolean {
  return isHostedAnonymousRequest();
}

export type AnonDebateLimitCode = 'anon_debate_kind' | 'anon_debate_turns' | 'anon_debate_unsaved' | 'anon_oped_voices' | 'anon_debate_budget' | 'anon_debate_daily';
/** `measured` (t/723, Diagnostics p/324#19) is the figure that crossed `limit` (bytes, or an entry count). It goes to the log line only, never into the 403 body. */
export interface AnonDebateViolation { code: AnonDebateLimitCode; detail: string; limit?: number; measured?: number }

const MESSAGES: Record<AnonDebateLimitCode, string> = {
  anon_debate_kind: 'Without an account you can run Quick Take debates. Sign in to use Deep dive and Socratic.',
  anon_debate_turns: 'This debate is longer than a Quick Take. Sign in to continue it.',
  anon_debate_unsaved: 'This debate is not available to continue. Start a new Quick Take, or sign in.',
  anon_oped_voices: 'Without an account an op-ed has one voice. Sign in to write with more.',
  anon_debate_budget: 'This debate has used all the AI calls available without signing in. Sign in to continue it.',
  anon_debate_daily: 'You have started the most debates available today without signing in. Try again tomorrow, or sign in.',
};

/** t/3697: the same limits for a signed-in user on the free keys (Design, t/3698#5 and #8). */
const SIGNED_IN_MESSAGES: Partial<Record<AnonDebateLimitCode, string>> = {
  anon_debate_kind: 'Add your own key to run Deep dive and Socratic debates.',
  anon_debate_turns: 'This debate has reached the length limit for free debates. Add your own Gemini key to continue it.',
  anon_debate_unsaved: 'This debate is not available to continue. Start a new Quick take, or add your own Gemini key.',
  anon_debate_budget: 'This debate has used all the AI calls a free debate allows. Add your own Gemini key to continue it.',
  anon_debate_daily: 'No free debates left for today. Add your own key, or try again tomorrow.',
};

function kind(detail: string): AnonDebateViolation { return { code: 'anon_debate_kind', detail }; }

function roundsViolation(session: Record<string, unknown>): AnonDebateViolation | null {
  const staging = session.adaptive_staging as { step_mode?: unknown; phase_bounds_override?: Record<string, unknown> } | undefined;
  if (staging?.step_mode === true) return kind('step_mode');
  const override = staging?.phase_bounds_override;
  if (!override || typeof override !== 'object') return kind('rounds_missing');
  for (const key of ['maxConfrontationRounds', 'maxArgumentationRounds', 'maxConcludingRounds']) {
    const n = override[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > ANON_DEBATE_MAX_ROUNDS_PER_PHASE) return kind(`rounds_${key}`);
  }
  return null;
}

/** The AI debaters named in active_povers, or null when the list is malformed, repeats a seat, names an unknown
 *  speaker, or has no AI debater at all. */
function debatersOf(session: Record<string, unknown>, topic: TopicContext): string[] | null {
  const povers = session.active_povers;
  if (!Array.isArray(povers) || povers.length === 0) return null;
  const seen = new Set<string>();
  for (const p of povers) {
    if (typeof p !== 'string' || !(isCampKey(topic, p) || p === 'user') || seen.has(p)) return null;
    seen.add(p);
  }
  seen.delete('user');
  return seen.size > 0 ? [...seen] : null;
}

function transcriptViolation(session: Record<string, unknown>, debaters: string[]): AnonDebateViolation | null {
  const transcript = session.transcript ?? [];
  if (!Array.isArray(transcript)) return kind('transcript_not_array');
  const maxDebaterEntries = anonDebateMaxDebaterEntries(debaters.length);
  if (transcript.length > ANON_DEBATE_MAX_TOTAL_ENTRIES) return { code: 'anon_debate_turns', detail: 'total_entries', limit: ANON_DEBATE_MAX_TOTAL_ENTRIES, measured: transcript.length };
  let debaterEntries = 0;
  for (const entry of transcript as Array<{ type?: unknown; speaker?: unknown }>) {
    if (!entry || typeof entry !== 'object') return kind('entry_not_object');
    if (typeof entry.type !== 'string' || !KNOWN_ENTRY_TYPES.has(entry.type)) return kind('entry_type');
    const speaker = entry.speaker;
    if (typeof speaker !== 'string') return kind('entry_speaker');
    // Any entry spoken by a debater counts as a turn, whatever its type, so a turn can't hide under another label.
    if (debaters.includes(speaker)) debaterEntries++;
    else if (!NON_DEBATER_SPEAKERS.has(speaker)) return kind('entry_speaker');
  }
  if (debaterEntries > maxDebaterEntries) return { code: 'anon_debate_turns', detail: 'debater_entries', limit: maxDebaterEntries, measured: debaterEntries };
  return null;
}

/** Check A, pure: why `session` is not a Quick Take an anonymous visitor may save or continue, or null when it is. */
export function anonDebateShapeViolation(session: unknown, topic: TopicContext): AnonDebateViolation | null {
  if (!session || typeof session !== 'object') return kind('not_object');
  const s = session as Record<string, unknown>;
  if (s.protocol_id !== ANON_DEBATE_PROTOCOL) return kind('protocol');
  // Security p/93#142: the Talmudic and Socratic moderators are a moderator MODE, not a protocol, so a client could pair
  // protocol 'structured' with moderator_mode 'talmudic'. The renderer writes 'standard' (debateEngine.ts:974) or nothing.
  if (s.moderator_mode !== undefined && s.moderator_mode !== 'standard') return kind('moderator_mode');
  const debaters = debatersOf(s, topic);
  if (!debaters) return kind('debaters');
  return roundsViolation(s) ?? transcriptViolation(s, debaters);
}

/** Writes the one refusal shape for an anonymous limit (t/724 rev 2 code table). The log line carries the code and a
 *  fixed route pattern, never the raw path (it holds a debate id). */
export function refuseAnonLimit(res: ServerResponse, routePattern: string, v: AnonDebateViolation, signedIn = false): true {
  log.api.warn({ component: 'anon-limits', route: routePattern, code: v.code, detail: v.detail, limit: v.limit ?? null, measured: v.measured ?? null }, 'Anonymous request refused: over the anonymous limits (t/723)');
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'anon-limits', level: 'warn',
    message: `Anonymous request refused: ${v.code}`, data: { route: routePattern, code: v.code, detail: v.detail },
  });
  res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'anon_limit' });
  res.end(JSON.stringify({
    error: (signedIn ? SIGNED_IN_MESSAGES[v.code] : undefined) ?? MESSAGES[v.code], reason: 'anon_limit', code: v.code, signInRequired: !signedIn, retryable: false,
    ...(v.limit !== undefined ? { limit: v.limit } : {}),
  }));
  return true;
}

/** Hosted anonymous saves KEEP diagnostics (PI decision D-26, t/1331, reversing TL rulings p/16#466 and p/16#477):
 *  `diagnostics`, `turn_validations[*].attempts[*].stage_diagnostics` and `dialectical_diagnostics` are stored as sent. What bounds
 *  them is the save size ceiling (sessions.anonDebateSaveMaxBytes, checked on the whole saved session), the 24-hour
 *  retention and the owner-only read path; measured sizes are in the t/1331 PR.
 *
 *  What is still removed (t/1018, TL p/16#637, Debate Engine t/723#43): the 384-float embeddings on argument-network nodes
 *  are about 29% of a saved Quick Take (442,654 B of 1.5 MB in staging's 5db14529). `attribution_embedding` has no reader after
 *  attribution time; `embedding` is read on later turns by four engine signals that all fall back without throwing when it is
 *  absent, which only matters if an anonymous page is reloaded MID-debate. Nodes only, in a full save and in a PATCH delta's
 *  changedNodes. Logs once per save at DEBUG with the byte count, never the content. Returns the bytes removed. */
export function stripAnonEmbeddings(payload: unknown, route: string): number {
  if (!isHostedAnonymousRequest() || !payload || typeof payload !== 'object') return 0;
  const p = payload as Record<string, unknown>;
  let bytes = 0;
  const dropKey = (holder: unknown, key: string): void => {
    if (!holder || typeof holder !== 'object') return;
    const h = holder as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(h, key)) return;
    bytes += Buffer.byteLength(JSON.stringify(h[key] ?? null));
    delete h[key];
  };
  const dropNodeEmbeddings = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) { dropKey(n, 'embedding'); dropKey(n, 'attribution_embedding'); }
  };
  dropNodeEmbeddings((p.argument_network as { nodes?: unknown } | undefined)?.nodes);
  dropNodeEmbeddings(p.changedNodes);
  if (bytes > 0) log.api.debug({ component: 'anon-limits', route, stripped_bytes: bytes }, 'Anonymous debate save: node embeddings stripped (t/1018)');
  return bytes;
}

/** B1: a hosted anonymous caller on the shared '_local' store is refused (401 no_session) before any read or write.
 *  True when the response was written. */
export function refuseUnkeyedAnonDebate(res: ServerResponse, routePattern: string): boolean {
  if (!(isHostedAnonymousRequest() && getStorageUserId() === '_local')) return false;
  log.api.warn({ component: 'anon-limits', route: routePattern, code: 'no_session' }, 'Anonymous debate request refused: no valid anonymous session (t/723)');
  res.writeHead(401, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'no_session' });
  res.end(JSON.stringify({ error: 'Anonymous session required', reason: 'no_session' }));
  return true;
}

// ── Check B's cache: what the caller's own saved session looked like ────────────────────────────────────────────
// Keyed by storage id + debate id. A positive entry lives at most 60 s, because an invalidation only reaches the
// replica that served the write (Security t/724#5). A negative lives 2 s, so the first AI call after the first save
// is not refused for long on another replica.

type ShapeVerdict = AnonDebateViolation | null;
interface CacheEntry { verdict: ShapeVerdict; expiresAt: number }
const POSITIVE_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 2_000;
const MAX_CACHE_ENTRIES = 5_000;
const shapeCache = new Map<string, CacheEntry>();

function cacheKey(debateId: string, topicId: string): string { return `${getStorageUserId()}\u0000${topicId}\u0000${debateId}`; }

/** Drop the caller's cached verdict for `debateId`. Call after every PUT, PATCH and DELETE of it. */
export function invalidateAnonDebateShape(debateId: string | undefined, topic: TopicContext): void {
  if (debateId) shapeCache.delete(cacheKey(debateId, topic.id));
}

/** Test seam. */
export function _resetAnonDebateShapeCacheForTest(): void { shapeCache.clear(); }

function remember(key: string, verdict: ShapeVerdict, now: number): void {
  if (shapeCache.size >= MAX_CACHE_ENTRIES) shapeCache.clear(); // bounded; a cleared cache only costs a re-read
  shapeCache.set(key, { verdict, expiresAt: now + (verdict === null ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS) });
}

const UNSAVED: AnonDebateViolation = { code: 'anon_debate_unsaved', detail: 'no_own_session' };

/** Loads a debate from the CALLER'S OWN storage only (fileIO.loadDebateSession resolves the caller from the request
 *  context). Null when the caller has no such debate. */
export type LoadOwnDebate = (debateId: string) => Promise<unknown>;

/** Check A on a full save (PUT /api/debates). True when the response was written; nothing may be stored then. */
export function refuseAnonDebateSave(res: ServerResponse, session: unknown, topic: TopicContext): boolean {
  if (!isHostedAnonymousRequest()) return false;
  if (refuseUnkeyedAnonDebate(res, 'PUT /api/debates')) return true;
  const v = anonDebateShapeViolation(session, topic) ?? saveSizeViolation(session);
  return v ? refuseAnonLimit(res, 'PUT /api/debates', v) : false;
}

/** The longest title the title-only rename exception accepts (the UI makes titles of about 60 characters). */
export const ANON_DEBATE_MAX_TITLE_CHARS = 200;

/** True when the delta changes nothing but the title: the one write still allowed on an over-limit debate. */
function isTitleOnlyDelta(delta: DebateDelta): boolean {
  const empty = (a: unknown): boolean => a === undefined || (Array.isArray(a) && a.length === 0);
  const d = delta as unknown as Record<string, unknown>;
  const allowedKeys = new Set(['debateId', 'baseVersion', 'newTranscriptEntries', 'changedNodes', 'changedEdges', 'removedNodeIds', 'removedEdgeIds', 'newMutations', 'meta']);
  if (Object.keys(d).some(k => !allowedKeys.has(k))) return false;
  if (!['newTranscriptEntries', 'changedNodes', 'changedEdges', 'removedNodeIds', 'removedEdgeIds', 'newMutations'].every(k => empty(d[k]))) return false;
  const meta = d.meta as Record<string, unknown> | undefined;
  if (!meta || typeof meta !== 'object') return false;
  const keys = Object.keys(meta);
  if (keys.length === 0 || !keys.every(k => k === 'title' || k === 'updated_at')) return false;
  // SO p/252#90: this exception skips the shape and size checks, so what it lets through is bounded: a title of at most
  // ANON_DEBATE_MAX_TITLE_CHARS characters and a short updated_at string. A longer one is an ordinary delta, checked on the merge.
  if (typeof meta.title !== 'string' || meta.title.length > ANON_DEBATE_MAX_TITLE_CHARS) return false;
  return meta.updated_at === undefined || (typeof meta.updated_at === 'string' && meta.updated_at.length <= 64);
}

/** Check A on a delta save (PATCH /api/debates/:id): the check runs on the server's own merge of the caller's stored
 *  session and the delta, before the write. A missing session or a stale base version is left to the storage layer,
 *  which answers 409 version_conflict as before. True when the response was written. */
export async function refuseAnonDebatePatch(res: ServerResponse, delta: DebateDelta, loadOwn: LoadOwnDebate, topic: TopicContext): Promise<boolean> {
  if (!isHostedAnonymousRequest()) return false;
  const route = 'PATCH /api/debates/:id';
  if (refuseUnkeyedAnonDebate(res, route)) return true;
  const existing = await loadOwn(delta.debateId) as DebateSession | null;
  if (!existing) return false;
  if ((existing._saveVersion ?? 0) !== delta.baseVersion) return false;
  if (isTitleOnlyDelta(delta)) return false;
  const merged = applyDebateDelta(existing, delta);
  const v = anonDebateShapeViolation(merged, topic) ?? saveSizeViolation(merged);
  return v ? refuseAnonLimit(res, route, v) : false;
}

/** t/1108: how long to wait before the one re-read of a debate that was not found. */
export const ANON_DEBATE_RECHECK_MS = 300;

/** Loads the caller's own debate; on a 'not found' (the loader throws for an absent anonymous debate) it waits a moment and reads ONCE
 *  more before giving up, so a save acknowledged a moment ago that is not yet visible costs ANON_DEBATE_RECHECK_MS, not a 403 and a client retry
 *  (prod, 2026-12-03 22:04 EST: PUT acked, call refused 8 s later, next call fine). The first miss is logged with the facts that
 *  separate 'never written' from 'written then gone', and a miss that the re-read resolves is a WARN of its own, so it stays visible.
 *  A second miss rethrows the second error: still fail closed. */
async function loadOwnWithRecheck(debateId: string, loadOwn: LoadOwnDebate, route: string): Promise<unknown> {
  try {
    return await loadOwn(debateId);
  } catch (first) {
    log.api.warn({ component: 'anon-limits', route, err: String(first), hasAnonymousSessionId: getAnonymousSessionId() !== undefined, recheckMs: ANON_DEBATE_RECHECK_MS },
      'Anonymous debate not found on first read; re-reading once (t/1108)');
    await new Promise<void>((resolve) => setTimeout(resolve, ANON_DEBATE_RECHECK_MS));
    const second = await loadOwn(debateId);
    log.api.warn({ component: 'anon-limits', route, hasAnonymousSessionId: getAnonymousSessionId() !== undefined },
      'Anonymous debate found on the re-read: the first read missed a saved session (t/1108)');
    return second;
  }
}

/** The shape verdict for a debate AI call: the caller's OWN saved session checked by check A, with the short-lived cache keyed
 *  by storage id + debate id. A missing session, an unsafe id or a storage failure all read as 'unsaved' (fail closed). */
async function callShapeVerdict(debateId: string, loadOwn: LoadOwnDebate, now: number, route: string, topic: TopicContext): Promise<ShapeVerdict> {
  const key = cacheKey(debateId, topic.id);
  const cached = shapeCache.get(key);
  if (cached && cached.expiresAt > now) return cached.verdict;
  let own: unknown = null;
  try {
    own = await loadOwnWithRecheck(debateId, loadOwn, route);
  } catch (err) {
    // An unsafe id, or a storage failure: refuse (fail closed), exactly as for a debate that isn't there.
    log.api.warn({ component: 'anon-limits', route, err, hasAnonymousSessionId: getAnonymousSessionId() !== undefined }, 'Anonymous debate call refused: the saved session could not be read (fail closed, t/723)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'anon-limits', level: 'warn', message: 'Anonymous debate session read failed; refusing the call',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  const verdict = own ? anonDebateShapeViolation(own, topic) : UNSAVED;
  remember(key, verdict, now);
  return verdict;
}

/** Check C (t/802): a server-owned per-visitor per-day counter, ONE atomic CAS per admitted call. True when the response was
 *  written. Fails closed: a counter failure is a 503 retryable:true, never an admission. */
async function refuseOverCounter(res: ServerResponse, route: string, debateId: string, ipKey?: string, signedIn = false): Promise<boolean> {
  const limits = anonDebateLimitsConfig();
  try {
    const admission = await admitAnonDebateCall(getStorageUserId(), debateId, { perDebateCalls: limits.perDebateCalls, debatesPerDay: limits.debatesPerDay });
    if (!admission.admitted) {
      return refuseAnonLimit(res, route, { code: admission.reason === 'budget' ? 'anon_debate_budget' : 'anon_debate_daily', detail: admission.reason, limit: admission.limit }, signedIn);
    }
    // t/1496: the per-ADDRESS daily count runs SECOND, so a visitor already over their own limit never spends one of the
    // address's slots (Security p/93#320: six refused ids from one visitor must not lock a shared address). It runs on every
    // call of the debate, not only the first: an admitted debate is a read with no write, and a debate it refused stays refused.
    // It reuses the per-visitor refusal (code anon_debate_daily, which the client already words), so the 403 body is the same shape.
    if (ipKey === undefined) return false;
    const ip = await admitAnonIpDebate(ipKey, debateId, limits.debatesPerIpPerDay);
    if (ip.admitted) return false;
    return refuseAnonLimit(res, route, { code: 'anon_debate_daily', detail: 'ip_daily', limit: ip.limit }, signedIn);
  } catch (err) {
    log.api.warn({ component: 'anon-limits', route, code: (err as { code?: string }).code, err: String(err) }, 'Anonymous debate call refused: the per-visitor counter could not be read or written (fail closed, t/811)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'anon-limits', level: 'warn', message: 'Anonymous debate counter failed; refusing the call',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
    res.end(JSON.stringify({ error: 'The usage counter is temporarily unavailable; retry shortly.', retryable: true, retryAfterMs: 5000 }));
    return true;
  }
}

/** Checks B1 and B on a debate AI call (POST /api/ai/generate with a debateId). True when the response was written;
 *  nothing may be reserved, counted or sent then. */
export async function refuseAnonDebateCall(res: ServerResponse, debateId: string | undefined, loadOwn: LoadOwnDebate, topic: TopicContext, now: number = Date.now(), ipKey?: string): Promise<boolean> {
  if (!debateId || !isHostedAnonymousRequest()) return false;
  const route = 'POST /api/ai/generate';
  if (refuseUnkeyedAnonDebate(res, route)) return true;
  const verdict = await callShapeVerdict(debateId, loadOwn, now, route, topic);
  if (verdict) return refuseAnonLimit(res, route, verdict);
  // The counter runs AFTER the flag, B1, ownership and shape checks, so a call refused earlier creates no record.
  return refuseOverCounter(res, route, debateId, ipKey);
}

/** The saved debate's own model is a Gemini one. False when the debate can't be read. */
async function savedDebateRunsOnGemini(debateId: string, loadOwn: LoadOwnDebate, route: string): Promise<boolean> {
  try {
    const model = (await loadOwnWithRecheck(debateId, loadOwn, route) as { debate_model?: unknown } | null)?.debate_model;
    return typeof model === 'string' && resolveBackend(model, null) === 'gemini';
  } catch (err) {
    log.api.warn({ component: 'anon-limits', route, err: String(err) }, 'Saved debate unreadable for a user with another key: not counted as a free debate (t/3697)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'anon-limits', level: 'warn', message: 'Saved debate unreadable; the call is not counted as a free debate',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

/**
 * t/3697: checks B and C on a debate AI call by a signed-in user on the free keys. True when the response was written.
 * With no key at all, every debate call is a free debate, so an unreadable debate is refused (fail closed). With another
 * provider's key, it is one only when the saved debate's own model is Gemini; helper steps of their other debates pass.
 */
export async function refuseFreeKeyDebateCall(
  res: ServerResponse, debateId: string | undefined, loadOwn: LoadOwnDebate, topic: () => Promise<TopicContext>,
  user: { hasOtherKey: boolean }, ipKey: string, now: number = Date.now(),
): Promise<boolean> {
  if (!debateId) return false;
  const route = 'POST /api/ai/generate';
  if (user.hasOtherKey && !await savedDebateRunsOnGemini(debateId, loadOwn, route)) return false;
  const verdict = await callShapeVerdict(debateId, loadOwn, now, route, await topic());
  if (verdict) return refuseAnonLimit(res, route, verdict, true);
  return refuseOverCounter(res, route, debateId, ipKey, true);
}
