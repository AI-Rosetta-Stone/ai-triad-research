// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3190 (docs/ux/new-topic-flow.md 3.3, mock 02): name a topic, then the app makes its folder and restarts onto it. The main
// process chooses the folder and says why a name can't be used; this draws its answers.

import { useCallback, useEffect, useId, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { NewTopicPlace } from '../../bridge/topicSwitchTypes';
import { useDialog } from '../shared/useDialog';
import { NeedsPowerShell, usePowerShellMissing } from '../topicSetup/powerShellMissing';
import { SourceOnlyNotice, useSetupSourceOnly } from '../topicSetup/sourceOnly';

const NAME_MAX = 80;
const NO_PLACE = 'The folder for this topic could not be checked.';
const NOT_CHANGED = 'The folder could not be changed.';
const NOT_CREATED = 'The topic could not be created.';

function errorParts(err: unknown): { name: string; message: string; stack?: string } {
  const e = err as Error;
  return { name: e.name ?? 'Error', message: e.message ?? String(err), stack: e.stack };
}

/** Where a topic of this name would go. Null until the main process has answered for this name. */
function usePlace(name: string, fail: (text: string) => void) {
  const [answer, setAnswer] = useState<(NewTopicPlace & { name: string }) | null>(null);
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    let live = true;
    void api.topicNewPlace!(name).then(
      place => { if (live) setAnswer({ ...place, name }); },
      (err: unknown) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'new-topic', level: 'error', message: NO_PLACE, error: errorParts(err) });
        if (live) fail(NO_PLACE);
      },
    );
    return () => { live = false; };
  }, [name, moves, fail]);
  const change = async () => {
    try {
      if (!(await api.topicNewChangePlace!()).cancelled) setMoves(n => n + 1);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'new-topic', level: 'error', message: NOT_CHANGED, error: errorParts(err) });
      fail(NOT_CHANGED);
    }
  };
  return { folder: answer?.folder ?? '', problem: answer?.problem ?? null, about: answer?.about, current: answer?.name === name, change };
}

/** Creating restarts the app, so a good answer leaves the dialog as it is. */
function useCreate(name: string) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const answer = await api.topicNewCreate!(name);
      if (answer.ok) return;
      if (!answer.cancelled) setFailure(answer.reason);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'new-topic', level: 'error', message: NOT_CREATED, error: errorParts(err) });
      setFailure(NOT_CREATED);
    }
    setBusy(false);
  };
  return { busy, failure, setFailure, create };
}

function NewTopicForm({ name, setName, state, onClose }: { name: string; setName: (name: string) => void; state: ReturnType<typeof useCreate>; onClose: () => void }) {
  const { busy, failure, setFailure, create } = state;
  const place = usePlace(name, setFailure);
  const nameId = useId();
  const problemId = useId();
  const named = name.trim() !== '';
  // The folder's problem is Change…'s to fix, whatever the name (Design, p/25#1719). An empty name is not yet a mistake: the button is off.
  const placeProblem = place.current && place.about === 'place' ? place.problem : null;
  const problem = named && place.current && place.about !== 'place' ? place.problem : null;
  const ready = named && place.current && !place.problem && !busy;
  return (
    <form onSubmit={e => { e.preventDefault(); if (ready) void create(); }}>
      <label htmlFor={nameId}>Name <span className="new-topic-count" aria-hidden="true">{name.length} / {NAME_MAX}</span></label>
      <input id={nameId} type="text" maxLength={NAME_MAX} value={name} readOnly={busy} aria-invalid={problem !== null} aria-describedby={problem ? problemId : undefined} onChange={e => { setFailure(null); setName(e.target.value); }} />
      {problem && <p id={problemId} className="new-topic-problem" role="alert">{problem}</p>}
      <p className="new-topic-field-name">Where to keep it</p>
      <div className="new-topic-place">
        <span className="new-topic-folder">{place.folder}</span>
        <button type="button" className="btn" disabled={busy} aria-describedby={placeProblem ? problemId : undefined} onClick={() => void place.change()}>Change…</button>
      </div>
      {placeProblem && <p id={problemId} className="new-topic-problem" role="alert">{placeProblem}</p>}
      <p className="new-topic-hint">The app makes this folder for you. Everything the topic needs goes in it.</p>
      <p>When you press <strong>Create and restart</strong>, the app restarts and opens the new topic at step 1. Your current topic stays as it is.</p>
      {failure && <p className="new-topic-problem" role="alert">{failure}</p>}
      {busy && <p role="status">Creating {name.trim()}…</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-primary" aria-disabled={!ready}>Create and restart</button>
      </div>
    </form>
  );
}

export function NewTopicDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const state = useCreate(name);
  const noPowerShell = usePowerShellMissing();
  const sourceOnly = useSetupSourceOnly();
  const refused = sourceOnly || noPowerShell;
  // Esc is taken but does nothing while creating: left alone it reaches the list, which would close and take the answer with it.
  const close = useCallback(() => { if (!state.busy) onClose(); }, [state.busy, onClose]);
  const { dialogRef, titleId } = useDialog({ onCancel: close });
  // The answer comes after the dialog has focused the Name field, which the swap removes (Design, t/3190#11).
  useEffect(() => {
    if (refused) dialogRef.current?.querySelector<HTMLElement>(sourceOnly ? '.dialog-actions button' : '.btn-primary')?.focus({ preventScroll: true });
  }, [refused, sourceOnly, dialogRef]);
  return (
    <div className="dialog-overlay">
      <div ref={dialogRef} className="dialog new-topic-dialog" role="dialog" aria-modal aria-labelledby={titleId}>
        <h3 id={titleId}>New topic</h3>
        <p>A topic is one subject you are researching, with its own perspectives and sources.</p>
        {refused ? (
          <>
            {sourceOnly ? <SourceOnlyNotice /> : <NeedsPowerShell />}
            <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
          </>
        ) : <NewTopicForm name={name} setName={setName} state={state} onClose={onClose} />}
      </div>
    </div>
  );
}
