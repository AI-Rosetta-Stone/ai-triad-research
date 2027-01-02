// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3814, t/3964 (Design t/3951, s02 and s02b): the start of a test. The author checks how the draft was cut into sections before any AI reads it.
// Presentational: every change and "Start the test" go out as callbacks, so nothing is sent from here.

import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { DraftEstimate } from '@lib/debate/draftTest/estimate';
import { passageName } from '@lib/debate/draftTest/passageName';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { scrollWithin } from '../../utils/scrollWithin';
import { backOnAgenda, splitPieces } from './checkPartsModel';
import type { CallCounts } from './callCounts';
import { countWord } from './draftDebateModel';
import { costLine } from './draftEstimateWords';
import { keyLine, usually, type DraftRecipients } from './draftRunWords';
import './CheckParts.css';

export interface CheckPartsActions {
  /** `false` = nothing changed. */
  onJoin: (partId: string) => boolean | void;
  onSplit: (partId: string, offset: number) => boolean | void;
  onFixed: (partId: string, fixed: boolean) => void;
  onSetAgenda: (partIds: string[]) => void;
  onStart: () => void;
  onBack: () => void;
}

/** Above this many passages the screen says what joining saves. */
const MANY_PARTS = 8;
const DEBATED = 'Already debated, so it can’t be joined or split.';
export const NOT_CHANGED = 'That passage could not be changed.';
export const FIXED_LABEL = 'I can’t change this passage';
export const FIXED_NOTE = 'The critics can object, but won’t suggest new wording.';

