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
import type { CallCounts } from './callCounts';
import { countWord, draftSections, numberedProblems } from './draftDebateModel';
import { changedSinceRead } from './draftProblemScreenModel';
import { needsRun } from '../../hooks/useDebateStore/shared/draftList';
import { draftingNotesOf } from './draftProblemsModel';

export interface ReaderInfo { id: string; label: string; wants?: string }

function useCopy(draft: DraftTest) {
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

/** Design's words (t/3964#14): the results below are about wording the draft no longer has, with the way to test what it has. */
export function DraftChangedSections({ draft, runOff, onTest }: { draft: DraftTest; runOff?: ReactNode; onTest: (partId: string) => void }) {
  const changed = changedSinceRead(draft);
  if (changed.length === 0) return null;
  return (
    <>
      {changed.map(part => {
        const number = draft.parts.indexOf(part) + 1;
        const one = draft.parts.length === 1;
        return (
          <div key={part.id} className="dr-idea">
            <p>{one ? 'Your draft has' : `Section ${number} has`} changed since the readers read it. The results here are about the wording they read.</p>
            <button type="button" className="btn btn-sm dr-own" aria-label={one ? undefined : `Test this section: section ${number}`} disabled={!!runOff} onClick={() => onTest(part.id)}>Test this section</button>
          </div>
        );
      })}
      {runOff && <div className="dr-next">{runOff}</div>}
    </>
  );
}

export interface UnfinishedProps {
  draft: DraftTest;
  callsFor: (draft: DraftTest, partIds: readonly string[]) => CallCounts;
  company: string | null;
  /** Why this reader may not run the draft. Set = the run button is off. */
  runOff?: ReactNode;
  onOpen: (problemAt: number) => void;
  onTest: (partId: string) => void;
  onTestRest: () => void;
  onReadDebate?: () => void;
  onShowTable: () => void;
  onClose: () => void;
}

/** s14: what has been read so far, and the button that reads the rest. */
export function DraftUnfinished({ draft, callsFor, company, runOff, onOpen, onTest, onTestRest, onReadDebate, onShowTable, onClose }: UnfinishedProps) {
  const { said, copy } = useCopy(draft);
  const problems = numberedProblems(draft);
  const onAgenda = draft.agenda.map(id => draft.parts.find(p => p.id === id)).filter((p): p is DraftPart => !!p);
  const rest = onAgenda.filter(p => p.state !== 'done');
  const read = onAgenda.length - rest.length;
  // The run also redoes a finished section whose text has since changed, so the button and the cost count it.
  const calls = callsFor(draft, onAgenda.filter(needsRun).map(p => p.id));
  const changed = changedSinceRead(draft).length;
  const testLabel = changed > 0 ? `Test ${plural(rest.length + changed, 'section')}`
    : rest.length === 1 ? 'Test the other section' : `Test the other ${rest.length} sections`;
  const kept = changed === 0 ? 'What has been read is kept and not asked again.'
    : `What has been read is kept, except that the ${changed === 1 ? 'section you changed is' : 'sections you changed are'} read again.`;
  const status = (part: DraftPart): string => {
    if (part.state === 'stopped') return 'Stopped part way through';
    if (part.state !== 'done') return 'Not read';
    const mine = problems.filter(p => p.part.id === part.id).length;
    return mine > 0 ? `Read: ${plural(mine, 'problem')}` : 'Read: no problem listed';
  };
  return (
    <div className="dr-page">
      <p className="dr-idea" role="status"><strong>The test is not finished.</strong> {read} of {plural(onAgenda.length, 'section')} {read === 1 ? 'was' : 'were'} read.</p>
      <h2>{problems.length === 0 ? 'No problem listed so far' : `${plural(problems.length, 'problem')} so far`}, with {plural(rest.length, 'section')} still unread</h2>
      <ol className="dr-list">
        {onAgenda.map(part => {
          const at = problems.findIndex(p => p.part.id === part.id);
          const number = draft.parts.indexOf(part) + 1;
          return (
            <li key={part.id}>
              <div><strong>Section {number}, {part.title}</strong><span>{status(part)}</span></div>
              {part.state === 'done' && at >= 0 && <button type="button" className="dp-link" aria-label={`Open section ${number}`} onClick={() => onOpen(at)}>Open it</button>}
            </li>
          );
        })}
      </ol>
      <DraftChangedSections draft={draft} onTest={onTest} runOff={runOff} />
      <DraftOldResults draft={draft} />
      <p className="dr-next"><strong>What to do now:</strong> have the readers read {rest.length === 1 ? 'the other section' : `the other ${rest.length} sections`}. {kept}</p>
      <div className="dr-actions">
        <button type="button" className="btn btn-primary" disabled={!!runOff} onClick={onTestRest}>{testLabel}</button>
        {onReadDebate && <button type="button" className="dp-link" onClick={onReadDebate}>Read the debate so far</button>}
        <button type="button" className="dp-link" onClick={() => void copy()}>Copy my draft</button>
        <button type="button" className="dp-link" onClick={onShowTable}>Agenda, table and export</button>
        <button type="button" className="dp-link" onClick={onClose}>Close</button>
      </div>
      {runOff && changed === 0 && <div className="dr-next">{runOff}</div>}
      <p role="status">{said}</p>
      <p className="dr-foot">{SAVED}</p>
      <p className="dr-foot">{company ? `Uses your ${company} key. ` : ''}Usually {calls.fewest} to {calls.most} AI calls, never more than {calls.ceiling}.</p>
      <p className="dr-foot">These are AI readers, not people. Real readers may find problems they missed.</p>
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
  return (
    <div className="dr-page">
      <p className="dr-state">Finished. {count.replace(/^./, c => c.toUpperCase())} AI readers read your draft.</p>
      <h2>None of the {count} readers objected to {left > 0 ? 'the sections they read' : 'your draft'}</h2>
      <p>No reader objected, so there was no debate.</p>
      {left > 0 && <p className="dr-idea">{plural(left, 'section')} {left === 1 ? 'was' : 'were'} left out of the test and not read.</p>}
      <h3>Who read your draft</h3>
      <ul className="dr-readers">
        {camps.map(c => <li key={c.id}><strong>{c.label}</strong>{c.wants && <span>{c.wants}</span>}<b>No objection</b></li>)}
      </ul>
      <div className="dr-actions">
        <button type="button" className="dp-link" aria-expanded={shown === 'said'} onClick={() => toggle('said')}>Read what each reader said</button>
        <button type="button" className="dp-link" aria-expanded={shown === 'whole'} onClick={() => toggle('whole')}>Show my whole draft</button>
      </div>
      {shown === 'whole' && <p className="dr-draft">{joinDraft(draft.parts)}</p>}
      {shown === 'said' && draftSections(draft, transcript).flatMap(s => s.turns.map(t => (
        <p key={t.id} className="dr-next"><strong>{label(t.camp)}{draft.parts.length > 1 ? `, section ${s.number}` : ''}:</strong> {t.text}</p>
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
      <p className="dr-next"><strong>What to do now:</strong> you can stop here and copy your draft{notes.length > 0 ? ', or change those sentences first' : `. If you change anything, you can have the ${count} readers read it again`}.</p>
      <div className="dr-actions">
        <button type="button" className="btn btn-primary" onClick={() => void copy()}>Copy my draft</button>
        {draft.agenda.length === 1 && <button type="button" className="dp-link" onClick={() => onEdit(draft.agenda[0])}>Edit my draft</button>}
        {draft.agenda.length > 1 && draft.agenda.map(id => (
          <button key={id} type="button" className="dp-link" onClick={() => onEdit(id)}>Edit section {draft.parts.findIndex(p => p.id === id) + 1}</button>
        ))}
        <button type="button" className="dp-link" onClick={onClose}>Close</button>
      </div>
      <p role="status">{said}</p>
      <DraftExportButtons draft={draft} title={title} campLabel={label} viewpoints={camps.map(c => c.label)} />
      <p className="dr-foot">{SAVED}</p>
      <p className="dr-foot">“No objection” means these {count} AI readers found nothing to oppose. It does not promise that people will agree.</p>
    </div>
  );
}
