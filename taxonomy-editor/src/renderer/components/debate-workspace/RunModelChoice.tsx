// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3889 (PI; Design t/3889#2): company, then model, for one run of the reflections or the closing synthesis, with the shared ModelPicker.
// Only companies this person can use are listed; Ollama is always one on the desktop, with its state shown. Nothing runs from here.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { draftMayCall, isDraftConfined } from '../../bridge/draftConfinement';
import { useDebateStore } from '../../hooks/useDebateStore';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { AI_BACKENDS, MODELS_BY_BACKEND } from '../../hooks/useTaxonomyStore';
import { DEFAULT_MODELS, type AIBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import type { AvailableModelsStatus } from '../../hooks/useAvailableModels';
import { synthesisModelLabel } from '../../utils/synthesisModelLabel';
import { ModelPicker } from '../shared/ModelPicker';
import './RunModelChoice.css';

export const companyOf = (family: AIBackend): string => AI_BACKENDS.find(b => b.value === family)?.label ?? family;

/** The backends with a saved key; null while asking. A backend whose check fails is left out, with a WARN. */
function useKeyedBackends(): ReadonlySet<string> | null {
  const [keyed, setKeyed] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let alive = true;
    const backends = Object.keys(MODELS_BY_BACKEND).filter(b => b !== 'ollama');
    void Promise.all(backends.map(async (backend) => {
      try {
        return (await api.hasApiKey(backend)) ? backend : null;
      } catch (err) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'run-model-choice', level: 'warn', message: `Could not check the ${backend} key; its models are not offered`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        return null;
      }
    })).then(found => { if (alive) setKeyed(new Set(found.filter((b): b is string => b !== null))); });
    return () => { alive = false; };
  }, []);
  return keyed;
}

/** The companies to list; null while the keys are being checked. The website has no live Ollama list, so no Ollama. */
export function useRunFamilies(excludeModel: string, allowedBackends: readonly string[] | undefined): AIBackend[] | null {
  const keyed = useKeyedBackends();
  return useMemo(() => {
    if (!keyed) return null;
    return AI_BACKENDS.map(b => b.value).filter(family => {
      if (family === 'ollama') return import.meta.env.VITE_TARGET !== 'web';
      return keyed.has(family) && (!allowedBackends?.length || allowedBackends.includes(family))
        && (MODELS_BY_BACKEND[family] ?? []).some(m => m.value !== excludeModel);
    });
  }, [keyed, allowedBackends, excludeModel]);
}

const familyOfModel = (model: string): AIBackend | undefined => (model.startsWith('ollama')
  ? 'ollama'
  : (Object.keys(MODELS_BY_BACKEND) as AIBackend[]).find(f => MODELS_BY_BACKEND[f].some(m => m.value === model)));

/** t/3938: while a draft debate is in force, only the companies its author chose; the others would be refused. */
export function draftFamilies(families: readonly AIBackend[]): AIBackend[] {
  if (!isDraftConfined()) return [...families];
  // An Ollama model found on the server is not in the built-in list, so the debate's own model is asked about too.
  const own = useDebateStore.getState().activeDebate?.debate_model ?? '';
  return families.filter(f => [...(MODELS_BY_BACKEND[f] ?? []).map(m => m.value), ...(familyOfModel(own) === f ? [own] : [])].some(draftMayCall));
}

/** Where the picker opens: the model that would be used now; when that one is excluded or not offered, a family's default. */
function opening(families: readonly AIBackend[], current: string, excludeModel: string): { family: AIBackend; model: string } {
  const own = familyOfModel(current);
  const family = own && families.includes(own) ? own : families[0];
  if (family === own && current !== excludeModel) return { family, model: current };
  const menu = (MODELS_BY_BACKEND[family] ?? []).filter(m => m.value !== excludeModel);
  const preferred = DEFAULT_MODELS[family];
  return { family, model: menu.some(m => m.value === preferred) ? preferred : menu[0]?.value ?? '' };
}

/** What the confirm button names: the model, else the company while it has none to offer. */
export const runName = (family: AIBackend, model: string): string => (model ? synthesisModelLabel(model) : companyOf(family));

export interface RunModel {
  family: AIBackend;
  model: string;
  /** False while there is nothing that could run: no model, or Ollama reading, unreachable or empty. */
  ready: boolean;
  /** The id of the picker's line that says why it is not ready. */
  reasonId: string | undefined;
}

export function RunModelChoice({ idPrefix, families, current, excludeModel = '', children }: {
  idPrefix: string;
  /** At least one. */
  families: readonly AIBackend[];
  /** The model that would be used now. */
  current: string;
  excludeModel?: string;
  /** What goes under the two controls: where the text is sent, and the confirm button. */
  children: (run: RunModel) => React.ReactNode;
}) {
  const [{ family, model: picked }, setPicked] = useState(() => opening(families, current, excludeModel));
  const [ollama, setOllama] = useState<AvailableModelsStatus>('loading');
  const [listed, setListed] = useState(false);
  const onFamilyChange = useCallback((next: AIBackend) => setPicked(p => ({ ...p, family: next })), []);
  const onModelChange = useCallback((next: string) => setPicked(p => ({ ...p, model: next })), []);
  // A family with nothing to pick (Ollama unread, unreachable or empty) can leave another family's model, or a vanished one, behind.
  // The picker keeps its own; the caller gets none, so the button never names or runs it.
  const model = familyOfModel(picked) === family ? picked : '';
  // Ollama runs only an installed model: not while the list is unread, and not one the server no longer has.
  const waiting = family === 'ollama' && (ollama !== 'loaded' || !listed);
  const ready = !!model && !waiting;
  return (
    <div className="run-model">
      <ModelPicker idPrefix={idPrefix} family={family} model={model} onFamilyChange={onFamilyChange} onModelChange={onModelChange}
        familyLabel="Company" families={families} excludeModel={excludeModel || undefined} onOllamaStatus={setOllama} installedOnly onModelListed={setListed} />
      {children({ family, model: ready ? model : '', ready, reasonId: waiting ? `${idPrefix}-model-state` : undefined })}
    </div>
  );
}
