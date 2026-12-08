// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1650: the decision the WebSocket upgrade makes (/ws/events and /ws/terminal), moved out of server.ts (which listens on import)
// so it can be tested at handler level with a fake request. BEHAVIOUR IS UNCHANGED from the inline isWebSocketAuthorized it replaces.
//
// Who may upgrade:
//   - AUTH_DISABLED=1 (local single-operator mode): everyone.
//   - AUTH_OPTIONAL=1 (the hosted web app): a request with an Easy Auth principal (a signed-in user), or one carrying the
//     auth_anonymous=1 cookie that the guest mint sets (the SAME cookie the HTTP optional-auth gate accepts). A visitor with
//     neither is refused: the HTTP side answers such an /api call 401 no_session and the client mints a session and retries,
//     but an upgrade has no such round trip, and behind Easy Auth the app's 401 reaches the browser as a 500 (t/1650).
//   - Otherwise: the allowlist, when one is configured; open when none is.
import type http from 'http';
import { parseCookies } from './httpCookies.js';

export interface WsAuthDeps {
  env: Record<string, string | undefined>;
  /** The Easy Auth principal name, or null (the single header-read path, getWebSocketUserId). */
  principalName: string | null;
  /** The identity provider header, '' when Azure auth is off. */
  idp: string;
  /** The configured allowlist (non-null means one is in force). */
  hasAllowlist: boolean;
  isUserAuthorized: (principalName: string, idp: string) => boolean;
}

export type WsAuthVerdict = 'allowed' | 'no_session' | 'not_allowlisted';

/** The verdict with its reason, so a caller can log a refusal without logging who asked. */
export function webSocketAuthVerdict(req: http.IncomingMessage, deps: WsAuthDeps): WsAuthVerdict {
  if (deps.env.AUTH_DISABLED === '1') return 'allowed';
  const principalName = deps.principalName ?? '';
  if (deps.env.AUTH_OPTIONAL === '1') {
    if (principalName) return 'allowed';
    return parseCookies(req).get('auth_anonymous') === '1' ? 'allowed' : 'no_session';
  }
  if (deps.hasAllowlist) return principalName && deps.isUserAuthorized(principalName, deps.idp) ? 'allowed' : 'not_allowlisted';
  return 'allowed';
}
