// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2370: 'research' group catalog entries, moved verbatim out of promptCatalog.ts (split by PromptGroup).
import { conflictResearchPrompt, researchPrompt } from '../prompts/research';
import type { PromptCatalogEntry } from './promptCatalog';

export const RESEARCH_CATALOG_ENTRIES: PromptCatalogEntry[] = [
  // === Research ===
  {
    id: 'research',
    title: 'Research',
    description: 'Generates a research prompt for the selected taxonomy node. Investigates supporting evidence, critiques, and consensus shifts.',
    source: 'prompts/research.ts',
    template: '(Select a taxonomy node to generate this prompt)',
    generate: (label, description) => researchPrompt(label, description),
    group: 'research',
    purpose: 'Fires when the user clicks "Research" on a taxonomy node. Produces a structured research prompt that investigates supporting evidence, critiques, and scholarly consensus around the node\'s claims.',
    applicableDataSources: ['taxonomyNodes'],
  },
  {
    id: 'conflict-research',
    title: 'Conflict Research',
    description: 'Investigates a factual conflict between sources — audits evidence, identifies root causes of disagreement, and assesses resolvability.',
    source: 'prompts/research.ts',
    template: conflictResearchPrompt('{claim_label}', '{description}', '{stances}'),
    group: 'research',
    purpose: 'Fires when the user researches a conflict. Audits the evidence on each side, identifies why sources disagree, and evaluates whether the conflict is resolvable with available evidence.',
    applicableDataSources: ['taxonomyNodes', 'situationNodes'],
  },
];
