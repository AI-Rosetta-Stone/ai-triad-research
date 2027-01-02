// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1 and r2): one problem: the author's sentence, each reader's reasons in its own words, and what the author can do.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftAnswer, DraftPart, DraftProblem } from '@lib/debate/draftTest/types';
import { scrollWithin } from '../../utils/scrollWithin';
import { NOT_SAVED } from './ProblemCard';
import { NO_REASONS, REASON_ROWS, VERDICT_WORDS, rowIsEmpty, type OfferedChange, type ReaderColumn, type ReasonRow } from './draftProblemScreenModel';
import { InDraft } from './DraftWords';

export interface ProblemScreenActions {
  onAnswer: (answer: DraftAnswer | undefined) => boolean;
  /** Opens the editor, on `start` when a suggested change is taken. */
  onWrite: (start?: string) => void;
  onTest: () => void;
  onAskReasons: () => void;
  onReadDebate: () => void;
  onGo: (step: 1 | -1) => void;
  onAll: () => void;
}

export interface MissingReader { camp: string; lost: boolean }

/** t/3982: why a reader has no column. Never "no objection": the reader may have agreed when asked (t/3995); t/4002 shows that. */
function MissingReaders({ missing, label }: { missing: readonly MissingReader[]; label: (id: string) => string }) {
  return (
    <>
      {missing.map(m => (
        <p key={m.camp} className="dr-foot">
          {m.lost
            ? `Some of the ${label(m.camp)}’s answers on this section could not be used, so it may have raised this too.`
            : `The ${label(m.camp)} did not raise this.`}
        </p>
      ))}
    </>
  );
}

export interface DraftProblemScreenProps {
  part: DraftPart;
  problem: DraftProblem;
  at: number;
  of: number;
  camps: readonly { id: string; label: string }[];
  state: string;
  columns: readonly ReaderColumn[];
  offered?: OfferedChange;
  asking: boolean;
  runOff?: ReactNode;
  /** What testing this section takes; shown beside "Test this section". */
  runNote?: (buttons: ReactNode) => ReactNode;
  actions: ProblemScreenActions;
  notPeople: string;
  /** t/3982: the readers with no column, and whether one of their answers on this section was lost. */
  missing: readonly MissingReader[];
  /** The section's place in the draft, and how many it has. */
  section: { number: number; of: number };
}

/** What a column says when it has no reasons to show. */
function Unheard({ column, label, asking, actions }: { column: ReaderColumn; label: string; asking: boolean; actions: ProblemScreenActions }): ReactNode {
  if (column.state === 'why') return null;
  if (column.state === 'dropped') return <p className="dr-unheard">{NO_REASONS.dropped}</p>;
  const again = column.state === 'unread';
  return (
    <p className="dr-unheard">
      {NO_REASONS[again ? 'unread' : 'unasked']}{' '}
      <button type="button" className="dp-link" disabled={asking} aria-label={`${again ? 'Try again' : 'Ask for its reasons'}: ${label}`} onClick={actions.onAskReasons}>
        {again ? 'Try again' : 'Ask for its reasons'}
      </button>
    </p>
  );
}

const Verdict = ({ column }: { column: ReaderColumn }) =>
  column.state === 'dropped' ? null : <span className={`dr-verdict dr-verdict-${column.verdict}`}>{VERDICT_WORDS[column.verdict]}</span>;

const Reason = ({ row, column }: { row: ReasonRow; column: ReaderColumn & { state: 'why' } }) => {
  const text = row.of(column.why);
  return text ? <>{text}</> : <span className="dr-muted">{row.empty}</span>;
};

interface ReasonsProps {
  columns: readonly ReaderColumn[];
  label: (id: string) => string;
  asking: boolean;
  actions: ProblemScreenActions;
}

