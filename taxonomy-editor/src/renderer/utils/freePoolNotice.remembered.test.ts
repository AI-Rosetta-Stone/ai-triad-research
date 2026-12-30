// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3761: the free-pool pause survives a reload until the pool resets, on the refused debate and for the same kind of session.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const anonymity = vi.hoisted(() => ({ value: true }));
vi.mock('../bridge/sessionAnonymity', () => ({ isSessionAnonymous: () => anonymity.value }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

/** A fresh copy of the module, as after a reload. */
const reload = async () => { vi.resetModules(); return import('./freePoolNotice'); };
const inAMinute = () => new Date(Date.now() + 60_000);

beforeEach(() => { localStorage.clear(); anonymity.value = true; });

describe('the remembered free-pool pause', () => {
  it('comes back after a reload, with its reset time, on the refused debate only', async () => {
    const resetsAt = inAMinute();
    (await reload()).rememberSpentPool('b', resetsAt.toISOString());
    const after = await reload();
    expect(after.rememberedSpentPool('a', true)).toBeNull();
    const line = after.rememberedSpentPool('b', true)!;
    expect(after.spentPoolNotice(line)).toEqual({ guest: true, resetsAt: resetsAt.getTime() });
  });

  it('keeps each refused debate', async () => {
    const notice = await reload();
    notice.rememberSpentPool('a', inAMinute().toISOString());
    notice.rememberSpentPool('b', inAMinute().toISOString());
    expect(notice.rememberedSpentPool('a', true)).not.toBeNull();
    expect(notice.rememberedSpentPool('b', true)).not.toBeNull();
  });

  it('is gone once the pool has reset', async () => {
    (await reload()).rememberSpentPool('a', new Date(Date.now() - 1000).toISOString());
    expect((await reload()).rememberedSpentPool('a', true)).toBeNull();
  });

  it('is not shown to a guest who has signed in since', async () => {
    (await reload()).rememberSpentPool('a', inAMinute().toISOString());
    expect((await reload()).rememberedSpentPool('a', false)).toBeNull();
  });
});
