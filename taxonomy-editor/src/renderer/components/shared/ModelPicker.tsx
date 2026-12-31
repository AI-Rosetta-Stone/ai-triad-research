// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4770: Model family / Refresh / Model (+ optional Temperature) picker, extracted out of
// NewOpEdDialog.tsx (~:382-424) and NewDebateDialog.tsx (~:601), which each had their own copy
// of this block. Don't add a third copy — use this component. Moving those two dialogs onto it
// is a follow-up (not required for t/4770), so their markup/classes are untouched here.
// t/1515: the FLAT mode (one select over every backend's models, labelled "<label> (<backend>)") lives in ModelPickerFlat.tsx, a leaf with no
// imports, so panels that only need one select do not pull this component's bridge and settings imports into their tests.

import { refreshSessionEndedLine, useRefreshModelsOffered } from '../../hooks/useRefreshModelsOffered';
import { useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { AI_BACKENDS, DEFAULT_MODELS, MODELS_BY_BACKEND, initAIModels, type AIBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useAvailableModels, type AvailableModelsStatus } from '../../hooks/useAvailableModels';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { OllamaOptions, OllamaStateLine, StructuredNote, isOptionOnly, useFirstLiveModel, useListReports } from './ModelPickerOllama';
import { narrowModels } from './modelPickerExclude';
import './ModelPicker.css';

export interface ModelPickerBackendState {
  selectable: boolean;
  suffix: string;
}

export interface ModelPickerTemperature {
  value: number;
  onChange: (v: number) => void;
  /** Overrides the default "0 = deterministic, 2 = most varied. Default 0.8." hint — e.g. Chat's
   *  per-mode default (t/4774). */
  hint?: string;
}

export interface ModelPickerProps {
  /** Unique id prefix for this instance's `<label htmlFor>`/`<select id>` pairs — callers may
   *  render more than one picker on a page. */
  idPrefix: string;
  family: AIBackend;
  model: string;
  onFamilyChange: (family: AIBackend) => void;
  onModelChange: (model: string) => void;
  /** Per-backend selectable/suffix gating (t/4774: tier + key-state, "(bring your own key)" /
   *  "(sign in to use)"). Omit for "every backend selectable, no suffix" (today's Inquiry/Debate
   *  behavior). */
  backendState?: (backend: AIBackend) => ModelPickerBackendState;
  /** Appends " (default)" to this model's option label wherever it appears. */
  defaultModelId?: string;
  /** Omit to hide the slider entirely — e.g. while the backend has no request field for it yet
   *  (t/4770/t/4771). Never render a slider that doesn't do anything. */
  temperature?: ModelPickerTemperature;
  /** t/1514 (Design t/1518 §3): when an Ollama model is selected, show the one-line "local models can fail the structured steps"
   *  note. 'debate' for the debate pickers, 'draft' for the op-ed dialog. Omit where Ollama is already allowed (Chat, Ask). */
  structuredNote?: 'debate' | 'draft';
  /** t/3889: the first control's label. */
  familyLabel?: string;
  /** t/3889: list only these families. Omit for all of them. */
  families?: readonly AIBackend[];
  /** t/3889: a model never listed or moved to, live Ollama ones included (the one that just failed). */
  excludeModel?: string;
  /** t/3889: the live Ollama list's status as this picker sees it, its Refresh included. */
  onOllamaStatus?: (status: AvailableModelsStatus) => void;
  /** t/3889: whether `model` is in the list this picker shows. */
  onModelListed?: (listed: boolean) => void;
  /** t/3889: leave the registry's Ollama entries out of the live list, and select the first installed model. */
  installedOnly?: boolean;
}

/** t/3375: the model to pick when the family changes: the registry's default for it, else (with a WARN) the menu's first entry. */
function familyModel(family: AIBackend, excluded: string | undefined): string | undefined {
  const menu = (MODELS_BY_BACKEND[family] ?? []).filter((m) => m.value !== excluded);
  const preferred = DEFAULT_MODELS[family];
  if (menu.some((m) => m.value === preferred)) return preferred;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ModelPicker', level: 'warn',
    message: `Model family '${family}' has no default in the menu (default: ${preferred ?? 'none'}); using the first entry`,
  });
  return menu[0]?.value;
}

/** Installed Ollama models have no registry default: nothing is picked, and the live list's first one is taken when it arrives. */
const pickForFamily = (family: AIBackend, installedOnly: boolean, excluded: string | undefined): string | undefined =>
  (installedOnly && family === 'ollama' ? undefined : familyModel(family, excluded));

