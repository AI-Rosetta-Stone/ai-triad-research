// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (PI, D-328 (a); Design t/3744#2): after a failed closing synthesis, choose another model for that run only. Sits
// inside the error or paused banner, which shows it only for the synthesis failure its own message belongs to.

import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { AI_BACKENDS, MODELS_BY_BACKEND } from '../../hooks/useTaxonomyStore';
import { useAvailableModels } from '../../hooks/useAvailableModels';
import { useTierInfo } from '../../hooks/useTierInfo';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { flatModelOptions, ModelPickerFlat } from '../shared/ModelPickerFlat';
import { OwnKeyLine } from '../debate/freeKeyDebate';
import { synthesisModelLabel } from '../../utils/synthesisModelLabel';
import type { SynthesisFailure } from '../../hooks/useDebateStore/slices/synthesisSlice';
import './SynthesisModelChoice.css';

export const FREE_KEY_LINE_SIGNED_IN = 'Free debates run on one model. Add your own key to choose another.';
export const FREE_KEY_LINE_SIGNED_OUT = 'Free debates run on one model. Sign in and add your own key to choose another.';
export const CUT_OFF_WITH_CHOICE = 'If it is cut off again, choose another model with a higher output limit.';
export const CUT_OFF_NO_CHOICE = 'If it is cut off again, you need a model with a higher output limit, which needs your own key.';

interface Choice { value: string; label: string; backend: string }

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
        getGlobalRecorder()?.record({ type: 'system.error', component: 'synthesis-model-choice', level: 'warn', message: `Could not check the ${backend} key; its models are not offered`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        return null;
      }
    })).then(found => { if (alive) setKeyed(new Set(found.filter((b): b is string => b !== null))); });
    return () => { alive = false; };
  }, []);
  return keyed;
}

/** The models this person can run now, without the one that just failed; null while the keys are being checked. */
export function useModelChoices(failedModel: string, allowedBackends: readonly string[] | undefined): Choice[] | null {
  const keyed = useKeyedBackends();
  const local = useAvailableModels('ollama').models;
  return useMemo(() => {
    if (!keyed) return null;
    const usable = (backend: string) => keyed.has(backend) && (!allowedBackends?.length || allowedBackends.includes(backend));
    const hosted = flatModelOptions(MODELS_BY_BACKEND, o => usable(o.backend));
    // Installed local models only: the ids found on the Ollama server, not the registry's list of what could be pulled.
    const installed = local.filter(m => m.value.startsWith('ollama:')).map(m => ({ value: m.value, label: `${synthesisModelLabel(m.value)} (ollama)`, backend: 'ollama' }));
    return [...hosted, ...installed].filter(c => c.value !== failedModel);
  }, [keyed, local, allowedBackends, failedModel]);
}

const costLine = (choice: Choice): string => choice.backend === 'ollama'
  ? 'Runs on your Ollama server. Starts again from the first step.'
  : `Uses your own ${AI_BACKENDS.find(b => b.value === choice.backend)?.label ?? choice.backend} key. Starts again from the first step.`;

function ModelRow({ choices, disabled, onRun, onCancel, buttonClass }: {
  choices: Choice[]; disabled: boolean; onRun: (model: string) => void; onCancel: () => void; buttonClass: string;
}) {
  const [picked, setPicked] = useState('');
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => { rowRef.current?.querySelector('select')?.focus({ preventScroll: true }); }, []);
  const choice = choices.find(c => c.value === picked);
  return (
    <div ref={rowRef} className="synthesis-model-row" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <label className="synthesis-model-label">
        Model for this synthesis
        <ModelPickerFlat className="synthesis-model-select" options={[{ value: '', label: 'Choose a model' }, ...choices]} value={picked} onChange={setPicked} />
      </label>
      {choice && <span className="synthesis-model-note">{costLine(choice)}</span>}
      <div className="synthesis-model-actions">
        {choice && <button type="button" className={buttonClass} disabled={disabled} onClick={() => onRun(choice.value)}>Run with {synthesisModelLabel(choice.value)}</button>}
        <button type="button" className={buttonClass} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function OwnKeyChoice({ failure, allowedBackends, disabled, buttonClass }: {
  failure: SynthesisFailure; allowedBackends: readonly string[] | undefined; disabled: boolean; buttonClass: string;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const choices = useModelChoices(failure.model, allowedBackends);
  if (!choices) return null;
  const offered = choices.length > 0;
  const close = () => { setOpen(false); opener.current?.focus({ preventScroll: true }); };
  const run = (model: string) => {
    const { setError, requestSynthesis } = useDebateStore.getState();
    setError(null); // also lifts a billing or daily-limit pause, which belonged to the model that failed
    void requestSynthesis({ model });
  };
  return (
    <>
      {offered && <button ref={opener} type="button" className={`${buttonClass} synthesis-model-opener`} aria-expanded={open} disabled={disabled} onClick={() => setOpen(o => !o)}>Use another model…</button>}
      {failure.cutOff && <p className="synthesis-model-line">{offered ? CUT_OFF_WITH_CHOICE : CUT_OFF_NO_CHOICE}</p>}
      {offered && open && <ModelRow choices={choices} disabled={disabled} onRun={run} onCancel={close} buttonClass={buttonClass} />}
    </>
  );
}

export function SynthesisModelChoice({ failure, paused, disabled }: { failure: SynthesisFailure; paused: boolean; disabled: boolean }) {
  const { tier, loading } = useTierInfo();
  const anonymous = useAuthStatus()?.anonymous === true;
  const onFreeKey = anonymous || (!!tier?.serverProvidedKey && (tier.level === 'free' || tier.level === 'anonymous'));
  const buttonClass = paused ? 'debate-daily-limit-action' : 'debate-error-retry';
  if (loading) return null;
  if (!onFreeKey) return <OwnKeyChoice failure={failure} allowedBackends={tier?.allowedBackends} disabled={disabled} buttonClass={buttonClass} />;
  // A paused banner (spent pool, daily limit) already says what to do.
  if (paused) return null;
  return (
    <p className="synthesis-model-line">
      <OwnKeyLine line={anonymous ? FREE_KEY_LINE_SIGNED_OUT : FREE_KEY_LINE_SIGNED_IN} />
      {failure.cutOff && <> {CUT_OFF_NO_CHOICE}</>}
    </p>
  );
}
