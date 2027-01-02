// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, s05, s06 and s14): the two results with no overview of problems: a test that has not finished, and a draft no reader
// objected to. Presentational.

import { useState, type ReactNode } from 'react';
import { api } from '@bridge';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { DraftExportButtons } from './DraftExportButtons';
import { DraftOldResults } from './DraftOldResult';
import { DraftProblemRows } from './DraftProblemRows';
import { DraftWords } from './DraftWords';
import { answersLost, countWord, draftSections, numberedProblems, stoppedUnanswered, type DraftSection, type DraftTurn } from './draftDebateModel';
import { joinNames, changedSinceRead } from './draftProblemScreenModel';
import { lastResult, needsRun } from '../../hooks/useDebateStore/shared/draftList';
import { draftingNotesOf } from './draftProblemsModel';
import { passageName } from './draftListModel';

export interface ReaderInfo { id: string; label: string; wants?: string }

export function useCopy(draft: DraftTest) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try {
      await api.clipboardWriteText(joinDraft(draft.parts));
      setSaid('Your draft is copied.');
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-results', level: 'warn', message: 'WARN: copying the draft failed', error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
      setSaid('Your draft could not be copied.');
    }
  };
  return { said, copy };
}

const SAVED = 'This test is saved. You can open it again from the Debate list.';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const MISSING = 'ome answers could not be used, so problems may be missing.';

/** t/3982: said wherever a finished section's result reads as complete. */
export function DraftLostAnswers({ draft, transcript }: { draft: DraftTest; transcript: readonly TranscriptEntry[] }) {
  return draft.parts.map(part => answersLost(part, transcript) && (
    <p key={part.id} className="dr-idea">{draft.parts.length === 1 ? `S${MISSING}` : `${passageName(draft, part)}: s${MISSING}`}</p>
  ));
}

/** Design's words (t/3964#14): the results below are about wording the draft no longer has, with the way to test what it has. */
export function DraftChangedSections({ draft, runNote, runOff, onTest }: { draft: DraftTest; runNote: RunNoteFor; runOff?: ReactNode; onTest: (partId: string) => void }) {
  const changed = changedSinceRead(draft);
  if (changed.length === 0) return null;
  return (
    <>
      {changed.map(part => {
        const name = passageName(draft, part);
        const one = draft.parts.length === 1;
        return (
          <div key={part.id} className="dr-idea">
            <p>{one ? 'Your draft has' : `${name} has`} changed since the critics read it. The results here are about the wording they read.</p>
            {runNote(draft, [part.id], (
              <button type="button" className="btn btn-sm dr-own" aria-label={one ? undefined : `Test this passage: ${name.replace(/^Passage /, 'passage ')}`} disabled={!!runOff} onClick={() => onTest(part.id)}>Test this passage</button>
            ))}
          </div>
        );
      })}
      {runOff && <div className="dr-next">{runOff}</div>}
    </>
  );
}

/** What is left to do, and its button. A section being tested again is named: it is not "the other" one (t/3964#18). */
function nextStep(draft: DraftTest, rest: readonly DraftPart[], changed: number): { todo: string; button: string } {
  if (changed > 0) return { todo: `read ${rest.length === 1 ? 'the other passage' : `the other ${rest.length} passages`}`, button: `Test ${plural(rest.length + changed, 'passage')}` };
  if (rest.every(p => !p.problems && lastResult(p))) {
    // Past two, the number: a long list of names does not fit a button.
    const named = rest.length > 2 ? `${rest.length} passages` : joinNames(rest.map(p => passageName(draft, p).replace(/^Passage /, 'passage ')));
    return { todo: `finish ${named}`, button: `Test ${named}` };
  }
  const others = rest.length === 1 ? 'the other passage' : `the other ${rest.length} passages`;
  return { todo: `read ${others}`, button: `Test ${others}` };
}

type RunNoteFor = (draft: DraftTest, partIds: readonly string[], buttons: ReactNode) => ReactNode;

export interface UnfinishedProps {
  draft: DraftTest;
  transcript: readonly TranscriptEntry[];
  camps: readonly ReaderInfo[];
  runNote: RunNoteFor;
  /** Why this reader may not run the draft. Set = the run button is off. */
  runOff?: ReactNode;
  onOpen: (problemAt: number) => void;
  onTest: (partId: string) => void;
  onTestRest: () => void;
  onReadDebate?: () => void;
  onShowTable: () => void;
  onClose: () => void;
}

export const NOT_FINISHED = 'The test is not finished.';

