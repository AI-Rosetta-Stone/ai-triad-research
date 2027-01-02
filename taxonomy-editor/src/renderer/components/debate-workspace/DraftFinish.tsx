// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4006 (Design t/3998, part 8): the last screen: what was decided, the draft with the author's changes in its own line breaks, and what is
// still open. Presentational.

import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { DraftExportButtons } from './DraftExportButtons';
import { useCopy } from './DraftOutcome';
import { numberedProblems } from './draftDebateModel';
import { decidedLine, isClosed, passageName, problemState, STATE_WORDS } from './draftListModel';

export interface DraftFinishProps {
  draft: DraftTest;
  title: string;
  camps: readonly { id: string; label: string }[];
  onOpen: (problemAt: number) => void;
  onBack: () => void;
}

export function DraftFinish({ draft, title, camps, onOpen, onBack }: DraftFinishProps) {
  const { said, copy } = useCopy(draft);
  const problems = numberedProblems(draft);
  const open = problems.map((row, at) => ({ ...row, at, state: problemState(row.part, row.problem) })).filter(row => !isClosed(row.state));
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  return (
    <div className="dr-page">
      <button type="button" className="dp-link dr-back" onClick={onBack}>‹ All {problems.length} {problems.length === 1 ? 'problem' : 'problems'}</button>
      <h2>Where your draft stands</h2>
      <p className="dr-state" role="status">{decidedLine(problems)}</p>
      <h3>Your draft now</h3>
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
                <button type="button" className="dp-link dr-back" onClick={() => onOpen(row.at)}>{row.number}. {row.problem.title}</button>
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
