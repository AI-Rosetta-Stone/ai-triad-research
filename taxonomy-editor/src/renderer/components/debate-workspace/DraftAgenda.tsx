// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797 (spec 4.2, mock-up 1-agenda-part-way): the draft's parts in the author's order, each with its state and its run button.
// The number of AI calls shows before every run (t/3770#6). Reordering needs no dragging. Presentational: the store actions come in as callbacks.

import { useMemo, type ReactNode } from 'react';
import { draftFurtherCounts } from '@lib/debate/draftTest/callCount';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { agendaViewOf, type AgendaLine, type Camp } from './draftAgendaModel';
import { DraftingNotes } from './DraftingNotes';
import { shortCallsText, type CallCounts } from './callCounts';
import { isWarningLine, shortfallOf } from './draftProblemsModel';
import './DraftAgenda.css';

export interface AgendaActions {
  /** The whole new order; a part left out is taken off the agenda. */
  onSetAgenda: (partIds: string[]) => void;
  onDebatePart: (partId: string) => void;
  onDebateAll: () => void;
  onStop: () => void;
  onShowProblems: (partId: string) => void;
  /** Back to the check-the-parts step, where parts are grouped (t/3814). */
  onCheckParts?: () => void;
}

/** t/3874: one more round on a finished part with something still open. */
export interface FurtherDebate {
  can: (partId: string) => boolean;
  calls: CallCounts;
  onRun: (partId: string) => void;
}

interface Shared {
  further?: FurtherDebate;
  campLabel: (id: string) => string;
  actions: AgendaActions;
  /** AI calls for debating these parts, from the engine's counts (t/3795). */
  callsFor: (partIds: readonly string[]) => CallCounts;
  /** A run of this debate is in progress: only one at a time. */
  busy: boolean;
  activity: string | null;
  /** t/3871: why this reader may not run the draft. Set = no run button works, and this line says why. */
  runOff?: ReactNode;
}

/** Above this the agenda says what debating everything would take (t/3778#17). */
const MANY_PARTS = 8;

/** t/3871: the debate stands but its list does not. Only for a part the store will not debate again (draftRunSlice). */
const listCanBeRedone = (part: DraftPart): boolean =>
  shortfallOf(part) !== null && part.debated_text === part.text && (part.debated_fixed === true) === (part.fixed === true);

/** What this part's run button would do, or `null` for none. */
function runOf({ part, textChanged }: AgendaLine, { callsFor, actions, further }: Shared): { label: string; calls: CallCounts; run: (partId: string) => void; note?: string } | null {
  const whole = (label: string) => ({ label, calls: callsFor([part.id]), run: actions.onDebatePart });
  if (part.state !== 'done') return whole('Debate this part');
  if (textChanged) return whole('Debate again');
  if (listCanBeRedone(part)) return { label: 'Redo the problem list', calls: draftFurtherCounts(0), run: actions.onDebatePart, note: 'This doesn’t run the debate again.' };
  return further?.can(part.id) ? { label: 'Debate this further', calls: further.calls, run: further.onRun } : null;
}

function RunPart({ line, ...shared }: { line: AgendaLine } & Shared) {
  const offer = runOf(line, shared);
  if (!offer) return null;
  return (
    <span className="da-run">
      <span className="da-calls">{shortCallsText(offer.calls)}</span>
      <button type="button" className="btn btn-sm" disabled={shared.busy || !!shared.runOff} aria-label={`${offer.label}: Part ${line.number}`} onClick={() => offer.run(line.part.id)}>{offer.label}</button>
      {offer.note && <span className="da-calls da-run-note">{offer.note}</span>}
    </span>
  );
}

