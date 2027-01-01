// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, s03): a test that is running. Who is being asked, and the debate as its turns arrive. Presentational.

import { useId, useState } from 'react';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftDebate } from './DraftDebate';
import { DraftOldResults } from './DraftOldResult';
import { runningSections, runProgress } from './draftDebateModel';
import type { Camp } from './draftAgendaModel';
import './DraftDebate.css';

const STATUS = { answered: 'Has answered', answering: 'Answering now…', waiting: 'Waiting for a turn' } as const;

export interface DraftRunningProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly Camp[];
  /** The reader being asked now, if any. */
  asking: string | null;
  /** What the run is doing between readers ("Listing the problems in part P2"). */
  activity: string | null;
  onStop: () => void;
}

export function DraftRunning({ draft, transcript, camps, asking, activity, onStop }: DraftRunningProps) {
  const [whole, setWhole] = useState(false);
  const base = useId();
  const sections = runningSections(draft, transcript, activity);
  const progress = runProgress(draft, sections, camps.map(c => c.id), asking);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const many = draft.parts.length > 1;
  const listing = /^Listing the problems/.test(activity ?? '');
  const where = progress.section
    ? `Running now${many ? ` · section ${progress.section.at} of ${progress.section.of}` : ''}, round ${progress.round}`
    : 'Running now';
  return (
    <div className="dd-page">
      <p className="dd-state">{where}</p>
      <h2>The readers are debating your draft</h2>
      <p className="dd-lead">You can watch, or go to Chat or Taxonomy: the test keeps running. Opening another debate, going back to your debates or closing the app stops the test. What has been debated so far is saved.</p>
      <h3 className="dd-section">The readers</h3>
      <ul className="dd-readers">
        {camps.map(c => (
          <li key={c.id}>
            <strong>{c.label}</strong>
            <span className={`dd-status dd-status-${progress.status[c.id]}`}>{STATUS[progress.status[c.id]]}</span>
          </li>
        ))}
      </ul>
      <div className="dd-actions">
        <button type="button" className="dp-link" onClick={onStop}>Stop the test</button>
        <button type="button" className="dp-link" aria-expanded={whole} onClick={() => setWhole(v => !v)}>{whole ? 'Hide my draft' : 'Show my whole draft'}</button>
      </div>
      <p className="dd-note">If you stop, what has been debated so far is kept.</p>
      {whole && <p className="dt-draft">{joinDraft(draft.parts)}</p>}
      <h3 className="dd-section">The debate so far · newest at the bottom</h3>
      <DraftOldResults draft={draft} running />
      <DraftDebate sections={sections} campLabel={label} numbered={many} headingId={id => `${base}-${id}`} />
      <p className="dd-now" role="status">
        {asking ? `The ${label(asking)} is answering…` : listing ? 'Writing the list of problems…' : 'Working…'}
      </p>
    </div>
  );
}
