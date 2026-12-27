// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2370: 'taxonomy' group catalog entries, moved verbatim out of promptCatalog.ts (split by PromptGroup).
import { vernacularPrompt } from '../prompts/vernacular';
import { aphorismPrompt } from '../prompts/aphorism';
import { clusterLabelPrompt, distinctionAnalysisPrompt, nodeCritiquePrompt, reflectionNodeEnrichmentPrompt } from '../prompts/analysis';
import type { PromptCatalogEntry } from './promptCatalog';

export const TAXONOMY_CATALOG_ENTRIES: PromptCatalogEntry[] = [

  // === Taxonomy analysis ===
  {
    id: 'distinction-analysis',
    title: 'Distinction Analysis',
    description: 'Compares two taxonomy elements to determine if they are identical, redundant, or meaningfully distinct.',
    source: 'prompts/analysis.ts',
    template: distinctionAnalysisPrompt(
      { category: '{category_A}', label: '{label_A}', description: '{description_A}' },
      { category: '{category_B}', label: '{label_B}', description: '{description_B}' },
    ),
    group: 'taxonomy',
    purpose: 'Fires when the user compares two nodes via similarity search. Determines whether both nodes should exist or if one is redundant, and suggests merge or differentiation strategies.',
    applicableDataSources: ['taxonomyNodes'],
  },
  {
    id: 'cluster-label',
    title: 'Cluster Labeling',
    description: 'Generates short thematic labels for clusters of semantically similar taxonomy nodes.',
    source: 'prompts/analysis.ts',
    template: clusterLabelPrompt([{ nodeIds: ['{node_id}'], labels: ['{label_1}', '{label_2}'] }]),
    group: 'taxonomy',
    purpose: 'Fires during semantic clustering. Generates concise thematic labels for groups of nodes that cluster together by embedding similarity, helping users understand what ties them together.',
    applicableDataSources: ['taxonomyNodes'],
  },

  // === Taxonomy analysis (continued) ===
  {
    id: 'node-critique',
    title: 'Node Critique',
    description: 'Senior ontologist critique of a taxonomy node — redundancy, relational integrity, taxonomic placement, epistemic drift, and policy alignment.',
    source: 'prompts/analysis.ts',
    template: nodeCritiquePrompt({ edgesJson: '{edges}', crossCuttingJson: '{situations}', povName: '{pov}', povJson: '{pov_hierarchy}', policyRegistryJson: '{policy_registry}', nodeJson: '{node}' }),
    group: 'taxonomy',
    purpose: 'Fires when the user requests a critique of a specific taxonomy node. Produces a structured analysis of systemic integration quality with proposed refinements in genus-differentia format.',
    applicableDataSources: ['taxonomyNodes', 'situationNodes', 'policyRegistry'],
  },
  {
    id: 'vernacular-description',
    title: 'Vernacular Description',
    description: 'Rewrites an academic ontological node description into plain ~10th-grade language for display.',
    source: 'prompts/vernacular.ts',
    template: vernacularPrompt('{description}'),
    group: 'taxonomy',
    purpose: 'Fires to write the plain-language ("vernacular") description of a taxonomy node (writePlainDescription), after a saved description change or the Regenerate button. Rewrites the genus-differentia academic description at ~10th-grade reading level, preserving the core claim and nuances while dropping ontological boundary markers.',
    applicableDataSources: ['taxonomyNodes'],
  },
  {
    id: 'aphorism',
    title: 'Aphorism',
    description: 'Generates one short camp-voiced aphorism (3-8 words) faithful to a node’s BDI register and differentia.',
    source: 'prompts/aphorism.ts',
    template: aphorismPrompt('{pov}', '{category}', '{label}', '{description}'),
    group: 'taxonomy',
    purpose: 'Reference template for a node’s aphorism — AI generation was retired (t/3004); aphorisms are now authored and edited manually. Produces a single sober maxim stated in the camp’s own voice, matched to the BDI register (Belief asserts how the world is / Desire what ought to be / Intention how to act), faithful to the node’s differentia.',
    applicableDataSources: ['taxonomyNodes'],
  },

  // === Taxonomy: Reflection enrichment ===
  {
    id: 'reflection-node-enrichment',
    title: 'Reflection: Node Enrichment',
    description: 'Generates rich analytical attributes (epistemic type, rhetorical strategy, intellectual lineage, etc.) for taxonomy nodes created during debate reflection.',
    source: 'prompts/analysis.ts',
    template: reflectionNodeEnrichmentPrompt({ id: '{node_id}', label: '{label}', description: '{description}', category: '{category}', pov: '{pov}' }),
    group: 'taxonomy',
    purpose: 'Fires after debate reflection creates new taxonomy nodes. Generates the same rich attributes as the PowerShell attribute extraction pipeline: epistemic_type, rhetorical_strategy, assumes, falsifiability, audience, emotional_register, intellectual_lineage, steelman_vulnerability, and node_scope.',
    applicableDataSources: ['taxonomyNodes'],
  },
];