export function ModelPicker({
  idPrefix, family, model, onFamilyChange, onModelChange, backendState, defaultModelId, temperature, structuredNote,
  familyLabel = 'Model family', families, excludeModel, onOllamaStatus, onModelListed, installedOnly = false,
}: ModelPickerProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [sessionEnded, setSessionEnded] = useState<string | null>(null);
  const refreshOffered = useRefreshModelsOffered(); // t/3733
  const avail = narrowModels(useAvailableModels(family), excludeModel, installedOnly);
  const liveOllama = family === 'ollama' && avail.status !== 'idle'; // false on the hosted build and for every other family
  const openSettings = useSettingsDialog((s) => s.open);
  const listed = avail.models.some((m) => m.value === model);

  useFirstLiveModel(liveOllama, avail, listed, model, onModelChange, installedOnly);
  useListReports(avail.status, listed, onOllamaStatus, onModelListed);

  async function handleRefresh(): Promise<void> {
    setRefreshing(true);
    if (liveOllama) { await avail.refresh(); setRefreshing(false); return; } // re-lists the server live; never the registry dry run
    try {
      setSessionEnded(null);
      await api.refreshAIModels({ dryRun: true });
      await initAIModels();
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ModelPicker',
        level: 'warn',
        message: 'Failed to refresh AI models',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setSessionEnded(refreshSessionEndedLine(err));
    }
    setRefreshing(false);
  }

  const busy = refreshing || (liveOllama && avail.status === 'loading');
  const stateId = `${idPrefix}-model-state`;
  const stateLine = liveOllama ? OllamaStateLine({ id: stateId, avail, listed, model, onSetServer: () => openSettings('apiKeys') }) : null;

  const modelLabel = (m: { value: string; label: string; title?: string }): string => (m.value === defaultModelId ? `${m.label} (default)` : m.label);

  return (
    <div className="model-picker">
      <div className="model-picker-row">
        <div className="model-picker-field">
          <label className="model-picker-label" htmlFor={`${idPrefix}-family`}>{familyLabel}</label>
          <select
            id={`${idPrefix}-family`}
            className="model-picker-select"
            value={family}
            onChange={(e) => {
              const fam = e.target.value as AIBackend;
              onFamilyChange(fam);
              onModelChange(pickForFamily(fam, installedOnly, excludeModel) ?? model);
            }}
          >
            {AI_BACKENDS.filter((b) => !families || families.includes(b.value)).map((b) => {
              const state = backendState?.(b.value);
              return (
                <option key={b.value} value={b.value} disabled={state ? !state.selectable : undefined}>
                  {state?.suffix ? `${b.label} ${state.suffix}` : b.label}
                </option>
              );
            })}
          </select>
        </div>
        {refreshOffered && (
          <button type="button" className="model-picker-refresh-btn" disabled={busy} onClick={() => void handleRefresh()}>
            {busy ? 'Refreshing…' : 'Refresh models'}
          </button>
        )}
      </div>
      {sessionEnded && <p className="model-picker-hint" role="alert">{sessionEnded}</p>}
      <div className="model-picker-field">
        <label className="model-picker-label" htmlFor={`${idPrefix}-model`}>Model</label>
        <select id={`${idPrefix}-model`} className="model-picker-select" value={model}
          disabled={liveOllama && isOptionOnly(avail)}
          aria-describedby={stateLine ? stateId : undefined}
          onChange={(e) => onModelChange(e.target.value)}>
          {liveOllama
            ? <OllamaOptions avail={avail} listed={listed} model={model} label={modelLabel} />
            : avail.models.map((m) => <option key={m.value} value={m.value} title={m.title}>{modelLabel(m)}</option>)}
        </select>
        {stateLine}
        <StructuredNote kind={structuredNote} family={family} model={model} />
      </div>
      {temperature && (
        <div className="model-picker-field">
          <label className="model-picker-label" htmlFor={`${idPrefix}-temp`}>Temperature: {temperature.value.toFixed(1)}</label>
          <input
            id={`${idPrefix}-temp`}
            className="model-picker-temp"
            type="range"
            min={0}
            max={2}
            step={0.1}
            value={temperature.value}
            onChange={(e) => temperature.onChange(parseFloat(e.target.value))}
          />
          <p className="model-picker-hint">{temperature.hint ?? '0 = deterministic, 2 = most varied. Default 0.8.'}</p>
        </div>
      )}
    </div>
  );
}
