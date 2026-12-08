// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Settings: the Model select, its refresh button and, for the Ollama family, the live-list state line (t/1517,
// Design docs/ux/remote-ollama.md §2). For Ollama the list is the server's own, so Refresh re-lists it live.

import { useEffect } from 'react';
import { MODELS_BY_BACKEND } from '../store/aiModels';
import type { AIBackend, AIModel } from '../store/aiModels';
import { useOllamaModels } from '../store/ollamaModels';
import { ollamaPickerView } from '../store/ollamaPicker';

interface Props {
  aiBackend: AIBackend;
  aiModel: AIModel;
  onModelChange: (model: AIModel) => void;
  /** The provider-API refresh (non-Ollama). */
  refreshing: boolean;
  onRefresh: () => void;
}

export default function SettingsModelRow({ aiBackend, aiModel, onModelChange, refreshing, onRefresh }: Props) {
  const isOllama = aiBackend === 'ollama';
  const ollama = useOllamaModels();

  // Selecting the Ollama family reads the server's models (cached for the session).
  useEffect(() => {
    if (isOllama) void useOllamaModels.getState().ensureLoaded();
  }, [isOllama]);

  const view = ollamaPickerView({
    status: ollama.status, baseUrl: ollama.baseUrl, live: ollama.models, error: ollama.error,
    notOllama: ollama.notOllama, staticModels: MODELS_BY_BACKEND.ollama || [], current: aiModel,
  });
  const options = isOllama ? view.options : (MODELS_BY_BACKEND[aiBackend] || []);
  const busy = isOllama ? ollama.status === 'loading' : refreshing;

  return (
    <>
      <div className="settings-row settings-row--model">
        <label className="settings-label">Model</label>
        <div className="settings-model-row">
          <select
            className="settings-select"
            value={isOllama ? view.value : aiModel}
            disabled={isOllama && view.disabled}
            aria-describedby={isOllama && view.line ? 'ollama-state-line' : undefined}
            onChange={(e) => onModelChange(e.target.value as AIModel)}
          >
            {options.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
          <button
            className="btn btn-sm settings-refresh-btn"
            onClick={onRefresh}
            disabled={busy}
            title={isOllama ? 'Read the model list again from the Ollama server' : 'Query provider APIs for available models and update ai-models.json'}
          >
            {busy ? 'Refreshing...' : 'Refresh Models'}
          </button>
        </div>
      </div>
      {isOllama && view.line && (
        <div id="ollama-state-line" className={`settings-state-line settings-state-line--below-row settings-state-line--${view.line.tone}`} role={view.line.role}>
          {view.line.text}
          {view.offerSetUrl && (
            <>
              {' '}
              <button
                className="settings-link-btn"
                onClick={() => document.getElementById('ollama-server-section')?.scrollIntoView({ block: 'nearest' })}
              >
                Set the server URL
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
