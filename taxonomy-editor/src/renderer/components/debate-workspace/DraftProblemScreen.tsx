// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996 (Design t/3998, part 4): one problem: where the draft says it, what can go wrong, each critic's answer, the
// suggested changes, and what the author can do. A wording note has no critics and no changes.

import { useState, type ReactNode } from 'react';
import { wordsIn } from '@lib/debate/draftTest/quote';
import type { DraftAnswer, DraftPart, DraftProblem } from '@lib/debate/draftTest/types';
import { NOT_SAVED } from './ProblemCard';
import { DraftChange } from './DraftChange';
import { DraftCriticCards } from './DraftCriticCards';
import { Recorded, type RecordedAnswer } from './DraftRecorded';
import type { CriticCard } from './draftCardsModel';
import { isClosed, paragraphOf, problemState, shortName, STATE_WORDS, type EarlierWording, type Excerpt } from './draftListModel';
import { isHardWrapped } from './draftReflow';
import { Reflowed } from './DraftReflowed';
import { blocksOf, placesIn, type Segment } from './draftJoinedModel';
import { joinNames, type OfferedChange } from './draftProblemScreenModel';

export interface ProblemScreenActions {
  onAnswer: (answer: DraftAnswer | undefined) => boolean;
  /** Opens the editor, on `start` when a suggested change is taken. */
  onWrite: (start?: string) => void;
  onTest: () => void;
  onAskReasons: () => void;
  onReadDebate: () => void;
  /** That many problems on, or back. */
  onGo: (step: number) => void;
  onAll: () => void;
  /** The last screen; offered from the last problem. */
  onFinish: () => void;
  /** Kept or set aside, and saved: on to the next screen, which says so. */
  onDecided: (kind: 'kept' | 'not_a_problem') => void;
}

export type ScreenKind = 'problem' | 'wording note';

export interface DraftProblemScreenProps {
  part: DraftPart;
  problem: DraftProblem;
  /** "1 of 29 · Wording note 2 · Sec. 206(a)": the place in the list's order, the name and the passage. */
  where: string;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Nothing else is left to decide, so keeping or setting aside leads to the last screen. */
  lastOpen?: boolean;
  /** What the list holds: "27 problems and 2 wording notes". */
  all: string;
  /** What the screens before and after are. */
  previousKind?: ScreenKind;
  nextKind?: ScreenKind;
  recorded?: RecordedAnswer;
  passage: string;
  /** The problems making the same point in another passage: how far off each is, and what to call it. */
  samePoint?: readonly { step: number; name: string; passage: string }[];
  /** The passage's wording before it changed. */
  earlier?: EarlierWording;
  /** The passage was hard-wrapped as written; read from its text when not given. */
  wrapped?: boolean;
  label: (id: string) => string;
  /** How much of an unfinished test was read. */
  unfinished?: string;
  cards: readonly CriticCard[];
  fixes: readonly OfferedChange[];
  asking: boolean;
  runOff?: ReactNode;
  /** What testing this passage takes; shown beside "Test my new wording". */
  runNote?: (buttons: ReactNode) => ReactNode;
  actions: ProblemScreenActions;
  notPeople: string;
  /** Why an answer was not saved, when it is not the usual reason. */
  refusal?: string;
}

/** The description after the title, which is its first sentence (t/3971). */
function restOf(problem: DraftProblem): string {
  const what = problem.what.trim();
  return what.startsWith(problem.title) ? what.slice(problem.title.length).replace(/^[.\s]+/, '') : what;
}

const Marked = ({ before, quote, after }: Excerpt) => <blockquote>{before}{quote && <mark>{quote}</mark>}{after}</blockquote>;

const MarkedBlocks = ({ blocks }: { blocks: Segment[][] }) =>
  <>{blocks.map((segments, i) => <blockquote key={i}>{segments.map((s, j) => (s.marked ? <mark key={j}>{s.text}</mark> : s.text))}</blockquote>)}</>;

