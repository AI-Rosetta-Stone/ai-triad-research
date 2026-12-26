// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3512: when a step on an Ollama model has shown no change for 30 s, read what the server has loaded and say so. Read only. The time counts from the step's last visible
// change, so it is never shorter than the wait on the call in flight.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { inferBackend, resolveBackend, type ModelRegistry } from '@lib/ai-client/registry';
import aiModelsRegistry from '../../../../../ai-models.json';
import { getConfiguredModel } from '../../hooks/useDebateStore/shared/modelConfig';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ollamaWaitLine, ollamaWaitSentence, type OllamaLoaded } from './ollamaWaitText';

export const WAIT_AFTER_MS = 30_000;
export const REREAD_MS = 15_000;

const registry = aiModelsRegistry as unknown as ModelRegistry;

function isOllama(model: string): boolean {
  return (registry.models.some(m => m.id === model) ? resolveBackend(model, registry) : inferBackend(model)) === 'ollama';
}

async function readLoaded(model: string): Promise<OllamaLoaded> {
  try {
    return await api.getOllamaLoadedModels(model);
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'useOllamaWait', level: 'warn', message: 'Could not read what the Ollama server has loaded', error: { name: e.name, message: e.message, stack: e.stack } });
    return null;
  }
}

/** The line to show and the sentence to announce, or null. `step` names the step's visible state: any change to it restarts the wait. Null `step`: nothing is running. */
export function useOllamaWait(step: string | null): { line: string; sentence: string } | null {
  const [wait, setWait] = useState<{ step: string; state: OllamaLoaded; ms: number } | null>(null);

  useEffect(() => {
    if (step === null) return;
    const model = getConfiguredModel();
    if (!isOllama(model)) return;
    const since = Date.now();
    let live = true;
    let state: OllamaLoaded | undefined;
    let readAt = 0;
    let reading = false;
    const show = () => { if (live && state !== undefined) setWait({ step, state, ms: Date.now() - since }); };
    const tick = () => {
      const now = Date.now();
      if (now - since < WAIT_AFTER_MS) return;
      if (!reading && now - readAt >= REREAD_MS) {
        reading = true;
        readAt = now;
        void readLoaded(model).then(next => { reading = false; state = next; show(); });
      }
      show();
    };
    const timer = setInterval(tick, 1000);
    return () => { live = false; clearInterval(timer); setWait(null); };
  }, [step]);

  if (!wait || wait.step !== step) return null;
  return { line: ollamaWaitLine(wait.state, wait.ms), sentence: ollamaWaitSentence(wait.state) };
}
