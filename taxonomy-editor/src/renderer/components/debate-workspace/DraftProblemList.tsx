// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4005 (Design t/3998, part 3): the one list of problems the author lands on when the critics finish. Presentational.

import { useState } from 'react';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { answersLost, numberedProblems } from './draftDebateModel';
import { countedItems, passageName, problemState, progressLine, quietLine, raisedGroups, startLine, wordingNotes } from './draftListModel';
import type { ReaderInfo } from './DraftOutcome';
import { DraftProblemRows, DraftWordingRows } from './DraftProblemRows';
import { changedSinceRead, joinNames, repeatedIdea, retestOf } from './draftProblemScreenModel';
import { unlistedLine } from './draftProblemsModel';

export interface DraftProblemListProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly ReaderInfo[];
  notPeople: string;
  onOpen: (problemAt: number) => void;
  onRetest: (partId: string) => void;
  /** To where a changed passage is tested; nothing is sent from the list. */
  onChanged: (partId: string) => void;
  onReadDebate: () => void;
  onFinish: () => void;
  /** The same problems marked on the draft. */
  onShowDraft: () => void;
  onShowTable: () => void;
  onClose: () => void;
}

/** One critic naming the same idea on several problems, with its own sentences for up to three. */
function IdeaBox({ idea, label }: { idea: NonNullable<ReturnType<typeof repeatedIdea>>; label: (id: string) => string }) {
  return (
    <div className="dr-idea">
      <strong>The {label(idea.camp)} named the same idea beside its reasons on problems {joinNames(idea.numbers.map(String))}.</strong>
      {idea.sentences.slice(0, 3).map((sentence, i) => <p key={idea.numbers[i]}>On {idea.numbers[i]}: “{sentence}”</p>)}
    </div>
  );
}

const CANNOT_ONE = 'An AI check found that this passage contradicts itself, asks for something impossible, or names nobody who must act. Look at it first.';
const CANNOT_SEVERAL = 'An AI check found that these passages contradict themselves, ask for something impossible, or name nobody who must act. Look at these first.';