function Line({ line, order, index, ...shared }: { line: AgendaLine; order: readonly string[]; index: number } & Shared) {
  const { part, number } = line;
  const { actions, activity } = shared;
  const move = (by: -1 | 1) => {
    const next = [...order];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    actions.onSetAgenda(next);
  };
  return (
    <li className="da-part">
      <p className="da-title"><strong>Part {number}.</strong> {part.title}{part.fixed && <span className="da-fixed">Marked as fixed</span>}</p>
      <Status line={line} activity={part.state === 'running' ? activity : null} />
      <div className="da-controls">
        <button type="button" className="da-icon" aria-label={`Move Part ${number} up`} disabled={index === 0} onClick={() => move(-1)}>↑</button>
        <button type="button" className="da-icon" aria-label={`Move Part ${number} down`} disabled={index === order.length - 1} onClick={() => move(1)}>↓</button>
        {part.state !== 'running' && <button type="button" className="da-link" aria-label={`Take Part ${number} off the agenda`} onClick={() => actions.onSetAgenda(order.filter(id => id !== part.id))}>Take off</button>}
        {part.state === 'done' && line.problems > 0 && <button type="button" className="da-link" aria-label={`Show the problems of Part ${number}`} onClick={() => actions.onShowProblems(part.id)}>Show {line.problems === 1 ? 'it' : 'them'}</button>}
        {part.state === 'running'
          ? <button type="button" className="btn btn-sm da-run" aria-label={`Stop: Part ${number}`} onClick={actions.onStop}>Stop</button>
          : <RunPart line={line} {...shared} />}
      </div>
      <DraftingNotes part={part} campLabel={shared.campLabel} />
    </li>
  );
}

function Status({ line, activity }: { line: AgendaLine; activity?: string | null }) {
  return (
    <>
      <p className="da-status">{line.status}{activity ? ` · ${activity}` : ''}</p>
      {line.reading.length > 0 && <p className="da-status">{line.reading.map((r, i) => <span key={i} className={isWarningLine(r) ? 'da-reading dp-warning' : 'da-reading'}>{r}</span>)}</p>}
    </>
  );
}

export function DraftAgenda({ draft, camps, ...props }: { draft: DraftTest; camps: readonly Camp[] } & Omit<Shared, 'campLabel'>) {
  const shared: Shared = { ...props, campLabel: id => camps.find(c => c.id === id)?.label ?? id };
  const view = useMemo(() => agendaViewOf(draft, camps), [draft, camps]);
  const order = view.onAgenda.map(l => l.part.id);
  const waiting = view.notStarted.length;
  const whole = shared.callsFor(order);
  const hasRetries = whole.ceiling > whole.most;
  return (
    <section className="da" aria-label="Your agenda">
      <h3 className="da-head">Your agenda</h3>
      {shared.runOff && <div className="da-status">{shared.runOff}</div>}
      {hasRetries && <p className="da-status">&lsquo;At most&rsquo; counts replies that have to be asked for again.</p>}
      {view.onAgenda.length > MANY_PARTS && (
        <p className="da-status">All {view.onAgenda.length} parts: {shortCallsText(whole)}. You can group related parts.{shared.actions.onCheckParts && <button type="button" className="da-link da-link-own" onClick={shared.actions.onCheckParts}>Check the parts</button>}</p>
      )}
      {waiting > 0 && (
        <div className="da-all">
          <button type="button" className="btn btn-sm" disabled={shared.busy || !!shared.runOff} onClick={shared.actions.onDebateAll}>Run the {waiting} not started</button>
          <span className="da-calls">{shortCallsText(shared.callsFor(view.notStarted))}</span>
        </div>
      )}
      {shared.busy && <p className="da-status">One run at a time: the other buttons return when this one ends or you stop it.</p>}
      <ol className="da-list">
        {view.onAgenda.map((l, i) => <Line key={l.part.id} line={l} index={i} order={order} {...shared} />)}
      </ol>
      {view.takenOff.length > 0 && (
        <>
          <h4 className="da-head">Taken off the agenda</h4>
          <ul className="da-list">
            {view.takenOff.map(l => (
              <li key={l.part.id} className="da-part">
                <p className="da-title"><strong>Part {l.number}.</strong> {l.part.title}</p>
                <Status line={l} />
                <div className="da-controls">
                  <button type="button" className="da-link" aria-label={`Add Part ${l.number} to the agenda`} onClick={() => shared.actions.onSetAgenda([...order, l.part.id])}>Add to agenda</button>
                </div>
                <DraftingNotes part={l.part} campLabel={shared.campLabel} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
