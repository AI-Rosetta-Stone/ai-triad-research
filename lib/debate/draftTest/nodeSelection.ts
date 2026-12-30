// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Node-only: picks a camp's taxonomy nodes for the command-line run of a draft part (t/3806), with the same selection
// the app runs for an opening (selectRelevantTaxonomy). Embeddings are computed on this machine only.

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
    const { nodeEmbeddings } = await assembleNodeEmbeddings(camp, povNodes, situationNodes, texts => computeEmbeddings(texts), synthetic);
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
