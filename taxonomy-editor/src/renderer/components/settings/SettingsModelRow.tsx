// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (HLD §2.4 item 3): Settings > AI, the global default model select and its Refresh button, on the same live list the pickers use.
// For Ollama the options are the models found on the user's server and Refresh re-lists them; every other family keeps the registry
// list and the provider refresh (a dry run the user accepts), unchanged.

import { useRefreshModelsOffered } from '../../hooks/useRefreshModelsOffered';
import { useAvailableModels } from '../../hooks/useAvailableModels';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import type { AIBackend } from '../../hooks/useTaxonomyStore';
import { OllamaOptions, OllamaStateLine, isOptionOnly } from '../shared/ModelPickerOllama';

export function SettingsModelRow({ backend, model, onModelChange, refreshing, onProviderRefresh }: {
  backend: AIBackend;
  model: string;
  onModelChange: (model: string) => void;
  refreshing: boolean;
  onProviderRefresh: () => void;
}) {
  const avail = useAvailableModels(backend);
  const refreshOffered = useRefreshModelsOffered(); // t/3733
  const live = backend === 'ollama' && avail.status !== 'idle';
  const listed = avail.models.some((m) => m.value === model);
  const busy = live ? avail.status === 'loading' : refreshing;
  const stateId = 'settings-model-state';
  const line = live ? OllamaStateLine({ id: stateId, avail, listed, model, onSetServer: () => useSettingsDialog.getState().open('apiKeys') }) : null;
  return (
    <>
      <div className="settings-model-row">
        <select
          className="settings-select"
          value={model}
          disabled={live && isOptionOnly(avail)}
          aria-describedby={line ? stateId : undefined}
          onChange={(e) => onModelChange(e.target.value)}
        >
          {live
            ? <OllamaOptions avail={avail} listed={listed} model={model} label={(m) => m.label} />
            : avail.models.map((m) => <option key={m.value} value={m.value} title={m.title}>{m.label}</option>)}
        </select>
        {refreshOffered && (
          <button
            className="btn btn-sm settings-refresh-btn"
            onClick={() => (live ? void avail.refresh() : onProviderRefresh())}
            disabled={busy}
            title={live ? 'List the models on your Ollama server again' : 'Ask each AI provider which models are available and update ai-models.json'}
          >
            {busy ? 'Refreshing...' : live ? 'Refresh models' : 'Refresh Models'}
          </button>
        )}
      </div>
      {line}
    </>
  );
}