/** How much of a test with an unread section has been read; undefined once every section on the agenda is read. */
export function readSoFar(draft: DraftTest): string | undefined {
  const onAgenda = draft.agenda.map(id => draft.parts.find(p => p.id === id)).filter((p): p is DraftPart => !!p);
  const read = onAgenda.filter(p => p.state === 'done').length;
  if (read === onAgenda.length) return undefined;
  return `${read} of ${plural(onAgenda.length, 'passage')} ${read === 1 ? 'was' : 'were'} read.`;
}

/** s14: what has been read so far, and the button that reads the rest. */
export function DraftUnfinished({ draft, transcript, camps, runNote, runOff, onOpen, onTest, onTestRest, onReadDebate, onShowTable, onClose }: UnfinishedProps) {
  const { said, copy } = useCopy(draft);
  const problems = numberedProblems(draft);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const onAgenda = draft.agenda.map(id => draft.parts.find(p => p.id === id)).filter((p): p is DraftPart => !!p);
  const rest = onAgenda.filter(p => p.state !== 'done');
  const read = onAgenda.length - rest.length;
  // The run also redoes a finished section whose text has since changed, so the button and the cost count it.
  const runs = onAgenda.filter(needsRun).map(p => p.id);
  const changed = changedSinceRead(draft).length;
  const next = nextStep(draft, rest, changed);
  const kept = changed === 0 ? 'What has been read is kept and not asked again.'
    : `What has been read is kept, except that the ${changed === 1 ? 'passage you changed is' : 'passages you changed are'} read again.`;
  const status = (part: DraftPart): string => {
    if (part.state === 'stopped') return stoppedUnanswered(part, transcript) ? 'Stopped: the app could not use the critics’ answers' : 'Stopped part way through';
    if (part.state !== 'done') return 'Not read';
    const mine = problems.filter(p => p.part.id === part.id).length;
    const read = mine > 0 ? `Read: ${plural(mine, 'problem')}` : 'Read: no problem listed';
    return answersLost(part, transcript) ? `${read}. S${MISSING}` : read;
  };
  return (
    <div className="dr-page">
      <p className="dr-idea" role="status"><strong>{NOT_FINISHED}</strong> {readSoFar(draft)}</p>
      <h2>{problems.length === 0 ? 'No problem listed so far' : `${plural(problems.length, 'problem')} so far`}, with {plural(rest.length, 'passage')} still unread</h2>
      <ul className="dr-sections">
        {onAgenda.map(part => {
          const mine = problems.filter(p => p.part.id === part.id);
          return (
            <li key={part.id}>
              <p><strong>{passageName(draft, part)}</strong> <span>{status(part)}</span></p>
              {mine.length > 0 && <DraftProblemRows draft={draft} rows={mine} camps={camps} transcript={transcript} label={label} onOpen={onOpen} />}
            </li>
          );
        })}
      </ul>
      <DraftChangedSections draft={draft} onTest={onTest} runNote={runNote} runOff={runOff} />
      <DraftOldResults draft={draft} />
      <p className="dr-next"><strong>What to do now:</strong> have the critics {next.todo}. {kept}</p>
      {runNote(draft, runs, (
        <div className="dr-actions">
          <button type="button" className="btn btn-primary" disabled={!!runOff} onClick={onTestRest}>{next.button}</button>
          {onReadDebate && <button type="button" className="dp-link" onClick={onReadDebate}>Read the debate so far</button>}
          <button type="button" className="dp-link" onClick={() => void copy()}>Copy my draft</button>
          <button type="button" className="dp-link" onClick={onShowTable}>Agenda, table and export</button>
          <button type="button" className="dp-link" onClick={onClose}>Close</button>
        </div>
      ))}
      {runOff && changed === 0 && <div className="dr-next">{runOff}</div>}
      <p role="status">{said}</p>
      <p className="dr-foot">{SAVED}</p>
      <p className="dr-foot">These are AI critics, not people. Real readers may find problems they missed.</p>
    </div>
  );
}

export interface NoObjectionProps {
  draft: DraftTest;
  title: string;
  transcript: readonly TranscriptEntry[];
  camps: readonly ReaderInfo[];
  /** Opens the editor on one section. */
  onEdit: (partId: string) => void;
  onClose: () => void;
}

/** Sentences the readers found hard to follow. Never objections. */
function hardSentences(draft: DraftTest): { key: string; partId: string; quote: string; text: string; by: string[] }[] {
  return draft.parts.flatMap(part => [
    ...(part.problems ?? []).filter(p => p.from_wording).map(p => ({ key: `${part.id}/${p.id}`, partId: part.id, quote: p.quote, text: p.what, by: p.raised_by })),
    ...draftingNotesOf(part).flatMap(g => g.notes.map(n => ({ key: `${part.id}/${g.key}/${n.key}`, partId: part.id, quote: g.quote, text: n.text, by: n.by }))),
  ]);
}

