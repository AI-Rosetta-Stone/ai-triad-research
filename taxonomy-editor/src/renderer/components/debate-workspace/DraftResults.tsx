// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1, r3 and r5): what the readers raised: the overview, one problem with each reader's reasons, and the author's own
// answer to it. Presentational: everything that saves or runs comes in as a callback.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftAnswer, DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { scrollWithin } from '../../utils/scrollWithin';
import { countWord, numberedProblems } from './draftDebateModel';
import { NOT_SAVED } from './ProblemCard';
import { DraftProblemScreen, Fixes } from './DraftProblemScreen';
import { criticCards, needsOf } from './draftCardsModel';
import { mainQuote, quotesOf, samePointAt } from './draftJoinedModel';
import { countedItems, passageName, wordingNotes, earlierWording, placeIn, screenOrder, wrappedAsWritten } from './draftListModel';
import type { RecordedAnswer } from './DraftRecorded';
import { wordsIn } from '@lib/debate/draftTest/quote';
import { joinWrapped } from './draftReflow';
import { DraftRetest } from './DraftRetest';
import { DraftFinish } from './DraftFinish';
import { DraftMarked } from './DraftMarked';
import { DraftProblemList } from './DraftProblemList';
import { DraftNoObjection, DraftUnfinished, NOT_FINISHED, readSoFar, type ReaderInfo } from './DraftOutcome';
import { offeredChanges, noObjection, retestOf } from './draftProblemScreenModel';
import { InDraft } from './DraftWords';
import './DraftResults.css';

/** The answer just given, on the screen at `at`, said on the screen landed on until the next action. */
export interface Decided { at: number; kind: 'kept' | 'not_a_problem' }

/** `row`: the list opens at this screen's row, which the author just left. */
export type ResultsView = { name: 'overview'; row?: number } | { name: 'finish'; decided?: Decided } | { name: 'draft' } | { name: 'problem'; at: number; decided?: Decided } | { name: 'answer'; at: number; start?: string }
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

/** Selects `words` in the box and scrolls them a third of the way down it. */
function selectWords(box: HTMLTextAreaElement, words: string): void {
  const held = wordsIn(box.value, words);
  if (held === undefined) return;
  const at = box.value.indexOf(held);
  box.focus({ preventScroll: true });
  scrollWithin(box, { block: 'nearest' });
  box.setSelectionRange(at, at + held.length);
  // A copy holding only what comes before tells how far down they are.
  const above = box.cloneNode() as HTMLTextAreaElement;
  above.value = box.value.slice(0, at);
  Object.assign(above.style, { height: '0', minHeight: '0', visibility: 'hidden' });
  above.style.setProperty('field-sizing', 'fixed');
  box.after(above);
  box.scrollTop = Math.max(0, above.scrollHeight - box.clientHeight / 3);
  above.remove();
}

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
  const box = useRef<HTMLTextAreaElement>(null);
  // The words objected to are selected in the box, and in sight, so they need not be hunted for.
  const objected = mainQuote(problem);
  useEffect(() => { if (box.current) selectWords(box.current, objected); }, [objected]);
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
        {quotesOf(problem).map(quote => <blockquote key={quote}><InDraft text={part.debated_text ?? part.text} quote={quote} shown={`“${wrappedAsWritten(draft, part) ? joinWrapped(quote) : quote}”`} /></blockquote>)}
        <label className="dr-edit">
          <span className="dr-label">{passageName(draft, part)}, your words</span>
          <textarea ref={box} rows={10} value={text} onChange={e => { setText(e.target.value); setRefused(false); setMissed(false); }} />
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
        {unchanged && !runOff && <p className="dr-muted">Change the words above to test them.</p>}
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

