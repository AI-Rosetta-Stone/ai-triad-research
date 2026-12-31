// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796 (spec 4.2): the Problems to fix list of a Test my draft debate. Presentational: the saved parts come in, what the author did goes out.

import { useEffect, useMemo, useRef, useState } from 'react';
import { scrollWithin } from '../../utils/scrollWithin';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { problemsViewOf, type ProblemEntry, isWarningLine, partWarnings } from './draftProblemsModel';
import { ProblemCard, type ProblemActions } from './ProblemCard';
import { ProblemsTable, type ProblemFields } from './ProblemsTable';
import { DraftExportButtons } from './DraftExportButtons';
import { EarlierProblems } from './EarlierProblems';
import './ProblemsToFix.css';

const keyOf = (e: ProblemEntry): string => `${e.part.id}/${e.problem.id}`;

function SetAside({ entries, actions }: { entries: readonly ProblemEntry[]; actions: ProblemActions }) {
  if (entries.length === 0) return null;
  return (
    <details className="dp-set-aside">
      <summary>Set aside ({entries.length})</summary>
      <ul>
        {entries.map(e => (
          <li key={keyOf(e)}>
            <span>Part {e.partNumber}: {e.problem.title}</span>
            <button type="button" className="btn btn-ghost btn-sm" aria-label={`Bring back: ${e.problem.title}`} onClick={() => actions.onAnswer(e.part.id, e.problem.id, undefined)}>Bring back</button>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ProblemsToFix({ draft, campLabel, viewpoints, actions, onFields, title = 'Problems to fix', sources, show = null, summaryAbove = false }: {
  /** The screen shows the summary sentence itself, above both its columns. */
  summaryAbove?: boolean;
  /** Ask to see one part's problems: a new object each time it is asked. */
  show?: { partId: string } | null;
  /** The document export's heading, and the lines of the sources the debate cited. */
  title?: string;
  sources?: () => readonly string[];
  draft: DraftTest; campLabel: (id: string) => string; actions: ProblemActions;
  /** Names of the debaters who took part. */
  viewpoints: readonly string[];
  /** Saves the table's editable cells; without it they are read-only. */
  onFields?: (partId: string, problemId: string, fields: ProblemFields) => void;
}) {
  const [as, setAs] = useState<'cards' | 'table'>('cards');
  const view = useMemo(() => problemsViewOf(draft), [draft]);
  const [opened, setOpened] = useState<string | null>(null);
  // One card is open: the one the author opened, else the first still unanswered.
  const openKey = view.open.some(e => keyOf(e) === opened) ? opened : keyOf(view.open.find(e => !e.problem.answer) ?? view.open[0] ?? { part: { id: '' }, problem: { id: '' } } as ProblemEntry);
  const running = view.running;
  const root = useRef<HTMLElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const first = show && viewRef.current.open.find(e => e.part.id === show.partId);
    if (!first) return;
    setAs('cards');
    setOpened(keyOf(first));
    const frame = window.requestAnimationFrame(() => {
      const card = root.current?.querySelector<HTMLElement>(`[data-problem="${CSS.escape(keyOf(first))}"]`);
      scrollWithin(card, { block: 'start' });
      card?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [show]);
  return (
    <section ref={root} className="dp-panel" aria-label="Problems to fix" tabIndex={-1}>
      {!summaryAbove && <p className="dp-summary" role="status">{view.summary}</p>}
      <div className="dp-views" role="group" aria-label="Show as">
        <button type="button" aria-pressed={as === 'cards'} onClick={() => setAs('cards')}>Cards</button>
        <button type="button" aria-pressed={as === 'table'} onClick={() => setAs('table')}>Table</button>
      </div>
      {as === 'table'
        ? (
          <>
            <DraftExportButtons draft={draft} title={title} campLabel={campLabel} viewpoints={viewpoints} sources={sources} />
            <ProblemsTable draft={draft} open={view.open} campLabel={campLabel} viewpoints={viewpoints} onFields={onFields} onOpen={e => { setOpened(keyOf(e)); setAs('cards'); }} />
          </>
        )
        : view.open.map(e => <ProblemCard key={keyOf(e)} entry={e} open={keyOf(e) === openKey} onOpen={() => setOpened(keyOf(e))} actions={actions} campLabel={campLabel} />)}
      {as === 'cards' && partWarnings(draft, view.open, campLabel, 'this part').map(line => <p key={line} className={isWarningLine(line) ? 'dp-warning' : 'dp-note'}>{line}</p>)}
      {running.length > 0 && (
        <p className="dp-note">{running.length === 1 ? `Part ${running[0]} is still running. Its` : `Parts ${running.join(', ')} are still running. Their`} problems appear here when {running.length === 1 ? 'it finishes' : 'they finish'}.</p>
      )}
      <SetAside entries={view.setAside} actions={actions} />
      <EarlierProblems draft={draft} />
    </section>
  );
}
