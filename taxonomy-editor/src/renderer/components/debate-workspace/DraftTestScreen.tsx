// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3778 (spec 4.2): the screen the draft's author works on: the agenda beside the problems, and the revised draft with the chosen fixes and prepared
// replies. Presentational: everything that saves or runs comes in as a callback, so mounting it is only wiring.

import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { joinDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { DraftAgenda, type AgendaActions, type FurtherDebate } from './DraftAgenda';
import { ProblemsToFix } from './ProblemsToFix';
import type { CallCounts } from './callCounts';
import type { Camp } from './draftAgendaModel';
import { problemsViewOf } from './draftProblemsModel';
import { scrollWithin } from '../../utils/scrollWithin';
import './DraftTestScreen.css';

type ProblemProps = ComponentProps<typeof ProblemsToFix>;

export interface DraftTestScreenProps {
  draft: DraftTest;
  title: string;
  camps: readonly Camp[];
  agenda: Omit<AgendaActions, 'onShowProblems'>;
  callsFor: (partIds: readonly string[]) => CallCounts;
  busy: boolean;
  activity: string | null;
  /** t/3871: why this reader may not run the draft. */
  runOff?: ReactNode;
  further?: FurtherDebate;
  problems: ProblemProps['actions'];
  onFields?: ProblemProps['onFields'];
  sources?: ProblemProps['sources'];
  /** t/3964: opens the debate page. Absent until something has been debated. */
  onReadDebate?: () => void;
}

/** The draft as it now reads, and the replies prepared for the parts kept as they were. */
function RevisedDraft({ draft }: { draft: DraftTest }) {
  const replies = draft.parts.flatMap((part, i) => (part.problems ?? []).filter(p => p.answer?.kind === 'kept').map(p => ({ key: `${part.id}/${p.id}`, number: i + 1, title: p.title, reply: p.answer?.reply ?? '' })));
  return (
    <div className="dt-revised">
      <p className="dt-draft">{joinDraft(draft.parts)}</p>
      {replies.length > 0 && (
        <>
          <h4>Replies prepared</h4>
          <ul>{replies.map(r => <li key={r.key}><strong>Part {r.number}: {r.title}</strong><span>{r.reply}</span></li>)}</ul>
        </>
      )}
    </div>
  );
}

const changesIn = (draft: DraftTest): number => draft.parts.reduce((n, p) => n + (p.problems ?? []).filter(x => x.answer?.kind === 'changed').length, 0);

export function DraftTestScreen({ draft, title, camps, agenda, callsFor, busy, activity, runOff, further, problems, onFields, sources, onReadDebate }: DraftTestScreenProps) {
  const [revised, setRevised] = useState(false);
  const [show, setShow] = useState<{ partId: string } | null>(null);
  const columns = useRef<HTMLDivElement>(null);
  const view = problemsViewOf(draft);
  const changes = changesIn(draft);
  // The keyboard goes where the view goes (t/3778, Design).
  const goToProblems = () => {
    const panel = columns.current?.querySelector<HTMLElement>('.dp-panel');
    scrollWithin(panel, { block: 'start' });
    panel?.focus({ preventScroll: true });
  };
  const campLabel = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  return (
    <div className="dt-screen">
      <div className="dt-top">
        {onReadDebate && <button type="button" className="btn btn-sm" onClick={onReadDebate}>Read the debate</button>}
        <button type="button" className="btn btn-sm" aria-pressed={revised} onClick={() => setRevised(v => !v)}>
          {revised ? 'Back to the problems' : `See my revised draft (${changes} ${changes === 1 ? 'change' : 'changes'})`}
        </button>
      </div>
      {!revised && <p className="dp-summary" role="status">{view.summary}</p>}
      {/* On a narrow screen the problems sit below the whole agenda. */}
      {!revised && view.open.length > 0 && (
        <button type="button" className="dp-link dt-to-problems" onClick={goToProblems}>Go to problems ({view.open.length})</button>
      )}
      {revised ? <RevisedDraft draft={draft} /> : (
        <div className="dt-columns" ref={columns}>
          <DraftAgenda draft={draft} camps={camps} actions={{ ...agenda, onShowProblems: partId => setShow({ partId }) }} callsFor={callsFor} busy={busy} activity={activity} runOff={runOff} further={further} />
          <ProblemsToFix draft={draft} title={title} campLabel={campLabel} viewpoints={camps.map(c => c.label)} actions={problems} onFields={onFields} sources={sources} show={show} summaryAbove />
        </div>
      )}
    </div>
  );
}