/** A mark means objected to, so the author's new wording is shown unmarked. */
const unmarked = ({ before, quote, after }: Excerpt): Excerpt => ({ before: before + quote + after, quote: '', after: '' });

/** The paragraph holding the words, or the whole passage around them. */
function excerptOf(text: string, words: string, whole: boolean): Excerpt {
  const short = paragraphOf(text, words);
  const at = short.quote ? text.indexOf(short.quote) : -1;
  return whole && at >= 0 ? { before: text.slice(0, at), quote: short.quote, after: text.slice(at + short.quote.length) } : short;
}

/** The words as they stand in a passage. A mark means objected to, so the author's new wording is shown unmarked. A
 *  hard-wrapped passage is reflowed, and shows the marked items with their lead-ins until asked for the rest. */
function DraftText({ text, words, problem, passage, whole = false, wrapped = isHardWrapped(text) }: { text: string; words: string; problem: DraftProblem; passage?: string; whole?: boolean; wrapped?: boolean }) {
  const rewritten = words !== problem.quote;
  const places = placesIn(text, rewritten ? { ...problem, quote: words, also_quotes: undefined } : problem);
  const counted = passage && !rewritten && places.length > 1 ? <p>This problem is about {places.length} places in {passage}.</p> : null;
  if (wrapped) return <>{counted}<Reflowed text={text} around={places} marks={rewritten ? [] : places} whole={whole} /></>;
  // A joined problem shows every place it is about; once the author has rewritten it, their words are what is shown.
  if (!rewritten && problem.also_quotes?.length && places.length > 0) return <>{counted}<MarkedBlocks blocks={blocksOf(text, places, whole)} /></>;
  const found = excerptOf(text, words, whole);
  return <Marked {...(rewritten ? unmarked(found) : found)} />;
}

/** What the passage said when the critics read it, or before the author's change. */
function Before({ problem, earlier, wrapped }: { problem: DraftProblem; earlier: EarlierWording; wrapped?: boolean }) {
  return (
    <div className="dr-answered">
      <p className="dr-label">{earlier.label}</p>
      <DraftText text={earlier.text} words={problem.quote} problem={problem} wrapped={wrapped} />
    </div>
  );
}

/** The paragraph holding the marked words, and on request the whole passage. Once the passage has changed, as it reads
 *  now, with what it said before under it. */
function InDraft({ part, problem, passage, earlier, wrapped }: { part: DraftPart; problem: DraftProblem; passage: string; earlier?: EarlierWording; wrapped?: boolean }) {
  const [whole, setWhole] = useState(false);
  const typed = problem.answer?.text;
  const words = earlier && typed && wordsIn(part.text, typed) ? typed : problem.quote;
  if (earlier && problem.answer?.kind === 'changed') return <DraftChange before={earlier.text} after={part.text} wrapped={wrapped} passage={shortName(passage)} label={earlier.label} problem={problem} />;
  return (
    <>
      <h3>{earlier ? 'In your draft now' : 'In your draft'}</h3>
      <DraftText text={part.text} words={words} problem={problem} passage={passage} whole={whole} wrapped={wrapped} />
      <button type="button" className="dp-link dr-back" aria-expanded={whole} onClick={() => setWhole(v => !v)}>
        {whole ? 'Show less' : `Show all of ${passage}`}
      </button>
      {earlier && <Before problem={problem} earlier={earlier} wrapped={wrapped} />}
    </>
  );
}

export function Fixes({ fixes, label, onWrite }: { fixes: readonly OfferedChange[]; label: (id: string) => string; onWrite?: (start?: string) => void }) {
  if (fixes.length === 0) return <p className="dr-foot">No change was suggested for this one.</p>;
  return (
    <>
      <p className="dr-foot">Suggested by the AI critics. They describe a change; the wording is yours.</p>
      {fixes.map(({ fix, camp }) => (
        <div key={fix.id} className="dr-card dr-offered">
          {camp && <p className="dr-label">Written for the {label(camp)}</p>}
          {fix.text?.trim() && <p>{fix.text}</p>}
          {fix.revised?.trim() && (
            <>
              <p className="dr-label">With it, your words could read:</p>
              <blockquote>{fix.revised}</blockquote>
            </>
          )}
          {fix.cost && <p><strong>What it costs:</strong> {fix.cost.text}</p>}
          {fix.objection && <p><strong>The {label(fix.objection.by)} disagrees:</strong> {fix.objection.text}</p>}
          {fix.revised?.trim() && onWrite && <button type="button" className="dp-link dr-back" onClick={() => onWrite(fix.revised)}>Use this change</button>}
        </div>
      ))}
    </>
  );
}

