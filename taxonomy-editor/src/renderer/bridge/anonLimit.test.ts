// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/725 (t/723; server contract t/724#4): refusals map on reason + code, never on the server's sentence.

import { describe, it, expect } from 'vitest';
import {
  anonRefusalFromBody, anonRefusalOf, anonRefusalLine, refusalOffersSignIn, isRetryableFailure, RETRYABLE_FAILURE_LINE,
  FREE_POOL_DEBATE_LINES, FREE_POOL_DEBATE_LINES_SIGNED_IN,
  type AnonLimitCode,
} from './anonLimit';
import { setSessionAnonymous } from './sessionAnonymity';
import { preStreamFreePoolCode } from './opedFreePool';
import { ActionableError } from '@lib/debate/errors';

const CODES: AnonLimitCode[] = ['anon_oped_voices', 'anon_debate_kind', 'anon_debate_turns', 'anon_debate_unsaved', 'anon_debate_budget', 'anon_debate_daily'];

describe('anonRefusalFromBody', () => {
  it.each(CODES)('403 anon_limit + %s is a limit refusal', (code) => {
    expect(anonRefusalFromBody(403, { error: 'any sentence at all', reason: 'anon_limit', code, signInRequired: true, retryable: false })).toEqual({ kind: 'limit', code });
  });

  it('carries the limit number when the server sends one', () => {
    expect(anonRefusalFromBody(403, { reason: 'anon_limit', code: 'anon_debate_turns', limit: 13 })).toEqual({ kind: 'limit', code: 'anon_debate_turns', limit: 13 });
  });

  it('401 no_session is a no-session refusal', () => {
    expect(anonRefusalFromBody(401, { error: 'x', reason: 'no_session' })).toEqual({ kind: 'no_session' });
  });

  it('maps on reason + code, not the sentence: the right sentence with the wrong reason or code is not a refusal', () => {
    expect(anonRefusalFromBody(403, { error: 'Sign in to run Deep dive and Socratic debates.' })).toBeNull();
    expect(anonRefusalFromBody(403, { reason: 'anon_route_blocked', code: 'anon_debate_kind' })).toBeNull();
    expect(anonRefusalFromBody(403, { reason: 'anon_limit', code: 'something_new' })).toBeNull();
    expect(anonRefusalFromBody(403, { reason: 'anon_limit' })).toBeNull();
  });

  it('the status must match: a 200, 429 or 500 with the same body is not a refusal', () => {
    for (const status of [200, 400, 429, 500, 503]) {
      expect(anonRefusalFromBody(status, { reason: 'anon_limit', code: 'anon_debate_kind' })).toBeNull();
    }
    expect(anonRefusalFromBody(403, { reason: 'no_session' })).toBeNull();
  });

  it('ignores a body that is not an object', () => {
    expect(anonRefusalFromBody(403, null)).toBeNull();
    expect(anonRefusalFromBody(403, 'anon_limit')).toBeNull();
  });
});

describe('anon_debates_disabled (t/961)', () => {
  const OFF = 'Anonymous debates are off right now. Sign in to run debates.';
  it('a 403 with reason anon_debates_disabled is the flag-off refusal, with the ruled line', () => {
    const r = anonRefusalFromBody(403, { error: 'SERVER SENTENCE', reason: 'anon_debates_disabled', retryable: false });
    expect(r).toEqual({ kind: 'debates_disabled' });
    expect(anonRefusalLine(r!)).toBe(OFF);
    expect(refusalOffersSignIn(r!)).toBe(true);
  });
  it('only on a 403', () => {
    expect(anonRefusalFromBody(401, { reason: 'anon_debates_disabled' })).toBeNull();
    expect(anonRefusalFromBody(503, { reason: 'anon_debates_disabled' })).toBeNull();
  });
  it('is read out of a bridge error', () => {
    const err = Object.assign(new Error('x'), { httpStatus: 403, problem: `POST /api/ai/generate failed with HTTP 403: ${JSON.stringify({ reason: 'anon_debates_disabled', retryable: false })}` });
    expect(anonRefusalOf(err)).toEqual({ kind: 'debates_disabled' });
  });
});

