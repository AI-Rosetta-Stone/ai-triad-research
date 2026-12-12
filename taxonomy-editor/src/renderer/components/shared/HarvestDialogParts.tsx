// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The frame, result view and action row of HarvestDialog (t/1587, t/1576). Presentational:
// the dialog owns the state and passes values and handlers down.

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
  onClose: () => void;
  onGenerate: () => void;
  onApply: () => void;
}

export function HarvestActions({ needsGeneration, generating, applying, checkedCount, onClose, onGenerate, onApply }: ActionsProps) {
  return (
    <div className="dialog-actions">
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
        {applying ? 'Applying...' : `Apply ${checkedCount} items`}
      </button>
    </div>
  );
}
