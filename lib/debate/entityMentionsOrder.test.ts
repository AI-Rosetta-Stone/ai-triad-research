// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pins what entityMentions.ts promises beyond the basics (Quality's #6339 survivors): reading order, duplicate section
// labels, the unknown-type default, chunking, and the depth cap of synthesisSections.

import { describe, it, expect, vi } from 'vitest';
import { findEntityMentions, findEntityMentionsAsync, synthesisSections, type EntityRegistryRow } from './entityMentions.js';

const reg: EntityRegistryRow[] = [
  { id: 'a', name: 'Alpha Org', entity_type: 'institution', status: 'approved' },
  { id: 'b', name: 'Beta Law', entity_type: 'legislation', status: 'approved' },
  { id: 'c', name: 'Gamma Person', entity_type: 'person', status: 'approved' },
  { id: 'd', name: 'Delta Event', status: 'approved' },
];

describe('reading order', () => {
  it('orders by first turn, then most mentioned, then name; synthesis-only entities come last', () => {
    const transcript = [
      { content: 'Beta Law and Gamma Person appear.' },                       // turn 0: b, c once each so far
      { content: 'Gamma Person again, and Alpha Org.' },                      // turn 1: c twice, a first at 1
      { content: 'Gamma Person a third time.' },
    ];
    const synthesis = { where_it_landed: 'Delta Event was the only synthesis-only mention.' };
    const m = findEntityMentions(transcript, synthesis, reg);
    // b and c share first turn 0: c (3 mentions) before b (1); a (first turn 1) next; d (synthesis only) last
    expect(m.map(x => x.entityId)).toEqual(['c', 'b', 'a', 'd']);
    expect(m.map(x => x.firstTurn)).toEqual([0, 0, 1, null]);
  });
  it('breaks a full tie (same first turn, same count) by name', () => {
    const m = findEntityMentions([{ content: 'Beta Law Alpha Org' }], undefined, reg);
    expect(m.map(x => x.name)).toEqual(['Alpha Org', 'Beta Law']);
  });
});

describe('sections, types and counting', () => {
  it('lists a section label once even when the entity appears twice in it, and counts both mentions', () => {
    const m = findEntityMentions([], { where_it_landed: 'Alpha Org met Alpha Org.' }, reg);
    expect(m[0]).toMatchObject({ synthesisSections: ['where_it_landed'], count: 2, inSynthesis: true, turns: [] });
  });
  it('lists two different sections in section order', () => {
    const m = findEntityMentions([], { a: 'Alpha Org', b: 'Alpha Org' }, reg);
    expect(m[0].synthesisSections).toEqual(['a', 'b']);
  });
  it('defaults the type to "unknown" when the registry row has none', () => {
    expect(findEntityMentions([{ content: 'Delta Event' }], undefined, reg)[0].type).toBe('unknown');
  });
  it('counts a turn once in turns but every mention in count', () => {
    const m = findEntityMentions([{ content: 'Gamma Person, Gamma Person, Gamma Person.' }], undefined, reg);
    expect(m[0]).toMatchObject({ turns: [0], count: 3 });
  });
});

describe('async chunking', () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({ content: `Alpha Org in turn ${i}.` }));
  it('yields after every chunk but the last: 10 units, chunk 3 -> 3 yields; chunk 10 -> none', async () => {
    const y3 = vi.fn(async () => {});
    await findEntityMentionsAsync(turns, undefined, reg, { chunk: 3, yieldFn: y3 });
    expect(y3).toHaveBeenCalledTimes(3);
    const y10 = vi.fn(async () => {});
    await findEntityMentionsAsync(turns, undefined, reg, { chunk: 10, yieldFn: y10 });
    expect(y10).not.toHaveBeenCalled();
  });
  it('treats a chunk of 0 or less as 1, and the default as 4', async () => {
    const y0 = vi.fn(async () => {});
    await findEntityMentionsAsync(turns, undefined, reg, { chunk: 0, yieldFn: y0 });
    expect(y0).toHaveBeenCalledTimes(9);
    const yd = vi.fn(async () => {});
    await findEntityMentionsAsync(turns, undefined, reg, { yieldFn: yd });
    expect(yd).toHaveBeenCalledTimes(2); // after units 4 and 8 of 10
  });
  it('yields to a real macrotask by default', async () => {
    const m = await findEntityMentionsAsync(turns, undefined, reg);
    expect(m[0]).toMatchObject({ entityId: 'a', count: 10 });
  });
});

describe('synthesisSections depth cap', () => {
  it('keeps strings seven levels down no further than the cap and always terminates', () => {
    let deep: unknown = 'bottom';
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(synthesisSections(deep)).toEqual([]);
    let ok: unknown = 'kept';
    for (let i = 0; i < 6; i++) ok = { n: ok };
    expect(synthesisSections(ok)).toEqual([{ section: 'n.n.n.n.n.n', text: 'kept' }]);
  });
  it('ignores non-string leaves and null', () => {
    expect(synthesisSections({ a: null, b: 1, c: true, d: [] })).toEqual([]);
  });
});
