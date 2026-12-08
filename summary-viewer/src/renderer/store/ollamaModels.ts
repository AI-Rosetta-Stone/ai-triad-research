// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The live Ollama model list (t/1517). One session-wide list read from the saved server URL through main, which
// also registers the models there so generation can resolve their overlay ids. Loaded when the Ollama family is
// selected and cached for the session; Refresh bypasses the cache.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { OllamaUiModel } from '../types/ollama';
import type { OllamaListStatus } from './ollamaPicker';

export interface OllamaModelsState {
  status: OllamaListStatus;
  /** The server last asked; empty until the first answer. */
  baseUrl: string;
  models: OllamaUiModel[];
  error: string | null;
  /** The server answered, but not with an Ollama model list. */
  notOllama: boolean;
  /** List now, whatever the cache says. */
  refresh: () => Promise<void>;
  /** List only if nothing has been asked yet this session. */
  ensureLoaded: () => Promise<void>;
}

// Out-of-order answers: only the newest request may write.
let requestSeq = 0;

export const useOllamaModels = create<OllamaModelsState>()((set, get) => ({
  status: 'idle',
  baseUrl: '',
  models: [],
  error: null,
  notOllama: false,

  refresh: async () => {
    const seq = ++requestSeq;
    set({ status: 'loading', error: null, notOllama: false });
    try {
      // So the Loading line can name the server before it has answered (Design: "Reading models from <host:port>…").
      void window.electronAPI.getOllamaBaseUrl().then((url) => { if (seq === requestSeq && get().status === 'loading') set({ baseUrl: url }); }).catch(() => { /* the answer below carries the URL; only the Loading line loses the host */ });
      const result = await window.electronAPI.listOllamaModels();
      if (seq !== requestSeq) return;
      if (result.error !== undefined) {
        set({ status: 'error', baseUrl: result.baseUrl, models: [], error: result.error, notOllama: result.notOllama === true });
      } else {
        set({ status: result.models.length === 0 ? 'empty' : 'loaded', baseUrl: result.baseUrl, models: result.models, error: null });
      }
    } catch (err) {
      if (seq !== requestSeq) return;
      const message = err instanceof Error ? err.message : String(err);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ollama-models',
        level: 'warn',
        message: 'Listing Ollama models failed over IPC',
        error: { name: (err as Error).name ?? 'Error', message },
      });
      set({ status: 'error', models: [], error: message });
    }
  },

  ensureLoaded: async () => {
    if (get().status === 'idle') await get().refresh();
  },
}));
