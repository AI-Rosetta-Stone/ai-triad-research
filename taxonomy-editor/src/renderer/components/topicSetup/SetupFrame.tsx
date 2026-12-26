// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193 (docs/ux/new-topic-flow.md 3.1, mock 03): the setup flow's frame: the stepper, the step's title and purpose, and the footer.

import { useState, type ReactNode } from 'react';
import type { SetupFlow, StageId } from './setupTypes';
import { SETUP_STEPS, money, spentUsd, stepStates, type StepState } from './setupSteps';
import { LostSaves } from './Unsaved';
import './TopicSetup.css';

const STATE_WORDS: Record<StepState, string> = { approved: 'approved', reopened: 'reopened', current: 'current step', later: 'not started' };

function Stepper({ flow, stage, onOpen }: { flow: SetupFlow | null; stage: StageId; onOpen: (stage: StageId) => void }) {
  const states = stepStates(flow);
  const spent = spentUsd(flow);
  const budget = flow?.budgetUsd;
  const [all, setAll] = useState(false);
  const number = SETUP_STEPS.findIndex(s => s.stage === stage) + 1;
  return (
    <nav className={`topic-stepper${all ? ' topic-stepper--all' : ''}`} aria-label="Setup steps">
      {/* Below 900 px the list collapses to this header (spec 3.1); the step's title is the heading under it. */}
      <div className="topic-stepper-head">
        <progress max={SETUP_STEPS.length} value={number} aria-label={`Step ${number} of ${SETUP_STEPS.length}`} />
        <button type="button" className="btn" aria-expanded={all} onClick={() => setAll(!all)}>All steps <span aria-hidden="true">{all ? '▴' : '▾'}</span></button>
      </div>
      <ol>
        {SETUP_STEPS.map((step, i) => (
          <li key={step.stage}>
            {/* A step can be opened once it has been approved (to edit it), or when it is the one in hand. */}
            <button type="button" disabled={states[i] === 'later'} aria-current={step.stage === stage ? 'step' : undefined} onClick={() => { setAll(false); onOpen(step.stage); }}>
              <span className={`topic-step-number topic-step-number--${states[i]}`} aria-hidden="true">{states[i] === 'approved' ? '✓' : step.stage}</span>
              <span>
                <span className="topic-step-name">{step.name}</span>
                <span className="topic-step-subtitle">{step.subtitle}</span>
                <span className="topic-sr-only">, {STATE_WORDS[states[i]]}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      <p className="topic-spent">Spent so far {money(spent)}{budget !== undefined && ` of ${money(budget)}`}</p>
      {budget !== undefined && budget > 0 && <progress max={budget} value={Math.min(spent, budget)} aria-label="Budget used" />}
    </nav>
  );
}

export function SetupFrame({ flow, stage, purpose, purposeIsAction, children, onOpenStep, onLeave, primary }: {
  flow: SetupFlow | null;
  stage: StageId;
  purpose: string;
  /** The line under the title is the one thing left to do, so it reads as body text (t/3408). */
  purposeIsAction?: boolean;
  children: ReactNode;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  primary: { label: string; disabled: boolean; onPress: () => void };
}) {
  const index = SETUP_STEPS.findIndex(s => s.stage === stage);
  const next = SETUP_STEPS[index + 1];
  return (
    <div className="topic-setup">
      <Stepper flow={flow} stage={stage} onOpen={onOpenStep} />
      <main className="topic-setup-main">
        <h1>Step {index + 1} of {SETUP_STEPS.length}: {SETUP_STEPS[index]?.name}</h1>
        <p className={`topic-purpose${purposeIsAction ? ' topic-purpose--action' : ''}`}>{purpose}</p>
        <LostSaves />
        {children}
      </main>
      <footer className="topic-setup-footer">
        <button type="button" className="btn" aria-label="Leave and continue later" onClick={onLeave}>
          <span className="topic-label-long">Leave and continue later</span>
          <span className="topic-label-short">Later</span>
        </button>
        <div className="topic-setup-next">
          {next && <span>Next: {next.name}</span>}
          <button type="button" className="btn btn-primary" disabled={primary.disabled} onClick={primary.onPress}>{primary.label}</button>
        </div>
      </footer>
    </div>
  );
}
