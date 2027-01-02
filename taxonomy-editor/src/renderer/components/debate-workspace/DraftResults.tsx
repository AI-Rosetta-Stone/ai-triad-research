// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1, r3 and r5): what the readers raised: the overview, one problem with each reader's reasons, and the author's own
// answer to it. Presentational: everything that saves or runs comes in as a callback.

import { useState, type ReactNode } from 'react';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftAnswer, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { countWord, numberedProblems, readerAnswerLost } from './draftDebateModel';
import { NOT_SAVED } from './ProblemCard';
import { DraftProblemScreen } from './DraftProblemScreen';
import { DraftRetest } from './DraftRetest';
import { DraftProblemRows } from './DraftProblemRows';
import { InDraft } from './DraftWords';
import { DraftChangedSections, DraftLostAnswers, DraftNoObjection, DraftUnfinished, NOT_FINISHED, readSoFar, type ReaderInfo } from './DraftOutcome';
import { unlistedLine } from './draftProblemsModel';
import { joinNames, offeredChange, readerColumns, changedSinceRead, noObjection, repeatedIdea, retestOf, type ReaderColumn } from './draftProblemScreenModel';
import './DraftResults.css';

export type ResultsView = { name: 'overview' } | { name: 'problem'; at: number } | { name: 'answer'; at: number; start?: string }
  | { name: 'retest'; partId: string }
  /** The whole section's text, when it has no problem to answer. */
  | { name: 'section'; partId: string };

