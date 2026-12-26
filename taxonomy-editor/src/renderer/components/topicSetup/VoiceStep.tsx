// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5 (docs/ux/new-topic-flow.md 3.4): the tool drafts a voice for each perspective; the person adjusts and approves each,
// then hears them in a short debate.

import { useState } from 'react';
import { api } from '@bridge';
import { CostNote } from './CostNote';
import { DraftFailure } from './DraftFailure';
import { SetupFrame } from './SetupFrame';
import { StepStatusPanel } from './StepStatusPanel';
import { TestDebate } from './TestDebate';
import { Unsaved } from './Unsaved';
import { useSavedRead } from './useSavedRead';
import { useVoiceStep } from './useVoiceStep';
import { VoiceCard } from './VoiceCard';
import type { SetupFlow, StageId } from './setupTypes';

/** A camp with no voice is named, so it can't drop off the screen, and can be drafted on its own run. */
function MissingVoices({ names, all, busy, onDraft }: { names: string[]; all: boolean; busy: boolean; onDraft: () => void }) {
  if (!names.length) return null;
  return (
    <>
      {!all && <p>No voice yet for {names.join(', ')}.</p>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={onDraft}>{all ? 'Draft the voices' : 'Draft the missing voices'}</button>
      <CostNote command="New-CampPersona" />
    </>
  );
}

export function VoiceStep({ flow, onOpenStep, onLeave, onOpenSettings, onSaved }: {
  flow: SetupFlow | null;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  onSaved: (approved: boolean) => void;
  onOpenSettings: () => void;
}) {
  const step = useVoiceStep(flow, onSaved);
  const { draft, save, store } = step;
  const [names, setNames] = useState<Record<string, string>>({});
  useSavedRead(() => api.readTopicSetupCamps(), found => setNames(Object.fromEntries(found.camps.map(c => [c.key, c.label]))));
  const campName = (key: string) => names[key] ?? key;
  const busy = draft.running || save.running || store.saving;
  // An edited voice is not approved until it is saved again, whatever the step's record says.
  const approved = flow?.stages['5']?.state === 'approved' && step.camps.every(step.isApproved);
  const actions = { onCancel: draft.cancel, onRetry: () => void step.suggest(), onRaiseBudget: (usd: number) => void step.raiseBudget(usd), onStop: draft.clear, onOpenSettings };

  return (
    <SetupFrame flow={flow} stage="5" purpose="Adjust how each perspective's debater speaks, and approve each one."
      onOpenStep={stage => step.leave(() => onOpenStep(stage))} onLeave={() => step.leave(onLeave)}
      primary={{ label: approved ? 'Continue' : 'Continue (approve every voice first)', disabled: !approved || busy, onPress: () => step.leave(() => onSaved(true)) }}>
      <DraftFailure failure={store.failure} onLeaveAnyway={store.leaveAnyway} onStay={store.dismiss} />
      <Unsaved show={store.unsaved && !store.failure} what="edits" onRetry={() => void store.flush()} />
      {step.problem && <p className="topic-status topic-status--error" role="alert">⚠ {step.problem}</p>}
      {!step.loading && !step.problem && !draft.running && (
        <MissingVoices names={step.camps.filter(c => !step.voiceOf(c)).map(campName)} all={!step.drafted} busy={busy} onDraft={() => void step.suggest()} />
      )}
      <StepStatusPanel running={draft.running} progress={draft.progress} result={draft.result} actions={actions} />
      <StepStatusPanel running={false} progress={{}} result={save.result} actions={actions} />
      {step.camps.map(camp => {
        const voice = step.voiceOf(camp);
        return voice && <VoiceCard key={camp} name={campName(camp)} voice={voice} approved={step.isApproved(camp)} busy={busy} onChange={next => step.edit(camp, next)} onApprove={() => void step.approve(camp)} />;
      })}
      {approved && <TestDebate campName={campName} actions={actions} />}
    </SetupFrame>
  );
}