interface CardProps {
  part: DraftPart;
  number: number;
  name: string;
  /** The only passage: no number, no joining, and it can't be left out. */
  only: boolean;
  leftOff: boolean;
  splitting: boolean;
  /** Every passage's text is shown; each can still be opened or closed on its own. */
  open: boolean;
  onSplitting: (on: boolean) => void;
  onSplit: (offset: number) => void;
  onFixed: (fixed: boolean) => void;
  onLeftOff: (leftOff: boolean) => void;
  /** Absent where this section and the next can't be joined. */
  onJoin?: () => void;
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

function Controls({ part, number, only, onSplitting, onJoin }: CardProps) {
  const canSplit = part.state === 'not_started' && splitPieces(part.text).length > 1;
  return (
    <div className="cp-controls">
      {canSplit && <button type="button" className="dp-link" aria-label={only ? 'Split in two' : `Split passage ${number} in two`} onClick={() => onSplitting(true)}>Split in two</button>}
      {onJoin && <button type="button" className="dp-link" aria-label={`Join passage ${number} with the next`} onClick={onJoin}>Join with next</button>}
    </div>
  );
}

function Fixed({ part, onFixed }: { part: DraftPart; onFixed: (fixed: boolean) => void }) {
  return (
    <div>
      <label className="cp-fix"><input type="checkbox" checked={!!part.fixed} onChange={e => onFixed(e.target.checked)} /> {FIXED_LABEL}</label>
      {part.fixed && <p className="cp-note">{FIXED_NOTE}</p>}
    </div>
  );
}

const words = (text: string): string => {
  const n = text.split(/\s+/).filter(Boolean).length;
  return `${n} ${n === 1 ? 'word' : 'words'}`;
};

/** The tick says whether the passage is tested. It is beside the fold, not inside its summary, so each is pressed on its own. */
function PartCard(props: CardProps) {
  const { part, number, name, only, leftOff, splitting } = props;
  return (
    <article className={`cp-card${leftOff ? ' cp-off' : ''}${splitting ? ' cp-splitting' : ''}`} aria-label={`Passage ${number}`} tabIndex={-1} data-part={number}>
      {(!only || leftOff) && (
        <div className="cp-head">
          {!only && <label className="cp-tick"><input type="checkbox" checked={!leftOff} aria-label={`Test passage ${number}: ${name}`} onChange={e => props.onLeftOff(!e.target.checked)} /> <strong>{name}</strong></label>}
          {leftOff && <span className="cp-chip">Left out of the test</span>}
        </div>
      )}
      {splitting
        ? <Splitter part={part} onSplit={props.onSplit} onCancel={() => props.onSplitting(false)} />
        : <>
            <details open={props.open}>
              <summary>{words(part.text)} · show the text</summary>
              <p className="cp-text">{part.text}</p>
            </details>
            <div className="cp-row">
              <Fixed part={part} onFixed={props.onFixed} />
              <Controls {...props} />
            </div>
            {part.state !== 'not_started' && <p className="cp-note">{DEBATED}</p>}
          </>}
    </article>
  );
}

/** Who receives the draft, by the model registry's company names (t/3809). `run: null` is the author's own Ollama server. */
export type { DraftRecipients };

/** Design's wording (t/3809#13). */
function sentTo({ run, check }: DraftRecipients): string {
  const first = run ?? 'your Ollama server';
  if (check && run === null) return `Starting sends your draft to ${first}, and to ${check} under its terms.`;
  if (check) return `Starting sends your draft to ${first} and ${check}, under their terms.`;
  return run === null ? `Starting sends your draft to ${first}.` : `Starting sends your draft to ${first}, under its terms.`;
}

/** Whose keys pay, as far as the run says (t/3951#9). */
function Footer({ anchor, passages, kept, recipients, sentBefore, calls, warnings = [], runOff, onBack, onStart }: { anchor: RefObject<HTMLDivElement | null>; warnings?: readonly string[]; runOff?: ReactNode; passages: number; kept: number; sentBefore: boolean; recipients: DraftRecipients; calls: CallCounts; onBack: () => void; onStart: () => void }) {
  return (
    <div className="cp-footer" ref={anchor} tabIndex={-1}>
      <p className="cp-todo"><strong>What to do now:</strong> start the test. You can stop it at any time.</p>
      {passages > MANY_PARTS && <p className="cp-note">Each passage you keep is debated separately. Joining short ones means fewer AI calls.</p>}
      {kept === 0 && <p className="cp-note">Keep at least one passage.</p>}
      {warnings.map(note => <p key={note} className="cp-note cp-warning"><span aria-hidden="true">⚠ </span>{note}</p>)}
      {runOff && <div className="cp-note">{runOff}</div>}
      <div className="cp-footer-buttons">
        <button type="button" className="btn btn-primary" disabled={kept === 0 || !!runOff} onClick={onStart}>Start the test</button>
        <button type="button" className="dp-link" onClick={onBack}>{sentBefore ? 'Back to the results' : 'Back to my debates'}</button>
      </div>
      <p className="cp-note">{sentTo(recipients)}</p>
      <p className="cp-note">{keyLine(recipients)} {usually(calls)}</p>
    </div>
  );
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export function CheckParts({ draft, sentBefore, fixedNote, readers, recipients, calls, estimate, warnings, runOff, actions }: {
  draft: DraftTest;
  /** The author is back from the results, so the draft has already gone to the AI. */
  sentBefore: boolean;
  /** What the author typed in "What is fixed"; shown here and nowhere else. */
  fixedNote?: string;
  /** How many AI readers this debate has. */
  readers: number;
  /** Who receives the draft on Start. */
  recipients: DraftRecipients;
  /** AI calls to test the passages kept (t/3795). */
  calls: CallCounts;
  /** t/4003: what those passages will cost. Absent, or without a price: no dollars are said. */
  estimate?: DraftEstimate;
  /** t/3871: why this reader may not run the draft. Set = Start is off and this line says why. */
  runOff?: ReactNode;
  /** t/3858: what the author must be told about who receives the draft, shown again above Start. */
  warnings?: readonly string[];
  actions: CheckPartsActions;
}) {
  const [splitting, setSplitting] = useState<string | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  const [said, setSaid] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const focusNext = useRef<number | null>(null);
  const { parts, agenda } = draft;
  const only = parts.length === 1;
  // After a join or split the passages are new: focus the resulting one.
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
  const skipToStart = () => {
    scrollWithin(footer.current, { block: 'nearest' });
    footer.current?.focus({ preventScroll: true });
  };
  const kept = parts.filter(p => agenda.includes(p.id)).length;
  const joinable = (i: number) => i + 1 < parts.length && parts[i].state === 'not_started' && parts[i + 1].state === 'not_started';
  return (
    <div className="cp-screen" ref={root}>
      {!sentBefore && <p className="cp-note">Step 2 of 2 · nothing has been sent yet</p>}
      <h2>{only ? 'Ready to test your draft' : 'Check what will be read'}</h2>
      <p>{only
        ? `${capital(countWord(readers))} AI critics are ready.`
        : `Your draft will be read in ${parts.length} passages, one at a time. A passage follows the draft’s own numbering where it has one. Unticking a passage leaves it out of the test, not out of your draft.`}</p>
      {kept > 0 && <p>Testing {only ? 'your draft' : `${kept} ${kept === 1 ? 'passage' : 'passages'}`} usually takes {usually(calls).replace(/^Usually /, '')} {costLine(estimate)}</p>}
      <div>
        <h3>What happens when you start</h3>
        <ol className="cp-steps">
          <li>Each critic reads {only ? 'your draft' : 'each passage'} on its own and says what it would object to.</li>
          <li>Where a critic objects, they debate it, for up to three rounds. You can watch.</li>
          <li>You get the problems, why each critic objects, and can read the whole debate.</li>
        </ol>
      </div>
      <p className="cp-said" role="status">{said}</p>
      <div className="cp-columns">
        {fixedNote?.trim() && (
          <aside className="cp-fixed">
            <h4>What you said is fixed</h4>
            <p className="cp-text">{fixedNote}</p>
            <p className="cp-note">Tick “{FIXED_LABEL}” on the passages this covers.</p>
          </aside>
        )}
        <div className="cp-list">
          {parts.length > MANY_PARTS && <p><button type="button" className="dp-link" onClick={skipToStart}>Skip to Start</button></p>}
          {!only && <p><button type="button" className="dp-link" onClick={() => setAllOpen(v => !v)}>{allOpen ? 'Hide' : 'Show'} the text of every passage</button></p>}
          {parts.map((part, i) => (
            <PartCard key={part.id} part={part} number={i + 1} name={passageName(parts, i)} only={only} leftOff={!agenda.includes(part.id)} splitting={splitting === part.id} open={allOpen}
              onSplitting={on => setSplitting(on ? part.id : null)}
              onSplit={offset => { setSplitting(null); changed(actions.onSplit(part.id, offset), i + 2, `Passage ${i + 1} split into passages ${i + 1} and ${i + 2}.`); }}
              onJoin={joinable(i) ? () => changed(actions.onJoin(part.id), i + 1, `Passages ${i + 1} and ${i + 2} joined.`) : undefined}
              onFixed={fixed => actions.onFixed(part.id, fixed)}
              onLeftOff={off => actions.onSetAgenda(off ? agenda.filter(id => id !== part.id) : backOnAgenda(agenda, parts.map(p => p.id), part.id))} />
          ))}
        </div>
      </div>
      <Footer anchor={footer} passages={parts.length} kept={kept} sentBefore={sentBefore} recipients={recipients} calls={calls} warnings={warnings} runOff={runOff} onBack={actions.onBack} onStart={actions.onStart} />
    </div>
  );
}
