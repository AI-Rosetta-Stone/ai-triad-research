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

/** t/3497: saves that failed after their screen had gone. */
export function LostSaves() {
  return useLostSaves().map(stage => (
    <p key={stage} className="topic-status topic-status--warning" role="alert">
      ⚠ What you changed in step {stage} while the AI was working was not saved. Check that step and enter it again.{' '}
      <button type="button" className="btn" onClick={() => clearLostSave(stage)}>Dismiss</button>
    </p>
  ));
}