interface ButtonsProps extends Pick<DraftProblemScreenProps, 'part' | 'problem' | 'hasNext' | 'lastOpen' | 'nextKind' | 'runOff' | 'actions'> {
  untested: boolean;
  save: (next: DraftAnswer | undefined) => boolean;
}

/** Once a problem is answered, the way to the next screen. */
const Onward = ({ shown, kind, onClick }: { shown: boolean; kind: ScreenKind; onClick: () => void }) =>
  (shown ? <button type="button" className="dp-link" onClick={onClick}>Next {kind}</button> : null);

const BothChoices = ({ lastOpen }: { lastOpen?: boolean }) => (
  <p className="dr-foot dr-both">
    Keep my wording: the objection stands, and you are leaving the words. Not a problem: you think the objection is wrong, so it is set aside. {lastOpen ? 'Both take you to the last screen.' : 'Both move on to the next one.'}
  </p>
);

/** The row that stays at the bottom of a wide window. */
function Buttons({ part, problem, hasNext, lastOpen, nextKind = 'problem', runOff, actions, untested, save }: ButtonsProps) {
  const answer = problem.answer;
  const on = () => (hasNext ? actions.onGo(1) : actions.onFinish());
  const answerAndGo = (kind: 'kept' | 'not_a_problem') => { if (save({ kind })) actions.onDecided(kind); };
  // The author said they can't change this passage, so keeping comes first.
  const keepFirst = !answer && part.fixed === true;
  const write = <button type="button" className={keepFirst || untested ? 'btn' : 'btn btn-primary'} onClick={() => actions.onWrite()}>Change my wording</button>;
  const keep = !answer && (
    <button type="button" className={keepFirst ? 'btn btn-primary' : 'btn'} onClick={() => answerAndGo('kept')}>Keep my wording</button>
  );
  return (
    <div className="dr-actions dr-pinned">
      <div className="dr-main">
        {untested && <button type="button" className="btn btn-primary" disabled={!!runOff} onClick={actions.onTest}>Test my new wording</button>}
        {keepFirst ? keep : write}
      </div>
      <div className="dr-rest">
        {keepFirst ? write : keep}
        {!answer && <button type="button" className="btn" onClick={() => answerAndGo('not_a_problem')}>Not a problem</button>}
        {answer?.kind === 'changed' && <button type="button" className="dp-link" onClick={() => save(undefined)}>Undo my change</button>}
        <Onward shown={!!answer && hasNext} kind={nextKind} onClick={on} />
      </div>
      {!answer && <BothChoices lastOpen={lastOpen} />}
    </div>
  );
}

/** The state of the saved answer, with the way back from a closed one. */
function State({ part, problem, save }: Pick<DraftProblemScreenProps, 'part' | 'problem'> & { save: (next: undefined) => boolean }) {
  const state = problemState(part, problem);
  return (
    <div className="dr-where">
      <p role="status"><strong>{STATE_WORDS[state]}</strong></p>
      {isClosed(state) && <button type="button" className="dp-link" onClick={() => save(undefined)}>Reopen</button>}
    </div>
  );
}

const Noted = ({ problem, label }: Pick<DraftProblemScreenProps, 'problem' | 'label'>) =>
  <p>Found in the wording. Noted by {joinNames(problem.raised_by.map(label))}; the critics did not debate it and were not asked why.</p>;

