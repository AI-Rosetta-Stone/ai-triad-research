// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2292 (t/2252): the main process's call of the debate.round-titles usage id, like glossaryUsage.ts. The model, temperature and limits come from
// ai-usages.json; the prices come from ai-models.json (never literals here). Keys come from the encrypted store; the request goes out through
// Electron's net.fetch. If the usage or its model cannot be resolved, `model` is undefined and the lib records 'disabled': NO other model is tried.

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { callByUsage, getUsage } from '../../../lib/ai-client/usageRegistry.js';
import type { UsageCallDeps } from '../../../lib/ai-client/usageRegistry.js';
import { loadModelRegistry, resolveModel } from '../../../lib/ai-client/registry.js';
import { ROUND_TITLES_USAGE_ID } from '../../../lib/debate/roundTitles.js';
import { loadApiKey } from './apiKeyStore.js';
import { electronFetch } from './embeddings.js';
import { PROJECT_ROOT } from './fileIO.js';

function usageDeps(): UsageCallDeps {
  return {
    repoRoot: PROJECT_ROOT,
    fetch: electronFetch,
    resolveApiKey: (backend: string) => {
      if (backend === 'ollama') return 'ollama-local';
      const key = loadApiKey(backend as Parameters<typeof loadApiKey>[0]);
      if (!key) {
        throw new ActionableError({
          goal: `Title the rounds of a debate with ${backend}`,
          problem: `No ${backend} API key configured.`,
          location: 'roundTitlesUsage',
          nextSteps: [`Set a ${backend} API key in Settings.`],
        });
      }
      return key;
    },
  };
}

export interface RoundTitlesUsage {
  /** The usage's model, or undefined when the usage or its model does not resolve (then nothing is called). */
  model: string | undefined;
  pricing: { inputPer1M: number; outputPer1M: number } | undefined;
  maxTokens: number;
}

/** The usage's resolved model, the registry's prices for it and its output cap. Never throws. */
export function resolveRoundTitlesUsage(): RoundTitlesUsage {
  try {
    const usage = getUsage(ROUND_TITLES_USAGE_ID, PROJECT_ROOT);
    const registry = loadModelRegistry(PROJECT_ROOT);
    const { apiModelId } = resolveModel(registry, usage.model);
    const price = registry.pricing?.[apiModelId];
    return {
      model: usage.model,
      pricing: price ? { inputPer1M: price.inputPer1M, outputPer1M: price.outputPer1M } : undefined,
      maxTokens: usage.maxTokens ?? 2048,
    };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'roundTitlesUsage', level: 'warn', message: `The ${ROUND_TITLES_USAGE_ID} usage does not resolve: ${err instanceof Error ? err.message : String(err)}` });
    return { model: undefined, pricing: undefined, maxTokens: 0 };
  }
}

export async function generateViaRoundTitlesUsage(prompt: string): Promise<{ text: string; model: string }> {
  const result = await callByUsage(ROUND_TITLES_USAGE_ID, { prompt }, usageDeps());
  return { text: result.text, model: getUsage(ROUND_TITLES_USAGE_ID, PROJECT_ROOT).model };
}
