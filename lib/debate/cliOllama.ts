// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3489: models on a remote Ollama server, from the command line. The config's `ollamaBaseUrl` names the server;
 * any model field may then say `ollama:<the server's model name>`. Discovery registers the server's models in this
 * process, and those names are replaced by the registered ids, which carry the address.
 */

import { discoverOllamaModels } from '../electron-shared/modelDiscovery.js';
import type { DynamicModelEntry } from '../ai-client/registry.js';
import { ActionableError } from './errors.js';

type ModelMap = Record<string, string | undefined>;

/** The config fields that name a model. */
export interface OllamaModelFields {
  ollamaBaseUrl?: string;
  model?: string;
  evaluatorModel?: string;
  exploreModel?: string;
  speakerModels?: object;
  stageModels?: object;
  utilityModels?: object;
}

const PREFIX = 'ollama:';

function resolveName(ref: string, field: string, models: readonly DynamicModelEntry[], baseUrl: string): string {
  if (!ref.startsWith(PREFIX)) return ref;
  const found = models.find(m => m.id === ref || `${PREFIX}${m.apiModelId}` === ref);
  if (found) return found.id;
  throw new ActionableError({
    goal: 'Run a debate on a remote Ollama server',
    problem: `The config's ${field} is '${ref}', which ${baseUrl} does not list`,
    location: 'cliOllama.useRemoteOllama',
    nextSteps: [
      `Use one of: ${models.map(m => `${PREFIX}${m.apiModelId}`).join(', ') || '(the server lists no chat models)'}`,
      'Or pull the model on that server first',
    ],
  });
}

/**
 * Discover the server's models and rewrite `config`'s model fields in place. Returns the `--explore-model` value,
 * rewritten the same way. Does nothing without `ollamaBaseUrl`.
 */
export async function useRemoteOllama(
  config: OllamaModelFields,
  cliExploreModel: string | undefined,
  discover: (baseUrl: string) => Promise<DynamicModelEntry[]> = discoverOllamaModels,
): Promise<string | undefined> {
  const baseUrl = config.ollamaBaseUrl;
  if (!baseUrl) return cliExploreModel;
  const models = await discover(baseUrl);
  const resolve = (ref: string | undefined, field: string) => ref === undefined ? undefined : resolveName(ref, field, models, baseUrl);

  for (const key of ['model', 'evaluatorModel', 'exploreModel'] as const) {
    if (config[key] !== undefined) config[key] = resolve(config[key], key);
  }
  for (const key of ['speakerModels', 'stageModels', 'utilityModels'] as const) {
    const map = config[key] as ModelMap | undefined;
    for (const [name, ref] of Object.entries(map ?? {})) map![name] = resolve(ref, `${key}.${name}`);
  }
  return resolve(cliExploreModel, '--explore-model');
}
