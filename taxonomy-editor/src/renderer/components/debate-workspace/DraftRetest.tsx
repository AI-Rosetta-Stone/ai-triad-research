// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r4 and r6): a section read again after the author changed it: what each reader says now. It never says a problem is
// gone, solved or new, since the app cannot tell.

import { useState, type ReactNode } from 'react';
import type { DraftProblem } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { countWord } from './draftDebateModel';
import { DraftCriticCards } from './DraftCriticCards';
import { criticCards } from './draftCardsModel';
import { NO_REASONS, VERDICT_WORDS, asksForChange, readerColumns, retestHeadline, type ReaderNow, type Retest } from './draftProblemScreenModel';

export interface DraftRetestProps {
  retest: Retest;
  camps: readonly { id: string; label: string }[];
  transcript: readonly TranscriptEntry[];
  label: (id: string) => string;
  asking: boolean;
  /** Why this reader may not run the draft: asking for reasons is an AI call. */
  runOff?: ReactNode;
  actions: {
    /** Opens the editor: on a problem of the new list, or on the whole section when it has none. */
    onWrite: (problemId?: string) => void;
    onKeep: () => void;
    /** `false` = the change could not be taken back. */
    onUndo?: () => boolean;
    onAskReasons: () => void;
    onReadDebate: () => void;
  };
  notPeople: string;
}

function Quiet({ reader, label }: { reader: ReaderNow; label: string }) {
  let now = reader.objectedBefore ? 'No objection now' : 'No objection, as before';
  if (reader.now === 'unheard') now = 'Gave no usable answer';
  return (
    <div className="dr-card">
      <p><strong>{label}</strong> · {now}</p>
      {reader.now === 'none' && reader.asked.length > 0 && (
        <div>
          <p className="dr-label">It had asked that any change meet this:</p>
          {reader.asked.map(must => <p key={must}>{must}</p>)}
        </div>
      )}
    </div>
  );
}

/** One problem listed before the change, folded to its title. */
function Before({ problem, transcript, part, label }: { problem: DraftProblem; transcript: readonly TranscriptEntry[]; part: Retest['part']; label: (id: string) => string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="dr-card">
      <div className="dr-actions">
        <strong>Before your change: {problem.title}</strong>
        <button type="button" className="dp-link" aria-label={`${open ? 'Hide' : 'Look again'}: ${problem.title}`} aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Hide' : 'Look again'}</button>
      </div>
      {open && (
        <div>
          <blockquote>“{problem.quote}”</blockquote>
          {readerColumns({ ...part, problems: [problem] }, problem, transcript).map(c => (
            <p key={c.camp}><strong>{label(c.camp)}:</strong> {c.state === 'why' ? (c.why.must_achieve ?? 'It stated nothing a change has to achieve.') : NO_REASONS[c.state]}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export function DraftRetest({ retest, camps, transcript, label, asking, runOff, actions, notPeople }: DraftRetestProps) {
  const [refused, setRefused] = useState(false);
  const { part, before, readers } = retest;
  const problems = (part.problems ?? []).filter(p => !p.from_wording);
  // One that agreed when asked has its card and reasons under that problem too (t/3995).
  const listed = new Set(problems.flatMap(p => [...p.raised_by, ...Object.keys(p.stand ?? {}).filter(id => p.stand?.[id] !== 'none')]));
  return (
    <div className="dr-page">
      <p className="dr-state">Tested again. {countWord(readers.length).replace(/^./, c => c.toUpperCase())} AI critics read this passage with your new wording.</p>
      <h2>{retestHeadline(readers)}</h2>
      <p>This is what each critic says about the passage now.</p>
      <p className="dr-foot">A critic can answer differently even when nothing changed.</p>
      {before.problems.filter(p => !p.from_wording).map(problem => <Before key={problem.id} problem={problem} part={part} transcript={transcript} label={label} />)}
      {readers.filter(r => !asksForChange(r)).map(r => <Quiet key={r.camp} reader={r} label={label(r.camp)} />)}
      {readers.filter(r => asksForChange(r) && !listed.has(r.camp)).map(r => (
        <div className="dr-card" key={r.camp}>
          <p><strong>{label(r.camp)}</strong> · {VERDICT_WORDS[r.now as 'objection' | 'condition']}</p>
          <p className="dr-muted">No listed problem says why.</p>
        </div>
      ))}
      {problems.map(problem => {
        const columns = readerColumns(part, problem, transcript);
        return (
          <div className="dr-card" key={problem.id}>
            <h3>{problem.title}</h3>
            <p className="dr-label">Your draft says</p>
            <blockquote>“{problem.quote}”</blockquote>
            <DraftCriticCards cards={criticCards(part, problem, camps, transcript)} label={label} asking={asking || !!runOff} onAskReasons={actions.onAskReasons} />
            {runOff && columns.some(c => c.state === 'unasked' || c.state === 'unread') && <div className="dr-next">{runOff}</div>}
            <button type="button" className={problems.length > 1 ? 'btn dr-own' : 'btn btn-primary dr-own'} onClick={() => actions.onWrite(problem.id)}>Change my wording</button>
          </div>
        );
      })}
      <div className="dr-actions">
        {problems.length === 0 && <button type="button" className="btn btn-primary" onClick={() => actions.onWrite()}>Change it again</button>}
        <button type="button" className="dp-link" onClick={actions.onKeep}>Keep this wording</button>
        {actions.onUndo && <button type="button" className="dp-link" onClick={() => setRefused(!actions.onUndo!())}>Undo my change</button>}
        <button type="button" className="dp-link" onClick={actions.onReadDebate}>Read the debate</button>
      </div>
      <p className="dp-error" role="alert">{refused ? 'Not undone: a later change to this passage is in the way.' : ''}</p>
      <p className="dr-foot">{notPeople}</p>
    </div>
  );
}
