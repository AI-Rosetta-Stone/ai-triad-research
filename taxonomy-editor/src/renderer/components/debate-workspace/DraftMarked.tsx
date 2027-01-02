// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4007 (Design t/3998, part 9): the author's own draft with each problem marked where it sits. The same state as the
// list, and no editing here. Presentational.

import { KeyboardEvent, useState, type ReactNode } from 'react';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { joinNames } from './draftProblemScreenModel';
import { isQuiet, passageName, problemState, STATE_WORDS } from './draftListModel';
import { markedPassage, placedProblems, type PlacedProblem, type Segment } from './draftMarkModel';
import './DraftMarked.css';
import './DraftReflow.css';

export interface DraftMarkedProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly { id: string; label: string }[];
  onOpen: (problemAt: number) => void;
  onList: () => void;
  onReadDebate: () => void;
}

const named = (p: PlacedProblem): string => `${p.problem.from_wording ? 'Wording note' : 'Problem'} ${p.mark}: ${p.problem.title}`;

/** One problem's words are the link themselves. Words two problems share get a numbered link for each, after them. */
/** Enter and Space, as on a button. */
function pressed(e: KeyboardEvent, open: () => void): void {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  open();
}

function Words({ segment, onOpen }: { segment: Segment; onOpen: (at: number) => void }) {
  const { text, covering, ending } = segment;
  if (covering.length === 0) return <>{text}</>;
  if (covering.length === 1) {
    return (
      <>
        {/* A <button> is one unbreakable box, which throws long marked words onto a line of their own. */}
        <span role="button" tabIndex={0} className="dm-words" aria-label={`${named(covering[0])}. ${text}`} onClick={() => onOpen(covering[0].at)} onKeyDown={e => pressed(e, () => onOpen(covering[0].at))}><mark>{text}</mark></span>
        {ending.length > 0 && <sup>{ending[0].mark}</sup>}
      </>
    );
  }
  return (
    <>
      <mark>{text}</mark>
      {/* Inline text, not a <button>: a line may break before a button, which leaves its number on a line of its own. */}
      {covering.map((p, i) => <sup key={p.at}>{i > 0 && ', '}<span role="button" tabIndex={0} className="dp-link dm-number" aria-label={named(p)} onClick={() => onOpen(p.at)} onKeyDown={e => pressed(e, () => onOpen(p.at))}>{p.mark}</span></sup>)}
    </>
  );
}

function Passage({ part, placed, draft, transcript, camps, label, onOpen }: Pick<DraftMarkedProps, 'draft' | 'transcript' | 'camps' | 'onOpen'> & {
  part: DraftPart; placed: readonly PlacedProblem[]; label: (id: string) => string;
}) {
  const none = !placed.some(p => p.part.id === part.id);
  let note = '';
  if (!draft.agenda.includes(part.id)) note = 'Not tested: this passage was left out.';
  else if (part.state !== 'done') note = 'The critics have not finished reading this passage.';
  else if (isQuiet(draft, part, camps, transcript)) note = 'No critic objected to this passage.';
  else if (none) note = 'No problem is listed for this passage.';
  return (
    <section className="dm-passage" aria-label={passageName(draft, part)}>
      <h3>{passageName(draft, part)}</h3>
      {note && <p className="dr-muted">{note}</p>}
      {markedPassage(part, placed).map((paragraph, i) => (
        <div key={i} className="dm-row">
          <p className={`dm-text${paragraph.level ? ` dr-level-${paragraph.level}` : ''}`}>{paragraph.segments.map((segment, k) => <Words key={k} segment={segment} onOpen={onOpen} />)}</p>
          <div className="dm-cards">
            {paragraph.cards.map(p => (
              <button key={p.at} type="button" className="dm-card" onClick={() => onOpen(p.at)}>
                <strong>{p.mark}. {p.problem.title}</strong>
                <span>{p.problem.from_wording ? 'Found in the wording' : `Raised by ${joinNames(p.problem.raised_by.map(label))}`}</span>
                <span>{STATE_WORDS[problemState(p.part, p.problem)]}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

/** "Sec. 101" of "Sec. 101: Open data". */
const shortName = (name: string) => name.split(': ')[0];

function leftOutLine(names: readonly string[]): string {
  if (names.length === 1) return `Not tested: ${names[0].replace(': ', ', ')}, was left out.`;
  return `Not tested: ${names.length} passages left out, ${shortName(names[0])} to ${shortName(names[names.length - 1])}.`;
}

/** A run of passages left out is one row, so a long bill's tested passages are not buried (Design, t/4002). */
function LeftOut({ names, children }: { names: readonly string[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const them = names.length === 1 ? 'it' : 'them';
  return (
    <div className="dm-left">
      <div className="dm-left-row">
        <p className="dr-muted">{leftOutLine(names)}</p>
        <button type="button" className="dp-link dm-show" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Hide' : 'Show'} {them}</button>
      </div>
      {open && children}
    </div>
  );
}

/** The passages in order, each run of left-out ones together. */
function runsOf(draft: DraftTest, placed: readonly PlacedProblem[]): { left: boolean; parts: DraftPart[] }[] {
  const runs: { left: boolean; parts: DraftPart[] }[] = [];
  for (const part of draft.parts) {
    const left = !draft.agenda.includes(part.id) && !placed.some(p => p.part.id === part.id);
    const last = runs[runs.length - 1];
    if (left && last?.left) last.parts.push(part);
    else runs.push({ left, parts: [part] });
  }
  return runs;
}

/** "6 problems and 1 wording note": a note is not counted as a problem (D-333). */
function counted(placed: readonly PlacedProblem[]): string {
  const notes = placed.filter(p => p.problem.from_wording).length;
  const problems = placed.length - notes;
  const say = (n: number, one: string) => (n > 0 ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
  return [say(problems, 'problem'), say(notes, 'wording note')].filter(Boolean).join(' and ') || '0 problems';
}

export function DraftMarked({ draft, transcript, camps, onOpen, onList, onReadDebate }: DraftMarkedProps) {
  const placed = placedProblems(draft);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  return (
    <div className="dr-page">
      <button type="button" className="dp-link dr-back" onClick={onList}>Show them as a list instead</button>
      <h2>Your draft, with each problem marked</h2>
      <p>{counted(placed)}. Marked words are the ones objected to; the problem is beside them.</p>
      <button type="button" className="dp-link dr-back" onClick={onReadDebate}>How the critics got there</button>
      {runsOf(draft, placed).map(run => {
        const passages = run.parts.map(part => <Passage key={part.id} part={part} placed={placed} draft={draft} transcript={transcript} camps={camps} label={label} onOpen={onOpen} />);
        return run.left ? <LeftOut key={run.parts[0].id} names={run.parts.map(part => passageName(draft, part))}>{passages}</LeftOut> : passages[0];
      })}
      <p className="dr-foot">The critics are AI, not people.</p>
    </div>
  );
}
