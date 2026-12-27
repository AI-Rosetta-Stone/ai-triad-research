// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: "How it changed": the idea's saved wordings, oldest first (docs/ux/past-edit-review.md).

import type { ReviewStep, ReviewText } from '@lib/debate/reflectionReview/types';
import { stepKind, wordDiff } from './pastEditModel';
import { dayWords, sourceWords } from './pastEditWords';
import { MarkedText } from './MarkedText';

interface Props {
  steps: readonly ReviewStep[];
  /** Absent when the text can't be edited. */
  onUse?: (text: ReviewText) => void;
}

function Step({ step, before, onUse }: { step: ReviewStep; before?: ReviewStep; onUse?: Props['onUse'] }) {
  const first = step.wording === 1;
  const title = before && before.label !== step.label ? wordDiff(before.label, step.label) : null;
  return (
    <li>
      <div><b>{dayWords(step.date)}</b> · {sourceWords(step)}</div>
      {!first && <div className="past-edit-meta">{stepKind(step)}</div>}
      {step.problem && <div className="past-edit-problem">⚠ {step.problem}</div>}
      {!step.problem && !first && <div className="past-edit-meta">No problem found.</div>}
      {(step.lost.length > 0 || step.added.length > 0) && (
        <div className="past-edit-lost-added">
          {step.lost.map(entry => <span key={`-${entry}`} className="past-edit-lost">− {entry}</span>)}
          {step.added.map(entry => <span key={`+${entry}`} className="past-edit-added">+ {entry}</span>)}
        </div>
      )}
      {title && <div>Title: <MarkedText parts={title.before} mark="del" /> <MarkedText parts={title.after} mark="ins" /></div>}
      {step.source === 'debate_reflection' && !step.debate_title && (
        <div className="past-edit-meta">Only the recorded reason is left. It is the debater&apos;s own account and may be wrong.</div>
      )}
      {step.reason && <details><summary>Reason recorded then</summary><p>{step.reason}</p></details>}
      <details>
        <summary>Wording</summary>
        <div className="past-edit-wording-title">{step.label}</div>
        <p className="past-edit-pre">{step.description}</p>
        {onUse && <button type="button" className="btn" onClick={() => onUse({ label: step.label, description: step.description })}>Use this wording</button>}
      </details>
    </li>
  );
}

export function HistorySteps({ steps, onUse }: Props) {
  return (
    <section className="past-edit-history" aria-label="How it changed">
      <h2>How it changed</h2>
      <ol className="past-edit-steps">
        {steps.map((step, i) => <Step key={step.wording} step={step} before={steps[i - 1]} onUse={onUse} />)}
      </ol>
    </section>
  );
}
