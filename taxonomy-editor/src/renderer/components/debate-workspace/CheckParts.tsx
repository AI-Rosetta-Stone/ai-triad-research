// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3814 (Design's sketch, t/3814#3): the author checks how the draft was cut into parts before any AI reads it. Presentational: every change and
// "Continue" go out as callbacks, so nothing is sent from here.

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { scrollWithin } from '../../utils/scrollWithin';
import { backOnAgenda, splitPieces } from './checkPartsModel';
import { callsText, type CallCounts } from './callCounts';
import './CheckParts.css';

export interface CheckPartsActions {
  /** `false` = nothing changed. */
  onJoin: (partId: string) => boolean | void;
  onSplit: (partId: string, offset: number) => boolean | void;
  onFixed: (partId: string, fixed: boolean) => void;
  onSetAgenda: (partIds: string[]) => void;
  onContinue: () => void;
  onBack: () => void;
}

/** Above this many parts the screen says what joining saves. */
const MANY_PARTS = 8;
const DEBATED = 'Already debated, so it can’t be joined or split.';
export const NOT_CHANGED = 'That part could not be changed.';

interface CardProps {
  part: DraftPart;
  number: number;
  leftOff: boolean;
  splitting: boolean;
  onSplitting: (on: boolean) => void;
  onSplit: (offset: number) => void;
  onFixed: (fixed: boolean) => void;
  onLeftOff: (leftOff: boolean) => void;
}

