// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/721 item 1: an op-ed run settles its free-pool admission as soon as it ends, through FreePoolBudget.settleKey
// (drawn kept, unused hold freed; t/863), never release() (which would erase the drawn spend).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { enforced, store, warnSpy } = vi.hoisted(() => ({
  enforced: { value: true },
  store: { value: null as null | { settleKey: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> } },
  warnSpy: vi.fn(),
}));
vi.mock('../featureFlags.js', () => ({ isFreePoolBudgetEnforced: () => enforced.value }));
vi.mock('../storage/freePoolBudget.js', () => ({ getFreePoolBudget: () => store.value }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: { ...l(), warn: warnSpy }, ai: l(), security: l(), storage: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { settleOpEdRun } from '../ai/opedPoolAdmission.js';

beforeEach(() => {
  enforced.value = true;
  store.value = { settleKey: vi.fn().mockResolvedValue(undefined), release: vi.fn() };
  warnSpy.mockClear();
});

describe('t/721: settleOpEdRun', () => {
  it('settles the run admission through settleKey, never release', async () => {
    await settleOpEdRun({ reservationId: '2026-11-30:res-1' });
    expect(store.value!.settleKey).toHaveBeenCalledWith('2026-11-30:res-1');
    expect(store.value!.release).not.toHaveBeenCalled();
  });

  it('is a no-op for a null reservation (BYOK run) and when the budget is not enforced', async () => {
    await settleOpEdRun(undefined);
    await settleOpEdRun({ reservationId: null });
    enforced.value = false;
    await settleOpEdRun({ reservationId: '2026-11-30:res-2' });
    expect(store.value!.settleKey).not.toHaveBeenCalled();
  });

  it('with no store wired, WARNs and leaves the hold to its TTL (no throw)', async () => {
    store.value = null;
    await expect(settleOpEdRun({ reservationId: '2026-11-30:res-3' })).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
