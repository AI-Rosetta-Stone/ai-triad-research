// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2472 (Design t/2470#3, store t/2473): a delete can be undone.
//   - After a delete: a toast `Deleted N entries` (`Deleted 1 entry`) with Undo, about 10 s; the timer pauses while the pointer is over it or focus is inside it.
//     Undo reverts the LAST delete only; the toast then says `Entries restored` for 4 s. It never steals focus when it appears.
//   - More > `Restore original` (only while the debate has a restore point), with the muted line `Before the first delete, {date}`; a confirmation
//     dialog (focus starts on Cancel, Esc cancels, the confirm button is the danger style); then `Original debate restored` and the transcript scrolls to the top.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useDialog } from '../shared/useDialog';
import './DebateUndo.css';

/** Where the toast renders: a row in the bottom stack, between the transcript and the composer or notice (Design p/14#674). DebateWorkspace owns the slot. */
export const UNDO_SLOT_ID = 'debate-undo-slot';

export const DELETE_TOAST_MS = 10_000;
export const NOTICE_TOAST_MS = 4_000;

export const deletedMessage = (n: number): string => `Deleted ${n} ${n === 1 ? 'entry' : 'entries'}`;

/** The restore point's `taken_at` as a short local date and time (`Dec 17, 10:42 AM`). */
export function restoreDateLabel(takenAt: string | undefined): string {
  const d = takenAt ? new Date(takenAt) : null;
  if (!d || Number.isNaN(d.getTime())) return 'Before the first delete';
  return `Before the first delete, ${d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
}

/** A toast with an optional action. The timer pauses while the pointer is over it or focus is inside it, and the remaining time carries on after. */
export function UndoToast({ message, announce, actionLabel, onAction, durationMs, onDone }: {
  message: string;
  /** What a screen reader hears once; defaults to the visible message. */
  announce?: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
  onDone: () => void;
}) {
  const remaining = useRef(durationMs);
  const startedAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const pausedBy = useRef(0);

  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const start = useCallback(() => {
    clear();
    startedAt.current = Date.now();
    timer.current = setTimeout(() => onDoneRef.current(), remaining.current);
  }, []);
  const pause = () => {
    pausedBy.current += 1;
    if (pausedBy.current === 1 && startedAt.current != null) {
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
      clear();
    }
  };
  const resume = () => {
    pausedBy.current = Math.max(0, pausedBy.current - 1);
    if (pausedBy.current === 0) start();
  };

  useEffect(() => { start(); return clear; }, [start]);

  return (
    <div
      className="debate-undo-toast" role="status" aria-live="polite" aria-atomic="true"
      onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume}
    >
      <span className="debate-undo-toast-text" aria-hidden="true">{message}</span>
      <span className="sr-only">{announce ?? message}</span>
      {actionLabel && onAction && <button type="button" className="debate-undo-toast-action" onClick={onAction}>{actionLabel}</button>}
    </div>
  );
}

type Notice = { key: number; text: string };

/** The restore-point confirmation (the app's standard modal pattern: Cancel has the focus, Esc cancels, the confirm is the danger button). */
export function RestoreOriginalDialog({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { dialogRef, titleId } = useDialog({ onCancel, initialFocusRef: cancelRef });
  const bodyId = useId();
  return (
    <div className="dialog-overlay" onClick={onCancel}>
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal aria-labelledby={titleId} aria-describedby={bodyId} onClick={(e) => e.stopPropagation()}>
        <h3 id={titleId}>Restore the original debate?</h3>
        <p id={bodyId}>This brings the debate back to how it was before the first delete. Everything added or changed since then is lost, including new statements.</p>
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>Restore original</button>
        </div>
      </div>
    </div>
  );
}

function scrollTranscriptToTop(): void {
  const scroller = document.querySelector<HTMLElement>('.debate-scroll-content');
  if (!scroller) return;
  if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0 });
  else scroller.scrollTop = 0;
}

export interface DebateUndo {
  /** The toast (delete, notice) and the confirmation dialog, to render once beside the More menu. */
  node: ReactNode;
  /** The More menu input: absent while the debate has no restore point. */
  restoreItem: { label: string; reason: string; onSelect: () => void } | undefined;
}

export function useDebateUndo(): DebateUndo {
  const activeDebate = useDebateStore(s => s.activeDebate);
  const deleteUndo = useDebateStore(s => s.deleteUndo);
  const undoLastDelete = useDebateStore(s => s.undoLastDelete);
  const restoreOriginal = useDebateStore(s => s.restoreOriginal);
  const [dismissed, setDismissed] = useState<unknown>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirming, setConfirming] = useState(false);
  const noticeKey = useRef(0);
  const say = (text: string) => { noticeKey.current += 1; setNotice({ key: noticeKey.current, text }); };

  const restorePoint = activeDebate?.restore_point;
  // The delete toast shows while the store holds an undo copy of THIS debate that the toast has not been dismissed for.
  const pending = deleteUndo && activeDebate && deleteUndo.id === activeDebate.id && deleteUndo !== dismissed ? deleteUndo : null;
  const removed = pending && activeDebate ? Math.max(1, pending.transcript.length - activeDebate.transcript.length) : 0;

  const undo = async () => {
    setDismissed(pending);
    try {
      await undoLastDelete();
      say('Entries restored');
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-undo', level: 'error', message: 'Failed to undo the last delete', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
      say(restorePoint ? 'Could not restore the entries. Use Restore original in More.' : 'Could not restore the entries.');
    }
  };

  const restore = async () => {
    setConfirming(false);
    try {
      await restoreOriginal();
      say('Original debate restored');
      scrollTranscriptToTop();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-undo', level: 'error', message: 'Failed to restore the original debate', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
      say('Could not restore the original debate.');
    }
  };

  const toasts = (
    <>
      {pending && removed > 0 && !notice && (
        <UndoToast
          key={`del-${pending.transcript.length}`}
          message={deletedMessage(removed)} announce={`${deletedMessage(removed)}. Undo available.`}
          actionLabel="Undo" onAction={() => { void undo(); }} durationMs={DELETE_TOAST_MS} onDone={() => setDismissed(pending)}
        />
      )}
      {notice && <UndoToast key={`n-${notice.key}`} message={notice.text} durationMs={NOTICE_TOAST_MS} onDone={() => setNotice(null)} />}
    </>
  );
  const slot = typeof document !== 'undefined' ? document.getElementById(UNDO_SLOT_ID) : null;
  const node = (
    <>
      {slot ? createPortal(toasts, slot) : toasts}
      {confirming && <RestoreOriginalDialog onConfirm={() => { void restore(); }} onCancel={() => setConfirming(false)} />}
    </>
  );

  const restoreItem = useMemo(
    () => (restorePoint ? { label: 'Restore original', reason: restoreDateLabel(restorePoint.taken_at), onSelect: () => setConfirming(true) } : undefined),
    [restorePoint],
  );
  return { node, restoreItem };
}
