// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: a waiting topic edit and a running job are asked about before a window closes; nothing at risk asks nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const load = async () => import('../runningWork.js');

beforeEach(() => { vi.resetModules(); });

describe('what a restart or a close would lose', () => {
  it('asks nothing when nothing is at risk', async () => {
    const { mayClose, registerJob, setDraftWaiting, setWindowReason } = await load();
    registerJob('A step is running.', () => false);
    setWindowReason(1, null);
    setDraftWaiting(1, true);
    setDraftWaiting(1, false);
    const ask = vi.fn(() => false);
    expect(mayClose(1, true, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('names a waiting edit, only while its window is open', async () => {
    const { setDraftWaiting, workAtRisk } = await load();
    setDraftWaiting(7, true);
    expect(workAtRisk([7])).toEqual(['A change in topic setup is not saved yet.']);
    expect(workAtRisk([8])).toEqual([]);
  });

  it('asks about running work only when the last window closes, which is what stops it', async () => {
    const { mayClose, registerJob } = await load();
    registerJob('A step is running.', () => true);
    const ask = vi.fn<(detail: string) => boolean>(() => false);
    expect(mayClose(1, false, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(mayClose(1, true, ask)).toBe(false);
    expect(ask).toHaveBeenCalledWith('A step is running.');
  });

  it('asks again after a no; a yes is for that window alone and is not asked twice', async () => {
    const { mayClose, leaveApproved, setDraftWaiting } = await load();
    setDraftWaiting(1, true);
    setDraftWaiting(2, true);
    const ask = vi.fn<(detail: string) => boolean>(() => false);
    expect(mayClose(1, false, ask)).toBe(false);
    expect(leaveApproved(1)).toBe(false);
    ask.mockReturnValue(true);
    expect(mayClose(1, false, ask)).toBe(true);
    expect(mayClose(1, false, ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect([leaveApproved(1), leaveApproved(2), leaveApproved()]).toEqual([true, false, false]);
  });
});
