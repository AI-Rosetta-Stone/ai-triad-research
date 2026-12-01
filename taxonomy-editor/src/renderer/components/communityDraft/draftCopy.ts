// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/924: Design's wording for the community draft review page (t/924#2, p/25#331), verbatim. One place so the
// page and its tests can't drift.

import type { DraftFailure } from '../../bridge/communityDraftApi';

/** Absolute date and time in the reader's locale ('Dec 3, 2026, 4:12 PM'): a date alone is ambiguous on the last day. */
export function formatExpiry(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'soon';
  return d.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

export const noticeText = (expiry: string): string =>
  `This draft was sent from the app. We can't confirm it matches the answer its sender saw, so check it before you submit. `
  + `A moderator reviews every submission before anything is published to the Community. If you don't submit it, it expires on ${expiry}.`;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The dropped-items sentence: only above 0, each clause only above its own 0, counts only (no ids). null when nothing was dropped. */
export function droppedText(droppedRefs: number, droppedOther: number): string | null {
  const clauses: string[] = [];
  if (droppedRefs > 0) clauses.push(`${plural(droppedRefs, 'taxonomy reference', 'taxonomy references')} we couldn't match`);
  if (droppedOther > 0) clauses.push(`${plural(droppedOther, 'other item', 'other items')} that submissions can't include`);
  if (clauses.length === 0) return null;
  return `We left out ${clauses.join(' and ')}. What you see here is what will be submitted.`;
}

/** Seconds to a phrase; 'later' when the server sent no Retry-After, so we never promise a time we don't know. */
export function waitPhrase(retryAfterS: number | undefined): string {
  if (!retryAfterS || retryAfterS <= 0) return 'later';
  if (retryAfterS < 60) return `in ${plural(retryAfterS, 'second', 'seconds')}`;
  return `in ${plural(Math.ceil(retryAfterS / 60), 'minute', 'minutes')}`;
}

export const SIGN_IN_TEXT = 'Sign in to review this draft';
export const UNAVAILABLE_TEXT = "This draft has expired or can't be found. Send it again from the app.";
export const ALREADY_SUBMITTED_TEXT = 'This draft was already submitted. A moderator will look at it.';
export const ERROR_TEXT = "Couldn't submit this draft. Check your connection and try again.";
export const SUCCESS_TEXT = 'Submitted for review. A moderator will look at it before anything is published.';

export const tooManyText = (expiry: string): string =>
  `You have too many submissions waiting for review. Try again after a moderator has looked at some of them. This draft stays available until ${expiry}.`;
export const queueFullText = (retryAfterS: number | undefined): string =>
  `The review queue is full. Try again ${waitPhrase(retryAfterS)}.`;

/** The in-page line for a failed submit (the button stays, enabled). null for failures that replace the page. */
export function submitFailureText(reason: DraftFailure, expiry: string, retryAfterS: number | undefined): string | null {
  switch (reason) {
    case 'user_cap_reached': return tooManyText(expiry);
    case 'queue_full': return queueFullText(retryAfterS);
    case 'failed': return ERROR_TEXT;
    default: return null;
  }
}
