// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796 (spec 4.2, mock-ups 2-problem-*): one problem with the author's own sentence, and its two answers: change the text, or keep it and prepare a reply.
// Choosing a fix and adding it are separate steps. Nothing here says a problem is fixed: the card says what the author did.

import { useId, useState } from 'react';
import type { DraftAnswer, DraftFix } from '@lib/debate/draftTest/types';
import type { ProblemEntry } from './draftProblemsModel';

export interface ProblemActions {
  /** undefined clears the answer (undo, or bring back from Set aside). `false` = nothing was saved: the sentence is no longer in the part's text. */
  onAnswer: (partId: string, problemId: string, answer: DraftAnswer | undefined) => boolean | void;
  onShowArgument?: (entryIds: readonly string[]) => void;
}

type CampLabel = (id: string) => string;
const OWN = 'own';
const NO_OBJECTION = 'No debater objected; that is not a test of it.';

function FixOption({ fix, name, checked, onPick, campLabel }: { fix: DraftFix; name: string; checked: boolean; onPick: () => void; campLabel: CampLabel }) {
  return (
    <label className="dp-fix">
      <input type="radio" name={name} checked={checked} onChange={onPick} />
      <span className="dp-fix-body">
        <span className="dp-fix-text">{fix.text} <span className="dp-chip">{fix.ai_drafted ? 'AI suggestion, not argued in the debate' : 'From the debate'}</span></span>
        <span className="dp-fix-note">
          {fix.cost && <>Cost: {fix.cost.text} </>}
          {fix.objection ? `${campLabel(fix.objection.by)}'s objection: ${fix.objection.text}` : NO_OBJECTION}
        </span>
      </span>
    </label>
  );
}

function ChangeText({ entry, actions, campLabel }: { entry: ProblemEntry; actions: ProblemActions; campLabel: CampLabel }) {
  const { problem, part } = entry;
  const [pick, setPick] = useState<string | null>(null);
  const [text, setText] = useState(problem.quote);
  const name = useId();
  // t/3790: the box fills with the sentence as the chosen fix would leave it, when the engine wrote one; else with the author's own.
  const choose = (id: string) => { setPick(id); setText(problem.fixes.find(f => f.id === id)?.revised ?? problem.quote); };
  const add = () => actions.onAnswer(part.id, problem.id, { kind: 'changed', ...(pick && pick !== OWN ? { fix_id: pick } : {}), text });
  return (
    <>
      <fieldset className="dp-fixes">
        <legend>Ways to fix it</legend>
        {problem.fixes.map(f => <FixOption key={f.id} fix={f} name={name} checked={pick === f.id} onPick={() => choose(f.id)} campLabel={campLabel} />)}
        <label className="dp-fix"><input type="radio" name={name} checked={pick === OWN} onChange={() => choose(OWN)} /><span className="dp-fix-text">Write my own</span></label>
      </fieldset>
      {pick && (
        <label className="dp-edit">
          Your sentence. Edit it, then add it to your draft.
          <textarea value={text} rows={3} onChange={e => setText(e.target.value)} />
        </label>
      )}
      <button type="button" className="btn btn-primary btn-sm" disabled={!pick || !text.trim() || text === problem.quote} onClick={add}>Add to my draft</button>
    </>
  );
}

function PrepareReply({ entry, actions }: { entry: ProblemEntry; actions: ProblemActions }) {
  const { problem, part } = entry;
  const draft = problem.reply_draft;
  const [reply, setReply] = useState(problem.answer?.reply ?? draft?.text ?? '');
  const edited = !!draft && reply !== draft.text;
  return (
    <>
      <label className="dp-edit">
        <span>Your reply {draft && !edited && <span className="dp-chip">AI draft · edit before use</span>}</span>
        <textarea value={reply} rows={4} onChange={e => setReply(e.target.value)} />
      </label>
      {draft && <p className="dp-note"><strong>What {edited ? 'the AI draft' : 'this reply'} does not answer:</strong> {draft.does_not_answer}</p>}
      <button type="button" className="btn btn-primary btn-sm" disabled={!reply.trim()} onClick={() => actions.onAnswer(part.id, problem.id, { kind: 'kept', reply })}>Save this reply</button>
    </>
  );
}

