// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { findEntityMentions, findEntityMentionsAsync, entityMatchersFor, synthesisSections, type EntityRegistryRow } from './entityMentions.js';

const registry: EntityRegistryRow[] = [
  { id: 'ent-1', name: 'California Privacy Protection Agency', aliases: ['CPPA'], entity_type: 'institution', status: 'approved' },
  { id: 'ent-2', name: 'AB-2013', aliases: [], entity_type: 'legislation', status: 'approved' },
  { id: 'ent-3', name: 'Geoffrey Hinton', aliases: ['Hinton'], entity_type: 'person', status: 'approved' },
  { id: 'ent-4', name: 'Draft Thing', aliases: [], entity_type: 'artifact', status: 'proposed' },
  { id: 'ent-5', name: 'Old Thing', aliases: [], entity_type: 'artifact', status: 'deprecated' },
  { id: 'ent-6', name: 'Privacy Protection', aliases: [], entity_type: 'event', status: 'approved' },
];

const transcript = [
  { content: 'The California Privacy Protection Agency published a rule.' },
  { content: 'Nothing relevant here.' },
  { content: 'As Hinton said, and the CPPA agrees, AB-2013 matters. The CPPA again.' },
  { content: 42 },
  {},
];

describe('findEntityMentions', () => {
  it('returns approved entities with their type, turns, first turn and count, earliest first', () => {
    const m = findEntityMentions(transcript, undefined, registry);
    expect(m.map(x => x.entityId)).toEqual(['ent-1', 'ent-2', 'ent-3']); // earliest first; a tie goes to the name order
    const cppa = m[0];
    expect(cppa).toMatchObject({ name: 'California Privacy Protection Agency', type: 'institution', turns: [0, 2], firstTurn: 0, count: 3, inSynthesis: false, synthesisSections: [] });
    expect(m[1]).toMatchObject({ type: 'legislation', turns: [2], firstTurn: 2, count: 1 });
    expect(m[2]).toMatchObject({ type: 'person', turns: [2], count: 1 });
  });

  it('keeps proposed and deprecated entities out by default, and honours another status scope', () => {
    const t = [{ content: 'Draft Thing and Old Thing were discussed.' }];
    expect(findEntityMentions(t, undefined, registry)).toEqual([]);
    expect(findEntityMentions(t, undefined, registry, { statuses: ['proposed'] }).map(x => x.entityId)).toEqual(['ent-4']);
  });

  it('resolves overlaps to the longest match: the agency name wins over the shorter entity inside it', () => {
    const m = findEntityMentions([{ content: 'The California Privacy Protection Agency spoke.' }], undefined, registry);
    expect(m.map(x => x.entityId)).toEqual(['ent-1']);
  });

  it('respects word boundaries: no match inside a longer word', () => {
    expect(findEntityMentions([{ content: 'The CPPAS and xAB-2013x are not it.' }], undefined, registry)).toEqual([]);
  });

  it('finds synthesis-only mentions with their section labels and no first turn', () => {
    const synthesis = { where_it_landed: 'Hinton warned about risk.', areas_of_disagreement: [{ point: 'Whether AB-2013 applies.' }, { point: 'Nothing.' }] };
    const m = findEntityMentions([{ content: 'Plain.' }], synthesis, registry);
    expect(m.map(x => [x.entityId, x.firstTurn, x.inSynthesis, x.synthesisSections])).toEqual([
      ['ent-2', null, true, ['areas_of_disagreement[0].point']],
      ['ent-3', null, true, ['where_it_landed']],
    ]);
    const both = findEntityMentions(transcript, { where_it_landed: 'The CPPA decided.' }, registry);
    expect(both.find(x => x.entityId === 'ent-1')).toMatchObject({ turns: [0, 2], count: 4, inSynthesis: true, synthesisSections: ['where_it_landed'] });
  });

  it('never throws on empty or malformed input', () => {
    expect(findEntityMentions([], undefined, registry)).toEqual([]);
    expect(findEntityMentions([null as never, undefined as never], null, registry)).toEqual([]);
    expect(findEntityMentions(transcript, 'a string synthesis with Hinton', registry).find(x => x.entityId === 'ent-3')?.inSynthesis).toBe(true);
    expect(findEntityMentions(transcript, undefined, [])).toEqual([]);
  });

  it('handles aliases that arrive null', () => {
    const reg: EntityRegistryRow[] = [{ id: 'e', name: 'Zed Corp', aliases: null, entity_type: 'institution', status: 'approved' }];
    expect(findEntityMentions([{ content: 'Zed Corp spoke.' }], undefined, reg)).toHaveLength(1);
  });
});

