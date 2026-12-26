import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useOllamaWait } from './useOllamaWait';
import './StatementProgressIndicator.css';

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function StatementProgressIndicator() {
  const { debateGenerating, debateActivity, debateStepStartedAt, debateError } = useDebateStore(
    useShallow(s => ({
      debateGenerating: s.debateGenerating,
      debateActivity: s.debateActivity,
      debateStepStartedAt: s.debateStepStartedAt,
      debateError: s.debateError,
    }))
  );
  const entries = useDebateStore(s => s.activeDebate?.transcript.length ?? 0);
  // t/3512: any change the reader can see restarts the wait.
  const wait = useOllamaWait(debateGenerating && !debateError ? `${debateStepStartedAt}|${debateActivity}|${entries}` : null);

  const [elapsed, setElapsed] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (debateGenerating && debateStepStartedAt !== null) {
      setElapsed(Date.now() - debateStepStartedAt);
      intervalRef.current = setInterval(() => {
        setElapsed(Date.now() - (debateStepStartedAt as number));
      }, 1000);
    } else {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    }
    return () => {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [debateGenerating, debateStepStartedAt]);

  // TL note 1: clear interval immediately when error occurs — don't wait for unmount
  useEffect(() => {
    if (debateError && intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, [debateError]);

  if (!debateGenerating && !debateError) return null;

  if (debateError) {
    return (
      <div className="stmt-progress stmt-progress--error" role="alert">
        <span className="stmt-progress-icon stmt-progress-icon--error" aria-hidden="true" />
        <span className="stmt-progress-label">{debateError}</span>
      </div>
    );
  }

  return (
    <>
    <div className="stmt-progress stmt-progress--generating" aria-live="polite">
      <span className="stmt-progress-spinner" aria-hidden="true" />
      <span className="stmt-progress-label">{debateActivity ?? 'Generating…'}</span>
      <span className="stmt-progress-timer" aria-label={`Elapsed: ${formatElapsed(elapsed)}`}>
        {formatElapsed(elapsed)}
      </span>
    </div>
    {wait && <p className="stmt-progress-wait" aria-hidden="true">{wait.line}</p>}
    {/* Design t/3512#3: announced when the sentence changes, not on each tick of the time. */}
    <span className="stmt-progress-sr" aria-live="polite">{wait?.sentence}</span>
    </>
  );
}