/** The two answers as one switch. A part the author marked as fixed starts on the reply. */
function Answering({ entry, actions, campLabel }: { entry: ProblemEntry; actions: ProblemActions; campLabel: CampLabel }) {
  const [mode, setMode] = useState<'change' | 'keep'>(entry.part.fixed ? 'keep' : 'change');
  return (
    <>
      <div className="dp-switch" role="group" aria-label="How to answer">
        <button type="button" aria-pressed={mode === 'change'} onClick={() => setMode('change')}>Change the text</button>
        <button type="button" aria-pressed={mode === 'keep'} onClick={() => setMode('keep')}>Keep the text, prepare a reply</button>
      </div>
      {mode === 'change' ? <ChangeText entry={entry} actions={actions} campLabel={campLabel} /> : <PrepareReply entry={entry} actions={actions} />}
    </>
  );
}

function Answered({ entry, actions }: { entry: ProblemEntry; actions: ProblemActions }) {
  const { problem, part } = entry;
  const changed = problem.answer?.kind === 'changed';
  return (
    <div className="dp-answered">
      <p><strong>{changed ? 'Text changed' : 'Reply prepared'}</strong></p>
      <p className="dp-answered-text">{changed ? problem.answer?.text ?? 'You rewrote the passage.' : problem.answer?.reply}</p>
      {/* A rewritten passage is taken back on the problem's own page, where its words come back too. */}
      {!(changed && problem.answer?.text === undefined) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => actions.onAnswer(part.id, problem.id, undefined)}>Undo</button>}
    </div>
  );
}

export const NOT_SAVED = 'Not saved: that sentence is no longer in your draft, or it appears more than once.';

function ProblemDetail({ entry, actions: given, campLabel }: { entry: ProblemEntry; actions: ProblemActions; campLabel: CampLabel }) {
  const { problem, part } = entry;
  const [refused, setRefused] = useState(false);
  const actions: ProblemActions = { ...given, onAnswer: (...args) => { const saved = given.onAnswer(...args); setRefused(saved === false); return saved; } };
  const show = actions.onShowArgument;
  return (
    <>
      <p className="dp-label">Your text</p>
      <blockquote className="dp-quote">{problem.quote}</blockquote>
      <p>{problem.what}</p>
      <p className="dp-note">
        {problem.from_wording ? 'Noted by' : 'Raised by'} {problem.raised_by.map(campLabel).join(' and ')}.
        {show && <> <button type="button" className="dp-link" onClick={() => show(problem.entry_ids)}>Show the argument</button></>}
      </p>
      {problem.who && <p className="dp-note">Who might raise it: {problem.who.text} <span className="dp-chip">{problem.who.edited ? 'your wording' : "AI's reading"}</span></p>}
      {problem.answer ? <Answered entry={entry} actions={actions} /> : <Answering entry={entry} actions={actions} campLabel={campLabel} />}
      <p className="dp-error" role="alert">{refused ? NOT_SAVED : ''}</p>
      {problem.open_question && <p className="dp-note">Still to find out: {problem.open_question}</p>}
      {!problem.answer && <button type="button" className="btn btn-ghost btn-sm dp-aside" onClick={() => actions.onAnswer(part.id, problem.id, { kind: 'not_a_problem' })}>Not a problem</button>}
    </>
  );
}

export function ProblemCard({ entry, open, onOpen, actions, campLabel }: { entry: ProblemEntry; open: boolean; onOpen: () => void; actions: ProblemActions; campLabel: CampLabel }) {
  const titleId = useId();
  const { problem } = entry;
  const ways = problem.fixes.length;
  return (
    <article className="dp-card" aria-labelledby={titleId} tabIndex={-1} data-problem={`${entry.part.id}/${problem.id}`}>
      <p className="dp-label">Part {entry.partNumber} · Problem {entry.number} of {entry.of}{problem.from_wording && <> <span className="dp-chip">Found in the wording</span></>}{entry.textChanged && ' · Text changed since debated'}</p>
      <h4 id={titleId} className="dp-title">{problem.title}</h4>
      {open ? <ProblemDetail entry={entry} actions={actions} campLabel={campLabel} /> : (
        <>
          <p>{problem.what}</p>
          <button type="button" className="dp-link" aria-label={`Open: ${problem.title}`} onClick={onOpen}>
            {problem.answer ? (problem.answer.kind === 'changed' ? 'Open (text changed)' : 'Open (reply prepared)') : `Open (${ways === 1 ? '1 way' : `${ways} ways`} to fix it)`}
          </button>
        </>
      )}
    </article>
  );
}