export interface ResultsActions {
  /** `false` = nothing was saved. `undefined` removes the answer. */
  onAnswer: (partId: string, problemId: string, answer: DraftAnswer | undefined) => boolean;
  onTest: (partId: string) => void;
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

const NOT_PEOPLE = 'These are AI readers, not people. Their reasons are what they say, and may not be why a person would object.';

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export const stateLine = (readers: number): string =>
  `Finished. ${capital(countWord(readers))} AI ${readers === 1 ? 'reader' : 'readers'} read your draft and argued about it.`;

/** Says only what is true of these readers (t/3964#18). */
function summaryLine(against: readonly ReaderInfo[], readers: number, columns: readonly ReaderColumn[]): string {
  if (against.length === 0) return '';
  const names = new Set(against.map(c => c.id));
  const verdicts = new Set(columns.flatMap(c => (c.state !== 'dropped' && names.has(c.camp) ? [c.verdict] : [])));
  const all = against.length === readers && readers > 1;
  const one = against.length === 1;
  const who = all ? `All ${countWord(readers)} readers` : one ? `The ${against[0].label}` : joinNames(against.map(c => c.label));
  const objects = one ? 'objects' : 'object';
  const accepts = one ? 'accepts' : 'accept';
  if (!verdicts.has('condition')) return `${who} ${objects}.`;
  return verdicts.has('objection') ? `${who} ${objects}, or ${accepts} only with a change.` : `${who} ${accepts} only with a change.`;
}

function Overview({ draft, transcript, camps, onView, runNote, runOff, actions }: Pick<DraftResultsProps, 'draft' | 'transcript' | 'camps' | 'onView' | 'runNote' | 'runOff' | 'actions'>) {
  const [whole, setWhole] = useState(false);
  const problems = numberedProblems(draft);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const rows = problems.map(p => ({ ...p, columns: readerColumns(p.part, p.problem, transcript) }));
  const against = camps.filter(c => rows.some(r => r.columns.some(col => col.camp === c.id && col.state !== 'dropped')));
  const idea = repeatedIdea(problems);
  const summary = summaryLine(against, camps.length, rows.flatMap(r => r.columns));

  const retested = draft.parts.flatMap((part, i) => (retestOf(part, camps.map(c => c.id), transcript) ? [{ id: part.id, number: i + 1 }] : []));

  return (
    <div className="dr-page">
      <p className="dr-state">{stateLine(camps.length)}</p>
      <h2>{problems.length === 0 ? 'No problem is listed now' : `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} the readers raised`}</h2>
      {summary && <p>{summary}</p>}
      {retested.map(r => (
        <p key={r.id} className="dr-next">
          Section {r.number} was tested again. <button type="button" className="dp-link" onClick={() => onView({ name: 'retest', partId: r.id })}>See what the readers say now</button>
        </p>
      ))}
      <DraftChangedSections draft={draft} runNote={runNote} runOff={runOff} onTest={partId => { onView({ name: 'retest', partId }); actions.onTest(partId); }} />
      {problems.length === 0 && retested.length === 0 && changedSinceRead(draft).length === 0 && <p>That is not the same as no objection: not every reader said it had none. Read the debate to see what each said.</p>}
      {draft.parts.map((part, i) => {
        const line = unlistedLine(part, label, 'it');
        return line && <p key={part.id} className="dr-next">Section {i + 1}: {line}</p>;
      })}
      <DraftLostAnswers draft={draft} transcript={transcript} />
      {idea && (
        <div className="dr-idea">
          <strong>The {label(idea.camp)}’s reasons on problems {joinNames(idea.numbers.map(String))} rest on the same idea.</strong>
          {idea.sentences.slice(0, 3).map((sentence, i) => <p key={idea.numbers[i]}>On {idea.numbers[i]}: “{sentence}”</p>)}
        </div>
      )}
      <DraftProblemRows rows={problems} transcript={transcript} label={label} onOpen={at => onView({ name: 'problem', at })} />
      {problems.length > 0 && <p className="dr-next"><strong>What to do now:</strong> open problem 1. Your draft changes only when you choose.</p>}
      <div className="dr-actions">
        {problems.length > 0 && <button type="button" className="btn btn-primary" onClick={() => onView({ name: 'problem', at: 0 })}>Open problem 1</button>}
        <button type="button" className="dp-link" onClick={actions.onReadDebate}>Read the debate</button>
        <button type="button" className="dp-link" aria-expanded={whole} onClick={() => setWhole(v => !v)}>Show my whole draft</button>
        <button type="button" className="dp-link" onClick={actions.onShowTable}>Agenda, table and export</button>
        <button type="button" className="dp-link" onClick={actions.onClose}>Close</button>
      </div>
      {whole && <p className="dr-draft">{joinDraft(draft.parts)}</p>}
      <p className="dr-foot">{NOT_PEOPLE}</p>
    </div>
  );
}

/** r3: the author's own words in place of the sentence, with what each reader asked of any change beside them. */
function Answer({ draft, transcript, camps, view, onView, runNote, runOff, actions }: DraftResultsProps & { view: { name: 'answer'; at: number; start?: string } }) {
  const problems = numberedProblems(draft);
  const { part, problem } = problems[view.at];
  const [text, setText] = useState(view.start ?? (problem.answer?.kind === 'changed' ? problem.answer.text : undefined) ?? problem.quote);
  const [refused, setRefused] = useState(false);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const asked = readerColumns(part, problem, transcript).flatMap(c => (c.state === 'why' && c.why.must_achieve ? [{ camp: c.camp, must: c.why.must_achieve }] : []));
  const edited = { ...draft, parts: draft.parts.map(p => (p.id === part.id ? { ...p, text: `${p.text} ` } : p)) };
  const back = () => onView({ name: 'problem', at: view.at });
  const save = (test: boolean) => {
    if (!actions.onAnswer(part.id, problem.id, { kind: 'changed', text })) { setRefused(true); return; }
    if (!test) { back(); return; }
    onView({ name: 'retest', partId: part.id });
    actions.onTest(part.id);
  };
  const unchanged = !text.trim() || text === problem.quote;

  return (
    <div className="dr-page">
      <p className="dr-state">Problem {view.at + 1} of {problems.length} · your answer</p>
      <h2>Write your own answer</h2>
      <p>The problem: {problem.title}. Change the sentence, or add to it. Nothing is sent until you choose to test it.</p>
      <div className="dr-card">
        <p className="dr-label">Your sentence was</p>
        <blockquote><InDraft text={part.debated_text ?? part.text} quote={problem.quote} shown={`“${problem.quote}”`} /></blockquote>
        <label className="dr-edit">
          <span className="dr-label">Change it to</span>
          <textarea rows={4} value={text} onChange={e => { setText(e.target.value); setRefused(false); }} />
        </label>
        {asked.length > 0 && (
          <>
            <p className="dr-label">What each reader asked any change to achieve</p>
            {asked.map(a => <p key={a.camp}><strong>{label(a.camp)}:</strong> {a.must}</p>)}
          </>
        )}
        {runNote(edited, [part.id], (
          <div className="dr-actions dr-rule">
            <button type="button" className="btn btn-primary" disabled={unchanged || !!runOff} onClick={() => save(true)}>Save and test this section</button>
            <button type="button" className="dp-link" disabled={unchanged} onClick={() => save(false)}>Save without testing</button>
            <button type="button" className="dp-link" onClick={back}>Cancel</button>
          </div>
        ), `The ${countWord(camps.length)} readers read this section again. `)}
        {runOff && <div className="dr-next">{runOff}</div>}
        <p className="dp-error" role="alert">{refused ? NOT_SAVED : ''}</p>
      </div>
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
  const save = (test: boolean) => {
    if (!actions.onEditSection(partId, text)) { setRefused(true); return; }
    if (!test) { onView({ name: 'overview' }); return; }
    onView({ name: 'retest', partId });
    actions.onTest(partId);
  };
  const unchanged = !text.trim() || text === part.text;
  return (
    <div className="dr-page">
      <h2>Change this section</h2>
      <p>Nothing is sent until you choose to test it.</p>
      <div className="dr-card">
        <label className="dr-edit">
          <span className="dr-label">Your section</span>
          <textarea rows={8} value={text} onChange={e => { setText(e.target.value); setRefused(false); }} />
        </label>
        {runNote(edited, [part.id], (
          <div className="dr-actions dr-rule">
            <button type="button" className="btn btn-primary" disabled={unchanged || !!runOff} onClick={() => save(true)}>Save and test this section</button>
            <button type="button" className="dp-link" disabled={unchanged} onClick={() => save(false)}>Save without testing</button>
            <button type="button" className="dp-link" onClick={back}>Cancel</button>
          </div>
        ), `The ${countWord(camps.length)} readers read this section again. `)}
        {runOff && <div className="dr-next">{runOff}</div>}
        <p className="dp-error" role="alert">{refused ? 'Not saved: the section cannot be left empty.' : ''}</p>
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
      retest={retest} transcript={transcript} asking={asking} runOff={runOff} label={id => camps.find(c => c.id === id)?.label ?? id} notPeople={NOT_PEOPLE}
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
  return <Overview {...props} />;
}

export function DraftResults(props: DraftResultsProps) {
  const { draft, transcript, camps, view, onView, actions, asking, runOff } = props;
  const problems = numberedProblems(draft);
  if (view.name === 'retest') return <Retested {...props} partId={view.partId} />;
  if (view.name === 'section') return <SectionEditor key={view.partId} {...props} partId={view.partId} />;
  // A re-listed section can leave the open problem behind.
  if (view.name === 'overview' || view.at >= problems.length) return <Home {...props} />;
  const { part, problem } = problems[view.at];
  const key = `${part.id}/${problem.id}`;
  if (view.name === 'answer') return <Answer key={key} {...props} view={view} />;
  return (
    <DraftProblemScreen
      key={key} part={part} problem={problem} at={view.at + 1} of={problems.length} camps={camps} section={{ number: draft.parts.indexOf(part) + 1, of: draft.parts.length }}
      state={readSoFar(draft) ? `${NOT_FINISHED} ${readSoFar(draft)}` : stateLine(camps.length)} columns={readerColumns(part, problem, transcript)}
      missing={camps.filter(c => !problem.raised_by.includes(c.id)).map(c => ({ camp: c.id, lost: readerAnswerLost(part, c.id, transcript) }))} offered={offeredChange(problem, transcript)}
      asking={asking} runOff={runOff} runNote={buttons => props.runNote(draft, [part.id], buttons)}
      actions={{
        onAnswer: answer => actions.onAnswer(part.id, problem.id, answer),
        onWrite: start => onView({ name: 'answer', at: view.at, ...(start ? { start } : {}) }),
        onTest: () => { onView({ name: 'retest', partId: part.id }); actions.onTest(part.id); },
        onAskReasons: () => actions.onAskReasons(part.id),
        onReadDebate: actions.onReadDebate,
        onGo: step => onView({ name: 'problem', at: view.at + step }),
        onAll: () => onView({ name: 'overview' }),
      }}
      notPeople={NOT_PEOPLE}
    />
  );
}