describe('anonRefusalOf (a bridge error)', () => {
  const bridgeError = (httpStatus: number, body: unknown) =>
    Object.assign(new Error('x'), { httpStatus, problem: `POST /api/ai/generate failed with HTTP ${httpStatus}: ${JSON.stringify(body)}` });

  it('reads the refusal out of the body embedded in the error text', () => {
    expect(anonRefusalOf(bridgeError(403, { error: 'e', reason: 'anon_limit', code: 'anon_debate_budget', limit: 160 }))).toEqual({ kind: 'limit', code: 'anon_debate_budget', limit: 160 });
    expect(anonRefusalOf(bridgeError(401, { reason: 'no_session' }))).toEqual({ kind: 'no_session' });
  });

  it('a 503 retryable failure is not a refusal', () => {
    expect(anonRefusalOf(bridgeError(503, { reason: 'anon_limit', code: 'anon_debate_budget', retryable: true }))).toBeNull();
  });

  it('is null for an error without a status, or an unrelated 403', () => {
    expect(anonRefusalOf(new Error('boom'))).toBeNull();
    expect(anonRefusalOf(bridgeError(403, { reason: 'anon_route_blocked' }))).toBeNull();
    expect(anonRefusalOf(null)).toBeNull();
  });

  it('a refusal already on the error wins', () => {
    const err = Object.assign(new Error('x'), { anonRefusal: { kind: 'no_session' as const } });
    expect(anonRefusalOf(err)).toEqual({ kind: 'no_session' });
  });
});

describe("Design's lines (t/725#3, p/25#221), verbatim", () => {
  const line = (code: AnonLimitCode) => anonRefusalLine({ kind: 'limit', code });
  it('one per code', () => {
    expect(line('anon_oped_voices')).toBe('Sign in to create more than one voice at a time.');
    expect(line('anon_debate_kind')).toBe('Sign in to run Deep dive and Socratic debates.');
    expect(line('anon_debate_turns')).toBe('This debate has reached the length limit for debates without signing in. Sign in to continue it.');
    expect(line('anon_debate_unsaved')).toBe("This debate couldn't be saved, so it can't continue. Try starting it again.");
    expect(line('anon_debate_budget')).toBe('This debate has used all the AI calls allowed without signing in. Sign in to continue it.');
    expect(line('anon_debate_daily')).toBe("You've started all the debates allowed per day without signing in. Sign in to start more, or try again tomorrow.");
    expect(anonRefusalLine({ kind: 'no_session' })).toBe('Your session has ended. Sign in to continue.');
  });

  it('only anon_debate_unsaved is not a sign-in prompt (signing in does not fix an unsaved debate)', () => {
    expect(refusalOffersSignIn({ kind: 'limit', code: 'anon_debate_unsaved' })).toBe(false);
    for (const code of CODES.filter(c => c !== 'anon_debate_unsaved')) expect(refusalOffersSignIn({ kind: 'limit', code })).toBe(true);
    expect(refusalOffersSignIn({ kind: 'no_session' })).toBe(true);
  });
});

describe('isRetryableFailure', () => {
  it('a 503 with retryable true is a failure to retry, with its own line', () => {
    expect(isRetryableFailure(503, { retryable: true })).toBe(true);
    expect(RETRYABLE_FAILURE_LINE).toBe('Something went wrong on our side. Try again in a moment.');
  });
  it('not for a 503 without the flag, or for any other status', () => {
    expect(isRetryableFailure(503, { retryable: false })).toBe(false);
    expect(isRetryableFailure(503, {})).toBe(false);
    expect(isRetryableFailure(500, { retryable: true })).toBe(false);
  });
});

describe('op-ed create: anon_oped_voices (preStreamFreePoolCode)', () => {
  it('maps 403 reason anon_limit + code anon_oped_voices, whatever the sentence says', () => {
    expect(preStreamFreePoolCode(403, { error: 'whatever', reason: 'anon_limit', code: 'anon_oped_voices', limit: 1 })).toBe('anon_oped_voices');
  });
  it('does not map the sentence alone, or another code', () => {
    expect(preStreamFreePoolCode(403, { error: 'anon_oped_voices' })).toBeNull();
    expect(preStreamFreePoolCode(403, { reason: 'anon_limit', code: 'anon_debate_kind' })).toBeNull();
  });
});

