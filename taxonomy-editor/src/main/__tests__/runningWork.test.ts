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
    expect(mayClose([1], ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('names a waiting edit, only while its window is open', async () => {
    const { setDraftWaiting, workAtRisk } = await load();
    setDraftWaiting(7, true);
    expect(workAtRisk([7])).toEqual(['A change in topic setup is not saved yet.']);
    expect(workAtRisk([8])).toEqual([]);
  });

  it('stays on a no and asks again next time; a yes is not asked twice', async () => {
    const { mayClose, leaveApproved, registerJob, setDraftWaiting } = await load();
    registerJob('A step is running.', () => true);
    setDraftWaiting(1, true);
    const ask = vi.fn<(detail: string) => boolean>(() => false);
    expect(mayClose([1], ask)).toBe(false);
    expect(leaveApproved()).toBe(false);
    expect(ask).toHaveBeenCalledWith('A change in topic setup is not saved yet.\nA step is running.');
    ask.mockReturnValue(true);
    expect(mayClose([1], ask)).toBe(true);
    expect(mayClose([1], ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(leaveApproved()).toBe(true);
  });
});