describe('synthesisSections', () => {
  it('labels every string by its path and skips blanks', () => {
    expect(synthesisSections({ a: 'x', b: [{ c: 'y' }, ' '], d: 3 })).toEqual([{ section: 'a', text: 'x' }, { section: 'b[0].c', text: 'y' }]);
    expect(synthesisSections('plain')).toEqual([{ section: 'synthesis', text: 'plain' }]);
    expect(synthesisSections(undefined)).toEqual([]);
  });

  // t/1721: ids and refs are not prose a reader sees; argument-network claim refs ('C4') were credited as synthesis mentions.
  it('a synthesis with claim_ids and no prose has no sections', () => {
    expect(synthesisSections({ preferences: [{ claim_ids: ['C4'] }], cruxes: [{ disagreement_id: 'd1' }] })).toEqual([]);
  });
  it('skips every id- and ref-shaped key, at any depth, and keeps the prose beside them', () => {
    const out = synthesisSections({
      areas_of_disagreement: [{ id: 'd1', point: 'Pricing', positions: [{ pover: 'safetyist', stance: 'Cap it', entry_id: 'e7' }] }],
      unresolved_question_disagreement_ids: ['d1'],
      preferences: [{ claim_ids: ['C4'], source_ids: ['S1'], ref: 'C9', refs: ['C8'], rationale: 'Evidence wins' }],
      claimant: 'skeptic', speakers: ['skeptic'], povers: ['safetyist'],
    });
    expect(out).toEqual([
      { section: 'areas_of_disagreement[0].point', text: 'Pricing' },
      { section: 'areas_of_disagreement[0].positions[0].stance', text: 'Cap it' },
      { section: 'preferences[0].rationale', text: 'Evidence wins' },
    ]);
  });
  it('skips the argument map and the taxonomy coverage list, which are data for other views', () => {
    expect(synthesisSections({
      argument_map: [{ claim_id: 'C4', claim: 'Alpha Org is wrong', claimant: 'skeptic' }],
      taxonomy_coverage: [{ node_id: 'acc-beliefs-001', how_used: 'Alpha Org' }],
      where_it_landed: 'Plain prose.',
    })).toEqual([{ section: 'where_it_landed', text: 'Plain prose.' }]);
  });
  it('skips argument_network too: a plain string inside it is not scanned', () => {
    expect(synthesisSections({ argument_network: { nodes: [{ label: 'Alpha Org' }] }, where_it_landed: 'Plain prose.' })).toEqual([{ section: 'where_it_landed', text: 'Plain prose.' }]);
  });
  it('keeps a string at depth 6 and drops one at depth 7 (the cap)', () => {
    const nest = (levels: number): unknown => { let v: unknown = 'deep'; for (let i = 0; i < levels; i++) v = { k: v }; return v; };
    expect(synthesisSections(nest(6))).toEqual([{ section: 'k.k.k.k.k.k', text: 'deep' }]);
    expect(synthesisSections(nest(7))).toEqual([]);
  });
  it('does not skip a key that merely ends in the letters id or ref (valid, paid, preferences, side)', () => {
    expect(synthesisSections({ valid: 'a', paid: 'b', preferences: 'c', side: 'd', ideas: 'e' }).map(x => x.section)).toEqual(['valid', 'paid', 'preferences', 'side', 'ideas']);
  });
  it('an entity named only inside a claim_ids list is not a mention', () => {
    const reg = [{ id: 'a', name: 'Alpha Org', entity_type: 'institution', status: 'approved' }];
    expect(findEntityMentions([], { preferences: [{ claim_ids: ['Alpha Org'] }] }, reg)).toEqual([]);
    expect(findEntityMentions([], { preferences: [{ claim_ids: ['Alpha Org'], rationale: 'Alpha Org decides' }] }, reg)[0].synthesisSections).toEqual(['preferences[0].rationale']);
  });
});

