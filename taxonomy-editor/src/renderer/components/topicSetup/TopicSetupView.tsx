// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 (docs/ux/new-topic-flow.md 2 and 3): the setup flow as a view of Home. It holds which step is open and re-reads
// setup/flow.json before it opens another one, because a step takes its starting values from the flow it is mounted with.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { CampStep } from './CampStep';
import { FrameStep } from './FrameStep';
import { SetupFrame } from './SetupFrame';
import { StartingStep } from './StartingStep';
import { SubtopicStep } from './SubtopicStep';
import { VoiceStep } from './VoiceStep';
import { currentStage } from './setupSteps';
import { readSetupFlow } from './readSetupFlow';
import { NEXT_STEP } from './Unsaved';
import type { SetupFlow, StageId } from './setupTypes';

export function TopicSetupView({ onLeave, restartAfterCamps }: { onLeave: () => void; /** This run of the app wrote the camps, so it has not loaded them yet. */ restartAfterCamps?: boolean }) {
  const [flow, setFlow] = useState<SetupFlow | null>(null);
  const [stage, setStage] = useState<StageId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const openSettings = useSettingsDialog(s => s.open);
  const latest = useRef(0);

  /** Re-reads the flow, then opens `next` (or the first step not approved). `stay` keeps the open step. */
  const load = useCallback(async (next: StageId | 'current' | 'stay') => {
    const mine = ++latest.current;
    const read = await readSetupFlow();
    if (mine !== latest.current) return;
    setFlow(read.flow);
    setProblem(read.problem);
    if (next !== 'stay') setStage(next === 'current' ? currentStage(read.flow) : next);
  }, []);

  useEffect(() => { void load('current'); }, [load]);

  if (problem) {
    return (
      <div className="topic-setup">
        <main className="topic-setup-main">
          <p role="alert">{problem}</p>
          <p>{NEXT_STEP}</p>
          <button type="button" className="btn" onClick={onLeave}>Back to Home</button>
        </main>
      </div>
    );
  }
  if (stage === null) return <p role="status">Opening setup…</p>;

  const step = {
    flow,
    onOpenStep: (to: StageId) => void load(to),
    onLeave,
    onSaved: (approved: boolean) => void load(approved ? 'current' : 'stay'),
    onOpenSettings: () => openSettings('apiKeys'),
  };
  if (stage === '1') return <FrameStep {...step} />;
  if (stage === '2') return <SubtopicStep {...step} />;
  if (stage === '3') return <CampStep {...step} />;
  const restart = stage === '4' && !!restartAfterCamps && flow?.stages['3']?.state === 'approved';
  if (stage === '4' && !restart) return <StartingStep {...step} />;
  if (stage === '5') return <VoiceStep {...step} />;
  return (
    <SetupFrame flow={flow} stage={stage} purposeIsAction={restart} purpose={restart ? 'Perspectives saved. Restart the app to open your topic.' : 'This step is not in the app yet.'} onOpenStep={step.onOpenStep} onLeave={onLeave}
      primary={{ label: 'Approve and continue', disabled: true, onPress: () => {} }}>
      {null}
    </SetupFrame>
  );
}
