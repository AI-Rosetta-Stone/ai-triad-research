// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 (docs/ux/new-topic-flow.md 2 and 3.2): while a desktop topic is in setup, Home offers "Continue setup" above its
// usual page and shows the flow in its place. A topic with no setup/flow.json (the AI topic) and the hosted app see no change.

import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { currentStage, SETUP_STEPS } from './setupSteps';
import type { SetupFlow } from './setupTypes';
import { readSetupFlow, TopicSetupView } from './TopicSetupView';
import './TopicSetup.css';

/** The steps this screen can show. Past them the card has nothing to open. */
const BUILT = 3;
const RESTART = 'Perspectives saved. Restart the app to open your topic.';
const NO_POWERSHELL = 'Topic setup needs PowerShell 7. Install it from Microsoft, then restart this app.';
const POWERSHELL_PAGE = 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell';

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

  if (open) return <TopicSetupView onLeave={() => setOpen(false)} />;
  const step = flow ? Number(currentStage(flow)) : null;
  const waiting = step !== null && step <= BUILT && flow?.stages[currentStage(flow)]?.state !== 'approved';
  if (waiting) setUpThisRun = true;
  const restart = !waiting && setUpThisRun && flow?.stages['3']?.state === 'approved';
  if (!waiting && !restart) return <>{children}</>;
  return <SetupCard step={restart ? null : step} onContinue={() => setOpen(true)} />;
}

/** True only when the app answered that PowerShell 7 is not there (flow spec, 'PowerShell 7 missing'). A check that fails offers the flow:
 *  the step's own command then says what is wrong. */
function usePowerShellMissing(): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.isPowerShellAvailable()).then(
      present => { if (live) setMissing(present === false); },
      (err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'warn', message: 'Could not check for PowerShell 7', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); },
    );
    return () => { live = false; };
  }, []);
  return missing;
}

function NeedsPowerShell() {
  return (
    <>
      <p role="alert">{NO_POWERSHELL}</p>
      <button type="button" className="btn btn-primary" onClick={() => void api.openExternal(POWERSHELL_PAGE)}>Open the download page</button>
      <details>
        <summary>How to check</summary>
        <p>Open a terminal and run <code>pwsh -v</code>. It should answer with version 7 or higher.</p>
      </details>
    </>
  );
}

/** The usual page is about the AI topic, so none of it shows while another topic is being set up (t/3408). */
function SetupCard({ step, onContinue }: { /** Null once a restart is all that is left. */ step: number | null; onContinue: () => void }) {
  const noPowerShell = usePowerShellMissing();
  return (
    <div className="topic-setup-host">
      <section className="topic-setup-resume" aria-label="Topic setup">
        <h1>Set up your topic</h1>
        {step === null ? <p role="status">{RESTART}</p> : noPowerShell ? <NeedsPowerShell /> : (
          <>
            <p>Step {step} of {SETUP_STEPS.length}: {SETUP_STEPS[step - 1]?.name}</p>
            <button type="button" className="btn btn-primary" onClick={onContinue}>Continue setup</button>
          </>
        )}
      </section>
    </div>
  );
}
