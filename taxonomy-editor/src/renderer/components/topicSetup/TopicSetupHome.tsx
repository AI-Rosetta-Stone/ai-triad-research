// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 (docs/ux/new-topic-flow.md 2 and 3.2): while a desktop topic is in setup, Home offers "Continue setup" above its
// usual page and shows the flow in its place. A topic with no setup/flow.json (the AI topic) and the hosted app see no change.

import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { TopicStanding } from '../topicHome/TopicStanding';
import { NeedsPowerShell, usePowerShellMissing } from './powerShellMissing';
import { SourceOnlyNotice, useSetupSourceOnly } from './sourceOnly';
import { currentStage, SETUP_STEPS } from './setupSteps';
import type { SetupFlow } from './setupTypes';
import { readSetupFlow } from './readSetupFlow';
import { TopicSetupView } from './TopicSetupView';
import './TopicSetup.css';

/** The steps this screen can show. Past them the card has nothing to open. */
const BUILT = 5;
const RESTART = 'Perspectives saved. Restart the app to open your topic.';

/** True once this run has offered the setup: approving step 3 writes topic.json, which the app reads only at start. A restart clears it. */
let setUpThisRun = false;
export const resetSetupRun = (): void => { setUpThisRun = false; };

export function TopicSetupHome({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<SetupFlow | null>(null);
  const desktop = import.meta.env.VITE_TARGET !== 'web';

  useEffect(() => {
    if (!desktop || open) return;
    let live = true;
    void readSetupFlow().then(read => { if (live) setFlow(read.flow); });
    return () => { live = false; };
  }, [desktop, open]);

  if (open) return <TopicSetupView restartAfterCamps={setUpThisRun} onLeave={() => setOpen(false)} />;
  const step = flow ? Number(currentStage(flow)) : null;
  const waiting = step !== null && step <= BUILT && flow?.stages[currentStage(flow)]?.state !== 'approved';
  if (waiting && step <= 3) setUpThisRun = true;
  const restart = setUpThisRun && flow?.stages['3']?.state === 'approved';
  if (!waiting && !restart) return <>{children}</>;
  return <SetupCard step={restart ? null : step} onContinue={() => setOpen(true)} />;
}

/** The usual page is about the AI topic, so none of it shows while another topic is being set up (t/3408). */
function SetupCard({ step, onContinue }: { /** Null once a restart is all that is left. */ step: number | null; onContinue: () => void }) {
  const noPowerShell = usePowerShellMissing();
  const sourceOnly = useSetupSourceOnly();
  return (
    <div className="topic-setup-host">
      <section className="topic-setup-resume" aria-label="Topic setup">
        <h1>Set up your topic</h1>
        {step === null ? <p role="status">{RESTART}</p> : sourceOnly ? <SourceOnlyNotice /> : noPowerShell ? <NeedsPowerShell /> : (
          <>
            <p>Step {step} of {SETUP_STEPS.length}: {SETUP_STEPS[step - 1]?.name}</p>
            <button type="button" className="btn btn-primary" onClick={onContinue}>Continue setup</button>
          </>
        )}
      </section>
      <TopicStanding inSetup />
    </div>
  );
}