describe('anonRefusalOf on the real bridge error (t/1013)', () => {
  // The bridge throws an ActionableError whose `message` is a multi-line block that REPEATS the `problem` text,
  // JSON body included. Joining the two texts made the first-'{' to last-'}' slice span two objects, which does not
  // parse, so a recognised refusal came back null and the debate bar said 'Check your API key' (staging 03:08Z).
  function bridgeError(status: number, body: unknown) {
    const err = new ActionableError({
      goal: 'Incrementally save debate session',
      problem: `PATCH /api/debates/d1 failed with HTTP ${status}: ${JSON.stringify(body)}`,
      location: 'web-bridge.patchDebateDelta',
      nextSteps: ['Sign in to keep your debates'],
    });
    (err as ActionableError & { httpStatus: number }).httpStatus = status;
    return err;
  }

  it('recognises a length-limit refusal carried by an ActionableError', () => {
    const err = bridgeError(403, { reason: 'anon_limit', code: 'anon_debate_turns', retryable: false, signInRequired: true });
    expect(err.message).toContain(err.problem); // the duplication this test guards against
    expect(anonRefusalOf(err)).toEqual({ kind: 'limit', code: 'anon_debate_turns' });
  });

  it('recognises no_session and debates_disabled the same way', () => {
    expect(anonRefusalOf(bridgeError(401, { reason: 'no_session' }))).toEqual({ kind: 'no_session' });
    expect(anonRefusalOf(bridgeError(403, { reason: 'anon_debates_disabled' }))).toEqual({ kind: 'debates_disabled' });
  });

  it('still null for an unrelated 403', () => {
    expect(anonRefusalOf(bridgeError(403, { reason: 'anon_route_blocked' }))).toBeNull();
  });

  it('reads the body from `message` when `problem` carries none (the message-only leg)', () => {
    const err = Object.assign(new Error('POST /api/x failed with HTTP 403: ' + JSON.stringify({ reason: 'anon_limit', code: 'anon_debate_budget' })), { httpStatus: 403 });
    expect(anonRefusalOf(err)).toEqual({ kind: 'limit', code: 'anon_debate_budget' });
    // and a message-only error with no JSON is not a refusal
    expect(anonRefusalOf(Object.assign(new Error('plain failure'), { httpStatus: 403 }))).toBeNull();
  });
});

