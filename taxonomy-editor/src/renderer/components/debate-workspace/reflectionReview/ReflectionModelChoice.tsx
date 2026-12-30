// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3827 (PI): choose another model to write the reflections, for one run. The default stays the debate's own model
// (or the Flash-Lite writer, D-311). Keys are only checked once the choice is opened.

import { useEffect, useRef, useState } from 'react';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { AI_BACKENDS } from '../../../hooks/useTaxonomyStore';
import { useTierInfo } from '../../../hooks/useTierInfo';
import { useAuthStatus } from '../../../hooks/useAuthStatus';
import { synthesisModelLabel } from '../../../utils/synthesisModelLabel';
import { ModelPickerFlat } from '../../shared/ModelPickerFlat';
import { useModelChoices } from '../SynthesisModelChoice';
import './ReflectionModelChoice.css';

export const FREE_KEY_REFLECTIONS = 'Free debates run on one model. Add your own key to choose another.';
export const NO_CHOICES = 'No other model is available. Add a key in Settings, or install a model on your Ollama server.';

const sentTo = (backend: string): string => backend === 'ollama'
  ? 'Runs on your Ollama server.'
  : `Sends this debate’s transcript and the taxonomy items to ${AI_BACKENDS.find(b => b.value === backend)?.label ?? backend}, on your own key.`;

function Row({ allowedBackends, hasResults, onClose }: { allowedBackends: readonly string[] | undefined; hasResults: boolean; onClose: () => void }) {
  const choices = useModelChoices('', allowedBackends);
  const busy = useDebateStore(s => !!s.debateGenerating);
  const requestReflections = useDebateStore(s => s.requestReflections);
  const [picked, setPicked] = useState('');
  const row = useRef<HTMLDivElement>(null);
  const loaded = choices !== null;
  useEffect(() => { if (loaded) row.current?.querySelector('select')?.focus({ preventScroll: true }); }, [loaded]);
  if (!choices) return <p className="rp-order-note" role="status">Checking which models you can use…</p>;
  const choice = choices.find(c => c.value === picked);
  const run = (writerModel: string) => {
    onClose();
    void requestReflections({ caller: 'panel-model', instructions: 'classic', writerModel });
  };
  return (
    <div ref={row} className="rp-model-row" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      {choices.length === 0 ? <p className="rp-order-note">{NO_CHOICES}</p> : (
        <label className="rp-model-label">
          Model for these reflections
          <ModelPickerFlat options={[{ value: '', label: 'Choose a model' }, ...choices]} value={picked} onChange={setPicked} />
        </label>
      )}
      {choice && <p className="rp-order-note">{sentTo(choice.backend)}{hasResults && ' Replaces the suggestions you haven’t applied; applied ones stay in your taxonomy.'}</p>}
      <div className="rp-model-actions">
        {choice && <button type="button" className="btn btn-primary rp-btn-sm" disabled={busy} onClick={() => run(choice.value)}>Write with {synthesisModelLabel(choice.value)}</button>}
        <button type="button" className="btn rp-btn-sm" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

function Opened({ hasResults, onClose }: { hasResults: boolean; onClose: () => void }) {
  const { tier, loading } = useTierInfo();
  const anonymous = useAuthStatus()?.anonymous === true;
  if (loading) return null;
  if (anonymous || (!!tier?.serverProvidedKey && (tier.level === 'free' || tier.level === 'anonymous'))) return <p className="rp-order-note">{FREE_KEY_REFLECTIONS}</p>;
  return <Row allowedBackends={tier?.allowedBackends} hasResults={hasResults} onClose={onClose} />;
}

export function ReflectionModelChoice({ hasResults }: { hasResults: boolean }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); opener.current?.focus({ preventScroll: true }); };
  return (
    <div className="rp-model-choice">
      <button ref={opener} type="button" className="btn rp-btn-sm" aria-expanded={open} onClick={() => setOpen(o => !o)}>Write with another model…</button>
      {open && <Opened hasResults={hasResults} onClose={close} />}
    </div>
  );
}
