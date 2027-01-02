// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1, r3 and r5): what the readers raised: the overview, one problem with each reader's reasons, and the author's own
// answer to it. Presentational: everything that saves or runs comes in as a callback.

import { useState, type ReactNode } from 'react';
import type { DraftAnswer, DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { countWord, numberedProblems } from './draftDebateModel';
import { NOT_SAVED } from './ProblemCard';
import { DraftProblemScreen, Fixes } from './DraftProblemScreen';
import { criticCards, needsOf } from './draftCardsModel';
import { quotesOf, samePointAt } from './draftJoinedModel';
import { passageName, wordingNotes, earlierWording } from './draftListModel';
import { wordsIn } from '@lib/debate/draftTest/quote';
import { isHardWrapped, joinWrapped } from './draftReflow';
import { DraftRetest } from './DraftRetest';
import { DraftFinish } from './DraftFinish';
import { DraftMarked } from './DraftMarked';
import { DraftProblemList } from './DraftProblemList';
import { DraftNoObjection, DraftUnfinished, NOT_FINISHED, readSoFar, type ReaderInfo } from './DraftOutcome';
import { offeredChanges, noObjection, retestOf } from './draftProblemScreenModel';
import { InDraft } from './DraftWords';
import './DraftResults.css';

export type ResultsView = { name: 'overview' } | { name: 'finish' } | { name: 'draft' } | { name: 'problem'; at: number } | { name: 'answer'; at: number; start?: string }
  | { name: 'retest'; partId: string }
  /** The whole section's text, when it has no problem to answer. */
  | { name: 'section'; partId: string };

export interface ResultsActions {
  /** `false` = nothing was saved. `undefined` removes the answer. */
  onAnswer: (partId: string, problemId: string, answer: DraftAnswer | undefined) => boolean;
  onTest: (partId: string) => void;
  /** The whole passage rewritten as the answer to a problem. `false` = nothing was saved. */
  onAnswerPassage: (partId: string, problemId: string, text: string) => boolean;
  /** `false` = nothing was saved. */
  onEditSection: (partId: string, text: string) => boolean;
  /** Debates what is left of the agenda. */
  onTestRest: () => void;
  /** Takes back the section's newest change. `false` = it could not be. */
  onUndo: (changeId: string) => boolean;
  onAskReasons: (partId: string) => void;
  onReadDebate: () => void;
  /** The agenda, the table and its exports. */
  onShowTable: () => void;
  onClose: () => void;
}

export interface DraftResultsProps {
  draft: DraftTest;
  title: string;
  transcript: readonly TranscriptEntry[];
  camps: readonly ReaderInfo[];
  view: ResultsView;
  onView: (view: ResultsView) => void;
  /** Said wherever a run starts: warnings, keys and AI calls for testing these parts. */
  runNote: (draft: DraftTest, partIds: readonly string[], buttons: ReactNode, lead?: string) => ReactNode;
  /** Readers are being asked for their reasons. */
  asking: boolean;
  runOff?: ReactNode;
  actions: ResultsActions;
}

const NOT_PEOPLE = 'These are AI critics, not people. Their reasons are what they say, and may not be why a person would object.';

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export const stateLine = (readers: number): string =>
  `Finished. ${capital(countWord(readers))} AI ${readers === 1 ? 'critic' : 'critics'} read your draft and argued about it.`;

export const NOT_PUT_IN = 'The quoted words are no longer in your text, so the suggestion was not put in. It is still below.';

/** r3: the author's own words in place of the sentence, with what each reader asked of any change beside them. */
function Answer({ draft, transcript, camps, view, onView, runNote, runOff, actions }: DraftResultsProps & { view: { name: 'answer'; at: number; start?: string } }) {
  const problems = numberedProblems(draft);
  const { part, problem } = [...problems, ...wordingNotes(draft)][view.at];
  // A suggested change is put in place of the quoted words; everything else is the author's passage as it stands.
  const withChange = (into: string, revised: string): string | undefined => {
    const held = wordsIn(into, problem.quote);
    return held === undefined ? undefined : into.replace(held, () => revised);
  };
  const [text, setText] = useState(() => (view.start && withChange(part.text, view.start)) || part.text);
  const [missed, setMissed] = useState(() => !!view.start && withChange(part.text, view.start) === undefined);
  const [refused, setRefused] = useState(false);
  const use = (revised: string) => {
    const next = withChange(text, revised);
    setMissed(next === undefined);
    if (next !== undefined) { setText(next); setRefused(false); }
  };
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const asked = problem.from_wording ? [] : needsOf(criticCards(part, problem, camps, transcript));
  const fixes = problem.from_wording ? [] : offeredChanges(problem, transcript);
  const edited = { ...draft, parts: draft.parts.map(p => (p.id === part.id ? { ...p, text: `${p.text} ` } : p)) };
  const back = () => onView({ name: 'problem', at: view.at });
  const save = (test: boolean) => {
    if (!actions.onAnswerPassage(part.id, problem.id, text)) { setRefused(true); return; }
    if (!test) { back(); return; }
    onView({ name: 'retest', partId: part.id });
    actions.onTest(part.id);
  };
  const unchanged = !text.trim() || text === part.text;

  return (
    <div className="dr-page">
      <p className="dr-state">{passageName(draft, part)}</p>
      <h2>Change my wording</h2>
      <p>The problem: {problem.title}. Nothing is sent until you choose to test it.</p>
      <div className="dr-card">
        <p className="dr-label">The words objected to</p>
        {quotesOf(problem).map(quote => <blockquote key={quote}><InDraft text={part.debated_text ?? part.text} quote={quote} shown={`“${isHardWrapped(part.text) ? joinWrapped(quote) : quote}”`} /></blockquote>)}
        <label className="dr-edit">
          <span className="dr-label">{passageName(draft, part)}, your words</span>
          <textarea rows={10} value={text} onChange={e => { setText(e.target.value); setRefused(false); setMissed(false); }} />
        </label>
        <p className="dr-warning-line" role="status">{missed ? NOT_PUT_IN : ''}</p>
        {asked.length > 0 && (
          <>
            <p className="dr-label">What your new words need to do</p>
            {asked.map(a => <p key={a.camp}><strong>{label(a.camp)}:</strong> {a.must}</p>)}
          </>
        )}
        {runNote(edited, [part.id], (
          <div className="dr-actions dr-rule">
            <button type="button" className="btn btn-primary" disabled={unchanged || !!runOff} onClick={() => save(true)}>Test my new wording</button>
            <button type="button" className="dp-link" disabled={unchanged} onClick={() => save(false)}>Save without testing</button>
            <button type="button" className="dp-link" onClick={back}>Cancel</button>
          </div>
        ), `The ${countWord(camps.length)} critics read this passage again. `)}
        {runOff && <div className="dr-next">{runOff}</div>}
        <p className="dp-error" role="alert">{refused ? NOT_SAVED : ''}</p>
        <p className="dr-foot">We have not checked whether other passages need the same change.</p>
      </div>
      {fixes.length > 0 && <Fixes fixes={fixes} label={label} onWrite={start => start && use(start)} />}
    </div>
  );
}

/** The section's whole text, once no problem is left to hang a sentence on. */
function SectionEditor(props: DraftResultsProps & { partId: string }) {
  const { draft, camps, partId, onView, runNote, runOff, actions } = props;
  const part = draft.parts.find(p => p.id === partId)!;
  const [text, setText] = useState(part.text);
  const [refused, setRefused] = useState(false);
  const edited = { ...draft, parts: draft.parts.map(p => (p.id === part.id ? { ...p, text: `${p.text} ` } : p)) };
  const back = () => onView(retestOf(part, camps.map(c => c.id), props.transcript) ? { name: 'retest', partId } : { name: 'overview' });
  // A passage that already differs from what the critics read can be tested as it is.
  const stale = part.state === 'done' && part.debated_text !== undefined && part.debated_text !== part.text && text === part.text;
  const save = (test: boolean) => {
    if (!(test && stale) && !actions.onEditSection(partId, text)) { setRefused(true); return; }
    if (!test) { onView({ name: 'overview' }); return; }
    onView({ name: 'retest', partId });
    actions.onTest(partId);
  };
  const unchanged = !text.trim() || text === part.text;
  return (
    <div className="dr-page">
      <h2>Change this passage</h2>
      <p>Nothing is sent until you choose to test it.</p>
      <div className="dr-card">
        <label className="dr-edit">
          <span className="dr-label">Your passage</span>
          <textarea rows={8} value={text} onChange={e => { setText(e.target.value); setRefused(false); }} />
        </label>
        {runNote(edited, [part.id], (
          <div className="dr-actions dr-rule">
            <button type="button" className="btn btn-primary" disabled={(unchanged && !stale) || !!runOff} onClick={() => save(true)}>{stale ? 'Test this passage' : 'Save and test this passage'}</button>
            <button type="button" className="dp-link" disabled={unchanged} onClick={() => save(false)}>Save without testing</button>
            <button type="button" className="dp-link" onClick={back}>Cancel</button>
          </div>
        ), `The ${countWord(camps.length)} critics read this passage again. `)}
        {runOff && <div className="dr-next">{runOff}</div>}
        <p className="dp-error" role="alert">{refused ? 'Not saved: the passage cannot be left empty.' : ''}</p>
      </div>
    </div>
  );
}

/** r4 and r6, for the section in view; anything else once it is no longer a retest. */
function Retested(props: DraftResultsProps & { partId: string }) {
  const { draft, transcript, camps, partId, onView, actions, asking, runOff } = props;
  const part = draft.parts.find(p => p.id === partId);
  const retest = part && retestOf(part, camps.map(c => c.id), transcript);
  if (!retest) return <Home {...props} />;
  const newest = [...(draft.changes ?? [])].reverse().find(c => c.part_id === partId);
  const numbered = numberedProblems(draft);
  return (
    <DraftRetest
      retest={retest} camps={camps} transcript={transcript} asking={asking} runOff={runOff} label={id => camps.find(c => c.id === id)?.label ?? id} notPeople={NOT_PEOPLE}
      actions={{
        onWrite: problemId => onView(problemId
          ? { name: 'answer', at: numbered.findIndex(p => p.part.id === partId && p.problem.id === problemId) }
          : { name: 'section', partId }),
        onKeep: () => onView({ name: 'overview' }),
        ...(newest ? { onUndo: () => { const done = actions.onUndo(newest.id); if (done) onView({ name: 'overview' }); return done; } } : {}),
        onAskReasons: () => actions.onAskReasons(partId),
        onReadDebate: actions.onReadDebate,
      }}
    />
  );
}

/** Where a changed passage is tested: the problem the author answered by changing it, else the passage's editor. */
function changedAt(draft: DraftTest, partId: string): ResultsView {
  const at = numberedProblems(draft).findIndex(p => p.part.id === partId && p.problem.answer?.kind === 'changed');
  return at >= 0 ? { name: 'problem', at } : { name: 'section', partId };
}

/** Why this problem's rewrite can't be taken back yet: a later change to the same passage stands on top of it. */
function undoBlocked(draft: DraftTest, part: DraftPart, problem: DraftProblem): string | undefined {
  if (problem.answer?.kind !== 'changed' || problem.answer.text !== undefined) return undefined;
  const newest = [...(draft.changes ?? [])].reverse().find(c => c.part_id === part.id);
  if (!newest || newest.problem_id === problem.id) return undefined;
  const at = numberedProblems(draft).findIndex(p => p.part.id === part.id && p.problem.id === newest.problem_id);
  return `A later change to this passage has to be undone first${at >= 0 ? `: the one for problem ${at + 1}` : ''}.`;
}

/** What the results open on: what is left to read, that nobody objected, or the problems. */
function Home(props: DraftResultsProps) {
  const { draft, title, transcript, camps, onView, runNote, runOff, actions } = props;
  if (draft.agenda.some(id => draft.parts.find(p => p.id === id)?.state !== 'done')) {
    return (
      <DraftUnfinished
        draft={draft} transcript={transcript} camps={camps} runNote={runNote} runOff={runOff}
        onOpen={at => onView({ name: 'problem', at })} onTestRest={actions.onTestRest}
        onTest={partId => { onView({ name: 'retest', partId }); actions.onTest(partId); }}
        onReadDebate={draft.parts.some(p => p.entry_ids.length > 0) ? actions.onReadDebate : undefined}
        onShowTable={actions.onShowTable} onClose={actions.onClose}
      />
    );
  }
  if (numberedProblems(draft).length === 0 && noObjection(draft, camps.map(c => c.id), transcript)) {
    return <DraftNoObjection draft={draft} title={title} transcript={transcript} camps={camps} onEdit={partId => onView({ name: 'section', partId })} onClose={actions.onClose} />;
  }
  return (
    <DraftProblemList
      draft={draft} transcript={transcript} camps={camps} notPeople={NOT_PEOPLE}
      onOpen={at => onView({ name: 'problem', at })} onRetest={partId => onView({ name: 'retest', partId })}
      onChanged={partId => onView(changedAt(draft, partId))}
      onReadDebate={actions.onReadDebate} onFinish={() => onView({ name: 'finish' })} onShowDraft={() => onView({ name: 'draft' })} onShowTable={actions.onShowTable} onClose={actions.onClose}
    />
  );
}

export function DraftResults(props: DraftResultsProps) {
  const { draft, transcript, camps, view, onView, actions, asking, runOff } = props;
  const problems = numberedProblems(draft);
  // The wording notes follow the problems: one index for the screen's Previous and Next.
  const screens = [...problems, ...wordingNotes(draft)];
  if (view.name === 'retest') return <Retested {...props} partId={view.partId} />;
  if (view.name === 'finish') return <DraftFinish draft={draft} title={props.title} camps={camps} onOpen={at => onView({ name: 'problem', at })} onBack={() => onView({ name: 'overview' })} />;
  if (view.name === 'draft') return <DraftMarked draft={draft} transcript={transcript} camps={camps} onReadDebate={actions.onReadDebate} onOpen={at => onView({ name: 'problem', at })} onList={() => onView({ name: 'overview' })} />;
  if (view.name === 'section') return <SectionEditor key={view.partId} {...props} partId={view.partId} />;
  // A re-listed section can leave the open problem behind.
  if (view.name === 'overview' || view.at >= screens.length) return <Home {...props} />;
  const { part, problem } = screens[view.at];
  const key = `${part.id}/${problem.id}`;
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const passage = passageName(draft, part);
  const counted = view.at < problems.length ? `Problem ${view.at + 1} of ${problems.length}` : `Wording note ${view.at - problems.length + 1} of ${screens.length - problems.length}`;
  if (view.name === 'answer') return <Answer key={key} {...props} view={view} />;
  return (
    <DraftProblemScreen
      key={key} part={part} problem={problem} passage={passage} where={`${counted} · ${passage}`} total={problems.length} label={label}
      hasPrevious={view.at > 0} hasNext={view.at < screens.length - 1} unfinished={readSoFar(draft) ? `${NOT_FINISHED} ${readSoFar(draft)}` : undefined}
      earlier={earlierWording(draft, part, problem)}
      samePoint={samePointAt(screens, problem).map(at => ({
        step: at - view.at,
        name: at < problems.length ? `problem ${at + 1}` : `wording note ${at - problems.length + 1}`,
        passage: passageName(draft, screens[at].part),
      }))}
      cards={problem.from_wording ? [] : criticCards(part, problem, camps, transcript)} fixes={problem.from_wording ? [] : offeredChanges(problem, transcript)}
      refusal={undoBlocked(draft, part, problem)}
      asking={asking} runOff={runOff} runNote={buttons => props.runNote(draft, [part.id], buttons)}
      actions={{
        onAnswer: answer => {
          // A rewritten passage is taken back whole, by its own record; clearing the answer would leave the new words.
          if (answer || problem.answer?.kind !== 'changed' || problem.answer.text !== undefined) return actions.onAnswer(part.id, problem.id, answer);
          const change = [...(draft.changes ?? [])].reverse().find(c => c.part_id === part.id);
          return change?.problem_id === problem.id && actions.onUndo(change.id);
        },
        onWrite: start => onView({ name: 'answer', at: view.at, ...(start ? { start } : {}) }),
        onTest: () => { onView({ name: 'retest', partId: part.id }); actions.onTest(part.id); },
        onAskReasons: () => actions.onAskReasons(part.id),
        onReadDebate: actions.onReadDebate,
        onGo: step => onView({ name: 'problem', at: view.at + step }),
        onAll: () => onView({ name: 'overview' }),
        onFinish: () => onView({ name: 'finish' }),
      }}
      notPeople={NOT_PEOPLE}
    />
  );
}
