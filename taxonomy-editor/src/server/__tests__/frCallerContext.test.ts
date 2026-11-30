// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/899: the flight-recorder auth/quota blocks (identity classes, never names or ids), the merged-dump omission
// reason, and the caller in the merged header even when the server half is omitted (Diagnostics p/324#3).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { admin, limits } = vi.hoisted(() => ({
  admin: { value: false },
  limits: { mine: { maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 } as Record<string, number> },
}));
vi.mock('../community/community.js', () => ({ isAdmin: () => admin.value }));
vi.mock('../security/quotas.js', () => ({
  getQuotaLimits: (uid?: string) => (uid === undefined ? limits.mine : { maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 }),
}));

import { frCallerContext, serverOmissionReasonFor } from '../frCallerContext.js';
import { runWithUser, setSessionBranchName } from '../security/userContext.js';
import { mergeDumps } from '../flightRecorderDumps.js';

const google = { principalName: 'someone@example.com', idp: 'google', storageUserId: 'someone+example.com', isAnonymous: false };

beforeEach(() => {
  admin.value = false;
  limits.mine = { maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 };
});

describe('t/899: frCallerContext', () => {
  it('outside a request: auth.in_request=false, the rest null', () => {
    expect(frCallerContext()).toEqual({
      auth: { in_request: false, idp: null, has_stable_id: null, is_admin: null, has_session_branch: null },
      quota: { tier: null },
    });
  });

  it("the t/898 case: signed-in Google, no stable id, no branch, not admin, default tier; no names or ids", () => {
    const ctx = runWithUser(google, () => frCallerContext());
    expect(ctx).toEqual({
      auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false },
      quota: { tier: 'default' },
    });
    expect(JSON.stringify(ctx)).not.toContain('someone');
  });

  it('a GitHub admin with a stable id and a session branch: tier admin', () => {
    admin.value = true;
    const ctx = runWithUser({ principalName: 'octo', idp: 'github', storageUserId: 'octo', isAnonymous: false, stableId: 'github:42' }, () => {
      setSessionBranchName('api-session/octo');
      return frCallerContext();
    });
    expect(ctx).toEqual({
      auth: { in_request: true, idp: 'github', has_stable_id: true, is_admin: true, has_session_branch: true },
      quota: { tier: 'admin' },
    });
    expect(JSON.stringify(ctx)).not.toContain('github:42');
  });

  it('a user with raised limits is elevated', () => {
    limits.mine = { maxChats: 10, maxDebates: 100, maxOpEds: 5, maxBriefExports: 3 };
    expect(runWithUser(google, () => frCallerContext()).quota.tier).toBe('elevated');
  });

  it("an anonymous visitor reads idp 'anonymous'", () => {
    const ctx = runWithUser({ principalName: '', idp: '', storageUserId: 'anon-1', isAnonymous: true, anonymousSessionId: 'x' }, () => frCallerContext());
    expect(ctx.auth).toMatchObject({ in_request: true, idp: 'anonymous', has_stable_id: false });
  });
});

describe('t/899: serverOmissionReasonFor', () => {
  it("says 'anonymous-session' only for an anonymous request; a signed-in caller without a branch is 'no-session-branch'", () => {
    expect(serverOmissionReasonFor(true)).toBe('anonymous-session');
    expect(serverOmissionReasonFor(false)).toBe('no-session-branch');
  });
});

describe('t/899: the merged header carries requested_by (the downloader) even when the server half is omitted', () => {
  const clientDump = [
    JSON.stringify({ _type: 'header', timestamp: '2026-11-30T00:00:00Z', uptime_ms: 1 }),
    JSON.stringify({ _type: 'event', type: 'x', _wall: 1 }),
  ].join('\n');

  it('includeServer false (signed in, no branch): server_source has reason no-session-branch and requested_by', () => {
    const requestedBy = runWithUser(google, () => frCallerContext());
    const header = JSON.parse(mergeDumps(clientDump, null, serverOmissionReasonFor(false), requestedBy).split('\n')[0]);
    expect(header.server_source).toEqual({
      attempted: false, reason: 'no-session-branch',
      requested_by: { auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false }, quota: { tier: 'default' } },
    });
  });

  it('without a caller the header is unchanged (no requested_by key)', () => {
    const header = JSON.parse(mergeDumps(clientDump, null, 'anonymous-session').split('\n')[0]);
    expect(header.server_source).toEqual({ attempted: false, reason: 'anonymous-session' });
  });
});
