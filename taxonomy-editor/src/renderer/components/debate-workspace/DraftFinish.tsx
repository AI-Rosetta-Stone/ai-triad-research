// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4006 (Design t/3998, part 8): the last screen: what was decided, the draft with the author's changes in its own line breaks, and what is
// still open. Presentational.

import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { DraftExportButtons } from './DraftExportButtons';
import { useCopy } from './DraftOutcome';
import { numberedProblems } from './draftDebateModel';
import { changedPassages, countedItems, decidedLine, isClosed, passageName, problemState, STATE_WORDS, wordingNotes } from './draftListModel';
import { Recorded, type RecordedAnswer } from './DraftRecorded';

export interface DraftFinishProps {
  draft: DraftTest;
  title: string;
  camps: readonly { id: string; label: string }[];
  onOpen: (problemAt: number) => void;
  onBack: () => void;
  /** To where one changed passage is shown. */
  onChanged: (partId: string) => void;
  /** The answer just given on the last problem, with the way to take it back. */
  recorded?: RecordedAnswer;
}

/** The passages the author changed, each a link to its change. */
function Changed({ draft, onChanged }: Pick<DraftFinishProps, 'draft' | 'onChanged'>) {
  const changed = changedPassages(draft);
  if (changed.length === 0) return <p>You have not changed any words.</p>;
  return (
    <p>
      You changed {changed.length} {changed.length === 1 ? 'passage' : 'passages'}:{' '}
      {changed.map((c, i) => <span key={c.partId}>{i > 0 && ', '}<button type="button" className="dp-link" onClick={() => onChanged(c.partId)}>{c.name}</button></span>)}.
    </p>
  );
}

export function DraftFinish({ draft, title, camps, onOpen, onBack, onChanged, recorded }: DraftFinishProps) {
  const { said, copy } = useCopy(draft);
  const problems = numberedProblems(draft);
  const notes = wordingNotes(draft);
  const rows = [
    ...problems.map(row => ({ ...row, name: `${row.number}. ${row.problem.title}` })),
    ...notes.map(note => ({ ...note, name: `${note.label}. ${note.problem.title}` })),
  ];
  const open = rows.map((row, at) => ({ ...row, at, state: problemState(row.part, row.problem) })).filter(row => !isClosed(row.state));
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  return (
    <div className="dr-page">
      {recorded && <Recorded {...recorded} />}
      <button type="button" className="dp-link dr-back" onClick={onBack}>‹ All {countedItems(problems.length, notes.length)}</button>
      <h2>Where your draft stands</h2>
      <p className="dr-state" role="status">{decidedLine(rows)}</p>
      <h3>Your draft now</h3>
      <Changed draft={draft} onChanged={onChanged} />
      <div className="dr-card dr-scroll" role="region" aria-label="Your draft now" tabIndex={0}><p className="dr-draft">{joinDraft(draft.parts)}</p></div>
      <div className="dr-actions">
        <button type="button" className="btn btn-primary" onClick={() => void copy()}>Copy my draft</button>
        <span role="status">{said}</span>
      </div>
      <DraftExportButtons draft={draft} title={title} campLabel={label} viewpoints={camps.map(c => c.label)} />
      <section className="dr-group">
        <h3>Still open ({open.length})</h3>
        {open.length === 0 ? <p>Nothing is still open.</p> : (
          <ul className="dr-sections">
            {open.map(row => (
              <li key={`${row.part.id}/${row.problem.id}`}>
                <button type="button" className="dp-link dr-back" onClick={() => onOpen(row.at)}>{row.name}</button>
                <span>{passageName(draft, row.part)} · {STATE_WORDS[row.state]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p>This test is saved. You can open it again from the Debate list.</p>
      <p className="dr-foot">The critics are AI, not people.</p>
    </div>
  );
}
