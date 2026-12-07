// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1513 (t/1511 B): live listing of the models on an Ollama server. The call registers them in main's runtime
// overlay (so generation resolves the overlay ids) and returns the entries for the renderer's own overlay.

import { discoverOllamaModels } from '../../../../lib/electron-shared/modelDiscovery.js';
import type { DynamicModelEntry } from '../../../../lib/ai-client/index.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { electronFetch } from '../embeddings.js';
import { readOllamaBaseUrl } from '../ollamaSettings.js';
import { trustedHandle } from './trustedHandle.js';

export interface ListOllamaModelsResult { models: DynamicModelEntry[]; error?: string }

/** `baseUrl` omitted means the saved preference. An unreachable or unusable server is an `error` string, never a throw,
 *  so the picker can show "Can't reach Ollama at <url>" in place of the list. */
export async function listOllamaModels(baseUrl?: unknown): Promise<ListOllamaModelsResult> {
  const url = typeof baseUrl === 'string' && baseUrl.trim() !== '' ? baseUrl.trim() : await readOllamaBaseUrl();
  try {
    return { models: await discoverOllamaModels(url, electronFetch) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ollamaHandlers', level: 'warn',
      message: `list-ollama-models: could not list models at ${url}: ${(err as Error).message}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { models: [], error: (err as Error).message };
  }
}

export function registerOllamaHandlers(): void {
  trustedHandle('list-ollama-models', (_event, baseUrl?: unknown) => listOllamaModels(baseUrl));
}
