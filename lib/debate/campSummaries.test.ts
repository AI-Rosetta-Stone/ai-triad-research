// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the four reads that sat inside cli.ts main() and the adaptive round loop.
import { describe, it, expect } from 'vitest';
import { harvestNodeIndex, linkedNodeDescriptions, loadedSummary, relevantNodeCount } from './campSummaries.js';

const n = (id: string, description = `description of ${id}`) => ({ id, label: `label ${id}`, description });
const legacy = {
  accelerationist: { nodes: [n('acc-1'), n('acc-2')] }, safetyist: { nodes: [n('saf-1')] }, skeptic: { nodes: [n('skp-1'), n('skp-2'), n('skp-3')] },
  situations: { nodes: [n('sit-1')] },
};
const topic = { camps: { pro: { nodes: [n('pro-1')] }, con: { nodes: [n('con-1'), n('con-2')] } }, situations: { nodes: [] } };

describe('loadedSummary', () => {
  it('lists each camp\'s count and key in declared order, then the situations', () => {
    expect(loadedSummary(legacy)).toBe('Loaded: 2 accelerationist, 1 safetyist, 3 skeptic, 1 sit nodes');
    expect(loadedSummary(topic)).toBe('Loaded: 1 pro, 2 con, 0 sit nodes');
  });
});

describe('harvestNodeIndex', () => {
  it('has every camp node and situation node id with its label', () => {
    const { allNodeIds, nodeLabels } = harvestNodeIndex(legacy);
    expect([...allNodeIds].sort()).toEqual(['acc-1', 'acc-2', 'saf-1', 'sit-1', 'skp-1', 'skp-2', 'skp-3']);
    expect(nodeLabels.get('saf-1')).toBe('label saf-1');
    expect(nodeLabels.get('sit-1')).toBe('label sit-1');
    expect(nodeLabels.get('nope')).toBeUndefined();
  });

  it('a camp node and a situation node with the same id: the situation label wins, as in the loop it replaced', () => {
    const both = { camps: { a: { nodes: [{ id: 'x', label: 'camp x' }] } }, situations: { nodes: [{ id: 'x', label: 'situation x' }] } };
    expect(harvestNodeIndex(both).nodeLabels.get('x')).toBe('situation x');
  });
});

describe('linkedNodeDescriptions', () => {
  it('gives "[id] label: description" for each linked id found in a camp, in the order of the ids; an unknown id gives none', () => {
    expect(linkedNodeDescriptions(legacy, ['skp-2', 'nope', 'acc-1'])).toEqual([
      '[skp-2] label skp-2: description of skp-2', '[acc-1] label acc-1: description of acc-1',
    ]);
  });

  it('cuts the description at 150 characters', () => {
    const long = { camps: { a: { nodes: [n('a-1', 'd'.repeat(300))] } } };
    expect(linkedNodeDescriptions(long, ['a-1'])[0]).toBe(`[a-1] label a-1: ${'d'.repeat(150)}`);
  });

  it('an id that TWO camps hold gives one line per camp, camps in declared order (the per-camp behaviour of the loop it replaced)', () => {
    const dup = { camps: { a: { nodes: [n('shared-1', 'in a')] }, b: { nodes: [n('shared-1', 'in b')] } } };
    expect(linkedNodeDescriptions(dup, ['shared-1'])).toEqual(['[shared-1] label shared-1: in a', '[shared-1] label shared-1: in b']);
  });
});

describe('relevantNodeCount', () => {
  it('is the number of camp nodes, and at least 1 for a taxonomy whose camps are empty', () => {
    expect(relevantNodeCount(legacy)).toBe(6);
    expect(relevantNodeCount(topic)).toBe(3);
    expect(relevantNodeCount({ camps: { a: { nodes: [] } } })).toBe(1);
  });
});
