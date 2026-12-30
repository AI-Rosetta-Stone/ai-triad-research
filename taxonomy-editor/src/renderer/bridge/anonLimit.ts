// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/725 (t/723, server contract t/724#4): the server's refusals of an anonymous visitor's debate or op-ed, as
// stable codes the UI maps to Design's lines (t/725, Design p/25#221). The mapping is on `reason` + `code`,
// never on the server's sentence. The contract:
//   401 { reason: 'no_session' }                                  the visitor has no session
//   403 { reason: 'anon_limit', code, signInRequired, limit? }    a limit of the anonymous tier
//   503 { retryable: true }                                       the counter store is down: a failure, not a sign-in
// codes: anon_oped_voices, anon_debate_kind, anon_debate_turns, anon_debate_unsaved, anon_debate_budget,
// anon_debate_daily. Any other 403/401/503 (anon_route_blocked and the rest) is not handled here.

import { isSessionAnonymous } from './sessionAnonymity';

export type AnonLimitCode =
  | 'anon_oped_voices' | 'anon_debate_kind' | 'anon_debate_turns'
  | 'anon_debate_unsaved' | 'anon_debate_budget' | 'anon_debate_daily';

export type AnonRefusal =
  | { kind: 'limit'; code: AnonLimitCode; limit?: number }
  | { kind: 'no_session' }
  /** t/961: 403 { reason: 'anon_debates_disabled' } — the `anon-debates` flag is OFF; not an `anon_limit` code. */
  | { kind: 'debates_disabled' }
  /** t/1510 (t/1494): the shared free pool refused a debate call. Keyed on the body's `error`, not `reason`/`code`. */
  | { kind: 'free_pool'; code: FreePoolDebateCode };

/** t/1510: POST /api/ai/generate on a debate call (server ai/freePoolBudgetGate.ts):
 *   429 { error: 'free_pool_debate_limit' }   2 debates already open for this ADDRESS (not this guest)
 *   429 { error: 'free_pool_exhausted' }      today's shared free budget is spent (resetsAt: next UTC day)
 *   503 { error: 'free_pool_unavailable' }    the budget store is down: retry shortly
 *  The server's `message` mentions adding an API key, which a guest cannot do, so the UI words it itself. */
export type FreePoolDebateCode = 'free_pool_debate_limit' | 'free_pool_exhausted' | 'free_pool_unavailable';

const CODES: ReadonlySet<string> = new Set<AnonLimitCode>([
  'anon_oped_voices', 'anon_debate_kind', 'anon_debate_turns', 'anon_debate_unsaved', 'anon_debate_budget', 'anon_debate_daily',
]);

const FREE_POOL_STATUS: Readonly<Record<string, number>> = { free_pool_debate_limit: 429, free_pool_exhausted: 429, free_pool_unavailable: 503 };

function freePoolRefusal(status: number, error: unknown): AnonRefusal | null {
  return typeof error === 'string' && FREE_POOL_STATUS[error] === status ? { kind: 'free_pool', code: error as FreePoolDebateCode } : null;
}

/** The refusal in a response body, given the HTTP status. Null for anything that isn't one of these. */
export function anonRefusalFromBody(status: number, body: unknown): AnonRefusal | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { reason?: unknown; code?: unknown; limit?: unknown; error?: unknown };
  const pool = freePoolRefusal(status, b.error);
  if (pool) return pool;
  if (status === 401 && b.reason === 'no_session') return { kind: 'no_session' };
  if (status === 403 && b.reason === 'anon_debates_disabled') return { kind: 'debates_disabled' };
  if (status === 403 && b.reason === 'anon_limit' && typeof b.code === 'string' && CODES.has(b.code)) {
    return { kind: 'limit', code: b.code as AnonLimitCode, ...(typeof b.limit === 'number' ? { limit: b.limit } : {}) };
  }
  return null;
}

