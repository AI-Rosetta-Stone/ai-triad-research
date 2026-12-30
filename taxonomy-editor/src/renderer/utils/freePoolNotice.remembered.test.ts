// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3761: the free-pool pause survives a reload until the pool resets, for the same kind of session.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const anonymity = vi.hoisted(() => ({ value: true }));
vi.mock('../bridge/sessionAnonymity', () => ({ isSessionAnonymous: () => anonymity.value }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const spent = { kind: 'free_pool', code: 'free_pool_exhausted' } as const;
/** A fresh copy of the module, as after a reload. */
const reload = async () => { vi.resetModules(); return import('./freePoolNotice'); };

beforeEach(() => { localStorage.clear(); anonymity.value = true; });

describe('the remembered free-pool pause', () => {
  it('comes back after a reload, with its reset time', async () => {
    const resetsAt = new Date(Date.now() + 60_000);
    const line = (await reload()).freePoolSpentLine(spent, resetsAt.toISOString());
    const after = await reload();
    expect(after.rememberedSpentPool()).toBe(line);
    expect(after.spentPoolNotice(line)).toEqual({ guest: true, resetsAt: resetsAt.getTime() });
  });

  it('is gone once the pool has reset', async () => {
    (await reload()).freePoolSpentLine(spent, new Date(Date.now() - 1000).toISOString());
    expect((await reload()).rememberedSpentPool()).toBeNull();
  });

  it('is not shown to a guest who has signed in since', async () => {
    (await reload()).freePoolSpentLine(spent, new Date(Date.now() + 60_000).toISOString());
    anonymity.value = false;
    expect((await reload()).rememberedSpentPool()).toBeNull();
  });
});
