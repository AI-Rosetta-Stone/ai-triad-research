// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 (docs/ux/new-topic-flow.md 2 and 3.2): while a desktop topic is in setup, Home offers "Continue setup" above its
// usual page and shows the flow in its place. A topic with no setup/flow.json (the AI topic) and the hosted app see no change.

import { useEffect, useState, type ReactNode } from 'react';
import { currentStage, SETUP_STEPS } from './setupSteps';
import type { SetupFlow } from './setupTypes';
import { readSetupFlow, TopicSetupView } from './TopicSetupView';
import './TopicSetup.css';

/** The steps this screen can show. Past them the card has nothing to open. */
const BUILT = 3;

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
  if (!waiting) return <>{children}</>;
  return (
    <div className="topic-setup-host">
      <section className="topic-setup-resume" aria-label="Topic setup">
        <span>Setting up this topic: step {step} of {SETUP_STEPS.length}, {SETUP_STEPS[step - 1]?.name}</span>
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>Continue setup</button>
      </section>
      <div className="topic-setup-host-page">{children}</div>
    </div>
  );
}