function Splitter({ part, onSplit, onCancel }: { part: DraftPart; onSplit: (offset: number) => void; onCancel: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const pieces = splitPieces(part.text);
  return (
    <div onKeyDown={e => { if (e.key === 'Escape') onCancel(); }}>
      <p className="cp-note">Choose where the second part starts.</p>
      {pieces.map((piece, i) => (
        <Fragment key={piece.offset}>
          {i > 0 && <p className="cp-cut"><button ref={i === 1 ? first : undefined} type="button" className="btn btn-sm" aria-label={`Split here, before: ${piece.text}`} onClick={() => onSplit(piece.offset)}>Split here</button></p>}
          <p className="cp-text">{piece.text}</p>
        </Fragment>
      ))}
      <button type="button" className="btn btn-sm cp-cancel" onClick={onCancel}>Cancel</button>
    </div>
  );
}

function Controls({ part, number, leftOff, onSplitting, onFixed, onLeftOff }: CardProps) {
  const canSplit = splitPieces(part.text).length > 1;
  return (
    <div className="cp-controls">
      <label><input type="checkbox" checked={!!part.fixed} onChange={e => onFixed(e.target.checked)} /> Can’t change</label>
      <label><input type="checkbox" checked={leftOff} onChange={e => onLeftOff(e.target.checked)} /> Leave off the agenda</label>
      {part.state === 'not_started'
        ? (
          <>
            <button type="button" className="btn btn-sm" disabled={!canSplit} aria-label={`Split part ${number}`} onClick={() => onSplitting(true)}>Split</button>
            {!canSplit && <span className="cp-note">One sentence: nothing to split.</span>}
          </>
        )
        : <span className="cp-note">{DEBATED}</span>}
    </div>
  );
}

function PartCard(props: CardProps) {
  const { part, number, leftOff, splitting } = props;
  return (
    <article className={`cp-card${leftOff ? ' cp-off' : ''}${splitting ? ' cp-splitting' : ''}`} aria-label={`Part ${number}`} tabIndex={-1} data-part={number}>
      <div className="cp-head">
        <h4>{number}. {part.title}</h4>
        {splitting && <span className="cp-chip">Splitting</span>}
        {part.fixed && <span className="cp-chip">Can’t change</span>}
        {leftOff && <span className="cp-chip">Left off: not debated</span>}
      </div>
      {splitting
        ? <Splitter part={part} onSplit={props.onSplit} onCancel={() => props.onSplitting(false)} />
        : <><p className="cp-text">{part.text}</p><Controls {...props} /></>}
    </article>
  );
}

/** Who receives the draft, by the model registry's company names (t/3809). `run: null` is the author's own Ollama server. */
export interface DraftRecipients { run: string | null; check?: string }

/** Design's wording (t/3809#13). */
function sentTo({ run, check }: DraftRecipients): string {
  const first = run ?? 'your Ollama server';
  if (check && run === null) return `Continuing sends your draft to ${first}, and to ${check} under its terms.`;
  if (check) return `Continuing sends your draft to ${first} and ${check}, under their terms.`;
  return run === null ? `Continuing sends your draft to ${first}.` : `Continuing sends your draft to ${first}, under its terms.`;
}

function Footer({ parts, kept, recipients, sentBefore, calls, warnings = [], runOff, onBack, onContinue }: { warnings?: readonly string[]; runOff?: ReactNode; parts: number; kept: number; sentBefore: boolean; recipients: DraftRecipients; calls: CallCounts; onBack: () => void; onContinue: () => void }) {
  return (
    <div className="cp-footer">
      <div>
        <p><strong>{parts} {parts === 1 ? 'part' : 'parts'}: {kept} on the agenda, {parts - kept} left off.</strong></p>
        {parts > MANY_PARTS && <p className="cp-note">Each part you keep is debated separately. Joining short ones means fewer AI calls.</p>}
        <p className="cp-note">The first look takes {callsText(calls)}.</p>
        <p className="cp-note">{sentTo(recipients)}</p>
        {kept === 0 && <p className="cp-note">Keep at least one part.</p>}
        {warnings.map(note => <p key={note} className="cp-note cp-warning"><span aria-hidden="true">⚠ </span>{note}</p>)}
        {runOff && <div className="cp-note">{runOff}</div>}
      </div>
      <div className="cp-footer-buttons">
        <button type="button" className="btn" onClick={onBack}>{sentBefore ? 'Back to the agenda' : 'Back to my debates'}</button>
        <button type="button" className="btn btn-primary" disabled={kept === 0 || !!runOff} onClick={onContinue}>Continue to the first look</button>
      </div>
    </div>
  );
}

export function CheckParts({ draft, sentBefore, fixedNote, recipients, calls, warnings, runOff, actions }: {
  draft: DraftTest;
  /** The author is back from the agenda, so the draft has already gone to the AI. */
  sentBefore: boolean;
  /** What the author typed in "What is fixed"; shown here and nowhere else. */
  fixedNote?: string;
  /** Who receives the draft on Continue. */
  recipients: DraftRecipients;
  /** AI calls for the first look, counted apart from the debates (t/3795). */
  calls: CallCounts;
  /** t/3871: why this reader may not run the draft. Set = Continue is off and this line says why. */
  runOff?: ReactNode;
  /** t/3858: what the author must be told about who receives the draft, shown again above Continue. */
  warnings?: readonly string[];
  actions: CheckPartsActions;
}) {
  const [splitting, setSplitting] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<number | null>(null);
  const { parts, agenda } = draft;
  // After a join or split the parts are new: focus the resulting one.
  useEffect(() => {
    if (focusNext.current === null) return;
    const card = root.current?.querySelector<HTMLElement>(`[data-part="${focusNext.current}"]`);
    scrollWithin(card, { block: 'nearest' });
    card?.focus({ preventScroll: true });
    focusNext.current = null;
  }, [parts]);
  const changed = (result: boolean | void, focus: number, done: string) => {
    if (result === false) { setSaid(NOT_CHANGED); return; }
    focusNext.current = focus;
    setSaid(done);
  };
  return (
    <div className="cp-screen" ref={root}>
      <h3>Check the parts</h3>
      <p>{!sentBefore && <><strong>Nothing has been sent to the AI yet.</strong> </>}This is your draft, word for word, cut into {parts.length} {parts.length === 1 ? 'part' : 'parts'}. Fix any cut that is wrong.</p>
      <p className="cp-said" role="status">{said}</p>
      <div className="cp-columns">
        {fixedNote?.trim() && (
          <aside className="cp-fixed">
            <h4>What you said is fixed</h4>
            <p className="cp-text">{fixedNote}</p>
            <p className="cp-note">Tick “Can’t change” on the parts this covers. Debaters may still object to them, but are asked not to propose new wording.</p>
          </aside>
        )}
        <div className="cp-list">
          {parts.map((part, i) => (
            <Fragment key={part.id}>
              {i > 0 && part.state === 'not_started' && parts[i - 1].state === 'not_started' && (
                <button type="button" className="btn btn-sm cp-join" onClick={() => changed(actions.onJoin(parts[i - 1].id), i, `Parts ${i} and ${i + 1} joined.`)}>Join parts {i} and {i + 1}</button>
              )}
              <PartCard part={part} number={i + 1} leftOff={!agenda.includes(part.id)} splitting={splitting === part.id}
                onSplitting={on => setSplitting(on ? part.id : null)}
                onSplit={offset => { setSplitting(null); changed(actions.onSplit(part.id, offset), i + 2, `Part ${i + 1} split into parts ${i + 1} and ${i + 2}.`); }}
                onFixed={fixed => actions.onFixed(part.id, fixed)}
                onLeftOff={off => actions.onSetAgenda(off ? agenda.filter(id => id !== part.id) : backOnAgenda(agenda, parts.map(p => p.id), part.id))} />
            </Fragment>
          ))}
        </div>
      </div>
      <Footer parts={parts.length} kept={parts.filter(p => agenda.includes(p.id)).length} sentBefore={sentBefore} recipients={recipients} calls={calls} warnings={warnings} runOff={runOff} onBack={actions.onBack} onContinue={actions.onContinue} />
    </div>
  );
}