/** The JSON object the bridge embeds in an error's problem text after "HTTP <status>: ", if it parses. */
function bodyFromProblem(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { /* telemetry — silent by design: no JSON in the text means it is not one of these refusals */ return undefined; }
}

/** The refusal on a bridge error (web-bridge's ActionableError carries `httpStatus` and the body in its problem
 *  text). A thrown error that already carries the parsed refusal (`anonRefusal`) wins. */
export function anonRefusalOf(err: unknown): AnonRefusal | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { anonRefusal?: AnonRefusal; httpStatus?: number; problem?: unknown; message?: unknown };
  if (e.anonRefusal) return e.anonRefusal;
  if (typeof e.httpStatus !== 'number') return null;
  // Each text on its own: an ActionableError's `message` repeats the `problem` (and its JSON body), so joining the
  // two made the slice from the first '{' to the last '}' span two objects and fail to parse (t/1013, staging 03:08Z).
  for (const text of [e.problem, e.message]) {
    const refusal = anonRefusalFromBody(e.httpStatus, bodyFromProblem(String(text ?? '')));
    if (refusal) return refusal;
  }
  return null;
}

/** t/3698: the same limits for a signed-in user on our free key, who has nothing to sign in to (Design t/3698#5, #8). */
export const OWN_KEY_DEBATE_LINES = {
  kind: 'Add your own key to run Deep dive and Socratic debates.',
  turns: 'This debate has reached the length limit for free debates. Add your own Gemini key to continue it.',
  budget: 'This debate has used all the AI calls a free debate allows. Add your own Gemini key to continue it.',
  daily: 'No free debates left for today. Add your own key, or try again tomorrow.',
  region: "The free key isn't available where you are. Add your own key to start a debate.",
  off: 'Free debates are off right now. Add your own key to start a debate.',
};

const SIGNED_IN_CODE_LINES: Partial<Record<AnonLimitCode, string>> = {
  anon_debate_kind: OWN_KEY_DEBATE_LINES.kind, anon_debate_turns: OWN_KEY_DEBATE_LINES.turns,
  anon_debate_budget: OWN_KEY_DEBATE_LINES.budget, anon_debate_daily: OWN_KEY_DEBATE_LINES.daily,
};

/** True for a refusal whose remedy is signing in. anon_debate_unsaved is not: the debate wasn't saved, and
 *  signing in doesn't fix that (Design p/25#221, item 3). */
export function refusalOffersSignIn(r: AnonRefusal, anonymous: boolean = isSessionAnonymous()): boolean {
  // A free-pool refusal offers sign-in to a guest only; an outage is retried, not fixed by signing in.
  if (r.kind === 'free_pool') return anonymous && r.code !== 'free_pool_unavailable';
  if (r.kind === 'limit' && !anonymous && SIGNED_IN_CODE_LINES[r.code]) return false; // t/3698
  return r.kind !== 'limit' || r.code !== 'anon_debate_unsaved';
}

/** t/961 (Design p/18#197): shown when anonymous debates are switched off, on the refusal and in place of Start. */
export const ANON_DEBATES_OFF_LINE = 'Anonymous debates are off right now. Sign in to run debates.';

/** t/1510 (TL p/10#765 wording; the exhausted line is the TL's, adapted so it works for a guest: no key to add). */
export const FREE_POOL_DEBATE_LINES: Record<FreePoolDebateCode, string> = {
  free_pool_debate_limit: 'Two guest debates are already running from your network. Wait for one to finish, or sign in to run more.',
  free_pool_exhausted: 'Free debates are used up for today. Sign in, or try again tomorrow.',
  free_pool_unavailable: 'Free debates are temporarily unavailable. Try again in a moment.',
};
/** The same refusals for a signed-in visitor (TL p/10#768): no sign-in to offer, and a key they can add. */
export const FREE_POOL_DEBATE_LINES_SIGNED_IN: Record<FreePoolDebateCode, string> = {
  free_pool_debate_limit: 'Two free debates are already running from your network. Wait for one to finish, or add your own AI key in Settings > API Keys.',
  free_pool_exhausted: 'Free AI access is used up for today. Add your own AI key in Settings > API Keys, or try again tomorrow.',
  free_pool_unavailable: 'Free AI access is temporarily unavailable. Try again in a moment.',
};

