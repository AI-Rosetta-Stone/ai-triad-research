// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useShallow } from 'zustand/react/shallow';
import { useTopicSeats } from '../../topic/seats';
import { spentPoolNotice } from '../../utils/freePoolNotice';
import { SpentPoolBanner } from './SpentPoolActions';
import { isDeliveredOpening } from '../../hooks/useDebateStore/slices/clarificationSliceHelpers';

/** The opening phase's error line. A spent free pool gets its own banner: Retry only once it can work (t/3730). */
function OpeningError({ message, retry }: { message: string | null; retry: boolean }) {
  const setError = useDebateStore(s => s.setError);
  const runOpeningStatements = useDebateStore(s => s.runOpeningStatements);
  const resume = () => { setError(null); void runOpeningStatements('OpeningPanel.retry'); };
  if (!message) return null;
  if (spentPoolNotice(message)) return <SpentPoolBanner message={message} onRetry={resume} onDismiss={() => setError(null)} />;
  return (
    <div className="debate-error">
      <span className="debate-error-text">{message}</span>
      {retry && <button className="debate-error-retry" onClick={resume}>Retry</button>}
      <button className="debate-error-dismiss" onClick={() => setError(null)} title="Dismiss" aria-label="Dismiss">&times;</button>
    </div>
  );
}

/** t/3730: while the free pool is spent, resuming can't work; the banner above offers Retry when it can. */
function ResumeOpenings({ error }: { error: string | null }) {
  const runOpeningStatements = useDebateStore(s => s.runOpeningStatements);
  if (error && spentPoolNotice(error)) return null;
  return (
    <div className="debate-action-bar-inner">
      <button className="btn btn-primary" onClick={() => void runOpeningStatements('OpeningPanel.resume')}>
        Resume Opening Statements
      </button>
    </div>
  );
}

export function OpeningActions() {
  const { activeDebate, debateGenerating, debateError, submitUserOpening } = useDebateStore(
    useShallow(s => ({ activeDebate: s.activeDebate, debateGenerating: s.debateGenerating, debateError: s.debateError, submitUserOpening: s.submitUserOpening }))
  );
  const [statement, setStatement] = useState('');
  const seats = useTopicSeats();
  const [submitting, setSubmitting] = useState(false);

  if (!activeDebate) return null;

  const isGenerating = !!debateGenerating;
  const userIsPover = activeDebate.user_is_pover;
  const hasUserOpening = activeDebate.transcript.some(
    (e) => e.type === 'opening' && e.speaker === 'user',
  );

  if (isGenerating) {
    return (
      <div className="debate-action-bar">
        <OpeningError message={debateError} retry={false} />
        <div className="debate-action-hint">Delivering opening statements...</div>
      </div>
    );
  }

  if (userIsPover && !hasUserOpening) {
    const handleSubmit = async () => {
      if (!statement.trim() || submitting) return;
      setSubmitting(true);
      await submitUserOpening(statement.trim());
      setStatement('');
      setSubmitting(false);
    };

    return (
      <div className="debate-action-bar">
        <OpeningError message={debateError} retry />
        <div className="debate-action-hint">It's your turn. Deliver your opening statement.</div>
        <div className="debate-clarification-input">
          <textarea
            className="debate-answer-textarea"
            placeholder="Your opening statement..."
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            rows={4}
            autoFocus
          />
          <div className="debate-clarification-buttons">
            <button
              className="btn btn-primary"
              onClick={handleSubmit}
              disabled={!statement.trim() || submitting}
            >
              {submitting ? 'Submitting...' : 'Deliver Opening Statement'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const aiPoversExpected = (activeDebate.active_povers ?? []).filter(p => p !== 'user');
  const aiPoversWithOpening = activeDebate.transcript
    .filter(isDeliveredOpening) // t/3488: an empty or failed opening is still owed
    .map(e => e.speaker);
  const missingPovers = aiPoversExpected.filter(p => !aiPoversWithOpening.includes(p));

  if (missingPovers.length > 0) {
    return (
      <div className="debate-action-bar">
        <OpeningError message={debateError} retry />
        <div className="debate-action-hint">
          {missingPovers.length === 1
            ? `${seats.find(s => s.key === missingPovers[0])?.label ?? missingPovers[0]} still needs to deliver an opening statement.`
            : `${missingPovers.length} debaters still need to deliver opening statements.`}
        </div>
        <ResumeOpenings error={debateError} />
      </div>
    );
  }

  return (
    <div className="debate-action-bar">
      <div className="debate-action-hint">Opening statements complete.</div>
    </div>
  );
}
