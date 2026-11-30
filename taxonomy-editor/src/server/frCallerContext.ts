// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/899 (Diagnostics, t/898): who the request behind a flight-recorder dump was, so a dump can tell a signed-in
// user without a session branch from an anonymous visitor, and say whether the caller could be admin. Identity
// classes only: never the principal name, email, storage id or stable id themselves.

import { getCurrentUser, getSessionBranchName } from './security/userContext.js';
import { isAdmin } from './community/community.js';

export interface FrCallerContext {
  in_request: boolean;
  idp: string | null;
  is_anonymous: boolean | null;
  has_stable_id: boolean | null;
  is_admin: boolean | null;
  has_session_branch: boolean | null;
}

/** The caller block for the server flight-recorder context. Outside a request (a background dump) every field
 *  but `in_request` is null. */
export function frCallerContext(): FrCallerContext {
  const user = getCurrentUser();
  if (!user) {
    return { in_request: false, idp: null, is_anonymous: null, has_stable_id: null, is_admin: null, has_session_branch: null };
  }
  return {
    in_request: true,
    idp: user.idp || null,
    is_anonymous: user.isAnonymous,
    has_stable_id: !!user.stableId,
    is_admin: isAdmin(),
    has_session_branch: getSessionBranchName() !== undefined,
  };
}

/** t/899: why the server half is missing from a merged dump. A signed-in caller can lack a session branch too
 *  (nothing saved yet), so 'anonymous-session' is said only for a request that is really anonymous. */
export function serverOmissionReasonFor(isAnonymous: boolean): 'anonymous-session' | 'no-session-branch' {
  return isAnonymous ? 'anonymous-session' : 'no-session-branch';
}
