// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4770: Model family / Refresh / Model (+ optional Temperature) picker, extracted out of
// NewOpEdDialog.tsx (~:382-424) and NewDebateDialog.tsx (~:601), which each had their own copy
// of this block. Don't add a third copy — use this component. Moving those two dialogs onto it
// is a follow-up (not required for t/4770), so their markup/classes are untouched here.

import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { AI_BACKENDS, MODELS_BY_BACKEND, initAIModels, type AIBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useAvailableModels } from '../../hooks/useAvailableModels';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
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
}

const STRUCTURED_NOTE: Record<'debate' | 'draft', string> = {
  debate: 'Local models can fail the structured steps. If one does, the debate stops with a clear error.',
  draft: 'Local models can fail the structured steps. If one does, the draft stops with a clear error.',
};

export function ModelPicker({
  idPrefix, family, model, onFamilyChange, onModelChange, backendState, defaultModelId, temperature, structuredNote,
}: ModelPickerProps) {
  const [refreshing, setRefreshing] = useState(false);
  const avail = useAvailableModels(family);
  const liveOllama = family === 'ollama' && avail.status !== 'idle'; // false on the hosted build and for every other family
  const openSettings = useSettingsDialog((s) => s.open);
  const listed = avail.models.some((m) => m.value === model);

  // Picking the Ollama family leaves the previous family's model selected; once the live list arrives, move to its first model.
  useEffect(() => {
    if (liveOllama && avail.status === 'loaded' && !listed && !model.startsWith('ollama')) {
      const first = avail.models[0];
      if (first) onModelChange(first.value);
    }
  }, [liveOllama, avail.status, listed, model, avail.models, onModelChange]);

  async function handleRefresh(): Promise<void> {
    setRefreshing(true);
    if (liveOllama) { await avail.refresh(); setRefreshing(false); return; } // re-lists the server live; never the registry dry run
    try {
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
    }
    setRefreshing(false);
  }

  // Design t/1518 §2: while loading, on an error, and when empty the select holds one explanatory option and is disabled; the line
  // under it carries the meaning (a disabled select is not focusable).
  const optionOnly = liveOllama && avail.status !== 'loaded' && avail.models.length === 0;
  const showNote = structuredNote !== undefined && (family === 'ollama' || model.startsWith('ollama'));
  const stateId = `${idPrefix}-model-state`;
  let stateLine: ReactNode = null;
  if (liveOllama && avail.status === 'loading') {
    stateLine = <p id={stateId} className="model-picker-hint" role="status">Reading models from {avail.host}…</p>;
  } else if (liveOllama && avail.status === 'error') {
    stateLine = (
      <p id={stateId} className="model-picker-hint model-picker-state-error" role="alert">
        {avail.error ?? `Can't reach Ollama at ${avail.host}.`}{' '}
        <button type="button" className="model-picker-link-btn" onClick={() => openSettings('apiKeys')}>Set the server URL</button>
      </p>
    );
  } else if (liveOllama && avail.status === 'empty') {
    stateLine = <p id={stateId} className="model-picker-hint" role="status">No models on {avail.host}. Pull one with “ollama pull &lt;name&gt;” on that machine, then refresh.</p>;
  } else if (liveOllama && avail.status === 'loaded' && !listed && model) {
    stateLine = <p id={stateId} className="model-picker-hint" role="status">That model isn't on {avail.host}. Pick another.</p>;
  }

  const modelLabel = (m: { value: string; label: string; title?: string }): string => (m.value === defaultModelId ? `${m.label} (default)` : m.label);

  return (
    <div className="model-picker">
      <div className="model-picker-row">
        <div className="model-picker-field">
          <label className="model-picker-label" htmlFor={`${idPrefix}-family`}>Model family</label>
          <select
            id={`${idPrefix}-family`}
            className="model-picker-select"
            value={family}
            onChange={(e) => {
              const fam = e.target.value as AIBackend;
              onFamilyChange(fam);
              onModelChange(MODELS_BY_BACKEND[fam]?.[0]?.value ?? model);
            }}
          >
            {AI_BACKENDS.map((b) => {
              const state = backendState?.(b.value);
              return (
                <option key={b.value} value={b.value} disabled={state ? !state.selectable : undefined}>
                  {state?.suffix ? `${b.label} ${state.suffix}` : b.label}
                </option>
              );
            })}
          </select>
        </div>
        <button type="button" className="model-picker-refresh-btn" disabled={refreshing || (liveOllama && avail.status === 'loading')} onClick={() => void handleRefresh()}>
          {refreshing || (liveOllama && avail.status === 'loading') ? 'Refreshing…' : 'Refresh models'}
        </button>
      </div>
      <div className="model-picker-field">
        <label className="model-picker-label" htmlFor={`${idPrefix}-model`}>Model</label>
        <select id={`${idPrefix}-model`} className="model-picker-select" value={model}
          disabled={optionOnly}
          aria-describedby={stateLine ? stateId : undefined}
          onChange={(e) => onModelChange(e.target.value)}>
          {liveOllama && avail.status === 'loading' && avail.models.length === 0 && <option value={model}>Loading models…</option>}
          {liveOllama && avail.status === 'error' && avail.models.length === 0 && <option value={model}>Ollama isn't reachable</option>}
          {liveOllama && avail.status === 'empty' && avail.models.length === 0 && <option value={model}>No models installed</option>}
          {liveOllama && avail.status === 'loaded' && !listed && model && <option value={model}>{model} (not on this server)</option>}
          {(liveOllama ? avail.models : (MODELS_BY_BACKEND[family] ?? [])).map((m) => <option key={m.value} value={m.value} title={m.title}>{modelLabel(m)}</option>)}
        </select>
        {stateLine}
        {showNote && <p className="model-picker-hint model-picker-structured-note"><span className="model-picker-note-label">Note:</span> {STRUCTURED_NOTE[structuredNote]}</p>}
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
