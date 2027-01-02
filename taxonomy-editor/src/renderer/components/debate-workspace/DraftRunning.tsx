// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964, t/4004 (Design t/3998, part 2): a test that is running. Where each passage has got to, and the debate as its turns arrive.
// Presentational.

import { useId, useState } from 'react';
import type { DraftEstimate } from '@lib/debate/draftTest/estimate';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftDebate } from './DraftDebate';
import { DraftOldResults } from './DraftOldResult';
import { passageProgress, runningSections } from './draftDebateModel';
import { timeLine } from './draftEstimateWords';
import type { Camp } from './draftAgendaModel';
import './DraftDebate.css';

export interface DraftRunningProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly Camp[];
  /** The critic being asked now, if any. */
  asking: string | null;
  /** What the run is doing between critics ("Listing the problems in part P2"). */
  activity: string | null;
  /** t/4003: for the passages not finished. Absent, or without a time: none is said. */
  estimate?: DraftEstimate;
  onStop: () => void;
}

export function DraftRunning({ draft, transcript, camps, asking, activity, estimate, onStop }: DraftRunningProps) {
  const [whole, setWhole] = useState(false);
  const base = useId();
  const sections = runningSections(draft, transcript, activity);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const many = draft.parts.length > 1;
  const listing = /^Listing the problems/.test(activity ?? '');
  const time = timeLine(estimate);
  return (
    <div className="dd-page">
      <h2>The critics are reading</h2>
      <p className="dd-lead">First each reads alone. Then they answer each other. Then their objections are collected into one list of problems.</p>
      <ul className="dd-progress" aria-label="Your passages">
        {passageProgress(draft, sections, activity).map(line => <li key={line.id}>{line.name}: {line.words}</li>)}
      </ul>
      <p>{time && `${time} `}You can watch, or use another part of the app. <strong>Opening another debate, going back to your debates or closing the app stops the test.</strong> What has been debated so far is saved.</p>
      <div className="dd-actions">
        <button type="button" className="dp-link" onClick={onStop}>Stop the test</button>
        <button type="button" className="dp-link" aria-expanded={whole} onClick={() => setWhole(v => !v)}>{whole ? 'Hide my draft' : 'Show my whole draft'}</button>
      </div>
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
