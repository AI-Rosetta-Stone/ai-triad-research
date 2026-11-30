// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/899: the flight-recorder caller block (identity classes, never names or ids) and the merged-dump omission reason.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { admin } = vi.hoisted(() => ({ admin: { value: false } }));
vi.mock('../community/community.js', () => ({ isAdmin: () => admin.value }));

import { frCallerContext, serverOmissionReasonFor } from '../frCallerContext.js';
import { runWithUser, setSessionBranchName } from '../security/userContext.js';

beforeEach(() => { admin.value = false; });

describe('t/899: frCallerContext', () => {
  it('outside a request: only in_request=false, everything else null', () => {
    expect(frCallerContext()).toEqual({ in_request: false, idp: null, is_anonymous: null, has_stable_id: null, is_admin: null, has_session_branch: null });
  });

  it('a signed-in Google user without a stable id or session branch', () => {
    const ctx = runWithUser({ principalName: 'someone@example.com', idp: 'google', storageUserId: 'someone+example.com', isAnonymous: false }, () => frCallerContext());
    expect(ctx).toEqual({ in_request: true, idp: 'google', is_anonymous: false, has_stable_id: false, is_admin: false, has_session_branch: false });
    expect(JSON.stringify(ctx)).not.toContain('someone'); // never the principal or storage id
  });

  it('a signed-in GitHub admin with a stable id and a session branch', () => {
    admin.value = true;
    const ctx = runWithUser({ principalName: 'octo', idp: 'github', storageUserId: 'octo', isAnonymous: false, stableId: 'github:42' }, () => {
      setSessionBranchName('api-session/octo');
      return frCallerContext();
    });
    expect(ctx).toMatchObject({ idp: 'github', is_anonymous: false, has_stable_id: true, is_admin: true, has_session_branch: true });
    expect(JSON.stringify(ctx)).not.toContain('github:42');
  });

  it('an anonymous visitor', () => {
    const ctx = runWithUser({ principalName: '', idp: '', storageUserId: 'anon-1', isAnonymous: true, anonymousSessionId: 'x' }, () => frCallerContext());
    expect(ctx).toMatchObject({ in_request: true, idp: null, is_anonymous: true, has_stable_id: false });
  });
});

describe('t/899: serverOmissionReasonFor', () => {
  it("says 'anonymous-session' only for an anonymous request; a signed-in caller without a branch is 'no-session-branch'", () => {
    expect(serverOmissionReasonFor(true)).toBe('anonymous-session');
    expect(serverOmissionReasonFor(false)).toBe('no-session-branch');
  });
});
