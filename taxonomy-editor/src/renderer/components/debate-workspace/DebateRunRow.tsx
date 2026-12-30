// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774 (Design t/3774#3): the one run row in the bottom stack. While a run is in progress: what is happening, and Stop. After Stop it says so until the next run.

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
  if (stop && !stopping) return <div className="debate-run-row"><span role="status">{STOPPED_TEXT}</span></div>;
  if (!running && !stopping) return null;
  return (
    <div className="debate-run-row">
      <span className="debate-run-activity">{activity}</span>
      <button type="button" className="btn btn-sm debate-run-stop" disabled={stopping} onClick={onStop}>{stopping ? 'Stopping…' : 'Stop'}</button>
    </div>
  );
}
