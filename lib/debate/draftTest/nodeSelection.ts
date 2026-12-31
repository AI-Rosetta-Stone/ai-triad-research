// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Node-only: picks a camp's taxonomy nodes for the command-line run of a draft part (t/3806), with the same selection
// the app runs for an opening (selectRelevantTaxonomy). As in the app, a node's stored vector (embeddings.json) is used,
// and only what has none is embedded, on this machine.

import { resolveEmbeddings } from '../../embeddings/embeddingResolver.js';
import { computeEmbeddings } from '../../embeddings/onnxEmbedding.js';
import { isRetiredPolicy } from '../../policy/mergedPolicies.js';
import type { TopicContext } from '../../topic/index.js';
import { speakerCampNodes } from '../campAccessors.js';
import { getPovDoctrinalBoundaries } from '../poverInfo.js';
import { assembleNodeEmbeddings, selectRelevantTaxonomy } from '../relevanceSelection.js';
import type { TaxonomyContext } from '../taxonomyContext.js';
import type { TopicTaxonomy } from '../taxonomyLoader.js';
import type { PovInfo } from '../types.js';

export function localNodeSelection(topic: TopicContext, taxonomy: TopicTaxonomy, soulFor: (camp: string) => PovInfo): (camp: string, matchText: string) => Promise<TaxonomyContext> {
  return async (camp, matchText) => {
    const povNodes = [...speakerCampNodes(taxonomy, camp)];
    const situationNodes = taxonomy.situations.nodes;
    const synthetic = Object.fromEntries(Object.entries(taxonomy.embeddings).flatMap(([id, e]) => (e.vectors ? [[id, e.vectors]] : [])));
    // Recomputing a stored vector picks other nodes than the app does (t/3806).
    const stored = { model: 'all-MiniLM-L6-v2', dimension: 384, node_count: Object.keys(taxonomy.embeddings).length, nodes: Object.fromEntries(Object.entries(taxonomy.embeddings).map(([id, e]) => [id, { ...e }])) };
    const corpusEmbed = (texts: string[], ids?: string[]): Promise<number[][]> =>
      resolveEmbeddings(texts, ids, stored, [{ name: 'this-computer', compute: missing => computeEmbeddings(missing) }]);
    const { nodeEmbeddings } = await assembleNodeEmbeddings(camp, povNodes, situationNodes, corpusEmbed, synthetic);
    const lineage = taxonomy.lineageCategories?.mapping;
    const result = await selectRelevantTaxonomy({
      povNodes, situationNodes, nodeEmbeddings,
      policyRegistry: taxonomy.policyRegistry.filter(p => !isRetiredPolicy(p as Parameters<typeof isRetiredPolicy>[0])),
      lineageMapping: lineage,
      doctrinalBoundaries: getPovDoctrinalBoundaries(soulFor(camp)),
      camps: topic,
      session: { anClaimEmbeddings: [] },
      params: { pov: camp, topic: matchText, recentTranscript: '' },
      embed: texts => computeEmbeddings(texts),
    });
    // The app re-applies anchoring to its Belief nodes before laying them out; here it goes on copies.
    const povById = new Map(povNodes.map(n => [n.id, { ...n }]));
    for (const a of result.anchoring) {
      const node = povById.get(a.nodeId);
      if (!node) continue;
      node.doctrinally_anchored = a.doctrinallyAnchored;
      if (a.floorApplied) { node.confidence = a.confidence; node.evidential_confidence = a.evidentialConfidence; }
    }
    const sitById = new Map(situationNodes.map(n => [n.id, n]));
    return {
      povNodes: result.povNodes.flatMap(r => povById.get(r.nodeId) ?? []),
      situationNodes: result.situationNodes.flatMap(r => sitById.get(r.nodeId) ?? []),
      policyRegistry: result.policyRegistry,
      nodeScores: new Map([...result.povNodes, ...result.situationNodes].map(r => [r.nodeId, r.score])),
    };
  };
}
