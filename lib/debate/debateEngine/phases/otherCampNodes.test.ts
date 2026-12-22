// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2764 (PA t/2764#7): the insularity intervention's candidate nodes. selectCrossCampNode takes the first fitting node, so the ORDER is behaviour:
// the pin is the exact ordered id list for each camp, on the real legacy shape (the loader's own converter, every field filled).

import { describe, it, expect } from 'vitest';
import { otherCampNodes } from './crossRespond.js';
import { legacyTaxonomy, type TopicTaxonomy } from '../../taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';

const n = (id: string) => ({ id, label: `L ${id}`, description: `D ${id}`, category: 'Beliefs' }) as never;

/** A topic taxonomy for the AI camps with EVERY field filled, so the legacy shape the converter makes has each field the old expression could see. */
function aiTopicTaxonomy(): TopicTaxonomy {
  const sit = { id: 'sit-001', label: 'S', description: 'D', interpretations: {}, linked_nodes: [], conflict_ids: [] } as never;
  return {
    camps: {
      accelerationist: { nodes: [n('acc-beliefs-001'), n('acc-desires-002')] },
      safetyist: { nodes: [n('saf-beliefs-001'), n('saf-intentions-002')] },
      skeptic: { nodes: [n('skp-beliefs-001')] },
    },
    situations: { nodes: [sit] },
    edges: { _schema_version: '1', _doc: '', last_modified: '', edge_types: [], edges: [] },
    allEdges: { _schema_version: '1', _doc: '', last_modified: '', edge_types: [], edges: [] },
    embeddings: { 'acc-beliefs-001': { pov: 'accelerationist', vector: [0.1] } },
    syntheticStatements: { 'acc-beliefs-001': ['a statement'] },
    policyRegistry: [{ id: 'pol-001', action: 'Act', source_povs: [], member_count: 0 }] as never,
    lineageCategories: { l1: [], l2: [] } as never,
    allNodesById: new Map([['acc-beliefs-001', n('acc-beliefs-001')]]),
    resolveNode: () => undefined,
  } as TopicTaxonomy;
}

describe('otherCampNodes (t/2764)', () => {
  const legacy = legacyTaxonomy(aiTopicTaxonomy(), BUILTIN_AI_CONTEXT);
  const ids = (pov: string) => otherCampNodes(legacy, pov).map(x => x.id);

  it('for accelerationist: the safetyist then the skeptic nodes, in file order', () => {
    expect(ids('accelerationist')).toEqual(['saf-beliefs-001', 'saf-intentions-002', 'skp-beliefs-001']);
  });

  it('for safetyist: the accelerationist then the skeptic nodes, in file order', () => {
    expect(ids('safetyist')).toEqual(['acc-beliefs-001', 'acc-desires-002', 'skp-beliefs-001']);
  });

  it('for skeptic: the accelerationist then the safetyist nodes, in file order', () => {
    expect(ids('skeptic')).toEqual(['acc-beliefs-001', 'acc-desires-002', 'saf-beliefs-001', 'saf-intentions-002']);
  });

  it('keeps each node object as it is', () => {
    expect(otherCampNodes(legacy, 'skeptic')[0]).toBe(legacy.accelerationist.nodes[0]);
  });

  // After the switch to campEntries (PA t/2764#7 condition 4).
  it('gives the same ordered ids for the AI topic as a TopicTaxonomy, for each camp', () => {
    const topic = aiTopicTaxonomy();
    for (const pov of ['accelerationist', 'safetyist', 'skeptic']) {
      expect(otherCampNodes(topic, pov).map(x => x.id)).toEqual(ids(pov));
    }
  });

  it('gives a fixture pack its other camps\' nodes, in declared order', () => {
    const pack = { ...aiTopicTaxonomy(), camps: { pro: { nodes: [n('pro-beliefs-001')] }, con: { nodes: [n('con-beliefs-001'), n('con-desires-002')] }, mid: { nodes: [n('mid-beliefs-001')] } } } as TopicTaxonomy;
    expect(otherCampNodes(pack, 'pro').map(x => x.id)).toEqual(['con-beliefs-001', 'con-desires-002', 'mid-beliefs-001']);
    expect(otherCampNodes(pack, 'mid').map(x => x.id)).toEqual(['pro-beliefs-001', 'con-beliefs-001', 'con-desires-002']);
  });
});
