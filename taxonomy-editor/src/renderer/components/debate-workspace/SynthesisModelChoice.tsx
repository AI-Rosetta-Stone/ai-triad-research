// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (PI, D-328 (a); Design t/3744#2): after a failed closing synthesis, choose another model for that run only. Sits
// inside the error or paused banner, which shows it only for the synthesis failure its own message belongs to.

import { useEffect, useRef, useState } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import type { AIBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useTierInfo } from '../../hooks/useTierInfo';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { companyOf, RunModelChoice, useRunFamilies } from './RunModelChoice';
import { OwnKeyLine } from '../debate/freeKeyDebate';
import { synthesisModelLabel } from '../../utils/synthesisModelLabel';
import type { SynthesisFailure } from '../../hooks/useDebateStore/slices/synthesisSlice';
import './SynthesisModelChoice.css';

export const FREE_KEY_LINE_SIGNED_IN = 'Free debates run on one model. Add your own key to choose another.';
export const FREE_KEY_LINE_SIGNED_OUT = 'Free debates run on one model. Sign in and add your own key to choose another.';
export const CUT_OFF_WITH_CHOICE = 'If it is cut off again, choose another model with a higher output limit.';
export const CUT_OFF_NO_CHOICE = 'If it is cut off again, you need a model with a higher output limit, which needs your own key.';

const costLine = (family: AIBackend): string => family === 'ollama'
  ? 'Runs on your Ollama server. Starts again from the first step.'
  : `Uses your own ${companyOf(family)} key. Starts again from the first step.`;

function ModelRow({ families, failedModel, disabled, onRun, onCancel, buttonClass }: {
  families: readonly AIBackend[]; failedModel: string; disabled: boolean; onRun: (model: string) => void; onCancel: () => void; buttonClass: string;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => { rowRef.current?.querySelector('select')?.focus({ preventScroll: true }); }, []);
  return (
    <div ref={rowRef} className="synthesis-model-row" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <span className="synthesis-model-label">Model for this synthesis</span>
      <RunModelChoice idPrefix="synthesis-writer" families={families} current={failedModel} excludeModel={failedModel}>
        {({ family, model, ready, reasonId }) => (
          <>
            <span className="synthesis-model-note">{costLine(family)}</span>
            <div className="synthesis-model-actions">
              <button type="button" className={buttonClass} disabled={disabled || !ready} aria-describedby={reasonId} onClick={() => onRun(model)}>Run with {synthesisModelLabel(model)}</button>
              <button type="button" className={buttonClass} onClick={onCancel}>Cancel</button>
            </div>
          </>
        )}
      </RunModelChoice>
    </div>
  );
}

function OwnKeyChoice({ failure, allowedBackends, disabled, buttonClass }: {
  failure: SynthesisFailure; allowedBackends: readonly string[] | undefined; disabled: boolean; buttonClass: string;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const families = useRunFamilies(failure.model, allowedBackends);
  if (!families) return null;
  const offered = families.length > 0;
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
      {offered && open && <ModelRow families={families} failedModel={failure.model} disabled={disabled} onRun={run} onCancel={close} buttonClass={buttonClass} />}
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
