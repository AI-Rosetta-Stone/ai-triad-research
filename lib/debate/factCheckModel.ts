// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3610: which model a command-line fact check searches and judges with. The debate's own model may have no web search
 * (Claude, GLM and local models search only through Tavily), so the check runs on the registry's fact-check model when
 * that model has a key, and on the debate's model otherwise, with a WARN. The app chooses its own (t/3609).
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';
import { getUsage } from '../ai-client/usageRegistry.js';
import { resolveModel, type ModelRegistry } from '../ai-client/registry.js';
import { ActionableError } from './errors.js';

/** The ai-usages.json usage whose model the fact check runs on. */
export const FACT_CHECK_USAGE = 'debate.evidence-search';

export interface FactCheckModelChoice {
  repoRoot: string;
  registry: ModelRegistry;
  debateModel: string;
  /** A key handed to this run. It is the debate backend's, so it is never sent to another backend. */
  explicitApiKey?: string;
  /** Throws when the backend has no key. */
  resolveKey: (backend: string) => unknown;
}

export function chooseFactCheckModel({ repoRoot, registry, debateModel, explicitApiKey, resolveKey }: FactCheckModelChoice): string {
  try {
    const model = getUsage(FACT_CHECK_USAGE, repoRoot).model;
    if (model === debateModel) return debateModel;
    const { backend } = resolveModel(registry, model);
    if (explicitApiKey && backend !== resolveModel(registry, debateModel).backend) {
      throw new ActionableError({
        goal: `Run the fact check on ${model}`,
        problem: `The key passed with this run is for the debate model's backend, so it is not sent to '${backend}'`,
        location: 'factCheckModel.chooseFactCheckModel',
        nextSteps: [`Run without a passed key and set each backend's own key variable`],
      });
    }
    resolveKey(backend);
    return model;
  } catch (err) {
    const message = `Fact check: the fact-check model cannot be used, so the debate's model ${debateModel} runs it (${(err as Error).message})`;
    getGlobalRecorder()?.record({ type: 'ai.fallback', component: 'ai-adapter', level: 'warn', message, error: { name: (err as Error).name, message: String(err) } });
    process.stderr.write(`[fact-check] WARN ${message}\n`);
    return debateModel;
  }
}
