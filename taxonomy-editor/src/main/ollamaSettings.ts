// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1513 (t/1511 B): the per-user Ollama server URL and how a model id becomes an Ollama call target.
// The URL is the non-secret preference `ollamaBaseUrl` in preferences.json (lib/userPreferencesSchema.ts).

import fsp from 'fs/promises';
import { OLLAMA_DEFAULT_BASE_URL } from '../../../lib/ai-client/ollamaUrl.js';
import { getDynamicModels } from '../../../lib/ai-client/index.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { validateUserPreferencesOrDefault } from '../../../lib/userPreferencesSchema.js';
import { prefsFilePath } from './ipc/prefsHandlers.js';

/** The saved Ollama server URL, or the local default when none is saved. A missing preferences file is the normal
 *  first-run case; an unreadable one falls back to the default with a WARN naming why. */
export async function readOllamaBaseUrl(): Promise<string> {
  try {
    const parsed = JSON.parse(await fsp.readFile(prefsFilePath(), 'utf-8')) as unknown;
    return validateUserPreferencesOrDefault(parsed, 'ollamaSettings').ollamaBaseUrl ?? OLLAMA_DEFAULT_BASE_URL;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'ollamaSettings', level: 'warn',
        message: `readOllamaBaseUrl: preferences.json unreadable, using ${OLLAMA_DEFAULT_BASE_URL} (${(err as Error).message})`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
    return OLLAMA_DEFAULT_BASE_URL;
  }
}

/** Where a generation call goes: the wire model name and, for the ollama backend, the server. An overlay model
 *  (a live-listed id) carries its own server and wire name; a registry model on the ollama backend uses the saved URL. */
export async function resolveOllamaTarget(
  friendlyModel: string, backend: string, registryApiModelId: string | undefined,
): Promise<{ resolvedModel: string; baseUrl?: string }> {
  if (backend !== 'ollama') return { resolvedModel: registryApiModelId ?? friendlyModel };
  const dynamic = getDynamicModels('ollama').find(e => e.id === friendlyModel);
  return {
    resolvedModel: registryApiModelId ?? dynamic?.apiModelId ?? friendlyModel,
    baseUrl: dynamic?.baseUrl ?? await readOllamaBaseUrl(),
  };
}
