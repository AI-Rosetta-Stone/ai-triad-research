// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The main process's call of the synthesis.glossary usage id (t/1530, t/1527): the model, temperature and
// limits come from ai-usages.json, the same entry the server and the glossary pass use, so the price in t/1527
// applies. Keys come from the encrypted store; the request goes out through Electron's net.fetch.

import { ActionableError } from '../../../lib/debate/errors.js';
import { callByUsage, getUsage } from '../../../lib/ai-client/usageRegistry.js';
import type { UsageCallDeps } from '../../../lib/ai-client/usageRegistry.js';
import { loadApiKey } from './apiKeyStore.js';
import { electronFetch } from './embeddings.js';
import { PROJECT_ROOT } from './fileIO.js';

export const GLOSSARY_USAGE_ID = 'synthesis.glossary';

function usageDeps(): UsageCallDeps {
  return {
    repoRoot: PROJECT_ROOT,
    fetch: electronFetch,
    resolveApiKey: (backend: string) => {
      if (backend === 'ollama') return 'ollama-local';
      const key = loadApiKey(backend as Parameters<typeof loadApiKey>[0]);
      if (!key) {
        throw new ActionableError({
          goal: `Draft a glossary definition with ${backend}`,
          problem: `No ${backend} API key configured.`,
          location: 'glossaryUsage',
          nextSteps: [`Set a ${backend} API key in Settings.`],
        });
      }
      return key;
    },
  };
}

/** The usage id's model name, recorded as the draft's provenance. */
export function glossaryUsageModel(): string {
  return getUsage(GLOSSARY_USAGE_ID, PROJECT_ROOT).model;
}

export async function generateViaGlossaryUsage(prompt: string): Promise<string> {
  return (await callByUsage(GLOSSARY_USAGE_ID, { prompt }, usageDeps())).text;
}