/** s05 and s06: no reader objected. */
export function DraftNoObjection({ draft, title, transcript, camps, onEdit, onClose }: NoObjectionProps) {
  const { said, copy } = useCopy(draft);
  const [shown, setShown] = useState<'said' | 'whole' | null>(null);
  const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const notes = hardSentences(draft);
  const left = draft.parts.filter(p => !draft.agenda.includes(p.id) && p.state !== 'done').length;
  const count = countWord(camps.length);
  const toggle = (what: 'said' | 'whole') => setShown(v => (v === what ? null : what));
  // t/4024: each critic's own sentence on why. With one passage it sits in the list of critics, else in the fold.
  const sections = draftSections(draft, transcript);
  const only = sections.length === 1 ? sections[0] : undefined;
  // With one passage the reasons already show above, so the fold adds only what was said.
  const reasoned = !only && sections.some(s => s.turns.some(t => t.reason));
  const why = (section: DraftSection, turn: DraftTurn | undefined) => turn?.reason && <p className="dr-why"><DraftWords said={turn.reason} text={section.part.debated_text ?? section.part.text} /></p>;
  return (
    <div className="dr-page">
      <p className="dr-state">Finished. {count.replace(/^./, c => c.toUpperCase())} AI critics read your draft.</p>
      <h2>None of the {count} critics objected to {left > 0 ? 'the passages they read' : 'your draft'}</h2>
      <p>No critic objected, so there was no debate.</p>
      <DraftLostAnswers draft={draft} transcript={transcript} />
      {left > 0 && <p className="dr-idea">{plural(left, 'passage')} {left === 1 ? 'was' : 'were'} left out of the test and not read.</p>}
      <h3>Who read your draft</h3>
      <ul className="dr-readers">
        {camps.map(c => <li key={c.id}><strong>{c.label}</strong>{c.wants && <span>{c.wants}</span>}<b>No objection</b>{only && why(only, only.turns.find(t => t.camp === c.id && t.reason))}</li>)}
      </ul>
      <div className="dr-actions">
        <button type="button" className="dp-link" aria-expanded={shown === 'said'} onClick={() => toggle('said')}>{reasoned ? 'Read why no critic objected' : 'Read what each critic said'}</button>
        <button type="button" className="dp-link" aria-expanded={shown === 'whole'} onClick={() => toggle('whole')}>Show my whole draft</button>
      </div>
      {shown === 'whole' && <p className="dr-draft">{joinDraft(draft.parts)}</p>}
      {shown === 'said' && sections.flatMap(s => s.turns.map(t => (
        <div key={t.id} className="dr-next">
          <p><strong>{label(t.camp)}{draft.parts.length > 1 ? `, passage ${s.number}` : ''}:</strong> <DraftWords said={t.text} text={s.part.debated_text ?? s.part.text} /></p>
          {!only && why(s, t)}
        </div>
      )))}
      {notes.length > 0 && (
        <>
          <h3>Optional: {notes.length === 1 ? 'one sentence was' : `${notes.length} sentences were`} hard to understand. These are not objections.</h3>
          {notes.map(n => (
            <div key={n.key} className="dr-card">
              <blockquote>“{n.quote}”</blockquote>
              <p className="dr-foot">{n.by.map(label).join(' and ')}: {n.text}</p>
              <button type="button" className="dp-link dr-back" aria-label={`Change this sentence: ${n.quote}`} onClick={() => onEdit(n.partId)}>Change this sentence</button>
            </div>
          ))}
        </>
      )}
      <p className="dr-next"><strong>What to do now:</strong> you can stop here and copy your draft{notes.length > 0 ? `, or change ${notes.length === 1 ? 'that sentence' : 'those sentences'} first` : `. If you change anything, you can have the ${count} critics read it again`}.</p>
      <div className="dr-actions">
        <button type="button" className="btn btn-primary" onClick={() => void copy()}>Copy my draft</button>
        {draft.agenda.length === 1 && <button type="button" className="dp-link" onClick={() => onEdit(draft.agenda[0])}>Edit my draft</button>}
        {draft.agenda.length > 1 && draft.agenda.map(id => (
          <button key={id} type="button" className="dp-link" onClick={() => onEdit(id)}>Edit passage {draft.parts.findIndex(p => p.id === id) + 1}</button>
        ))}
        <button type="button" className="dp-link" onClick={onClose}>Close</button>
      </div>
      <p role="status">{said}</p>
      <DraftExportButtons draft={draft} title={title} campLabel={label} viewpoints={camps.map(c => c.label)} />
      <p className="dr-foot">{SAVED}</p>
      <p className="dr-foot">“No objection” means these {count} AI critics found nothing to oppose. It does not promise that people will agree.</p>
    </div>
  );
}
