// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/959 (CodeQL js/clear-text-cookie, Security p/93#234): the two Set-Cookie strings that clear the anonymous cookies at
// sign-in lacked `Secure`, although the cookies they clear are set with it on a hosted server. The Secure rule is the
// one the setters use (security/accessControl.ts anonymousSessionCookies; routes/anonSessionCreated.ts): on in production
// or whenever ALLOWED_ORIGINS is set, off for a local http server, where a Secure cookie would not be stored at all.

/** The Set-Cookie strings that expire the anonymous-session cookies. */
export function anonCookieClearHeaders(): string[] {
  const secure = process.env.NODE_ENV === 'production' || process.env.ALLOWED_ORIGINS ? '; Secure' : '';
  return [
    `auth_anonymous=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    `anon_session_id=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
  ];
}
