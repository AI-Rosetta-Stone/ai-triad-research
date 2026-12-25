// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';
import { app, ipcMain, clipboard } from 'electron';
import { z } from 'zod';
import { ActionableError } from '../../../lib/debate/errors';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { TopicContext } from '../../../lib/topic/index.js';
import {
  discoverSources,
  loadSummary,
  loadTaxonomy,
  readSnapshot,
  addTaxonomyNode,
  type AddTaxonomyNodeRequest,
  readPolicyRegistry,
  getTaxonomyDirs,
  getActiveTaxonomyDirName,
  setActiveTaxonomyDir,
  updateNodeFields,
  persistEdges,
  getNodesByPovCategory,
  readRawPdfBytes,
  PROJECT_ROOT,
} from './fileIO';

import { loadEmbeddings, computeEmbeddings, computeQueryEmbedding } from './embeddings';
import { generateContent } from './generateContent';
import { storeApiKey, hasApiKey } from './apiKeyStore';
import { refreshAIModels } from './modelDiscovery';
import { SETTINGS_FILE_NAME, readOllamaBaseUrl, writeOllamaBaseUrl } from './ollamaSettings';
import { listOllamaForUi } from './ollamaModels';
import { diagnosePythonEmbeddings } from './diagnosePython';
import {
  validatedHandle,
  oneString,
  stringArray,
  stringAndRecord,
  stringAndOptionalString,
  optionalString,
  twoStringsAndOptional,
  unknownArray,
} from '../../../lib/electron-shared/utils/validatedIpc';

import { loadPromptWithFragments } from '../../../lib/electron-shared/promptLoader';
import { topicPromptRenderOptions } from './topicPromptOptions';
import type { TopicGateState } from './topicGate';

/**
 * The add-taxonomy-node schema with the `interpretations` object keyed by the topic's camps (t/1972). For the built-in AI context it
 * accepts and rejects exactly what the three-keyed schema it replaces did, with the same messages. The camp keys are read when the schema
 * is built, so a handler registered for a context validates against that context. The result is typed by a cast: the three-keyed
 * `interpretations` type is type-level and stays until phase 8 (t/1944#13 B).
 */
export function createAddNodeSchema(topic: TopicContext): z.ZodType<[AddTaxonomyNodeRequest]> {
  const interpretations = z.object(Object.fromEntries(topic.campKeys.map((key) => [key, z.string()])));
  return z.tuple([z.object({
    pov: z.string(),
    category: z.string(),
    label: z.string(),
    description: z.string(),
    interpretations: interpretations.optional(),
    docId: z.string().optional(),
    conceptIndex: z.number().optional(),
  })]) as unknown as z.ZodType<[AddTaxonomyNodeRequest]>;
}

// PROJECT_ROOT imported from fileIO (findProjectRoot walk-up to .aitriad.json) —
// NOT a hardcoded __dirname offset. The compiled layout (dist/main/summary-viewer/
// src/main) puts __dirname 5 levels deep, so the old `path.resolve(__dirname,
// '../../..')` resolved to dist/main/ and broke all prompt + ai-models.json loads (t/1719).

