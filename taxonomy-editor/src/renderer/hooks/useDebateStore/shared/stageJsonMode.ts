// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3433, t/3490: the app's binding of the shared rule (lib/debate/stageJsonMode.ts) to its bundled model registry.

import type { ModelRegistry } from '@lib/ai-client/registry';
import { stageJsonMode as sharedStageJsonMode } from '@lib/debate/stageJsonMode';
import aiModelsRegistry from '../../../../../../ai-models.json';
import { makeCancellationError } from '../../../bridge/cancellation';
import { getDebateAbortSignal } from './debateAbortSignal';

/**
 * t/3762, t/3763: the window knows an Ollama model only once the server's models are listed, and opening a debate
 * starts that listing without waiting. A call clicked before it ends waits here, so it asks for JSON like any other.
 * Returns nothing for other models, so their calls go out as before, in the same tick. A cancel during the wait stops the call.
 */
export function ollamaListing(model: string | undefined): Promise<void> | undefined {
  if (!model?.startsWith('ollama:')) return undefined;
  const signal = getDebateAbortSignal(); // the signal of the call that is waiting, not of whatever follows a cancel
  return import('../../useAvailableModels')
    .then(({ registerSavedOllamaModels }) => registerSavedOllamaModels())
    .then(() => { if (signal?.aborted) throw makeCancellationError(); });
}

export function stageJsonMode(model: string): { jsonMode?: true } {
  return sharedStageJsonMode(model, aiModelsRegistry as unknown as ModelRegistry, 'debate-store');
}
