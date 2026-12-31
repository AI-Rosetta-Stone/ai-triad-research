// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3827 (PI): choose another model to write the reflections, for one run. The default stays the debate's own model
// (or the Flash-Lite writer, D-311). Keys are only checked once the choice is opened.

import { useEffect, useRef, useState } from 'react';
import { draftMayCall } from '../../../bridge/draftConfinement';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { reflectionWriterModel } from '../../../hooks/useDebateStore/shared/reflectionModel';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import type { AIBackend } from '../../../hooks/useTaxonomyStore/slices/settingsSlice';
import { useTierInfo } from '../../../hooks/useTierInfo';
import { useAuthStatus } from '../../../hooks/useAuthStatus';
import { companyOf, draftFamilies, runName, RunModelChoice, useRunFamilies } from '../RunModelChoice';
import './ReflectionModelChoice.css';

export const FREE_KEY_REFLECTIONS = 'Free debates run on one model. Add your own key to choose another.';
export const NO_CHOICES = 'No model is available. Add a key in Settings.';

const sentTo = (family: AIBackend): string => family === 'ollama'
  ? 'Runs on your Ollama server.'
  : `Sends this debate’s transcript and the taxonomy items to ${companyOf(family)}, on your own key.`;

function Row({ allowedBackends, hasResults, onClose }: { allowedBackends: readonly string[] | undefined; hasResults: boolean; onClose: () => void }) {
  const listed = useRunFamilies('', allowedBackends);
  const families = listed && draftFamilies(listed);
  const busy = useDebateStore(s => !!s.debateGenerating);
  const requestReflections = useDebateStore(s => s.requestReflections);
  const debateModel = useDebateStore(s => s.debateModel);
  const row = useRef<HTMLDivElement>(null);
  const loaded = families !== null;
  useEffect(() => { if (loaded) row.current?.querySelector('select')?.focus({ preventScroll: true }); }, [loaded]);
  if (!families) return <p className="rp-order-note" role="status">Checking which models you can use…</p>;
  const own = debateModel || useTaxonomyStore.getState().geminiModel;
  const writer = reflectionWriterModel(own);
  const current = draftMayCall(writer) ? writer : own; // t/3938: a draft's company may not include the usual writer
  const run = (writerModel: string) => {
    onClose();
    void requestReflections({ caller: 'panel-model', instructions: 'classic', writerModel });
  };
  return (
    <div ref={row} className="rp-model-row" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <h4 className="rp-model-heading">Reflections written by</h4>
      {families.length === 0 ? (
        <>
          <p className="rp-order-note">{NO_CHOICES}</p>
          <button type="button" className="btn rp-btn-sm" onClick={onClose}>Cancel</button>
        </>
      ) : (
        <RunModelChoice idPrefix="rp-writer" families={families} current={current}>
          {({ family, model, ready, reasonId }) => (
            <>
              <p className="rp-order-note">{sentTo(family)}{hasResults && ' Replaces the suggestions you haven’t applied; applied ones stay in your taxonomy.'}</p>
              <div className="rp-model-actions">
                <button type="button" className="btn btn-primary rp-btn-sm" disabled={busy || !ready} aria-describedby={reasonId} onClick={() => run(model)}>Write with {runName(family, model)}</button>
                <button type="button" className="btn rp-btn-sm" onClick={onClose}>Cancel</button>
              </div>
            </>
          )}
        </RunModelChoice>
      )}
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