/** Design's lines, verbatim (t/725#3, p/25#221). Never the server's sentence. */
export function anonRefusalLine(r: AnonRefusal, anonymous: boolean = isSessionAnonymous()): string {
  if (r.kind === 'no_session') return 'Your session has ended. Sign in to continue.';
  if (r.kind === 'debates_disabled') return ANON_DEBATES_OFF_LINE;
  if (r.kind === 'free_pool') return (anonymous ? FREE_POOL_DEBATE_LINES : FREE_POOL_DEBATE_LINES_SIGNED_IN)[r.code];
  const signedIn = anonymous ? undefined : SIGNED_IN_CODE_LINES[r.code];
  if (signedIn) return signedIn;
  switch (r.code) {
    case 'anon_oped_voices': return 'Sign in to create more than one voice at a time.';
    case 'anon_debate_kind': return 'Sign in to run Deep dive and Socratic debates.';
    case 'anon_debate_turns': return 'This debate has reached the length limit for debates without signing in. Sign in to continue it.';
    case 'anon_debate_unsaved': return "This debate couldn't be saved, so it can't continue. Try starting it again.";
    case 'anon_debate_budget': return 'This debate has used all the AI calls allowed without signing in. Sign in to continue it.';
    case 'anon_debate_daily': return "You've started all the debates allowed per day without signing in. Sign in to start more, or try again tomorrow.";
  }
}

/** A 503 with retryable true is a failure to retry, never a sign-in prompt (TL t/724#7, Security t/724#5). */
export const RETRYABLE_FAILURE_LINE = 'Something went wrong on our side. Try again in a moment.';

/** t/1013 (Design's wording): an anonymous visitor's save was refused for a reason with no more specific line. No HTTP
 *  status and no turn count here (both stay in the flight recorder); the debate bar adds Retry, Export and the sign-in links. */
export const ANON_SAVE_FAILED_LINE = "This debate couldn't be saved. The latest turns may be lost when you close this tab. Export it now, or sign in to keep your debates.";

export function isRetryableFailure(status: number | undefined, body: unknown): boolean {
  return status === 503 && !!body && typeof body === 'object' && (body as { retryable?: unknown }).retryable === true;
}

/** True when a bridge error is a 503 whose body says retryable (the anonymous counter store is down). */
export function isRetryableFailureOf(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { httpStatus?: number; problem?: unknown; message?: unknown };
  return isRetryableFailure(e.httpStatus, bodyFromProblem(`${String(e.problem ?? '')} ${String(e.message ?? '')}`));
}

// ── The server's Quick take shape ──

export interface QuickTakeSessionShape {
  protocol_id?: string;
  adaptive_staging?: { step_mode?: boolean; phase_bounds_override?: { maxConfrontationRounds?: number; maxArgumentationRounds?: number; maxConcludingRounds?: number } };
}

/** The server's Quick take shape (t/724#4 check A): protocol `structured`, each phase at most 1 round, no step mode. A missing
 *  protocol or round override is not a Quick take: the server refuses it rather than defaulting. */
export function isQuickTakeShaped(session: QuickTakeSessionShape): boolean {
  const staging = session.adaptive_staging;
  const bounds = staging?.phase_bounds_override;
  if (session.protocol_id !== 'structured' || staging?.step_mode === true || !bounds) return false;
  return [bounds.maxConfrontationRounds, bounds.maxArgumentationRounds, bounds.maxConcludingRounds]
    .every(n => typeof n === 'number' && n <= 1);
}
