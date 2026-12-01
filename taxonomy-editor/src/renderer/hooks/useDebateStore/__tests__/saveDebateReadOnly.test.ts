// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// saveDebate communityReadOnly guard (t/2401). A read-only community debate must never
// PUT to the personal endpoint, even when a component-level caller (the DebateWorkspace
// auto-save timer, ClarificationPanel) bypasses the store.ts subscriber guard. The harness
// (all vi.mock/vi.hoisted setup) is imported FIRST so its hoisted mocks register before the
// store import resolves.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

describe('saveDebate — communityReadOnly guard (t/2401)', () => {
  it('does NOT persist when the loaded debate is read-only community', async () => {
    useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: true });
    expect(useDebateStore.getState().communityReadOnly).toBe(true);

    await useDebateStore.getState().saveDebate('test-mutation');

    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  // t/925: a phone open path loaded a community blob as a personal session (flag false). The copy was
  // then autosaved into the visitor's own store and showed up in their list from then on.
  it('does NOT persist a published community copy even when the flag is false (t/925)', async () => {
    const community = makeSession({ community_metadata: { submitted_by_display: 'Contributor' } });
    useDebateStore.getState().loadDebateFromData(community, { readOnly: false });
    expect(useDebateStore.getState().communityReadOnly).toBe(false);

    await useDebateStore.getState().saveDebate('test-mutation');

    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('persists a personal copy made from a community debate (copied_from_community) (t/925)', async () => {
    const copy = makeSession({ community_metadata: { submitted_by_display: 'Contributor' }, copied_from_community: 'cid' });
    useDebateStore.getState().loadDebateFromData(copy, { readOnly: false });

    await useDebateStore.getState().saveDebate('test-mutation');

    expect(mockApi.saveDebateSession).toHaveBeenCalledTimes(1);
  });

  it('persists normally for an editable (personal) debate', async () => {
    useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: false });
    expect(useDebateStore.getState().communityReadOnly).toBe(false);

    await useDebateStore.getState().saveDebate('test-mutation');

    expect(mockApi.saveDebateSession).toHaveBeenCalledTimes(1);
  });
});

// t/925 (Diagnostics, client-325e7483): the writer of the visitor's personal copy was not saveDebate. The
// store's `beforeunload` handler calls api.saveDebateSession directly, so reloading or leaving a page with a
// community debate open wrote it into the visitor's own store, 7-10 s after the community view.
describe('a community view is never written to the personal store (t/925)', () => {
  const leavePage = () => window.dispatchEvent(new Event('beforeunload'));

  it('beforeunload does not save a read-only community debate', () => {
    useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: true });
    leavePage();
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('beforeunload does not save a published community copy even when the flag is false', () => {
    useDebateStore.getState().loadDebateFromData(makeSession({ community_metadata: { submitted_by_display: 'Contributor' } }), { readOnly: false });
    leavePage();
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('beforeunload still saves the user\'s own debate', () => {
    useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: false });
    leavePage();
    expect(mockApi.saveDebateSession).toHaveBeenCalledWith(expect.anything(), 'beforeunload');
  });

  // Quality's #5726 survivor: the interrupted-turn unload path (saveOnUnload with 'beforeunload:interrupted-turn')
  // was untested; replacing it with a direct api.saveDebateSession stayed green.
  describe('leaving mid-turn (interrupted-turn path)', () => {
    afterEach(() => { useDebateStore.setState({ debateGenerating: null } as never); });

    it('does not save a community view even while a turn is generating', () => {
      useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: true });
      useDebateStore.setState({ debateGenerating: 'accelerationist' } as never);
      leavePage();
      expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
    });

    it('does not save a published community copy mid-turn, even with the flag off', () => {
      useDebateStore.getState().loadDebateFromData(makeSession({ community_metadata: { submitted_by_display: 'Contributor' } }), { readOnly: false });
      useDebateStore.setState({ debateGenerating: 'accelerationist' } as never);
      leavePage();
      expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
    });

    it('still saves the user\'s own debate mid-turn, marked as interrupted', () => {
      useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: false });
      useDebateStore.setState({ debateGenerating: 'accelerationist' } as never);
      leavePage();
      expect(mockApi.saveDebateSession).toHaveBeenCalledWith(
        expect.objectContaining({ interrupted_turn: expect.objectContaining({ speaker: 'accelerationist' }) }),
        'beforeunload:interrupted-turn',
      );
    });
  });

  it('a community view left open for 15 s (the autosave timers) writes nothing', async () => {
    vi.useFakeTimers();
    try {
      useDebateStore.getState().loadDebateFromData(makeSession(), { readOnly: true });
      await vi.advanceTimersByTimeAsync(15_000);
      await useDebateStore.getState().saveDebate('DebateWorkspace:autoSave');
      expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
