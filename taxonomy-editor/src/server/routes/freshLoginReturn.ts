// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/929 (Security ruling t/929#2): GET /api/auth/fresh-login/:provider may send the visitor back to ONE page after
// sign-in: a community draft review link, so a signed-out reviewer who followed it is not dropped on `/`.
//
// This is the first user-controlled value in a public redirect, so the rule is closed: the optional `return` query
// value is only ever COMPARED, never used. If it is exactly `/community/draft/<draftId>` the target is REBUILT from the
// validated id; anything else gives `/`. The raw value is never logged or put in a response header.

import { isDraftId } from '../community/draftStore.js';

const DRAFT_PREFIX = '/community/draft/';
/** The exact target is 52 characters; anything longer cannot match and is refused before any other work. */
const MAX_RETURN_LENGTH = 64;

/** The post-sign-in target: `/` or `/community/draft/<validated id>`. Pure; `rawUrl` is `req.url`. */
export function freshLoginReturnTarget(rawUrl: string | undefined): string {
  let values: string[];
  try {
    // URLSearchParams decodes once; a second decode is never applied, so a double-encoded value stays literal and fails.
    values = new URL(rawUrl ?? '', 'http://localhost').searchParams.getAll('return');
  } catch { /* telemetry — silent by design: the raw URL is untrusted input and is never logged; `/` is the answer */
    return '/'; // unparseable URL: nothing to honour
  }
  if (values.length !== 1) return '/'; // absent, or parameter pollution
  const value = values[0];
  if (value.length > MAX_RETURN_LENGTH) return '/';
  if (!value.startsWith(DRAFT_PREFIX)) return '/';
  const id = value.slice(DRAFT_PREFIX.length);
  if (!isDraftId(id)) return '/';
  return DRAFT_PREFIX + id;
}

/** The Easy Auth login URL for an allowlisted provider; the post-login target is encoded. */
export function freshLoginLocation(provider: string, rawUrl: string | undefined): string {
  return `/.auth/login/${provider}?post_login_redirect_uri=${encodeURIComponent(freshLoginReturnTarget(rawUrl))}`;
}
