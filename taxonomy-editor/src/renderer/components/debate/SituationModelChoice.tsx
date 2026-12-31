// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3893: company, then model, for a situation debate's "Custom model", with the same choice the reflections and synthesis use
// (RunModelChoice, t/3889). Keys are only checked once the box is ticked.

import { useEffect, useRef, useState } from 'react';
import type { AIBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useTierInfo } from '../../hooks/useTierInfo';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { companyOf, RunModelChoice, useRunFamilies, type RunModel } from '../debate-workspace/RunModelChoice';
import { FREE_KEY_LINE_SIGNED_IN, FREE_KEY_LINE_SIGNED_OUT } from '../debate-workspace/SynthesisModelChoice';
import { OwnKeyLine } from './freeKeyDebate';

export const NO_CHOICES = 'No model is available. Add a key in Settings.';

/** What Start needs from the choice: the model to run ('' while none can), and the id of the line that says why. */
export interface CustomModelRun {
  model: string;
  reasonId: string | undefined;
}

/** null when the choice does not apply (the free key runs one model), so Start is not held back. */
type OnRun = (run: CustomModelRun | null) => void;

function Report({ model, reasonId, onRun }: CustomModelRun & { onRun: OnRun }) {
  useEffect(() => { onRun({ model, reasonId }); }, [model, reasonId, onRun]);
  return null;
}

const sentTo = (family: AIBackend): string => (family === 'ollama' ? 'Runs on your Ollama server.' : `Runs on your own ${companyOf(family)} key.`);

function OwnKeyChoice({ current, allowedBackends, onRun }: { current: string; allowedBackends: readonly string[] | undefined; onRun: OnRun }) {
  const families = useRunFamilies('', allowedBackends);
  const none = !families || families.length === 0;
  useEffect(() => { if (none) onRun({ model: '', reasonId: 'sit-debate-model-state' }); }, [none, onRun]);
  if (!families) return <p id="sit-debate-model-state" className="sit-debate-model-note" role="status">Checking which models you can use…</p>;
  if (families.length === 0) return <p id="sit-debate-model-state" className="sit-debate-model-note">{NO_CHOICES}</p>;
  return (
    <RunModelChoice idPrefix="sit-debate" families={families} current={current}>
      {({ family, model, reasonId }: RunModel) => (
        <>
          <span className="sit-debate-model-note">{sentTo(family)}</span>
          <Report model={model} reasonId={reasonId} onRun={onRun} />
        </>
      )}
    </RunModelChoice>
  );
}

function ModelChoice({ current, onRun }: { current: string; onRun: OnRun }) {
  const { tier, loading } = useTierInfo();
  const anonymous = useAuthStatus()?.anonymous === true;
  const onFreeKey = anonymous || (!!tier?.serverProvidedKey && (tier.level === 'free' || tier.level === 'anonymous'));
  useEffect(() => { if (loading) onRun({ model: '', reasonId: undefined }); else if (onFreeKey) onRun(null); }, [loading, onFreeKey, onRun]);
  if (loading) return null;
  if (onFreeKey) return <p className="sit-debate-model-note"><OwnKeyLine line={anonymous ? FREE_KEY_LINE_SIGNED_OUT : FREE_KEY_LINE_SIGNED_IN} /></p>;
  return <OwnKeyChoice current={current} allowedBackends={tier?.allowedBackends} onRun={onRun} />;
}

export interface CustomModel {
  on: boolean;
  setOn: (on: boolean) => void;
  setRun: OnRun;
  /** The model the picker opens on: the last one chosen, else the app's. */
  current: string;
  /** The override Start passes; undefined runs the app's model. */
  effectiveModel: string | undefined;
  /** The box is ticked and nothing can run (keys still loading, Ollama empty): Start is held. */
  held: boolean;
  /** While held, the id of the line that says why. */
  reasonId: string | undefined;
}

export function useCustomModel(appModel: string): CustomModel {
  const [on, setTicked] = useState(false);
  const [run, setRun] = useState<CustomModelRun | null>(null);
  const last = useRef(''); // unticking and ticking again reopens on the last choice
  if (run?.model) last.current = run.model;
  const setOn = (next: boolean) => { setTicked(next); setRun(null); };
  const held = on && run?.model === '';
  return {
    on, setOn, setRun, held,
    current: last.current || appModel,
    effectiveModel: (on && run?.model) || undefined,
    reasonId: held ? run?.reasonId : undefined,
  };
}

/** The panel's Model block: the app's model as text, or the choice once "Custom model" is ticked. */
export function SituationModelField({ choice, appModel }: { choice: CustomModel; appModel: string }) {
  return (
    <>
      <label className="sit-debate-label">Model</label>
      <div className={`sit-debate-model${choice.on ? ' custom' : ''}`}>
        <label className="sit-debate-model-toggle">
          <input type="checkbox" checked={choice.on} onChange={(e) => choice.setOn(e.target.checked)} />
          Custom model
        </label>
        {choice.on ? (
          <ModelChoice current={choice.current} onRun={choice.setRun} />
        ) : (
          <span className="sit-debate-model-current">{appModel}</span>
        )}
      </div>
    </>
  );
}
