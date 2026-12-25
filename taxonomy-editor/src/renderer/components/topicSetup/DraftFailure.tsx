// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3334: what was typed could not be saved on the way out; the person decides.

import type { TopicStepResult } from '../../../shared/topicSetupContract';

export function DraftFailure({ failure, onLeaveAnyway, onStay }: { failure: TopicStepResult | null; onLeaveAnyway: () => void; onStay: () => void }) {
  if (!failure) return null;
  return (
    <div className="topic-status topic-status--error" role="alert">
      <p><strong>⚠ What you typed was not saved</strong></p>
      {failure.error && <p>{failure.error.problem}</p>}
      <button type="button" className="btn btn-primary" onClick={onStay}>Stay here</button>
      <button type="button" className="btn" onClick={onLeaveAnyway}>Leave without saving</button>
    </div>
  );
}
