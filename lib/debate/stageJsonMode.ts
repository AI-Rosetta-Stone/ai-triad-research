// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3487: Ollama models answer in plain text unless the request asks for JSON, and a reasoning model can then spend its whole
// allowance thinking. Every debate stage reply is parsed as JSON, so ask. Only for Ollama (the registry's backend): requests to
// every other backend stay as they were. The app calls this too, through `useDebateStore/shared/stageJsonMode.ts` (t/3433, t/3490).

import { resolveBackend, type ModelRegistry } from '../ai-client/registry.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export function stageJsonMode(model: string, registry: ModelRegistry | null, component = 'debate-engine'): { jsonMode?: true } {
  try {
    return resolveBackend(model, registry) === 'ollama' ? { jsonMode: true } : {};
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component, level: 'warn', message: `No backend for '${model}'; the stage call does not ask for JSON`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return {}; // the call itself then refuses the unknown model with its own error
  }
}
