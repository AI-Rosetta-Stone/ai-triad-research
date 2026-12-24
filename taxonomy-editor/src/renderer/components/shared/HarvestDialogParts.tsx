// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The frame, result view and action row of HarvestDialog (t/1587, t/1576). Presentational:
// the dialog owns the state and passes values and handlers down.

import { useRef } from 'react';
import type { ReactNode } from 'react';
import type { UseDialogResult } from './useDialog';

interface FrameProps {
  isFileMode: boolean;
  onClose: () => void;
  dialogRef: UseDialogResult['dialogRef'];
  titleId: string;
  children: ReactNode;
}

/** File mode renders inline; debate mode is a modal overlay with dialog semantics. */
export function HarvestFrame({ isFileMode, onClose, dialogRef, titleId, children }: FrameProps) {
  return (
    <div className={isFileMode ? '' : 'dialog-overlay'} onClick={isFileMode ? undefined : onClose}>
      <div
        ref={dialogRef}
        className={isFileMode ? 'harvest-dialog' : 'dialog harvest-dialog'}
        role={isFileMode ? undefined : 'dialog'}
        aria-modal={isFileMode ? undefined : true}
        aria-labelledby={isFileMode ? undefined : titleId}
        onClick={e => e.stopPropagation()}
      >
        <h2 id={isFileMode ? undefined : titleId}>Harvest Debate Findings</h2>
        <p className="harvest-subtitle">Select findings to promote into the taxonomy. Review and edit before applying.</p>
        {children}
      </div>
    </div>
  );
}

export function HarvestResult({ result, onClose }: { result: { applied: number; failed: number }; onClose: () => void }) {
  return (
    <div className="harvest-result">
      <div className="harvest-result-summary">
        Applied {result.applied} items{result.failed > 0 ? `, ${result.failed} failed` : ''}.
      </div>
      <div className="dialog-actions">
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}

interface ActionsProps {
  needsGeneration: boolean;
  generating: boolean;
  applying: boolean;
  checkedCount: number;
  totalCount: number;
  onClose: () => void;
  onGenerate: () => void;
  onApply: () => void;
}

export function HarvestActions({ needsGeneration, generating, applying, checkedCount, totalCount, onClose, onGenerate, onApply }: ActionsProps) {
  return (
    <div className="dialog-actions">
      <span className="harvest-chosen" role="status">{checkedCount} of {totalCount} chosen</span>
      <button className="btn" onClick={onClose}>Cancel</button>
      {needsGeneration && (
        <button className="btn" onClick={onGenerate} disabled={generating}>
          {generating ? 'Generating...' : 'Generate Descriptions'}
        </button>
      )}
      <button
        className="btn btn-primary"
        onClick={onApply}
        disabled={checkedCount === 0 || applying || needsGeneration}
      >
        {applying ? 'Applying...' : `Apply ${checkedCount} ${checkedCount === 1 ? 'item' : 'items'}`}
      </button>
    </div>
  );
}

type Tickable = { checked: boolean };
type SetItems<T> = React.Dispatch<React.SetStateAction<T[]>>;

/** Ticks one row; with Shift held, gives every row back to the last one clicked the same state. */
export function useRangeToggle<T extends Tickable>(setItems: SetItems<T>) {
  const last = useRef<number | null>(null);
  return (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const { checked } = event.target;
    const anchor = (event.nativeEvent as MouseEvent).shiftKey && last.current !== null ? last.current : index;
    last.current = index;
    const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
    setItems(prev => prev.map((item, i) => (i >= from && i <= to ? { ...item, checked } : item)));
  };
}

export function HarvestGroupHeading<T extends Tickable>({ title, items, setItems }: {
  title: string; items: T[]; setItems: SetItems<T>;
}) {
  const chosen = items.filter(i => i.checked).length;
  return (
    <div className="harvest-group-heading">
      <h3>{title} ({chosen}/{items.length})</h3>
      <button
        type="button"
        className="btn btn-sm"
        aria-label={`Select all in this group: ${title}`}
        disabled={chosen === items.length}
        onClick={() => setItems(prev => prev.map(item => ({ ...item, checked: true })))}
      >
        Select all in this group
      </button>
    </div>
  );
}

export const NOT_SAVED_NOTE = 'For information only: Harvest does not save these.';

/** A group Apply never writes: no checkboxes, and it says so. */
export function ReadOnlyHeading({ title, count }: { title: string; count: number }) {
  return (
    <div className="harvest-group-heading">
      <h3>{title} ({count})</h3>
      <span className="harvest-info-only">{NOT_SAVED_NOTE}</span>
    </div>
  );
}
