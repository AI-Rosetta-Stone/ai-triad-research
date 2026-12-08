// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * A billing failure is account-level, not a per-stage error (t/1551). When a provider answers 402 / "prepayment
 * credits are depleted" / "credit balance is too low", every later call on that backend fails the same way, so the
 * debate engine used to log about 25 separate stage failures (turns, moderator selection, synthesis) with no
 * explanation. This module classifies the failure once and gives callers one typed error with a clear message.
 *
 * Design note (v1): the engine stops on the first billing failure when no `fallbackChain` is configured, so in a
 * mixed-backend debate one backend's 402 also stops the seats on other backends. With a chain it classifies the
 * error but lets failover run. A per-seat check is the refinement if mixed debates turn out to be common (t/1558).
 *
 * `BILLING_FAILURE_CODE` on `ActionableError.code` is the stable marker a UI uses to show "credits depleted: top up
 * or switch backend" and to offer resume. Pure, no I/O, safe in the renderer.
 */

import { ActionableError } from './errors.js';

export const BILLING_FAILURE_CODE = 'BILLING_FAILURE';

export interface BillingFailureInfo {
  /** Provider name taken from the error ("Gemini", "Claude", ...), or 'the AI provider'. */
  backend: string;
  /** The provider's own message, bounded. */
  detail: string;
}

// Specific on purpose: a bare 402 inside a timestamp or sequence number must not match, and a 429 "exceeded your
// current quota" is a rate limit that clears by waiting, so it is NOT here.
const BILLING_PATTERNS: readonly RegExp[] = [
  /\berror 402\b/i,
  /\bstatus:? 402\b/i,
  /\bhttp 402\b/i,
  /"code"\s*:\s*402\b/,
  /\bcode:? 402\b/i,
  /payment required/i,
  /prepayment credits (?:are )?depleted/i,
  /credit balance is too low/i,
  /insufficient (?:credits|funds)/i,
];

const BACKEND_RE = /\b([A-Za-z][A-Za-z0-9.]*) API error\b/;

/** The billing failure an error carries, or null. Never throws. */
export function detectBillingFailure(err: unknown): BillingFailureInfo | null {
  if (err instanceof BillingFailureError) return { backend: err.backend, detail: err.detail };
  const status = (err as { status?: unknown; httpStatus?: unknown } | null);
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const byStatus = status?.status === 402 || status?.httpStatus === 402;
  if (!byStatus && !BILLING_PATTERNS.some(re => re.test(msg))) return null;
  const backend = BACKEND_RE.exec(msg)?.[1] ?? 'the AI provider';
  return { backend, detail: msg.replace(/\s+/g, ' ').trim().slice(0, 300) };
}

/** The one error a billing failure becomes. `code` is BILLING_FAILURE_CODE, `httpStatus` 402. */
export class BillingFailureError extends ActionableError {
  public readonly backend: string;
  public readonly detail: string;

  constructor(info: BillingFailureInfo, innerError?: unknown) {
    super({
      goal: 'Continue the debate',
      problem: `${info.backend} credits are depleted (billing, not a fault in the debate). Calls to ${info.backend} will keep failing until the account is topped up.`,
      location: 'debate engine (billing failure)',
      nextSteps: [
        `Top up the ${info.backend} account (for Gemini: AI Studio), or switch the debate to another backend`,
        'Resume the debate: the partial transcript is kept',
      ],
      innerError,
      httpStatus: 402,
      code: BILLING_FAILURE_CODE,
    });
    this.name = 'BillingFailureError';
    this.backend = info.backend;
    this.detail = info.detail;
    Object.setPrototypeOf(this, BillingFailureError.prototype);
  }
}

/** True for a BillingFailureError or an ActionableError carrying the billing code. */
export function isBillingFailureError(err: unknown): err is ActionableError {
  return err instanceof BillingFailureError || (err instanceof ActionableError && err.code === BILLING_FAILURE_CODE);
}
