// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2512: the get-aligned-items provider — caches edges + node index by file signature, returns exactly
// alignedItems()'s rows, and answers an unknown id with [] plus a WARN.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => [] as { level?: string; message?: string }[]);
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { records.push(e); } }),
}));

import { createAlignedItemsProvider } from '../alignedItemsProvider.js';
import { alignedItems } from '../../../../lib/taxonomy/aligned.js';

const nodes = [
  { id: 'acc-beliefs-001', label: 'Accel goal', category: 'Beliefs' },
  { id: 'saf-beliefs-001', label: 'Safety goal', category: 'Beliefs' },
];
const edges = [
  { source: 'acc-beliefs-001', target: 'saf-beliefs-001', type: 'SUPPORTS', confidence: 0.9, rationale: 'r', status: 'approved' },
];

function setup(sig = { v: 'a' }) {
  const readEdges = vi.fn(() => ({ edges }));
  const readCampNodes = vi.fn(() => nodes);
  const fn = createAlignedItemsProvider({ signature: () => sig.v, readEdges, readCampNodes });
  return { fn, readEdges, readCampNodes, sig };
}

describe('createAlignedItemsProvider (t/2512)', () => {
  beforeEach(() => { records.length = 0; });

  it('returns exactly alignedItems() with the defaults', () => {
    const { fn } = setup();
    const expected = alignedItems('acc-beliefs-001', edges, new Map(nodes.map(n => [n.id, { label: n.label, category: n.category }])));
    expect(fn('acc-beliefs-001')).toEqual(expected);
    expect(expected.length).toBe(1);
  });

  it('does not re-read edges or nodes while the signature is unchanged, and re-reads when it changes', () => {
    const { fn, readEdges, readCampNodes, sig } = setup();
    fn('acc-beliefs-001'); fn('saf-beliefs-001'); fn('acc-beliefs-001');
    expect(readEdges).toHaveBeenCalledTimes(1);
    expect(readCampNodes).toHaveBeenCalledTimes(1);
    sig.v = 'b';
    fn('acc-beliefs-001');
    expect(readEdges).toHaveBeenCalledTimes(2);
  });

  it('returns [] with a WARN for an unknown id', () => {
    const { fn } = setup();
    expect(fn('acc-nope-999')).toEqual([]);
    expect(records.filter(r => r.level === 'warn' && r.message?.includes('acc-nope-999'))).toHaveLength(1);
  });

  it('returns [] for a non-string or empty id', () => {
    const { fn } = setup();
    expect(fn('')).toEqual([]);
    expect(fn(undefined as unknown as string)).toEqual([]);
  });

  it('copes with a missing edges file', () => {
    const fn = createAlignedItemsProvider({ signature: () => 'x', readEdges: () => null, readCampNodes: () => nodes });
    expect(fn('acc-beliefs-001')).toEqual([]);
  });
});