/** t/4005: the top group. With none flagged it is left out, and no mark ever says a passage was checked and works. */
function CannotWork({ draft, rows, notes, camps, transcript, label, onOpen, onOpenNote }: {
  draft: DraftTest; rows: ReturnType<typeof numberedProblems>; notes: ReturnType<typeof wordingNotes>; camps: readonly ReaderInfo[];
  transcript: readonly TranscriptEntry[]; label: (id: string) => string; onOpen: (problemAt: number) => void; onOpenNote: (note: number) => void;
}) {
  const count = rows.length + notes.length;
  if (count === 0) return null;
  return (
    <section className="dr-group dr-cannot">
      <h3>Can’t work as written ({count})</h3>
      <p className="dr-foot">{new Set([...rows, ...notes].map(r => r.part.id)).size === 1 ? CANNOT_ONE : CANNOT_SEVERAL}</p>
      {rows.length > 0 && <DraftProblemRows draft={draft} rows={rows} camps={camps} transcript={transcript} label={label} onOpen={onOpen} />}
      {notes.length > 0 && <DraftWordingRows draft={draft} notes={notes} label={label} onOpen={onOpenNote} />}
    </section>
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

/** One line and a link each, so the problems stay near the top. */
function Notices({ draft, transcript, retested, label, onRetest, onChanged, onReadDebate }: Pick<DraftProblemListProps, 'draft' | 'transcript' | 'onRetest' | 'onChanged' | 'onReadDebate'> & { retested: DraftTest['parts']; label: (id: string) => string }) {
  const named = (part: DraftTest['parts'][number]) => (draft.parts.length === 1 ? 'Your draft' : passageName(draft, part));
  return (
    <>
      {retested.map(part => (
        <p key={part.id} className="dr-next">
          {passageName(draft, part)} was tested again. <button type="button" className="dp-link" onClick={() => onRetest(part.id)}>See what the critics say now</button>
        </p>
      ))}
      {changedSinceRead(draft).map(part => (
        <p key={part.id} className="dr-next">
          {named(part)} has changed since the critics read it. <button type="button" className="dp-link" aria-label={`Test it: ${named(part)}`} onClick={() => onChanged(part.id)}>Test it</button>
        </p>
      ))}
      {draft.parts.map(part => {
        const line = unlistedLine(part, label, 'it');
        return line && <p key={part.id} className="dr-next">{passageName(draft, part)}: {line}</p>;
      })}
      {draft.parts.filter(part => answersLost(part, transcript)).map(part => (
        <p key={part.id} className="dr-next">
          {named(part)}: some answers could not be used, so problems may be missing. <button type="button" className="dp-link" aria-label={`See what happened: ${named(part)}`} onClick={onReadDebate}>See what happened</button>
        </p>
      ))}
    </>
  );
}

type Problems = ReturnType<typeof numberedProblems>;
type Notes = ReturnType<typeof wordingNotes>;

/** The first row not decided, in the order the list shows them: its place on the problem screen. Undefined once all are. */
function firstOpen(flagged: Problems, flaggedNotes: Notes, others: Problems, notes: Notes, problems: number): number | undefined {
  const rows = [
    ...flagged.map(r => ({ ...r, at: r.number - 1 })), ...flaggedNotes.map(n => ({ ...n, at: problems + n.at })),
    ...raisedGroups(others).flatMap(g => g.rows).map(r => ({ ...r, at: r.number - 1 })), ...notes.map(n => ({ ...n, at: problems + n.at })),
  ];
  return rows.find(r => problemState(r.part, r.problem) === 'open')?.at;
}

/** How much of the draft the critics read. A draft that is one passage needs no count. */
function Tested({ draft, onShowDraft }: { draft: DraftTest; onShowDraft: () => void }) {
  const total = draft.parts.length;
  if (total < 2) return null;
  const tested = draft.parts.filter(p => p.state === 'done').length;
  if (tested === total) return <p className="dr-state">All {total} passages tested.</p>;
  return (
    <p className="dr-state">
      {tested} of {total} passages tested, {total - tested} left out. <button type="button" className="dp-link" onClick={onShowDraft}>See them on your draft</button>
    </p>
  );
}

/** How many there are, where to start, and how far the author has got. */
function Heading({ draft, problems, notes, first, onOpen, onFinish, onShowDraft }: {
  draft: DraftTest; problems: Problems; notes: Notes; first: number | undefined; onOpen: (problemAt: number) => void; onFinish: () => void; onShowDraft: () => void;
}) {
  const counted = countedItems(problems.length, notes.length);
  if (!counted) return <><h2>No problem is listed now</h2><Tested draft={draft} onShowDraft={onShowDraft} /></>;
  const rows = [...problems, ...notes];
  const start = startLine(problems, problems.filter(r => r.problem.cannot_work).length, notes.filter(n => n.problem.cannot_work).length);
  const decided = rows.some(r => problemState(r.part, r.problem) !== 'open');
  return (
    <>
      <h2>{counted} to look at</h2>
      <Tested draft={draft} onShowDraft={onShowDraft} />
      {start && <p>{start}</p>}
      <p className="dr-state" role="status">{progressLine(rows)}</p>
      <button type="button" className="btn btn-primary dr-own" onClick={() => (first === undefined ? onFinish() : onOpen(first))}>
        {first === undefined ? 'See what you decided' : decided ? 'Open the next one' : 'Open the first one'}
      </button>
    </>
  );
}

export function DraftProblemList({ draft, transcript, camps, notPeople, onOpen, onRetest, onChanged, onReadDebate, onFinish, onShowDraft, onShowTable, onClose }: DraftProblemListProps) {
  const [whole, setWhole] = useState(false);
  const problems = numberedProblems(draft);
  const notes = wordingNotes(draft);
  const flagged = problems.filter(r => r.problem.cannot_work);
  const flaggedNotes = notes.filter(n => n.problem.cannot_work);
  const others = problems.filter(r => !r.problem.cannot_work);
  const openNote = (at: number) => onOpen(problems.length + at);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const idea = repeatedIdea(problems);
  const quiet = quietLine(draft, camps, transcript);
  const retested = draft.parts.filter(part => retestOf(part, camps.map(c => c.id), transcript));
  const nothing = problems.length === 0 && retested.length === 0 && changedSinceRead(draft).length === 0;

  return (
    <div className="dr-page">
      <Heading draft={draft} problems={problems} notes={notes} first={firstOpen(flagged, flaggedNotes, others, notes.filter(n => !n.problem.cannot_work), problems.length)} onOpen={onOpen} onFinish={onFinish} onShowDraft={onShowDraft} />
      {(problems.length > 0 || notes.length > 0) && <button type="button" className="dp-link dr-back" onClick={onShowDraft}>Show them on my draft instead</button>}
      <Notices draft={draft} transcript={transcript} retested={retested} label={label} onRetest={onRetest} onChanged={onChanged} onReadDebate={onReadDebate} />
      {nothing && <p>That is not the same as no objection: not every critic said it had none. Read the debate to see what each said.</p>}
      <CannotWork draft={draft} rows={flagged} notes={flaggedNotes} camps={camps} transcript={transcript} label={label} onOpen={onOpen} onOpenNote={openNote} />
      {raisedGroups(others).map(group => (
        <section key={group.title} className="dr-group">
          <h3>{group.title} ({group.rows.length})</h3>
          <DraftProblemRows draft={draft} rows={group.rows} camps={camps} transcript={transcript} label={label} onOpen={onOpen} />
        </section>
      ))}
      <WordingSection draft={draft} notes={notes.filter(n => !n.problem.cannot_work)} label={label} onOpen={openNote} />
      {idea && <IdeaBox idea={idea} label={label} />}
      {(problems.length > 0 || quiet) && (
        <p className="dr-foot">{others.length > 0 && `${flagged.length + flaggedNotes.length > 0 ? 'Below the first group, the' : 'The'} order is how many critics raised each one, not how serious it is. `}{quiet}</p>
      )}
      {(problems.length > 0 || notes.length > 0) && <button type="button" className="btn dr-own" onClick={onFinish}>Finish: see my draft and what is open</button>}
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
