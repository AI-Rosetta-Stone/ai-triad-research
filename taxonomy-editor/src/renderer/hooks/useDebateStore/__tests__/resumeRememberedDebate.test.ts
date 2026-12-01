// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/925 (complements activeDebateResume.test.ts, which covers not remembering a read-only debate): the debate id
// remembered for a page refresh must never turn a community debate into a personal one.
// A remembered id that isn't in the visitor's own
// session list is dropped instead of loaded (it would open not read-only, with comments, autosave and
// compression running on someone else's debate). Harness first: its hoisted mocks must register before the store.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import './storeTestHarness';
import { useDebateStore, initDebateSessions } from '../../useDebateStore';

const KEY = 'activeDebateId';

describe('resuming the remembered debate (t/925)', () => {
  const loadDebate = vi.fn().mockResolvedValue(undefined);
  const setSessions = (ids: string[]) => useDebateStore.setState({
    sessions: ids.map(id => ({ id })) as never,
    loadSessions: vi.fn().mockResolvedValue(undefined),
    loadDebate,
    activeDebateId: null,
    activeDebate: null,
  } as never);

  beforeEach(() => {
    sessionStorage.clear();
    loadDebate.mockClear();
  });

  it('resumes a remembered debate that is in the visitor\'s own list', async () => {
    setSessions(['mine-1']);
    sessionStorage.setItem(KEY, 'mine-1');
    initDebateSessions();
    await vi.waitFor(() => expect(loadDebate).toHaveBeenCalledWith('mine-1'));
  });

  it('does not load a remembered id that is not in the list (a community debate), and forgets it', async () => {
    setSessions(['mine-1']);
    sessionStorage.setItem(KEY, 'community-9');
    initDebateSessions();
    await vi.waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    expect(loadDebate).not.toHaveBeenCalled();
  });

});
