// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { contextBridge, ipcRenderer } from 'electron';
import type { TopicGateState } from './topicGate';

contextBridge.exposeInMainWorld('electronAPI', {
  getTaxonomyDirs: (): Promise<string[]> =>
    ipcRenderer.invoke('get-taxonomy-dirs'),

  getActiveTaxonomyDir: (): Promise<string> =>
    ipcRenderer.invoke('get-active-taxonomy-dir'),

  setTaxonomyDir: (dirName: string): Promise<void> =>
    ipcRenderer.invoke('set-taxonomy-dir', dirName),

  discoverSources: (): Promise<unknown[]> =>
    ipcRenderer.invoke('discover-sources'),

  loadSummary: (docId: string): Promise<unknown> =>
    ipcRenderer.invoke('load-summary', docId),

  loadSnapshot: (sourceId: string): Promise<string> =>
    ipcRenderer.invoke('load-snapshot', sourceId),

  getPdfBytes: (sourceId: string): Promise<ArrayBuffer | null> =>
    ipcRenderer.invoke('get-pdf-bytes', sourceId),

  loadTaxonomy: (): Promise<unknown> =>
    ipcRenderer.invoke('load-taxonomy'),

  loadPolicyRegistry: (): Promise<unknown> =>
    ipcRenderer.invoke('load-policy-registry'),

  // t/3366: what the main process decided about the open topic folder; t/3367 shows it in the renderer.
  getTopicGate: (): Promise<TopicGateState> =>
    ipcRenderer.invoke('get-topic-gate'),

  addTaxonomyNode: (req: { pov: string; category: string; label: string; description: string; interpretations?: Record<string, string>; docId?: string; conceptIndex?: number }): Promise<unknown> =>
    ipcRenderer.invoke('add-taxonomy-node', req),

  setApiKey: (key: string, backend?: string): Promise<void> =>
    ipcRenderer.invoke('set-api-key', key, backend),

  hasApiKey: (backend?: string): Promise<boolean> =>
    ipcRenderer.invoke('has-api-key', backend),

  loadAIModels: (): Promise<unknown> =>
    ipcRenderer.invoke('load-ai-models'),

  refreshAIModels: (): Promise<unknown> =>
    ipcRenderer.invoke('refresh-ai-models'),

  getOllamaBaseUrl: (): Promise<string> =>
    ipcRenderer.invoke('get-ollama-base-url'),

  setOllamaBaseUrl: (url: string): Promise<string> =>
    ipcRenderer.invoke('set-ollama-base-url', url),

  listOllamaModels: (url?: string): Promise<unknown> =>
    ipcRenderer.invoke('list-ollama-models', ...(url === undefined ? [] : [url])),

  loadEmbeddings: (): Promise<Record<string, number[]> | null> =>
    ipcRenderer.invoke('load-embeddings'),

  computeEmbeddings: (texts: string[]): Promise<number[][]> =>
    ipcRenderer.invoke('compute-embeddings', texts),

  computeQueryEmbedding: (text: string): Promise<number[]> =>
    ipcRenderer.invoke('compute-query-embedding', text),

  generateContent: (systemPrompt: string, userPrompt: string, model?: string): Promise<string> =>
    ipcRenderer.invoke('generate-content', systemPrompt, userPrompt, model),

  loadPrompt: (promptName: string): Promise<string> =>
    ipcRenderer.invoke('load-prompt', promptName),

  openInTaxonomyEditor: (nodeId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('open-in-taxonomy-editor', nodeId),

  onMenuSettings: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-settings', handler);
    return () => { ipcRenderer.removeListener('menu-settings', handler); };
  },

  // Enrichment pipeline
  updateNodeFields: (nodeId: string, fields: Record<string, unknown>): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('update-node-fields', nodeId, fields),

  persistEdges: (edges: unknown[]): Promise<{ success: boolean; count: number; error?: string }> =>
    ipcRenderer.invoke('persist-edges', edges),

  getNodesByPovCategory: (pov: string, category?: string): Promise<unknown[]> =>
    ipcRenderer.invoke('get-nodes-by-pov-category', pov, ...(category ? [category] : [])),

  // Clipboard (Electron 40: renderer clipboard API deprecated)
  clipboardWriteText: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard-write-text', text),
});
