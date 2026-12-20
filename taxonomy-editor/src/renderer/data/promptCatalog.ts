// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Catalog of all AI prompts used in the system.
 * Each entry provides a title, description, source location, and either
 * a static template or a generate function for node-specific prompts.
 *
 * REGISTRY: This file is the third propagation point for prompt changes.
 * When adding or renaming .prompt files in scripts/AITriad/Prompts/,
 * update the corresponding promptFiles arrays here to keep the catalog
 * in sync. See also: POV Summary Propagation Map in root AGENTS.md.
 */


// t/2370: the entries themselves now live in per-group modules (promptCatalog.<group>.ts);
// this file keeps the catalog types and the aggregation. Group order below matches the
// first-appearance order in the pre-split file.
import { RESEARCH_CATALOG_ENTRIES } from './promptCatalog.research';
import { TAXONOMY_CATALOG_ENTRIES } from './promptCatalog.taxonomy';
import { DEBATE_SETUP_CATALOG_ENTRIES } from './promptCatalog.debateSetup';
import { DEBATE_TURNS_CATALOG_ENTRIES } from './promptCatalog.debateTurns';
import { MODERATOR_CATALOG_ENTRIES } from './promptCatalog.moderator';
import { DEBATE_ANALYSIS_CATALOG_ENTRIES } from './promptCatalog.debateAnalysis';
import { CHAT_CATALOG_ENTRIES } from './promptCatalog.chat';
import { POWERSHELL_CATALOG_ENTRIES } from './promptCatalog.powershell';
import { OPED_CATALOG_ENTRIES } from './promptCatalog.oped';
import { LEAD_IMAGE_CATALOG_ENTRIES } from './promptCatalog.leadImage';

export type PromptGroup = 'debate-setup' | 'debate-turns' | 'debate-analysis' | 'moderator' | 'chat' | 'taxonomy' | 'research' | 'powershell' | 'oped';
export type DataSourceId = 'taxonomyNodes' | 'situationNodes' | 'vulnerabilities' | 'fallacies' | 'policyRegistry' | 'sourceDocument' | 'commitments' | 'argumentNetwork' | 'establishedPoints';

export interface PromptCatalogEntry {
  id: string;
  title: string;
  description: string;
  source: string;
  template: string;
  /** If provided, generates a node-specific prompt from label + description */
  generate?: (label: string, description: string) => string;
  /** Prompt group for Inspector categorization */
  group: PromptGroup;
  /** 2-3 sentence explanation of when this prompt fires and what it produces */
  purpose: string;
  /** Debate phase this prompt belongs to (e.g., "opening", "response", "synthesis") */
  phase?: string;
  /** Which data sources are injected into this prompt */
  applicableDataSources: DataSourceId[];
  /** PS prompt file names (without .prompt extension) — loaded from disk via IPC */
  promptFiles?: string[];
  /** Prompt directory key for disk-backed entries; defaults to 'ps' (scripts/AITriad/Prompts) */
  promptDir?: 'ps' | 'oped';
  /** PS cmdlet parameters that configure this prompt at runtime */
  psParameters?: { name: string; type: string; default: string; description: string }[];
  /** Prompt-builder fn names (exported from `lib/debate/prompts/*` or `renderer/prompts/*`)
   *  this entry exposes. The registry lint (`__tests__/promptCatalog.lint.test.ts`, t/2834)
   *  treats these as the machine-link for builders that aren't invoked in a `template` call
   *  at build time (e.g. the StagePromptInput turn stages). Every name must resolve to a real
   *  exported builder. Simple entries that call `builder('{x}')` in `template` need no entry here. */
  builders?: string[];
}

export const PROMPT_CATALOG: PromptCatalogEntry[] = [
  ...RESEARCH_CATALOG_ENTRIES,
  ...TAXONOMY_CATALOG_ENTRIES,
  ...DEBATE_SETUP_CATALOG_ENTRIES,
  ...DEBATE_TURNS_CATALOG_ENTRIES,
  ...MODERATOR_CATALOG_ENTRIES,
  ...DEBATE_ANALYSIS_CATALOG_ENTRIES,
  ...CHAT_CATALOG_ENTRIES,
  ...POWERSHELL_CATALOG_ENTRIES,
  ...OPED_CATALOG_ENTRIES,
  ...LEAD_IMAGE_CATALOG_ENTRIES,
];
