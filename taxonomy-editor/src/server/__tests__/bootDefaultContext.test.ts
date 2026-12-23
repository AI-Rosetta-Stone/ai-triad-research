// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2875 (PA t/2875#10): the boot reads the default topic's context again while the mount is slow, so a default with no built-in fallback still becomes ready.

import { describe, it, expect } from 'vitest';
import { readDefaultContextWithin } from '../bootDefaultContext.js';
import { createTopicContextResolver } from '../topicContextResolver.js';
import { createTopicRegistry } from '../topicRegistry.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { getDataRoot } from '../config.js';
import { defaultTopicLayout, setDefaultTopicLayout, requireDefaultTopicLayout, resetDefaultTopicLayoutForTests } from '../storage/defaultTopicLayout.js';

function fakeTime() {
  const clock = { t: 1_000_000, sleeps: [] as number[] };
  return { clock, now: () => clock.t, sleep: async (ms: number) => { clock.sleeps.push(ms); clock.t += ms; } };
}

describe('readDefaultContextWithin (t/2875)', () => {
  it('a first read that works returns at once and never sleeps (the AI topic)', async () => {
    const f = fakeTime(); let calls = 0;
    await readDefaultContextWithin(async () => { calls++; }, { budgetMs: 60_000, delayMs: 10_000, sleep: f.sleep, now: f.now });
    expect(calls).toBe(1); expect(f.clock.sleeps).toEqual([]);
  });

  it('unreadable for N tries, then readable: it reads again each delay and resolves', async () => {
    const f = fakeTime(); let calls = 0;
    await readDefaultContextWithin(async () => { calls++; if (calls <= 3) throw new Error('mount not there'); }, { budgetMs: 60_000, delayMs: 10_000, sleep: f.sleep, now: f.now });
    expect(calls).toBe(4); expect(f.clock.sleeps).toEqual([10_000, 10_000, 10_000]);
  });

  it('never readable: it stops within the budget and rejects with the last error', async () => {
    const f = fakeTime(); let calls = 0;
    await expect(readDefaultContextWithin(async () => { calls++; throw new Error(`try ${calls}`); }, { budgetMs: 30_000, delayMs: 10_000, sleep: f.sleep, now: f.now })).rejects.toThrow(/try \d/);
    expect(f.clock.t - 1_000_000).toBeLessThanOrEqual(30_000);
    expect(calls).toBeGreaterThan(1);
  });
});

describe('a default topic with no built-in fallback becomes readable once its mount appears (t/2875#10)', () => {
  it('the slot is unset while the manifest is unreadable, set after the retry that succeeds, and the layout read then works', async () => {
    resetDefaultTopicLayoutForTests();
    const f = fakeTime();
    const energy = JSON.stringify({ ...JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)), topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'energy-policy', title: 'Energy' } });
    const mounted = { at: f.clock.t + 25_000 };
    const registry = createTopicRegistry({ settingText: JSON.stringify({ default: 'energy-policy', topics: [{ id: 'energy-policy', dataRoot: getDataRoot(), stateRoot: getDataRoot() }] }), derived: () => { throw new Error('not derived'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
    const resolver = createTopicContextResolver({
      registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => getDataRoot(), mainRef: 'main', warn: () => undefined, requestTopicId: () => 'energy-policy',
      readFile: async () => (f.clock.t >= mounted.at ? energy : null), fallback: BUILTIN_AI_MANIFEST, now: f.now, onDefaultContext: setDefaultTopicLayout,
    });
    requireDefaultTopicLayout();
    await readDefaultContextWithin(() => resolver.current(), { budgetMs: 180_000, delayMs: 10_000, sleep: f.sleep, now: f.now });
    expect(f.clock.sleeps.length).toBeGreaterThanOrEqual(2); // it did wait for the mount
    expect(defaultTopicLayout()).not.toBeNull(); // so the data-root check, which reads getTaxonomyDir() through the slot, is not refused
    resetDefaultTopicLayoutForTests();
  });
});
