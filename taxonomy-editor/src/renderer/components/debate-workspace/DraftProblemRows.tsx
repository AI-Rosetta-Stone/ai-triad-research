// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964, t/3982, t/4005: one row for each listed problem, the same on the list and the unfinished screen.

import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { wordsIn } from '@lib/debate/draftTest/quote';
import { askedLine, excerptOf, isClosed, passageName, problemState, STATE_WORDS, type Numbered, type WordingNote } from './draftListModel';
import { morePlaces, placesIn } from './draftJoinedModel';
import { joinNames } from './draftProblemScreenModel';
import { unbroken } from './draftReflow';

interface Common { draft: DraftTest; label: (id: string) => string }

function Where({ draft, part, problem }: { draft: DraftTest; part: DraftPart; problem: DraftProblem }) {
  const { before, quote, after } = excerptOf(part.text, problem.quote);
  // The old words are not shown as if they were still there.
  const gone = problem.answer?.kind === 'changed' && wordsIn(part.text, problem.quote) === undefined;
  const more = morePlaces(placesIn(part.text, problem).length);
  return (
    <>
      {gone
        ? <p className="dr-excerpt">You changed these words. Open it to see the new ones.</p>
        : <p className="dr-excerpt">{unbroken(before)}<mark>{unbroken(quote)}</mark>{unbroken(after)}</p>}
      {more && !gone && <span>{more}</span>}
      <span>{passageName(draft, part)}</span>
    </>
  );
}

/** `rows` keep the numbers of the whole list, which are the ones the problem screen uses. */
export function DraftProblemRows({ draft, rows, camps, transcript, label, onOpen }: Common & { rows: readonly Numbered[]; camps: readonly { id: string }[]; transcript: readonly TranscriptEntry[]; onOpen: (problemAt: number) => void }) {
  return (
    <ol className="dr-list">
      {rows.map(({ number, part, problem }) => {
        const state = problemState(part, problem);
        const asked = askedLine(part, problem, camps, transcript, label);
        return (
          <li key={`${part.id}/${problem.id}`} className={isClosed(state) ? 'dr-closed' : undefined} onClick={() => onOpen(number - 1)}>
            <div>
              <strong>{number}. {problem.title}</strong>
              <Where draft={draft} part={part} problem={problem} />
              <span className="dr-row-state">{STATE_WORDS[state]}</span>
              <b>Raised by {joinNames(problem.raised_by.map(label))}</b>
              {!!problem.noted_by?.length && <span>Also noted in the wording: {joinNames(problem.noted_by.map(id => `the ${label(id)}`))}</span>}
              {asked && <span>{asked}</span>}
            </div>
            <button type="button" className="dp-link" aria-label={`Open problem ${number}`} onClick={e => { e.stopPropagation(); onOpen(number - 1); }}>Open</button>
          </li>
        );
      })}
    </ol>
  );
}

/** Wording notes have their own numbers, since they are not objections (D-333), and a state like any problem. */
export function DraftWordingRows({ draft, notes, label, onOpen }: Common & { notes: readonly WordingNote[]; onOpen: (noteAt: number) => void }) {
  return (
    <ul className="dr-list">
      {notes.map(({ label: name, at, part, problem }) => {
        const state = problemState(part, problem);
        return (
          <li key={`${part.id}/${problem.id}`} className={isClosed(state) ? 'dr-closed' : undefined} onClick={() => onOpen(at)}>
            <div>
              <strong>{name}. {problem.title}</strong>
              <Where draft={draft} part={part} problem={problem} />
              <span className="dr-row-state">{STATE_WORDS[state]}</span>
              <b>Noted by {joinNames(problem.raised_by.map(label))}</b>
            </div>
            <button type="button" className="dp-link" aria-label={`Open ${name.toLowerCase()}`} onClick={e => { e.stopPropagation(); onOpen(at); }}>Open</button>
          </li>
        );
      })}
    </ul>
  );
}