/** Where a changed passage is tested and its change shown: what the author answered by changing it, else the passage's editor. */
function changedAt(draft: DraftTest, partId: string): ResultsView {
  const at = [...numberedProblems(draft), ...wordingNotes(draft)].findIndex(p => p.part.id === partId && p.problem.answer?.kind === 'changed');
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

/** Every page opens at its top, not where the one before was scrolled to; back on the list, at the row the author left. */
function useOpensAtTop(view: ResultsView, problems: number) {
  const root = useRef<HTMLDivElement>(null);
  const page = `${view.name}/${'at' in view ? view.at : ''}/${'partId' in view ? view.partId : ''}`;
  const row = view.name === 'overview' ? view.row : undefined;
  // After the screen's own effects, so the editor's scroll to its words does not move the page.
  useEffect(() => {
    const label = row === undefined ? '' : row < problems ? `Open problem ${row + 1}` : `Open wording note ${row - problems + 1}`;
    const left = [...root.current?.querySelectorAll('button') ?? []].find(b => b.getAttribute('aria-label') === label);
    if (!left) { scrollWithin(root.current, { block: 'start', behavior: 'auto' }); return; }
    scrollWithin(left.closest('li'), { block: 'center', behavior: 'auto' });
    left.focus({ preventScroll: true });
    // Only a new page moves the scroll: an answer given on a page leaves the author where they are.
  }, [page]);
  return root;
}

export function DraftResults(props: DraftResultsProps) {
  const root = useOpensAtTop(props.view, numberedProblems(props.draft).length);
  return <div ref={root}><Screens {...props} /></div>;
}

function Screens(props: DraftResultsProps) {
  const { draft, transcript, camps, view, onView, actions, asking, runOff } = props;
  const problems = numberedProblems(draft);
  // One index per screen: the problems, then the wording notes. Previous and Next go in the list's order, not this one.
  const notes = wordingNotes(draft);
  const screens = [...problems, ...notes];
  if (view.name === 'retest') return <Retested {...props} partId={view.partId} />;
  const kindAt = (at: number) => (at < problems.length ? 'problem' : 'wording note');
  /** What was just recorded, while it still stands; taking it back leaves the author on `here`. */
  const recorded = (decided: Decided | undefined, here: ResultsView): RecordedAnswer | undefined => {
    const done = decided && screens[decided.at];
    if (!done || done.problem.answer?.kind !== decided.kind) return undefined;
    const name = decided.at < problems.length ? `Problem ${decided.at + 1}` : `Wording note ${decided.at - problems.length + 1}`;
    return {
      line: `${name}: ${decided.kind === 'kept' ? 'you kept your wording' : 'you set it aside'}.`,
      onUndo: () => { if (actions.onAnswer(done.part.id, done.problem.id, undefined)) onView(here); },
    };
  };
  if (view.name === 'finish') {
    return <DraftFinish draft={draft} title={props.title} camps={camps} recorded={recorded(view.decided, { name: 'finish' })} onOpen={at => onView({ name: 'problem', at })} onChanged={partId => onView(changedAt(draft, partId))} onBack={() => onView({ name: 'overview' })} />;
  }
  if (view.name === 'draft') return <DraftMarked draft={draft} transcript={transcript} camps={camps} onReadDebate={actions.onReadDebate} onOpen={at => onView({ name: 'problem', at })} onList={() => onView({ name: 'overview' })} />;
  if (view.name === 'section') return <SectionEditor key={view.partId} {...props} partId={view.partId} />;
  // A re-listed section can leave the open problem behind.
  if (view.name === 'overview' || view.at >= screens.length) return <Home {...props} />;
  if (view.name === 'answer') return <Answer key={`answer-${view.at}`} {...props} view={view} />;
  const { part, problem } = screens[view.at];
  const key = `${part.id}/${problem.id}`;
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const passage = passageName(draft, part);
  const order = screenOrder(problems, notes);
  const place = placeIn(order, view.at);
  const name = view.at < problems.length ? `Problem ${view.at + 1}` : `Wording note ${view.at - problems.length + 1}`;
  const here: ResultsView = { name: 'problem', at: view.at };
  return (
    <DraftProblemScreen
      key={key} part={part} problem={problem} passage={passage} where={`${place.pos + 1} of ${screens.length} · ${name} · ${passage}`} all={countedItems(problems.length, screens.length - problems.length)} label={label}
      previousKind={kindAt(place.previous ?? 0)} nextKind={kindAt(place.next ?? 0)} recorded={recorded(view.decided, here)}
      hasPrevious={place.previous !== undefined} hasNext={place.next !== undefined} lastOpen={place.nextOpen === undefined} unfinished={readSoFar(draft) ? `${NOT_FINISHED} ${readSoFar(draft)}` : undefined}
      earlier={earlierWording(draft, part, problem)} wrapped={wrappedAsWritten(draft, part)}
      samePoint={samePointAt(screens, problem).map(at => ({
        step: placeIn(order, at).pos - place.pos,
        name: at < problems.length ? `problem ${at + 1}` : `wording note ${at - problems.length + 1}`,
        passage: passageName(draft, screens[at].part),
      }))}
      cards={problem.from_wording ? [] : criticCards(part, problem, camps, transcript)} fixes={problem.from_wording ? [] : offeredChanges(problem, transcript)}
      refusal={undoBlocked(draft, part, problem)}
      asking={asking} runOff={runOff} runNote={buttons => props.runNote(draft, [part.id], buttons)}
      actions={{
        onAnswer: answer => {
          if (view.decided) onView(here);
          // A rewritten passage is taken back whole, by its own record; clearing the answer would leave the new words.
          if (answer || problem.answer?.kind !== 'changed' || problem.answer.text !== undefined) return actions.onAnswer(part.id, problem.id, answer);
          const change = [...(draft.changes ?? [])].reverse().find(c => c.part_id === part.id);
          return change?.problem_id === problem.id && actions.onUndo(change.id);
        },
        onWrite: start => onView({ name: 'answer', at: view.at, ...(start ? { start } : {}) }),
        onTest: () => { onView({ name: 'retest', partId: part.id }); actions.onTest(part.id); },
        onAskReasons: () => actions.onAskReasons(part.id),
        onReadDebate: actions.onReadDebate,
        onGo: step => onView({ name: 'problem', at: order[place.pos + step].at }),
        onAll: () => onView({ name: 'overview', row: view.at }),
        onFinish: () => onView({ name: 'finish' }),
        onDecided: kind => {
          const decided = { at: view.at, kind };
          onView(place.nextOpen === undefined ? { name: 'finish', decided } : { name: 'problem', at: place.nextOpen, decided });
        },
      }}
      notPeople={NOT_PEOPLE}
    />
  );
}
