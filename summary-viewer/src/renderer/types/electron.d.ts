// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { OllamaListResult } from './ollama';
import type { TopicGateState } from '../../main/topicGate';

export interface AddTaxonomyNodeRequest {
  pov: string;
  category: string;
  label: string;
  description: string;
  /** Per-camp interpretation values, keyed by the topic's camp keys (t/2762). */
  interpretations?: Record<string, string>;
  docId?: string;
  conceptIndex?: number;
}

export interface AddTaxonomyNodeResult {
  success: boolean;
  nodeId: string;
  error?: string;
}

export interface ElectronAPI {
  getTaxonomyDirs: () => Promise<string[]>;
  getActiveTaxonomyDir: () => Promise<string>;
  setTaxonomyDir: (dirName: string) => Promise<void>;
  discoverSources: () => Promise<unknown[]>;
  loadSummary: (docId: string) => Promise<unknown>;
  loadSnapshot: (sourceId: string) => Promise<string>;
  getPdfBytes: (sourceId: string) => Promise<ArrayBuffer | null>;
  loadTaxonomy: () => Promise<unknown>;
  loadPolicyRegistry: () => Promise<unknown>;
  /** t/3366/t/3367: what the main process decided about the open topic folder; read once at start. */
  getTopicGate: () => Promise<TopicGateState>;
  addTaxonomyNode: (req: AddTaxonomyNodeRequest) => Promise<AddTaxonomyNodeResult>;
  setApiKey: (key: string, backend?: string) => Promise<void>;
  hasApiKey: (backend?: string) => Promise<boolean>;
  loadAIModels: () => Promise<unknown>;
  refreshAIModels: () => Promise<unknown>;
  getOllamaBaseUrl: () => Promise<string>;
  setOllamaBaseUrl: (url: string) => Promise<string>;
  listOllamaModels: (url?: string) => Promise<OllamaListResult>;
  loadEmbeddings: () => Promise<Record<string, number[]> | null>;
  computeEmbeddings: (texts: string[]) => Promise<number[][]>;
  computeQueryEmbedding: (text: string) => Promise<number[]>;
  generateContent: (systemPrompt: string, userPrompt: string, model?: string) => Promise<string>;
  loadPrompt: (promptName: string) => Promise<string>;
  openInTaxonomyEditor: (nodeId: string) => Promise<{ ok: boolean; error?: string }>;
  onMenuSettings: (callback: () => void) => () => void;

  // Enrichment pipeline
  updateNodeFields: (nodeId: string, fields: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>;
  persistEdges: (edges: unknown[]) => Promise<{ success: boolean; count: number; error?: string }>;
  getNodesByPovCategory: (pov: string, category?: string) => Promise<unknown[]>;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
