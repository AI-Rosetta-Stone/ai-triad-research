// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/678: the routes in Security's would-deny log (t/678#10) are not requested for an anonymous visitor,
// and are requested exactly as before for a signed-in one.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  anonymous: true as boolean | Error,
  record: vi.fn(),
  bridgeGet: vi.fn(),
  api: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../bridge/web-bridge', () => ({ bridgeGet: h.bridgeGet }));
vi.mock('@bridge', () => {
  h.api.checkAnonymousSession = vi.fn(async () => { if (h.anonymous instanceof Error) throw h.anonymous; return h.anonymous; });
  h.api.listSupportCases = vi.fn(async () => []);
  h.api.listInquiries = vi.fn(async () => []);
  h.api.loadPovTagProposals = vi.fn(async () => null);
  return { api: h.api, isElectronMode: () => false };
});

const { skipForAnonymous, resetAnonRouteGateForTests } = await import('./anonRouteGate');
const { getNodeConflicts } = await import('../components/conflict/edit-conflicts/nodeConflictsApi');
const { useSupportStore } = await import('../hooks/useSupportStore');
const { useInquiryStore } = await import('../hooks/useInquiryStore');

beforeEach(() => {
  resetAnonRouteGateForTests();
  h.record.mockClear();
  h.bridgeGet.mockReset().mockResolvedValue({ enabled: true, behind_by: 0, conflicts: [] });
  for (const fn of Object.values(h.api)) fn.mockClear();
});

describe('skipForAnonymous (t/678)', () => {
  it('skips for an anonymous visitor and records one info event per route per page load', async () => {
    h.anonymous = true;
    expect(await skipForAnonymous('/api/data/root', 'app')).toBe(true);
    expect(await skipForAnonymous('/api/data/root', 'app')).toBe(true);
    const skips = h.record.mock.calls.filter(c => String(c[0].message).includes('Skipped /api/data/root'));
    expect(skips).toHaveLength(1);
  });

  it('does not skip for a signed-in user', async () => {
    h.anonymous = false;
    expect(await skipForAnonymous('/api/data/root', 'app')).toBe(false);
    expect(h.record).not.toHaveBeenCalled();
  });

  it('a failed check requests the route as signed-in, with a WARN', async () => {
    h.anonymous = new Error('auth down');
    expect(await skipForAnonymous('/api/data/root', 'app')).toBe(false);
    expect(h.record.mock.calls[0][0]).toMatchObject({ level: 'warn' });
  });
});

describe('callers skip the denied GET for an anonymous visitor (t/678#10)', () => {
  // vitest runs with VITE_TARGET unset and DEV true, so getNodeConflicts reaches the request.
  it('node-conflicts: anonymous gets the disabled result (no poll) and no request', async () => {
    h.anonymous = true;
    expect(await getNodeConflicts()).toMatchObject({ enabled: false });
    expect(h.bridgeGet).not.toHaveBeenCalled();
  });

  it('node-conflicts: signed-in still requests it', async () => {
    h.anonymous = false;
    expect(await getNodeConflicts()).toMatchObject({ enabled: true });
    expect(h.bridgeGet).toHaveBeenCalledWith('/api/sync/node-conflicts');
  });

  it('support cases: anonymous gets an empty list with no error and no request', async () => {
    h.anonymous = true;
    await useSupportStore.getState().fetchCases();
    expect(h.api.listSupportCases).not.toHaveBeenCalled();
    expect(useSupportStore.getState()).toMatchObject({ cases: [], loading: false, error: null });
  });

  it('inquiry history: anonymous gets an empty list with no error and no request', async () => {
    h.anonymous = true;
    await useInquiryStore.getState().fetchHistory();
    expect(h.api.listInquiries).not.toHaveBeenCalled();
    expect(useInquiryStore.getState()).toMatchObject({ history: [], historyLoading: false, historyError: null });
  });

  it('inquiry history and support cases: signed-in still request them', async () => {
    h.anonymous = false;
    await useSupportStore.getState().fetchCases();
    await useInquiryStore.getState().fetchHistory();
    expect(h.api.listSupportCases).toHaveBeenCalledTimes(1);
    expect(h.api.listInquiries).toHaveBeenCalledTimes(1);
  });
});
