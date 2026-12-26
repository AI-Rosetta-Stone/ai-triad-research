// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { clearLostSave, useLostSaves } from './lostSaves';

// t/3194: an automatic save that failed is said where the work is, not only on the way out.

export function Unsaved({ show, what, onRetry }: { show: boolean; what: string; onRetry: () => void }) {
  if (!show) return null;
  return (
    <p className="topic-status topic-status--warning" role="alert">
      ⚠ Your latest {what} are not saved. <button type="button" className="btn" onClick={onRetry}>Try again</button>
    </p>
  );
}

export const NEXT_STEP = 'Leave and open setup again. If it still fails, check the topic\u2019s setup files.';

/** t/3495: a saved file that could not be read, and what to do about it. */
export function ReadProblem({ problem }: { problem: string | null }) {
  if (!problem) return null;
  return (
    <div className="topic-status topic-status--error" role="alert">
      <p>⚠ <span>{problem}</span></p>
      <p>{NEXT_STEP}</p>
    </div>
  );
}

/** t/3497: saves that failed after their screen had gone. */
export function LostSaves() {
  return useLostSaves().map(stage => (
    <p key={stage} className="topic-status topic-status--warning" role="alert">
      ⚠ Your last changes in step {stage} were not saved. Check that step and enter them again.{' '}
      <button type="button" className="btn" onClick={() => clearLostSave(stage)}>Dismiss</button>
    </p>
  ));
}
