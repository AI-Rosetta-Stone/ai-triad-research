// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: "How it changed": the idea's saved wordings, oldest first (docs/ux/past-edit-review.md).

import { useEffect, useRef, useState } from 'react';
import type { ReviewStep, ReviewText } from '@lib/debate/reflectionReview/types';
import { scrollWithin } from '../../../utils/scrollWithin';
import { stepKind, wordDiff } from './pastEditModel';
import { dayWords, sourceWords } from './pastEditWords';
import { MarkedText } from './MarkedText';

interface Props {
  steps: readonly ReviewStep[];
  /** Absent when the text can't be edited. */
  onUse?: (text: ReviewText) => void;
  /** The box holds the person's own edit, which a past wording would replace. */
  edited: boolean;
}

/** Use this wording, asking first, beside the button, when it would replace the person's edit. */
function UseWording({ text, onUse, edited }: { text: ReviewText; onUse: (text: ReviewText) => void; edited: boolean }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!asking) return;
    scrollWithin(question.current, { block: 'center' });
    keep.current?.focus({ preventScroll: true });
  }, [asking]);
  const answer = (replace: boolean) => {
    if (replace) onUse(text);
    setAsking(false);
    button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button type="button" ref={button} className="btn" onClick={() => edited ? setAsking(true) : onUse(text)}>Use this wording</button>
      {asking && (
        <div ref={question} className="past-edit-banner" role="alertdialog" aria-label="Replace your edited text?">
          <strong>Replace your edited text with this wording?</strong>
          <div className="past-edit-row">
            <button type="button" className="btn" onClick={() => answer(true)}>Replace</button>
            <button type="button" ref={keep} className="btn" onClick={() => answer(false)}>Keep my text</button>
          </div>
        </div>
      )}
    </>
  );
}

/** The entries a step dropped, added and reworded. */
function EntryChanges({ step }: { step: ReviewStep }) {
  const reworded = step.reworded ?? [];
  if (step.lost.length === 0 && step.added.length === 0 && reworded.length === 0) return null;
  return (
    <div className="past-edit-lost-added">
      {step.lost.map(entry => <span key={`-${entry}`} className="past-edit-lost">− {entry}</span>)}
      {step.added.map(entry => <span key={`+${entry}`} className="past-edit-added">+ {entry}</span>)}
      {reworded.map(pair => (
        <span key={`~${pair.from}`} className="past-edit-reworded">
          Reworded: {pair.from} <span aria-hidden="true">→</span><span className="past-edit-sr-only">to</span> {pair.to}
        </span>
      ))}
    </div>
  );
}

function Step({ step, before, onUse, edited }: { step: ReviewStep; before?: ReviewStep; onUse?: Props['onUse']; edited: boolean }) {
  const first = step.wording === 1;
  const title = before && before.label !== step.label ? wordDiff(before.label, step.label) : null;
  return (
    <li>
      <div><b>{dayWords(step.date)}</b> · {sourceWords(step)}</div>
      {!first && <div className="past-edit-meta">{stepKind(step)}</div>}
      {step.problem && <div className="past-edit-problem">⚠ {step.problem}</div>}
      {!step.problem && !first && <div className="past-edit-meta">No problem found.</div>}
      <EntryChanges step={step} />
      {title && <div>Title: <MarkedText parts={title.before} mark="del" />{' '}
        <span aria-hidden="true">→</span><span className="past-edit-sr-only">changed to</span>{' '}<MarkedText parts={title.after} mark="ins" /></div>}
      {step.source === 'debate_reflection' && !step.debate_title && (
        <div className="past-edit-meta">Only the recorded reason is left. It is the debater&apos;s own account and may be wrong.</div>
      )}
      {step.reason && <details><summary>Reason recorded then</summary><p>{step.reason}</p></details>}
      <details>
        <summary>Wording</summary>
        <div className="past-edit-wording-title">{step.label}</div>
        <p className="past-edit-pre">{step.description}</p>
        {onUse && <UseWording text={{ label: step.label, description: step.description }} onUse={onUse} edited={edited} />}
      </details>
    </li>
  );
}

export function HistorySteps({ steps, onUse, edited }: Props) {
  return (
    <section className="past-edit-history" aria-label="How it changed">
      <h2>How it changed</h2>
      {steps.length === 0 ? <p className="past-edit-meta">No history was saved for this idea.</p> : (
        <ol className="past-edit-steps">
          {steps.map((step, i) => <Step key={step.wording} step={step} before={steps[i - 1]} onUse={onUse} edited={edited} />)}
        </ol>
      )}
    </section>
  );
}