// t/1510 (t/1494; server ai/freePoolBudgetGate.ts): the free pool's refusals of a debate call. The code is in the body's `error`.
describe('free-pool debate refusals (t/1510)', () => {
  const bridgeError = (httpStatus: number, body: unknown) =>
    Object.assign(new Error('x'), { httpStatus, problem: `POST /api/ai/generate failed with HTTP ${httpStatus}: ${JSON.stringify(body)}` });
  const LIMIT = { error: 'free_pool_debate_limit', message: 'You already have the maximum number of free-tier debates running. Add your own key in Settings → API Keys.' };
  const EXHAUSTED = { error: 'free_pool_exhausted', message: "Today's free AI capacity is used up. Add your own key in Settings → API Keys.", resetsAt: '2026-12-08T00:00:00.000Z' };
  const UNAVAILABLE = { error: 'free_pool_unavailable', message: 'Free AI capacity tracking is temporarily unavailable. Add your own key in Settings → API Keys.' };

  it('429 free_pool_debate_limit and free_pool_exhausted, and 503 free_pool_unavailable, are free-pool refusals', () => {
    expect(anonRefusalFromBody(429, LIMIT)).toEqual({ kind: 'free_pool', code: 'free_pool_debate_limit' });
    expect(anonRefusalFromBody(429, EXHAUSTED)).toEqual({ kind: 'free_pool', code: 'free_pool_exhausted' });
    expect(anonRefusalFromBody(503, UNAVAILABLE)).toEqual({ kind: 'free_pool', code: 'free_pool_unavailable' });
  });

  it('the status must match, and an unknown error code is not a refusal', () => {
    expect(anonRefusalFromBody(403, LIMIT)).toBeNull();
    expect(anonRefusalFromBody(503, LIMIT)).toBeNull();
    expect(anonRefusalFromBody(429, UNAVAILABLE)).toBeNull();
    expect(anonRefusalFromBody(429, { error: 'something_new' })).toBeNull();
    expect(anonRefusalFromBody(429, { reason: 'free_pool_debate_limit' })).toBeNull(); // `reason` is not the field
  });

  it('is read from a bridge error, and the line is ours, never the server sentence (which tells a guest to add a key)', () => {
    for (const [status, body, code] of [[429, LIMIT, 'free_pool_debate_limit'], [429, EXHAUSTED, 'free_pool_exhausted'], [503, UNAVAILABLE, 'free_pool_unavailable']] as const) {
      const r = anonRefusalOf(bridgeError(status, body));
      expect(r).toEqual({ kind: 'free_pool', code });
      const line = anonRefusalLine(r!, true);
      expect(line).toBe(FREE_POOL_DEBATE_LINES[code]);
      expect(line).not.toMatch(/API Keys|Settings/);
    }
  });

  it('the debate-limit and budget lines point a guest to sign in or wait; an outage line does not ask for a sign-in', () => {
    expect(FREE_POOL_DEBATE_LINES.free_pool_debate_limit).toBe('Two guest debates are already running from your network. Wait for one to finish, or sign in to run more.');
    expect(FREE_POOL_DEBATE_LINES.free_pool_exhausted).toBe('Free debates are used up for today. Sign in, or try again tomorrow.');
    expect(refusalOffersSignIn({ kind: 'free_pool', code: 'free_pool_debate_limit' })).toBe(true);
    expect(refusalOffersSignIn({ kind: 'free_pool', code: 'free_pool_exhausted' })).toBe(true);
    expect(refusalOffersSignIn({ kind: 'free_pool', code: 'free_pool_unavailable' })).toBe(false);
  });

  it('a signed-in visitor gets the key wording and no sign-in offer', () => {
    expect(FREE_POOL_DEBATE_LINES_SIGNED_IN.free_pool_debate_limit).toBe('Two free debates are already running from your network. Wait for one to finish, or add your own AI key in Settings > API Keys.');
    expect(FREE_POOL_DEBATE_LINES_SIGNED_IN.free_pool_exhausted).toBe('Free AI access is used up for today. Add your own AI key in Settings > API Keys, or try again tomorrow.');
    for (const code of ['free_pool_debate_limit', 'free_pool_exhausted', 'free_pool_unavailable'] as const) {
      expect(anonRefusalLine({ kind: 'free_pool', code }, false)).toBe(FREE_POOL_DEBATE_LINES_SIGNED_IN[code]);
      expect(anonRefusalLine({ kind: 'free_pool', code }, false)).not.toMatch(/guest|[Ss]ign in/);
      expect(refusalOffersSignIn({ kind: 'free_pool', code }, false)).toBe(false);
    }
  });

  it('the default follows the session: a guest until the bootstrap says otherwise', () => {
    const r = { kind: 'free_pool', code: 'free_pool_debate_limit' } as const;
    try {
      expect(anonRefusalLine(r)).toBe(FREE_POOL_DEBATE_LINES.free_pool_debate_limit);
      setSessionAnonymous(false);
      expect(anonRefusalLine(r)).toBe(FREE_POOL_DEBATE_LINES_SIGNED_IN.free_pool_debate_limit);
    } finally { setSessionAnonymous(true); }
  });
});

describe('free-pool body guard (t/1504, Quality survivor from #6217)', () => {
  it('a non-string error is never a free-pool refusal, even when it coerces to a known key', () => {
    expect(anonRefusalFromBody(429, { error: ['free_pool_exhausted'] })).toBeNull();
    expect(anonRefusalFromBody(429, { error: { toString: () => 'free_pool_exhausted' } })).toBeNull();
    expect(anonRefusalFromBody(429, { error: 429 })).toBeNull();
    expect(anonRefusalFromBody(429, { error: 'free_pool_exhausted' })).toEqual({ kind: 'free_pool', code: 'free_pool_exhausted' });
  });
});