describe('matcher cache', () => {
  it('builds the matchers once per registry object and scope', () => {
    const a = entityMatchersFor(registry);
    expect(entityMatchersFor(registry)).toBe(a);
    expect(entityMatchersFor(registry, ['proposed'])).not.toBe(a);
    expect(entityMatchersFor([...registry])).not.toBe(a);
  });
});

describe('findEntityMentionsAsync', () => {
  it('gives the same result as the sync version and yields between chunks', async () => {
    const yieldFn = vi.fn(async () => {});
    const synthesis = { where_it_landed: 'The CPPA decided.' };
    const res = await findEntityMentionsAsync(transcript, synthesis, registry, { chunk: 1, yieldFn });
    expect(res).toEqual(findEntityMentions(transcript, synthesis, registry));
    // 3 transcript units with text + 1 synthesis unit = 4 units, a yield after each but the last
    expect(yieldFn).toHaveBeenCalledTimes(3);
  });
  it('stops when aborted and resolves to an empty list', async () => {
    const signal = { aborted: false };
    const yieldFn = vi.fn(async () => { signal.aborted = true; });
    expect(await findEntityMentionsAsync(transcript, undefined, registry, { chunk: 1, yieldFn, signal })).toEqual([]);
  });
});

describe('time bound at the registry and transcript size of the largest real debate', () => {
  /** 467 entities (about 779 surfaces, as the live registry) and a 52,000-character transcript of 60 turns. */
  function big(): { reg: EntityRegistryRow[]; turns: { content: string }[] } {
    const reg: EntityRegistryRow[] = Array.from({ length: 467 }, (_, i) => ({
      id: `ent-${i}`, name: `Entity Number ${i} of the Test Registry`, aliases: i % 3 === 0 ? [`ENT${i}`, `Registry Entity ${i}`] : i % 3 === 1 ? [`Alias ${i}`] : [],
      entity_type: ['person', 'institution', 'legislation', 'event', 'artifact'][i % 5], status: 'approved',
    }));
    const turns = Array.from({ length: 60 }, (_, t) => ({
      content: Array.from({ length: 24 }, (_, s) => `Sentence ${s} of turn ${t} discusses Entity Number ${(t * 7 + s * 13) % 467} of the Test Registry, ENT${(t + s) % 467}, and ordinary words about policy and risk.`).join(' ').slice(0, 870),
    }));
    return { reg, turns };
  }
  it('scans the whole debate against the full registry well inside the bound, sync and async', async () => {
    const { reg, turns } = big();
    expect(turns.reduce((n, t) => n + t.content.length, 0)).toBeGreaterThan(50_000);
    expect(entityMatchersFor(reg).length).toBeGreaterThan(700);
    const t0 = performance.now();
    const sync = findEntityMentions(turns, undefined, reg);
    const syncMs = performance.now() - t0;
    expect(sync.length).toBeGreaterThan(0);
    expect(syncMs).toBeLessThan(5000);
    const t1 = performance.now();
    const async_ = await findEntityMentionsAsync(turns, undefined, reg, { yieldFn: async () => {} });
    expect(performance.now() - t1).toBeLessThan(5000);
    expect(async_).toEqual(sync);
  }, 20000);
});