export function registerIpcHandlers(topic: TopicContext, gate: TopicGateState): void {
  // t/3366: while the open topic folder cannot be opened, the pack-writing and AI-spending channels refuse (t/3364). Reads stay
  // enabled (t/3364#3); the renderer's blocking screen is t/3367. The refusal is an ActionableError, so the renderer sees the same
  // shape as any other handler failure.
  const refuseIfBlocked = (channel: string): void => {
    if (gate.open) return;
    const why =
      gate.reason === 'other_topic' ? `the open topic is "${gate.topicName}" (id ${gate.topicId})`
      : gate.reason === 'in_setup' ? 'the open topic is still being set up'
      : `the open topic's folder is broken (${gate.detail})`;
    const nextSteps =
      gate.reason === 'other_topic' ? ['Set up this topic in the Taxonomy Editor first; Summary Viewer opens the AI topic only until then.']
      : gate.reason === 'in_setup' ? ['Finish the topic setup, then open the topic again.']
      : ['Repair the topic folder (a valid topic.json), then open it again.'];
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-gate', level: 'warn', message: `${channel} refused: ${why}` });
    throw new ActionableError({
      goal: 'Use Summary Viewer with the open topic',
      problem: `${channel} is refused: the open topic cannot be opened yet (${why}). Writes and AI calls are off while it is not open.`,
      location: `ipcHandlers.ts:${channel}`,
      nextSteps,
      code: 'topic_not_openable',
    });
  };

  // === No-arg handlers (no validation needed) ===

  ipcMain.handle('get-taxonomy-dirs', () => getTaxonomyDirs());
  ipcMain.handle('get-active-taxonomy-dir', () => getActiveTaxonomyDirName());
  ipcMain.handle('discover-sources', () => discoverSources());
  ipcMain.handle('load-taxonomy', () => loadTaxonomy());
  ipcMain.handle('load-policy-registry', () => readPolicyRegistry());
  ipcMain.handle('refresh-ai-models', async () => {
    refuseIfBlocked('refresh-ai-models');
    return refreshAIModels();
  });
  ipcMain.handle('load-embeddings', () => loadEmbeddings());
  // t/3366: the renderer asks what the main process decided about the open topic folder; t/3367 shows it.
  ipcMain.handle('get-topic-gate', () => gate);

  // t/1517: the Ollama server URL and its live model list.
  const settingsFile = () => path.join(app.getPath('userData'), SETTINGS_FILE_NAME);
  ipcMain.handle('get-ollama-base-url', () => readOllamaBaseUrl(settingsFile()));

  ipcMain.handle('load-ai-models', () => {
    try {
      const configPath = path.join(PROJECT_ROOT, 'ai-models.json');
      const raw = fs.readFileSync(configPath, 'utf-8');
      return JSON.parse(raw);
    } catch {
      /* telemetry — silent by design */
      return null;
    }
  });

  // === Single string arg ===

  validatedHandle('set-ollama-base-url', oneString, (_event, url) => writeOllamaBaseUrl(settingsFile(), url));

  // The argument is a URL typed in Settings and not saved yet (Test); without one, the saved URL.
  validatedHandle('list-ollama-models', optionalString, (_event, url) => {
    refuseIfBlocked('list-ollama-models');
    return listOllamaForUi(url && url.trim() !== '' ? url : readOllamaBaseUrl(settingsFile()));
  });

  validatedHandle('set-taxonomy-dir', oneString, (_event, dirName) => {
    refuseIfBlocked('set-taxonomy-dir');
    setActiveTaxonomyDir(dirName);
  });

  validatedHandle('load-summary', oneString, (_event, docId) => {
    return loadSummary(docId);
  });

  validatedHandle('load-snapshot', oneString, (_event, sourceId) => {
    return readSnapshot(sourceId);
  });

  validatedHandle('compute-query-embedding', oneString, async (_event, text) => {
    refuseIfBlocked('compute-query-embedding');
    try {
      return await computeQueryEmbedding(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[IPC] compute-query-embedding failed:', msg);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc',
        level: 'error',
        message: 'compute-query-embedding failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      const diagnosis = diagnosePythonEmbeddings();
      throw new ActionableError({
        goal: 'Compute query embedding for semantic search',
        problem: `Query embedding failed: ${msg}`,
        location: 'ipcHandlers.ts:compute-query-embedding',
        nextSteps: [
          diagnosis,
          'Verify Python 3 is installed and on PATH',
          'Run: pip install sentence-transformers',
          'Check that the embedding model (all-MiniLM-L6-v2) is accessible',
        ],
      });
    }
  });

  validatedHandle('clipboard-write-text', oneString, (_event, text) => {
    clipboard.writeText(text);
  });

  // Ships the raw PDF for a source to the sandboxed renderer as an ArrayBuffer
  // (pane 3 real-PDF viewer). Returns null when the source has no raw PDF —
  // the renderer falls back to the Markdown snapshot.
  validatedHandle('get-pdf-bytes', oneString, (_event, sourceId) => {
    const buf = readRawPdfBytes(sourceId);
    if (!buf) return null;
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  // === Optional / string + optional string ===

  validatedHandle('has-api-key', optionalString, (_event, backend?) => {
    return hasApiKey(backend as 'gemini' | 'claude' | 'groq' | 'openai' | undefined);
  });

  validatedHandle('set-api-key', stringAndOptionalString, (_event, key, backend?) => {
    storeApiKey(key, backend as 'gemini' | 'claude' | 'groq' | 'openai' | undefined);
  });

  validatedHandle('get-nodes-by-pov-category', optionalString, (_event, pov?, category?) => {
    if (!pov) return [];
    return getNodesByPovCategory(topic, pov, category);
  });

  // === String array ===

  validatedHandle('compute-embeddings', stringArray, async (_event, texts) => {
    refuseIfBlocked('compute-embeddings');
    try {
      return await computeEmbeddings(texts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[IPC] compute-embeddings failed:', msg);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc',
        level: 'error',
        message: 'compute-embeddings failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      const diagnosis = diagnosePythonEmbeddings();
      throw new ActionableError({
        goal: 'Compute embeddings for taxonomy search',
        problem: `Embedding computation failed: ${msg}`,
        location: 'ipcHandlers.ts:compute-embeddings',
        nextSteps: [
          diagnosis,
          'Verify Python 3 is installed and on PATH',
          'Run: pip install sentence-transformers',
          'Check that the embedding model (all-MiniLM-L6-v2) is accessible',
        ],
      });
    }
  });

  // === Two strings + optional ===

  validatedHandle('generate-content', twoStringsAndOptional, async (_event, systemPrompt, userPrompt, model?) => {
    refuseIfBlocked('generate-content');
    try {
      return await generateContent(systemPrompt, userPrompt, model);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[IPC] generate-content failed:', msg);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc',
        level: 'error',
        message: 'generate-content failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      throw new ActionableError({
        goal: 'Generate AI content',
        problem: `AI generation failed: ${msg}`,
        location: 'ipcHandlers.ts:generate-content',
        nextSteps: [
          'Check that a valid API key is configured in Settings',
          'Verify network connectivity to the AI backend',
          'Try switching to a different AI model or backend',
        ],
      });
    }
  });

  // === String + record ===

  validatedHandle('update-node-fields', stringAndRecord, (_event, nodeId, fields) => {
    refuseIfBlocked('update-node-fields');
    return updateNodeFields(topic, nodeId, fields);
  });

  // === Object / unknown args ===

  validatedHandle('add-taxonomy-node', createAddNodeSchema(topic), (_event, req) => {
    refuseIfBlocked('add-taxonomy-node');
    return addTaxonomyNode(topic, req);
  });

  validatedHandle('persist-edges', unknownArray, (_event, edges) => {
    refuseIfBlocked('persist-edges');
    return persistEdges(edges as Parameters<typeof persistEdges>[0]);
  });

  // === Prompt loading ===

  const promptsDir = path.join(PROJECT_ROOT, 'scripts', 'AITriad', 'Prompts');
  // t/2788: the app's topic context and wording registry, built once at the app's edge. The platform tokens of grammar v1
  // (t/2744#4) are rendered for the topic here, so a token never reaches a model unrendered; an unresolved one is an
  // ActionableError (template_unknown_token / template_required_slot_missing), never text sent to a model.
  const promptOptions = topicPromptRenderOptions(topic);

  validatedHandle('load-prompt', oneString, (_event, promptName) => {
    return loadPromptWithFragments(promptsDir, promptName, {
      ...promptOptions,
      onWarn: (message) => {
        console.warn(`[SummaryViewer] WARN prompt render: ${message}`);
        getGlobalRecorder()?.record({ type: 'system.error', component: 'prompt-render', level: 'warn', message });
      },
    });
  });
}
