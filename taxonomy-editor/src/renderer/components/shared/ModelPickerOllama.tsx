// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (Design t/1518 §2-3): the Ollama parts of ModelPicker, split out so the picker itself stays small: the state line under the model
// select, the model <option>s for each state, and the one-line debate/draft note.

import { useEffect, type ReactNode } from 'react';
import type { AvailableModel, AvailableModelsResult } from '../../hooks/useAvailableModels';
import { INSTALLED_PREFIX } from './modelPickerExclude';

export const STRUCTURED_NOTE: Record<'debate' | 'draft', string> = {
  debate: 'Local models can fail the structured steps. If one does, the debate stops with a clear error.',
  draft: 'Local models can fail the structured steps. If one does, the draft stops with a clear error.',
};

/** True while the select holds one explanatory option and is disabled (a disabled select is not focusable, so the line carries the meaning). */
export function isOptionOnly(avail: AvailableModelsResult): boolean {
  return avail.status !== 'loaded' && avail.models.length === 0;
}

/** Design (#6221): in a dialog with a sticky footer the state line sits under the select, cut off by the footer. The error and empty lines (the states the
 *  user must see) bring themselves into view when they mount, i.e. when the status turns to error or empty; scroll-margin-bottom in the CSS clears the footer.
 *  A stable callback ref, not a hook: OllamaStateLine is called as a function by its pickers, so it can hold no hooks. */
function scrollLineIntoView(el: HTMLElement | null): void { el?.scrollIntoView?.({ block: 'nearest' }); }

export function OllamaStateLine({ id, avail, listed, model, onSetServer }: {
  id: string; avail: AvailableModelsResult; listed: boolean; model: string; onSetServer: () => void;
}): ReactNode {
  if (avail.status === 'loading') return <p id={id} className="model-picker-hint" role="status">Reading models from {avail.host}…</p>;
  if (avail.status === 'error') {
    return (
      <p ref={scrollLineIntoView} id={id} className="model-picker-hint model-picker-state-error" role="alert">
        {avail.error ?? `Can't reach Ollama at ${avail.host}.`}{' '}
        <button type="button" className="model-picker-link-btn" onClick={onSetServer}>Set the server URL</button>
      </p>
    );
  }
  if (avail.status === 'empty') return <p ref={scrollLineIntoView} id={id} className="model-picker-hint" role="status">No models on {avail.host}. Pull one with “ollama pull &lt;name&gt;” on that machine, then refresh.</p>;
  if (avail.status === 'loaded' && !listed && model) return <p id={id} className="model-picker-hint" role="status">That model isn't on {avail.host}. Pick another.</p>;
  return null;
}

const STATE_OPTION: Partial<Record<AvailableModelsResult['status'], string>> = {
  loading: 'Loading models…', error: "Ollama isn't reachable", empty: 'No models installed',
};

export function OllamaOptions({ avail, listed, model, label }: {
  avail: AvailableModelsResult; listed: boolean; model: string; label: (m: AvailableModel) => string;
}): ReactNode {
  const only = isOptionOnly(avail) ? STATE_OPTION[avail.status] : undefined;
  return (
    <>
      {only && <option value={model}>{only}</option>}
      {avail.status === 'loaded' && !listed && model && <option value={model}>{model} (not on this server)</option>}
      {avail.models.map((m) => <option key={m.value} value={m.value} title={m.title}>{label(m)}</option>)}
    </>
  );
}

/** The one-line note, only when `kind` is given (the debate and op-ed pickers) and an Ollama model is selected. */
export function StructuredNote({ kind, family, model }: { kind: 'debate' | 'draft' | undefined; family: string; model: string }): ReactNode {
  if (!kind || !(family === 'ollama' || model.startsWith('ollama'))) return null;
  return <p className="model-picker-hint model-picker-structured-note"><span className="model-picker-note-label">Note:</span> {STRUCTURED_NOTE[kind]}</p>;
}

/** Tells a caller what the picker sees: the live list's status, and whether the chosen model is in the list. */
export function useListReports(status: AvailableModelsResult['status'], listed: boolean,
  onStatus: ((s: AvailableModelsResult['status']) => void) | undefined, onListed: ((l: boolean) => void) | undefined): void {
  useEffect(() => { onStatus?.(status); }, [status, onStatus]);
  useEffect(() => { onListed?.(listed); }, [listed, onListed]);
}

/** Picking the Ollama family leaves the previous family's model selected; once the live list arrives, move to its first model. */
export function useFirstLiveModel(live: boolean, avail: AvailableModelsResult, listed: boolean, model: string, onModelChange: (m: string) => void,
  /** With installed models only, a registry entry is moved off too; an installed one that has gone stays, and the line says so. */
  installedOnly = false): void {
  const keep = installedOnly ? INSTALLED_PREFIX : 'ollama';
  useEffect(() => {
    if (live && avail.status === 'loaded' && !listed && !model.startsWith(keep) && avail.models[0]) onModelChange(avail.models[0].value);
  }, [live, avail.status, avail.models, listed, model, onModelChange, keep]);
}