export function ReasonTable({ columns, label, asking, actions }: ReasonsProps) {
  return (
    <table className="dr-table">
      <thead>
        <tr>
          <td />
          {columns.map(c => <th key={c.camp} scope="col">{label(c.camp)}<Verdict column={c} /></th>)}
        </tr>
      </thead>
      <tbody>
        {REASON_ROWS.map((row, i) => (
          <tr key={row.key} className={i === 0 ? 'dr-first' : undefined}>
            <th scope="row">{row.label}{row.hint && <small>{row.hint}</small>}</th>
            {columns.length > 1 && rowIsEmpty(row, columns)
              ? <td colSpan={columns.length}><span className="dr-muted">{row.none}</span></td>
              : columns.map(c => {
                if (c.state === 'why') return <td key={c.camp}><Reason row={row} column={c} /></td>;
                // A reader with no reasons says so once, down its whole column.
                return i === 0 ? <td key={c.camp} rowSpan={REASON_ROWS.length}><Unheard column={c} label={label(c.camp)} asking={asking} actions={actions} /></td> : null;
              })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Under 640px: what each reader needs, together, so they can be compared; then one card each with the rest. */
export function ReasonCards({ columns, label, asking, actions }: ReasonsProps) {
  const [must, ...rest] = REASON_ROWS;
  return (
    <div className="dr-cards">
      <ul>
        {columns.map(c => (
          <li key={c.camp}>
            <strong>{label(c.camp)}</strong> <Verdict column={c} />
            {c.state === 'why' ? <p>{must.label}: <Reason row={must} column={c} /></p> : <Unheard column={c} label={label(c.camp)} asking={asking} actions={actions} />}
          </li>
        ))}
      </ul>
      {columns.map(c => c.state === 'why' && (
        <section key={c.camp}>
          <h3>{label(c.camp)}</h3>
          <dl>
            {rest.map(row => (
              <div key={row.key}>
                <dt>{row.label}{row.hint && <small> {row.hint}</small>}</dt>
                <dd><Reason row={row} column={c} /></dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

const ANSWERED: Record<DraftAnswer['kind'], string> = {
  changed: 'You changed this sentence. The change has not been tested.',
  kept: 'You kept this sentence as it is.',
  not_a_problem: 'You set this aside.',
};

interface ButtonsProps extends Pick<DraftProblemScreenProps, 'at' | 'of' | 'runOff' | 'actions'> {
  /** The author said they can't change this section. */
  fixed: boolean;
  answer: DraftAnswer | undefined;
  /** A change the readers have not read yet. */
  untested: boolean;
  save: (next: DraftAnswer | undefined) => void;
}

/** The row that stays at the bottom of the window. */
function Buttons({ at, of, runOff, actions, fixed, answer, untested, save }: ButtonsProps) {
  const keepFirst = fixed && !answer;
  return (
    <div className="dr-actions dr-pinned">
      <div className="dr-main">
      {keepFirst && <button type="button" className="btn btn-primary" onClick={() => save({ kind: 'kept' })}>Keep mine as it is</button>}
      {untested
        ? <button type="button" className="btn btn-primary" disabled={!!runOff} onClick={actions.onTest}>Test this section</button>
        : !keepFirst && <button type="button" className="btn btn-primary" onClick={() => actions.onWrite()}>Write my own answer</button>}
      </div>
      <div className="dr-rest">
      {keepFirst && <button type="button" className="btn" onClick={() => actions.onWrite()}>Write my own answer</button>}
      {answer && <button type="button" className="dp-link" onClick={() => save(undefined)}>{answer.kind === 'changed' ? 'Undo my change' : 'Undo'}</button>}
      {!answer && !fixed && <button type="button" className="dp-link" onClick={() => save({ kind: 'kept' })}>Keep mine as it is</button>}
      <button type="button" className="dp-link" onClick={actions.onReadDebate}>Read the debate</button>
      {at < of && <button type="button" className="dp-link" onClick={() => actions.onGo(1)}>Next problem</button>}
      {at > 1 && <button type="button" className="dp-link" onClick={() => actions.onGo(-1)}>Previous problem</button>}
      </div>
    </div>
  );
}

function Offered({ offered, label, onWrite }: { offered: OfferedChange; label: (id: string) => string; onWrite: (start?: string) => void }) {
  return (
    <div className="dr-offered">
      <p className="dr-label">One possible change, written by AI{offered.camp ? ` for the ${label(offered.camp)}` : ''}</p>
      {offered.fix.text?.trim() && <p>{offered.fix.text}</p>}
      {offered.fix.revised?.trim() ? (
        <>
          <p className="dr-label">With it, your words could read:</p>
          <blockquote>{offered.fix.revised}</blockquote>
          <button type="button" className="dp-link" onClick={() => onWrite(offered.fix.revised)}>Use this change</button>
        </>
      ) : <p className="dr-foot">This describes a change. The wording is yours to write.</p>}
    </div>
  );
}

const Answered = ({ answer }: { answer: DraftAnswer }) => (
  <div className="dr-answered">
    <p role="status"><strong>{ANSWERED[answer.kind]}</strong></p>
    {answer.kind === 'changed' && <blockquote>“{answer.text}”</blockquote>}
  </div>
);

/** The button row, with what a run sends and costs around it when one of the buttons starts a run. */
const RunRow = ({ runNote, children }: { runNote?: (buttons: ReactNode) => ReactNode; children: ReactNode }) => <>{runNote ? runNote(children) : children}</>;

/** Why the run buttons on this screen are off, when it has one that would run. */
function WhyOff({ runOff, untested, columns }: { runOff?: ReactNode; untested: boolean; columns: readonly ReaderColumn[] }) {
  const canAsk = columns.some(c => c.state === 'unasked' || c.state === 'unread');
  return runOff && (untested || canAsk) ? <div className="dr-next">{runOff}</div> : null;
}

/** t/3986: the quoted words, and on request the whole section the readers read with those words marked. */
function Quote({ part, quote, section, answer }: { part: DraftPart; quote: string; section: { number: number; of: number }; answer?: DraftAnswer }) {
  const changed = answer?.kind === 'changed' || (part.debated_text !== undefined && part.debated_text !== part.text);
  const [whole, setWhole] = useState(false);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => { if (whole) scrollWithin(mark.current, { block: 'center' }); }, [whole]);
  const text = part.debated_text ?? part.text;
  const at = text.indexOf(quote);
  const name = section.of === 1 ? 'Your draft' : `Section ${section.number}`;
  const heading = changed ? `${name} as the readers read it` : section.of === 1 ? 'Your draft, where it says this' : `${name}, where your draft says this`;
  return (
    <>
      <p className="dr-label">{whole ? heading : answer?.kind === 'changed' ? 'Your draft said' : 'Your draft says'}</p>
      {whole ? (
        <blockquote>{at < 0 || !quote ? text : <>{text.slice(0, at)}<mark ref={mark}>{quote}</mark>{text.slice(at + quote.length)}</>}</blockquote>
      ) : <blockquote><InDraft text={text} quote={quote} shown={`“${quote}”`} /></blockquote>}
      <button type="button" className="dp-link dr-back" aria-expanded={whole} onClick={() => setWhole(v => !v)}>
        {whole ? 'Hide the section' : 'Show the whole section'}
      </button>
    </>
  );
}

export function DraftProblemScreen({ part, problem, at, of, camps, state, columns, offered, asking, runOff, runNote, actions, notPeople, section, missing }: DraftProblemScreenProps) {
  const [refused, setRefused] = useState(false);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const answer = problem.answer;
  const save = (next: DraftAnswer | undefined) => setRefused(!actions.onAnswer(next));
  const untested = answer?.kind === 'changed' && part.debated_text !== part.text;
  return (
    <div className="dr-page dr-problem">
      <button type="button" className="dp-link dr-back" onClick={actions.onAll}>‹ All problems</button>
      <div className="dr-where">
        <p className="dr-state">{state} · Problem {at} of {of}</p>
        {at > 1 && <button type="button" className="dp-link" aria-label="Previous problem" onClick={() => actions.onGo(-1)}>Previous</button>}
        {at < of && <button type="button" className="dp-link" aria-label="Next problem" onClick={() => actions.onGo(1)}>Next</button>}
      </div>
      <h2>{problem.title}</h2>
      <div className="dr-card">
        <Quote part={part} quote={problem.quote} section={section} answer={answer} />
        {answer && <Answered answer={answer} />}
        <p className="dr-label">Below, each reader’s answer in its own words.</p>
        <ReasonTable columns={columns} label={label} asking={asking || !!runOff} actions={actions} />
        <ReasonCards columns={columns} label={label} asking={asking || !!runOff} actions={actions} />
        <MissingReaders missing={missing} label={label} />
        {asking && <p role="status" className="dr-muted">Asking the readers why…</p>}
        <WhyOff runOff={runOff} untested={untested} columns={columns} />
        <RunRow runNote={untested ? runNote : undefined}>
          <Buttons at={at} of={of} runOff={runOff} actions={actions} fixed={part.fixed === true} answer={answer} untested={untested} save={save} />
        </RunRow>
        <p className="dp-error" role="alert">{refused ? NOT_SAVED : ''}</p>
        {offered && !answer && <Offered offered={offered} label={label} onWrite={actions.onWrite} />}
      </div>
      <p className="dr-foot">{notPeople}</p>
    </div>
  );
}
