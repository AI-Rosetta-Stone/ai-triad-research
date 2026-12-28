// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the "Past reflection edits" screen: a list of ideas and the open one's card (docs/ux/past-edit-review.md). Desktop only.
// There is no "Accept all".

import { useRef, useState, useEffect } from 'react';
import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { chipOf, isDecided, ReviewRefusal, shownIdeas, type Order, type Show } from './pastEditModel';
import { loadDrafts, setDraft, usePastEditDrafts } from './pastEditDrafts';
import { CHIP_TONE, dayWords, easternWords } from './pastEditWords';
import { PastEditDetail } from './PastEditDetail';
import type { ReviewRunSummary } from '../../../bridge/reflectionReviewTypes';
import type { Busy, Draft, Failure, PastEditActions, ScreenIdea } from './types';
import './PastEdit.css';

interface Props {
  runId: string;
  /** When the run was made. */
  runCreatedAt: string;
  /** When the run file last changed. */
  runUpdatedAt: string;
  /** Every readable run, newest first. More than one, and the person can pick (t/3592). */
  runs?: readonly ReviewRunSummary[];
  onRun?: (runId: string) => void;
  /** In the run's order. */
  ideas: readonly ScreenIdea[];
  /** Something else in the app is unsaved. */
  otherUnsaved: boolean;
  actions: PastEditActions;
  onClose: () => void;
}

const NO_DRAFT: Draft = { newIdeas: {} };
const NO_DRAFTS: Record<string, Draft> = {};

const open = (idea: ScreenIdea): boolean => { const chip = chipOf(idea); return chip === 'Undone' || !isDecided(chip); };

const ideasWords = (n: number): string => `${n} idea${n === 1 ? '' : 's'}`;

/** Which run is open; a choice once there is more than one. */
function RunLine({ runId, runCreatedAt, runs = [], onRun, ideas, decided, disabled }: Pick<Props, 'runId' | 'runCreatedAt' | 'runs' | 'onRun'> & { ideas: number; decided: number; disabled: boolean }) {
  if (runs.length < 2 || !onRun) return <span className="past-edit-meta past-edit-run">Run of {dayWords(runCreatedAt)} · {ideasWords(ideas)} · {decided} decided</span>;
  return (
    <span className="past-edit-meta past-edit-run">
      <label>Run
        <select value={runId} disabled={disabled} onChange={e => onRun(e.target.value)}>
          {runs.map(r => <option key={r.runId} value={r.runId}>{easternWords(r.createdAt)} · {ideasWords(r.items)} · {r.undecided} undecided</option>)}
        </select>
      </label>
      Run id: <code>{runId}</code> · {decided} decided
    </span>
  );
}

export function PastEditReview({ runId, runCreatedAt, runUpdatedAt, runs, onRun, ideas, otherUnsaved, actions, onClose }: Props) {
  const [show, setShow] = useState<Show>('undecided');
  const [order, setOrder] = useState<Order>('as_run');
  const rows = shownIdeas(ideas, show, order) as ScreenIdea[];
  const [selectedId, setSelectedId] = useState<string | null>(() => rows[0]?.item.node_id ?? null);
  useState(loadDrafts);
  const drafts = usePastEditDrafts(s => s.runs?.[runId] ?? NO_DRAFTS);
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<(Failure & { nodeId: string }) | null>(null);
  const [focusTitle, setFocusTitle] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The open idea stays open after it leaves the list (an accepted card shows the result and Undo).
  const selected = ideas.find(i => i.item.node_id === selectedId) ?? rows[0];

  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusTitle) return;
    if (mainRef.current) mainRef.current.scrollTop = 0;
    titleRef.current?.focus({ preventScroll: true });
  }, [focusTitle]);

  const changeShow = (next: Show) => {
    setShow(next);
    const listed = shownIdeas(ideas, next, order) as ScreenIdea[];
    if (!listed.some(i => i.item.node_id === selected?.item.node_id)) setSelectedId(listed[0]?.item.node_id ?? null);
  };

  const moveToNext = (fromId: string) => {
    const all = shownIdeas(ideas, 'all', order) as ScreenIdea[];
    const at = all.findIndex(i => i.item.node_id === fromId);
    const next = [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))].find(open);
    if (!next) return;
    setSelectedId(next.item.node_id);
    setFocusTitle(n => n + 1);
  };

  const act = async (nodeId: string, action: Exclude<Busy, null>, run: () => Promise<void>) => {
    setBusy(action);
    setFailure(null);
    setSelectedId(nodeId);
    try {
      await run();
      if (action === 'keep' || action === 'skip') moveToNext(nodeId);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'PastEditReview', level: 'error', message: `Past-edit ${action} failed for ${nodeId}`,
        error: { name: error.name, message: error.message, stack: error.stack },
      });
      setFailure({ nodeId, action, message: error instanceof ActionableError ? error.problem : error.message, refused: error instanceof ReviewRefusal });
    } finally {
      setBusy(null);
    }
  };

  const decided = ideas.filter(i => !open(i)).length;

  return (
    <div className="past-edit">
      <header className="past-edit-head">
        <h1>Past reflection edits</h1>
        <RunLine runId={runId} runCreatedAt={runCreatedAt} runs={runs} onRun={onRun} ideas={ideas.length} decided={decided} disabled={busy !== null} />
        <label>Show
          <select value={show} onChange={e => changeShow(e.target.value as Show)}>
            <option value="undecided">Undecided</option>
            <option value="all">All</option>
            <option value="decided">Decided</option>
            <option value="attention">Needs attention</option>
          </select>
        </label>
        <label>Order
          <select value={order} onChange={e => setOrder(e.target.value as Order)}>
            <option value="as_run">As run (newest changes first)</option>
            <option value="least_sure">Least sure first</option>
          </select>
        </label>
        <button type="button" className="btn" aria-label="Close" onClick={onClose}>×</button>
      </header>
      <div className="past-edit-screen">
        <nav className="past-edit-list" aria-label="Ideas">
          {rows.map(idea => {
            const chip = chipOf(idea);
            const id = idea.item.node_id;
            return (
              <button type="button" key={id} aria-current={id === selected?.item.node_id ? 'true' : undefined} disabled={busy !== null}
                onClick={() => { setSelectedId(id); setFailure(null); }}>
                {idea.current?.label ?? id}
                <span className="past-edit-meta"><code>{id}</code> · {idea.campName} · {idea.item.category}</span>
                <span className={`past-edit-chip past-edit-${CHIP_TONE[chip]}`}>{chip}</span>
              </button>
            );
          })}
          {rows.length === 0 && <p className="past-edit-meta past-edit-empty">No ideas to show here.</p>}
        </nav>
        <main className="past-edit-main" ref={mainRef}>
          {selected && (
            <PastEditDetail key={selected.item.node_id} idea={selected} runUpdatedAt={runUpdatedAt}
              draft={drafts[selected.item.node_id] ?? NO_DRAFT}
              onDraft={draft => setDraft(runId, selected.item.node_id, draft)}
              otherUnsaved={otherUnsaved} busy={busy} titleRef={titleRef} actions={actions}
              failure={failure?.nodeId === selected.item.node_id ? failure : null}
              onAct={(action, run) => { void act(selected.item.node_id, action, run); }}
              onNext={() => moveToNext(selected.item.node_id)} />
          )}
        </main>
      </div>
    </div>
  );
}
