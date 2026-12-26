// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3512: when a call to an Ollama model has had no reply for 30 s, read what the server has loaded and say so. Read only. The call, its model and its start come from
// the debate store (`debateCall`, t/3530), so a step with its own model is named rightly and the time is that call's.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { inferBackend, resolveBackend, type ModelRegistry } from '@lib/ai-client/registry';
import aiModelsRegistry from '../../../../../ai-models.json';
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

/** The line to show and the sentence to announce, or null. `call` is the model call in flight; null when there is none. */
export function useOllamaWait(call: { model: string; startedAt: number } | null): { line: string; sentence: string } | null {
  const model = call?.model;
  const since = call?.startedAt;
  const step = call ? `${call.startedAt}|${call.model}` : null;
  const [wait, setWait] = useState<{ step: string; state: OllamaLoaded; ms: number } | null>(null);

  useEffect(() => {
    if (step === null || model === undefined || since === undefined || !isOllama(model)) return;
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
  }, [step, model, since]);

  if (!wait || wait.step !== step) return null;
  return { line: ollamaWaitLine(wait.state, wait.ms), sentence: ollamaWaitSentence(wait.state) };
}
