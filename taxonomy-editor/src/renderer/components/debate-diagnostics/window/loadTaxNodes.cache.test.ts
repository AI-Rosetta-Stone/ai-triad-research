// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: switching sections that re-run loadTaxNodesData makes one GET per taxonomy file, not four more each time.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeCountingTaxonomy, POVS, type CountingTaxonomy } from '../../../bridge/__tests__/taxonomyCacheHarness';

const h = vi.hoisted(() => ({ load: (() => Promise.resolve(null)) as (pov: string, opts?: { fresh?: boolean }) => Promise<unknown> }));
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => h.load(pov, opts), loadPolicyRegistry: vi.fn(), loadEdges: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { loadTaxNodesData } = await import('./loadTaxNodes');

let tax: CountingTaxonomy;
beforeEach(() => { tax = makeCountingTaxonomy(); h.load = tax.loadTaxonomyFile; });

describe('loadTaxNodesData through the shared taxonomy cache', () => {
  it('two section switches: one GET per file, and the same maps both times', async () => {
    const first = await loadTaxNodesData({ cancelled: false }, ['accelerationist', 'safetyist', 'skeptic']);
    const second = await loadTaxNodesData({ cancelled: false }, ['accelerationist', 'safetyist', 'skeptic']);
    for (const pov of POVS) expect(tax.gets(pov)).toBe(1);
    expect(tax.total()).toBe(4);
    expect([...second!.labels]).toEqual([...first!.labels]);
    expect(second!.labels.get('acc-beliefs-001')).toBe('Growth belief');
    expect(second!.nodeMap.size).toBe(4);
  });

  it('five switches still cost four GETs in all', async () => {
    for (let i = 0; i < 5; i++) await loadTaxNodesData({ cancelled: false }, ['accelerationist', 'safetyist', 'skeptic']);
    expect(tax.total()).toBe(4);
  });

  it('two switches that start together share the in-flight reads', async () => {
    await Promise.all([loadTaxNodesData({ cancelled: false }, ['accelerationist', 'safetyist', 'skeptic']), loadTaxNodesData({ cancelled: false }, ['accelerationist', 'safetyist', 'skeptic'])]);
    expect(tax.total()).toBe(4);
  });
});
