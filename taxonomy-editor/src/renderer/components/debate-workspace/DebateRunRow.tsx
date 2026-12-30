// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774 (Design t/3774#3): the one run row in the bottom stack. While a run is in progress: what is happening, and Stop. After Stop it says so until the next run.

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDebateStore } from '../../hooks/useDebateStore';
import { isRunning, subscribeRunning } from '../../navigation/runningSignal';
import { speakerLabel } from './utils';
import './DebateRunRow.css';

export const STOPPED_TEXT = 'Stopped. Finished statements are kept.';

export function DebateRunRow({ running, stop, activity, onStop }: {
  running: boolean;
  /** Set once Stop was pressed for this debate, until its next run starts. */
  stop: { stopping: boolean } | null;
  activity: string | null;
  onStop: () => void;
}) {
  const stopping = !!stop?.stopping;
  // A run in progress wins over a stale stop, so Stop is never hidden.
  const stopped = !!stop && !stopping && !running;
  const busy = running || stopping;
  // The status element stays mounted and only its text changes: a live region that arrives already filled is often not announced.
  return (
    <div className={busy || stopped ? 'debate-run-row' : undefined}>
      <span role="status">{stopped ? STOPPED_TEXT : ''}</span>
      {busy && <span className="debate-run-activity">{activity}</span>}
      {busy && <button type="button" className="btn btn-sm debate-run-stop" disabled={stopping} onClick={onStop}>{stopping ? 'Stopping…' : 'Stop'}</button>}
    </div>
  );
}

/** Where focus goes once a run is stopped (Design t/3774#3): Continue, else the phase's primary button, below the row. */
const NEXT_ACTION = '.debate-continue-primary:not(:disabled), .btn-primary:not(:disabled)';

/** The row for the debate on screen: reads the run from the store, and moves focus on after Stop. */
export function DebateRunRowForDebate({ debateId }: { debateId: string }) {
  const { runStop, debateGenerating, debateActivity, stopDebateRun } = useDebateStore(useShallow(s => ({
    runStop: s.runStop, debateGenerating: s.debateGenerating, debateActivity: s.debateActivity, stopDebateRun: s.stopDebateRun,
  })));
  const inProgress = useSyncExternalStore(subscribeRunning, () => isRunning('debate', debateId));
  const stop = runStop?.debateId === debateId ? runStop : null;
  const running = inProgress || !!debateGenerating;
  const stopped = !!stop && !stop.stopping && !running;
  const anchor = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!stopped || !pressed.current) return;
    pressed.current = false;
    for (let el = anchor.current?.nextElementSibling; el; el = el.nextElementSibling) {
      const target = el.querySelector<HTMLElement>(NEXT_ACTION);
      if (target) { target.focus({ preventScroll: true }); return; }
    }
  }, [stopped]);
  return (
    <>
      <span ref={anchor} hidden />
      <DebateRunRow
        running={running}
        stop={stop}
        activity={debateGenerating ? `${speakerLabel(debateGenerating)} is responding...` : debateActivity}
        onStop={() => { pressed.current = true; stopDebateRun(); }}
      />
    </>
  );
}