/** Why each critic objects, and the ways they suggest to change the draft. A wording note has neither. */
function Critics({ cards, fixes, label, asking, runOff, actions }: DraftProblemScreenProps) {
  return (
    <>
      <h3>Why they object</h3>
      <DraftCriticCards cards={cards} label={label} asking={asking || !!runOff} onAskReasons={actions.onAskReasons} />
      {asking && <p role="status" className="dr-muted">Asking the critics why…</p>}
      <h3>Ways to change it</h3>
      <Fixes fixes={fixes} label={label} onWrite={actions.onWrite} />
    </>
  );
}

const Refused = ({ refused, why = NOT_SAVED }: { refused: boolean; why?: string }) => <p className="dp-error" role="alert">{refused ? why : ''}</p>;

const Where = ({ where, hasPrevious, hasNext, previousKind = 'problem', nextKind = 'problem', actions }: Pick<DraftProblemScreenProps, 'where' | 'hasPrevious' | 'hasNext' | 'previousKind' | 'nextKind' | 'actions'>) => (
  <div className="dr-where">
    <p className="dr-state">{where}</p>
    <span className="dr-where-nav">
      {hasPrevious && <button type="button" className="dp-link" aria-label={`Previous ${previousKind}`} onClick={() => actions.onGo(-1)}>Previous</button>}
      {hasNext && <button type="button" className="dp-link" aria-label={`Next ${nextKind}`} onClick={() => actions.onGo(1)}>Next</button>}
    </span>
  </div>
);

export function DraftProblemScreen(props: DraftProblemScreenProps) {
  const { part, problem, where, hasPrevious, hasNext, lastOpen, all, previousKind, nextKind, recorded, passage, earlier, label, unfinished, cards, runOff, runNote, actions, notPeople } = props;
  const [refused, setRefused] = useState(false);
  const save = (next: DraftAnswer | undefined) => { const saved = actions.onAnswer(next); setRefused(!saved); return saved; };
  const untested = problemState(part, problem) === 'untested';
  const rest = restOf(problem);
  const buttons = <Buttons part={part} problem={problem} hasNext={hasNext} lastOpen={lastOpen} nextKind={nextKind} runOff={runOff} actions={actions} untested={untested} save={save} />;
  const canAsk = cards.some(c => c.kind === 'raised' && (c.column.state === 'unasked' || c.column.state === 'unread'));
  return (
    <div className="dr-page dr-problem">
      {recorded && <Recorded {...recorded} />}
      <button type="button" className="dp-link dr-back" onClick={actions.onAll}>‹ All {all}</button>
      {unfinished && <p className="dr-state">{unfinished}</p>}
      <Where where={where} hasPrevious={hasPrevious} hasNext={hasNext} previousKind={previousKind} nextKind={nextKind} actions={actions} />
      <h2>{problem.title}</h2>
      {problem.from_wording && <Noted problem={problem} label={label} />}
      {problem.cannot_work && <p className="dr-cannot-line">Can’t work as written: an AI check found that this passage contradicts itself, asks for something impossible, or names nobody who must act.</p>}
      {props.samePoint?.map(same => (
        <p key={same.step}>Same point as <button type="button" className="dp-link" onClick={() => actions.onGo(same.step)}>{same.name}</button>, in {same.passage}.</p>
      ))}
      <State part={part} problem={problem} save={save} />
      <div className="dr-card">
        <InDraft part={part} problem={problem} passage={passage} earlier={earlier} wrapped={props.wrapped} />
      </div>
      {rest && <><h3>What can go wrong</h3><p>{rest}</p></>}
      {runOff && (untested || canAsk) && <div className="dr-next">{runOff}</div>}
      {untested && runNote ? runNote(buttons) : buttons}
      <Refused refused={refused} why={props.refusal} />
      {!problem.from_wording && <Critics {...props} />}
      {!hasNext && <button type="button" className="btn dr-own" onClick={actions.onFinish}>Finish: see my draft and what is open</button>}
      <button type="button" className="dp-link dr-back" onClick={actions.onReadDebate}>How the critics got there</button>
      <p className="dr-foot">{notPeople}</p>
    </div>
  );
}
