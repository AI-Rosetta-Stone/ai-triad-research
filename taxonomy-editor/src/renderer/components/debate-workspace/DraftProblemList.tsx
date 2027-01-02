// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4005 (Design t/3998, part 3): the one list of problems the author lands on when the critics finish. Presentational.

import { useState, type ReactNode } from 'react';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { numberedProblems } from './draftDebateModel';
import { passageName, progressLine, quietLine, raisedGroups, startLine, wordingNotes } from './draftListModel';
import { DraftChangedSections, DraftLostAnswers, type ReaderInfo } from './DraftOutcome';
import { DraftProblemRows, DraftWordingRows } from './DraftProblemRows';
import { changedSinceRead, joinNames, repeatedIdea, retestOf } from './draftProblemScreenModel';
import { unlistedLine } from './draftProblemsModel';

export interface DraftProblemListProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly ReaderInfo[];
  runNote: (draft: DraftTest, partIds: readonly string[], buttons: ReactNode) => ReactNode;
  runOff?: ReactNode;
  notPeople: string;
  onOpen: (problemAt: number) => void;
  onRetest: (partId: string) => void;
  onTest: (partId: string) => void;
  onReadDebate: () => void;
  onFinish: () => void;
  /** The same problems marked on the draft. */
  onShowDraft: () => void;
  onShowTable: () => void;
  onClose: () => void;
}

/** One critic resting several problems on the same idea, with its own sentences for up to three. */
function IdeaBox({ idea, label }: { idea: NonNullable<ReturnType<typeof repeatedIdea>>; label: (id: string) => string }) {
  return (
    <div className="dr-idea">
      <strong>The {label(idea.camp)}’s reasons on problems {joinNames(idea.numbers.map(String))} rest on the same idea.</strong>
      {idea.sentences.slice(0, 3).map((sentence, i) => <p key={idea.numbers[i]}>On {idea.numbers[i]}: “{sentence}”</p>)}
    </div>
  );
}

/** The wording notes, which no critic debated. */
function WordingSection({ draft, notes, label, onOpen }: { draft: DraftTest; notes: ReturnType<typeof wordingNotes>; label: (id: string) => string; onOpen: (note: number) => void }) {
  if (notes.length === 0) return null;
  return (
    <section className="dr-group">
      <h3>Found in the wording ({notes.length})</h3>
      <p className="dr-foot">Noted while reading. The critics did not debate these and were not asked why.</p>
      <DraftWordingRows draft={draft} notes={notes} label={label} onOpen={onOpen} />
    </section>
  );
}

/** How many there are, where to start, and how far the author has got. */
function Heading({ problems, onOpen }: { problems: ReturnType<typeof numberedProblems>; onOpen: (problemAt: number) => void }) {
  if (problems.length === 0) return <h2>No problem is listed now</h2>;
  const start = startLine(problems);
  return (
    <>
      <h2>{`${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} to look at`}</h2>
      {start && <p>{start}</p>}
      <p className="dr-state" role="status">{progressLine(problems)}</p>
      <button type="button" className="btn btn-primary dr-own" onClick={() => onOpen(0)}>Open the first one</button>
    </>
  );
}

export function DraftProblemList({ draft, transcript, camps, runNote, runOff, notPeople, onOpen, onRetest, onTest, onReadDebate, onFinish, onShowDraft, onShowTable, onClose }: DraftProblemListProps) {
  const [whole, setWhole] = useState(false);
  const problems = numberedProblems(draft);
  const notes = wordingNotes(draft);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const idea = repeatedIdea(problems);
  const quiet = quietLine(draft, camps, transcript);
  const retested = draft.parts.filter(part => retestOf(part, camps.map(c => c.id), transcript));
  const nothing = problems.length === 0 && retested.length === 0 && changedSinceRead(draft).length === 0;

  return (
    <div className="dr-page">
      <Heading problems={problems} onOpen={onOpen} />
      {retested.map(part => (
        <p key={part.id} className="dr-next">
          {passageName(draft, part)} was tested again. <button type="button" className="dp-link" onClick={() => onRetest(part.id)}>See what the critics say now</button>
        </p>
      ))}
      <DraftChangedSections draft={draft} runNote={runNote} runOff={runOff} onTest={onTest} />
      {nothing && <p>That is not the same as no objection: not every critic said it had none. Read the debate to see what each said.</p>}
      {draft.parts.map(part => {
        const line = unlistedLine(part, label, 'it');
        return line && <p key={part.id} className="dr-next">{passageName(draft, part)}: {line}</p>;
      })}
      <DraftLostAnswers draft={draft} transcript={transcript} />
      {idea && <IdeaBox idea={idea} label={label} />}
      {(problems.length > 0 || notes.length > 0) && <button type="button" className="dp-link dr-back" onClick={onShowDraft}>Show them on my draft instead</button>}
      {raisedGroups(problems).map(group => (
        <section key={group.title} className="dr-group">
          <h3>{group.title} ({group.rows.length})</h3>
          <DraftProblemRows draft={draft} rows={group.rows} camps={camps} transcript={transcript} label={label} onOpen={onOpen} />
        </section>
      ))}
      <WordingSection draft={draft} notes={notes} label={label} onOpen={i => onOpen(problems.length + i)} />
      {(problems.length > 0 || quiet) && (
        <p className="dr-foot">{problems.length > 0 && 'The order is how many critics raised each one, not how serious it is. '}{quiet}</p>
      )}
      {problems.length > 0 && <button type="button" className="btn dr-own" onClick={onFinish}>Finish: see my draft and what is open</button>}
      <div className="dr-actions">
        <button type="button" className="dp-link" onClick={onReadDebate}>How the critics got there</button>
        <button type="button" className="dp-link" aria-expanded={whole} onClick={() => setWhole(v => !v)}>Show my whole draft</button>
        <button type="button" className="dp-link" onClick={onShowTable}>Agenda, table and export</button>
        <button type="button" className="dp-link" onClick={onClose}>Close</button>
      </div>
      {whole && <p className="dr-draft">{joinDraft(draft.parts)}</p>}
      <p className="dr-foot">{notPeople}</p>
    </div>
  );
}
