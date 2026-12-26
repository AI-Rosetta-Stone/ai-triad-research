// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1513 (t/1511 B): live listing of the models on an Ollama server. The call registers them in main's runtime
// overlay (so generation resolves the overlay ids) and returns the entries for the renderer's own overlay.
// t/3513: what a model's server has loaded now, so a waiting debate can say why. Read only.

import { discoverOllamaModels } from '../../../../lib/electron-shared/modelDiscovery.js';
import { resolveBackend, type DynamicModelEntry } from '../../../../lib/ai-client/index.js';
import { normalizeOllamaBaseUrl, OLLAMA_DEFAULT_BASE_URL } from '../../../../lib/ai-client/ollamaUrl.js';
import { capReply, OLLAMA_MAX_LIST_BYTES } from '../../../../lib/ai-client/providers/ollamaShared.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { electronFetch, resolveRegistry } from '../embeddings.js';
import { readOllamaBaseUrl, resolveOllamaTarget } from '../ollamaSettings.js';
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

export interface OllamaLoadedModels { target: string; loaded: string[] }

const PS_TIMEOUT_MS = 3000;

/** Ollama lists an untagged model as `name:latest`; a host with a port has a colon too, so only the last segment counts. */
const tagged = (name: string): string => (name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : `${name}:latest`);

/** The models the server behind `modelId` has loaded, by that server's names. Null when `modelId` is not an Ollama model,
 *  or when its server cannot be read (with a WARN). Changes nothing on the server. */
export async function getOllamaLoadedModels(modelId: unknown): Promise<OllamaLoadedModels | null> {
  if (typeof modelId !== 'string' || modelId === '' || modelId.length > 500) return null;
  let url = '';
  try {
    const registry = resolveRegistry();
    const backend = resolveBackend(modelId, registry);
    if (backend !== 'ollama') return null;
    // The same resolution a generation call uses, so this reads the server the debate's calls go to.
    const { resolvedModel, baseUrl } = await resolveOllamaTarget(modelId, backend, registry.models.find(m => m.id === modelId)?.apiModelId);
    url = normalizeOllamaBaseUrl(baseUrl ?? OLLAMA_DEFAULT_BASE_URL);
    const res = capReply(await electronFetch(`${url}/api/ps`, { signal: AbortSignal.timeout(PS_TIMEOUT_MS) }), OLLAMA_MAX_LIST_BYTES);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { models } = await res.json() as { models?: unknown };
    if (!Array.isArray(models)) throw new Error('the reply has no list of models');
    const names = models.map(m => (m as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === 'string');
    return { target: tagged(resolvedModel), loaded: names.map(tagged) };
  } catch (err) {
    const message = `get-ollama-loaded-models: could not read what is loaded${url ? ` at ${url}` : ''} for ${modelId}: ${(err as Error).message}`;
    console.warn(`WARN ${message}`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ollamaHandlers', level: 'warn', message,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}

export function registerOllamaHandlers(): void {
  trustedHandle('get-ollama-loaded-models', (_event, modelId: unknown) => getOllamaLoadedModels(modelId));
  trustedHandle('list-ollama-models', (_event, baseUrl?: unknown) => listOllamaModels(baseUrl));
}
