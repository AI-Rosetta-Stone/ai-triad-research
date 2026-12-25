// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3433: Ollama models answer in plain text unless the request asks for JSON. Every debate stage reply is parsed as JSON, so ask.
// Only for Ollama (the registry's backend): requests to every other backend stay as they were.

import { resolveBackend } from '@lib/ai-client/registry';
import type { ModelRegistry } from '@lib/ai-client/registry';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import aiModelsRegistry from '../../../../../../ai-models.json';

export function stageJsonMode(model: string): { jsonMode?: true } {
  try {
    return resolveBackend(model, aiModelsRegistry as unknown as ModelRegistry) === 'ollama' ? { jsonMode: true } : {};
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `No backend for '${model}'; the stage call does not ask for JSON`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return {}; // the call itself then refuses the unknown model with its own error
  }
}
