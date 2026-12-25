// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193 (docs/ux/new-topic-flow.md 3.5): the states every step has. Each uses an icon and words, never colour alone.

import { useState } from 'react';
import type { TopicStepResult } from '../../../shared/topicSetupContract';
import { money } from './setupSteps';
import type { TopicStepProgress } from './useTopicStep';
import './TopicSetup.css';

export interface StepStatusActions {
  onCancel: () => void;
  onRetry: () => void;
  onRaiseBudget: (budgetUsd: number) => void;
  onStop: () => void;
  onOpenSettings: () => void;
}

function RunningPanel({ progress, onCancel }: { progress: TopicStepProgress; onCancel: () => void }) {
  const counted = progress.call !== undefined && progress.of !== undefined;
  return (
    <div className="topic-status">
      <p aria-live="polite">{counted ? `${progress.part ?? 'Working'}. Call ${progress.call} of ${progress.of}` : 'Working…'}</p>
      {counted && <progress max={progress.of} value={progress.call! - 1} aria-label="Progress of this step" />}
      <p className="topic-status-note">You can leave this screen. It keeps running.</p>
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
    </div>
  );
}

function BudgetPanel({ result, onRaiseBudget, onStop }: { result: TopicStepResult; onRaiseBudget: (usd: number) => void; onStop: () => void }) {
  const [raised, setRaised] = useState(String(Math.ceil(result.projectedUsd ?? (result.budgetUsd ?? 0) + 1)));
  const amount = Number(raised);
  return (
    <div className="topic-status topic-status--warning" role="alert">
      <p><strong>⚠ Stopped at your budget</strong></p>
      <p>This step would take the total to about {money(result.projectedUsd ?? 0)}. Your budget is {money(result.budgetUsd ?? 0)}.</p>
      <label className="topic-status-budget">
        Raise budget to $
        <input type="number" min={0} step={1} value={raised} onChange={e => setRaised(e.target.value)} />
      </label>
      <button type="button" className="btn btn-primary" disabled={!(amount > (result.budgetUsd ?? 0))} onClick={() => onRaiseBudget(amount)}>Raise budget</button>
      <button type="button" className="btn" onClick={onStop}>Stop here</button>
    </div>
  );
}

function Kept({ result }: { result: TopicStepResult }) {
  if (result.done.length === 0) return null;
  return <p>Kept: {result.done.join(', ')}.{result.remaining.length > 0 ? ` Not done: ${result.remaining.join(', ')}.` : ''}</p>;
}

/** NoKey and Offline have their own words and their own button; every other code shows the command's own sentence. */
function FailedPanel({ result, onRetry, onOpenSettings }: { result: TopicStepResult; onRetry: () => void; onOpenSettings: () => void }) {
  const error = result.error;
  const headline = error?.code === 'NoKey' ? 'This step needs an AI key' : error?.code === 'Offline' ? 'No network. You can still review and edit what you have.' : 'Did not finish';
  return (
    <div className="topic-status topic-status--error" role="alert">
      <p><strong>⚠ {headline}</strong></p>
      {error && <p>{error.problem}</p>}
      <Kept result={result} />
      {error && (
        <details>
          <summary>Show details</summary>
          <p>{error.goal} ({error.location})</p>
          <ul>{error.nextSteps.map(step => <li key={step}>{step}</li>)}</ul>
        </details>
      )}
      {error?.code === 'NoKey'
        ? <button type="button" className="btn btn-primary" onClick={onOpenSettings}>Enter a key in Settings</button>
        : <button type="button" className="btn btn-primary" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function StepStatusPanel({ running, progress, result, actions }: {
  running: boolean;
  progress: TopicStepProgress;
  result: TopicStepResult | null;
  actions: StepStatusActions;
}) {
  if (running) return <RunningPanel progress={progress} onCancel={actions.onCancel} />;
  if (!result || result.status === 'Completed') return null;
  if (result.status === 'BudgetStop') return <BudgetPanel result={result} onRaiseBudget={actions.onRaiseBudget} onStop={actions.onStop} />;
  if (result.status === 'Failed') return <FailedPanel result={result} onRetry={actions.onRetry} onOpenSettings={actions.onOpenSettings} />;
  return (
    <div className="topic-status topic-status--warning" role="status">
      <p><strong>{result.status === 'Cancelled' ? 'Cancelled' : 'Partly done'}</strong></p>
      <Kept result={result} />
      <button type="button" className="btn btn-primary" onClick={actions.onRetry}>Continue</button>
    </div>
  );
}
