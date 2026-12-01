// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/899 (Diagnostics, t/898): who the request behind a flight-recorder dump was, so a dump can tell a signed-in
// user without a session branch from an anonymous visitor, and say whether the caller could be admin. Identity
// classes only: never the principal name, email, storage id or stable id themselves.

import { getCurrentUser, getSessionBranchName } from './security/userContext.js';
import { isAdmin } from './community/community.js';
import { getQuotaLimits } from './security/quotas.js';

export interface FrAuthContext {
  in_request: boolean;
  /** The identity provider, 'anonymous' for an anonymous visitor, null outside a request. */
  idp: string | null;
  has_stable_id: boolean | null;
  is_admin: boolean | null;
  has_session_branch: boolean | null;
}

export type FrQuotaTier = 'admin' | 'elevated' | 'default';

/** A storage id no user has (never admin, never in the elevated list), so its limits are the defaults. */
const DEFAULTS_PROBE_ID = '__fr_quota_defaults_probe__';

function quotaTier(admin: boolean): FrQuotaTier {
  if (admin) return 'admin';
  const mine = getQuotaLimits();
  const defaults = getQuotaLimits(DEFAULTS_PROBE_ID);
  const same = mine.maxChats === defaults.maxChats && mine.maxDebates === defaults.maxDebates
    && mine.maxOpEds === defaults.maxOpEds && mine.maxBriefExports === defaults.maxBriefExports;
  return same ? 'default' : 'elevated';
}

/** The `auth` and `quota` blocks for the server flight-recorder context. Outside a request (a background dump)
 *  `auth` has only `in_request: false` and `quota.tier` is null. */
export function frCallerContext(): { auth: FrAuthContext; quota: { tier: FrQuotaTier | null } } {
  const user = getCurrentUser();
  if (!user) {
    return { auth: { in_request: false, idp: null, has_stable_id: null, is_admin: null, has_session_branch: null }, quota: { tier: null } };
  }
  const admin = isAdmin();
  return {
    auth: {
      in_request: true,
      idp: user.isAnonymous ? 'anonymous' : (user.idp || 'unknown'),
      has_stable_id: !!user.stableId,
      is_admin: admin,
      has_session_branch: getSessionBranchName() !== undefined,
    },
    quota: { tier: quotaTier(admin) },
  };
}

/** t/899: why the server half is missing from a merged dump. A signed-in caller can lack a session branch too
 *  (nothing saved yet), so 'anonymous-session' is said only for a request that is really anonymous. */
export function serverOmissionReasonFor(isAnonymous: boolean): 'anonymous-session' | 'no-session-branch' {
  return isAnonymous ? 'anonymous-session' : 'no-session-branch';
}
