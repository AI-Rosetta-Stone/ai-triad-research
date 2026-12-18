// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 1 (RefactorerComplex gate): getNodeLabelMap maps every camp node and every situation node id to its label, and builds the map once.
import { describe, it, expect } from 'vitest';
import { getNodeLabelMap, findNodeMeta, getTaxonomyContext } from './taxonomyContext.js';
import type { DebateEngineInternals } from './internals.js';

const camp = (...ids: string[]) => ({ nodes: ids.map(id => ({ id, label: `label of ${id}` })) });

function engineWith(taxonomy: unknown): DebateEngineInternals {
  return { taxonomy } as unknown as DebateEngineInternals;
}

describe('getNodeLabelMap', () => {
  const legacy = {
    accelerationist: camp('acc-beliefs-001', 'acc-desires-001'), safetyist: camp('saf-beliefs-001'), skeptic: camp('skp-beliefs-001'),
    situations: camp('sit-001'),
  };

  it('maps every camp node and every situation node to its label', () => {
    const map = getNodeLabelMap(engineWith(legacy));
    expect([...map.entries()].sort()).toEqual([
      ['acc-beliefs-001', 'label of acc-beliefs-001'], ['acc-desires-001', 'label of acc-desires-001'], ['saf-beliefs-001', 'label of saf-beliefs-001'],
      ['sit-001', 'label of sit-001'], ['skp-beliefs-001', 'label of skp-beliefs-001'],
    ]);
  });

  it('reads a topic-shaped taxonomy the same way', () => {
    const topic = { camps: { a: camp('a-1'), b: camp('b-1', 'b-2') }, situations: camp('sit-9') };
    expect([...getNodeLabelMap(engineWith(topic)).keys()].sort()).toEqual(['a-1', 'b-1', 'b-2', 'sit-9']);
  });

  it('builds the map once: a second call returns the same Map', () => {
    const engine = engineWith(legacy);
    const first = getNodeLabelMap(engine);
    expect(getNodeLabelMap(engine)).toBe(first);
  });

  it('a taxonomy without situations still maps the camps', () => {
    const map = getNodeLabelMap(engineWith({ accelerationist: camp('acc-1') }));
    expect([...map.keys()]).toEqual(['acc-1']);
  });
});

describe('findNodeMeta and getTaxonomyContext (t/1967 slice 2a, RefactorerComplex gate p/396#130)', () => {
  const withMeta = (...ids: string[]) => ({ nodes: ids.map(id => ({ id, label: `label of ${id}`, description: `about ${id}`, category: 'Beliefs' })) });
  const legacy = {
    accelerationist: withMeta('acc-beliefs-001'), safetyist: withMeta('saf-beliefs-001'), skeptic: withMeta('skp-beliefs-001'),
    situations: withMeta('sit-001'), policyRegistry: [{ id: 'pol-1' }],
  };

  it('findNodeMeta names the camp the node is in, finds a situation, and is undefined for an unknown id', () => {
    const engine = engineWith(legacy);
    expect(findNodeMeta(engine, 'saf-beliefs-001')).toEqual({ label: 'label of saf-beliefs-001', pov: 'safetyist', description: 'about saf-beliefs-001' });
    expect(findNodeMeta(engine, 'sit-001')?.label).toBe('label of sit-001');
    expect(findNodeMeta(engine, 'nope')).toBeUndefined();
  });

  it('findNodeMeta reports the topic-shaped camp key as the pov', () => {
    const topic = { camps: { pro: withMeta('pro-1'), con: withMeta('con-1') }, situations: withMeta('sit-9') };
    expect(findNodeMeta(engineWith(topic), 'con-1')?.pov).toBe('con');
  });

  it('getTaxonomyContext gives the speaker\'s own camp nodes, empty for user, and throws for an id that is not a camp', () => {
    const engine = engineWith(legacy);
    expect(getTaxonomyContext(engine, 'skeptic').povNodes.map(n => n.id)).toEqual(['skp-beliefs-001']);
    expect(getTaxonomyContext(engine, 'user').povNodes).toEqual([]);
    expect(() => getTaxonomyContext(engine, 'moderator')).toThrow(/no camp "moderator"/);
    expect(getTaxonomyContext(engine, 'safetyist').policyRegistry).toEqual([{ id: 'pol-1' }]);
  });

  it('getTaxonomyContext returns a copy: changing povNodes does not change the taxonomy', () => {
    const engine = engineWith(legacy);
    getTaxonomyContext(engine, 'safetyist').povNodes.pop();
    expect(legacy.safetyist.nodes).toHaveLength(1);
  });
});
