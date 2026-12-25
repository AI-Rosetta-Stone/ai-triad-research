// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 step 3 (docs/ux/new-topic-flow.md 3.4): the tool proposes perspectives, the person edits and approves them.

import { useState } from 'react';
import { api } from '@bridge';
import { useSavedRead } from './useSavedRead';
import { DraftFailure } from './DraftFailure';
import { CampCard } from './CampCard';
import { CampTeaching, type SubtopicName } from './CampTeaching';
import { campsBlocker } from './campDraft';
import { useCampStep } from './useCampStep';
import type { SetupFlow, StageId } from './setupTypes';
import { SetupFrame } from './SetupFrame';
import { StepStatusPanel } from './StepStatusPanel';

const HINT = 'topic-key-texts-hint';

function YesNo({ question, value, onChange }: { question: string; value: boolean | undefined; onChange: (next: boolean) => void }) {
  return (
    <fieldset className="topic-question">
      <legend>{question}</legend>
      <label><input type="radio" name={question} checked={value === true} onChange={() => onChange(true)} /> Yes</label>
      <label><input type="radio" name={question} checked={value === false} onChange={() => onChange(false)} /> No</label>
    </fieldset>
  );
}

export function CampStep({ flow, onOpenStep, onLeave, onSaved, onOpenSettings }: {
  flow: SetupFlow | null;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  onSaved: (approved: boolean) => void;
  onOpenSettings: () => void;
}) {
  const step = useCampStep(flow, onSaved);
  const { draft, find, save, store } = step;
  const [subtopics, setSubtopics] = useState<SubtopicName[]>([]);
  const saved = useSavedRead(() => api.readTopicSetupSubtopics(), ({ subtopics: found }) => setSubtopics(found.subtopics));
  const camps = useSavedRead(() => api.readTopicSetupCamps(), step.showSaved);
  const problem = saved.problem ?? camps.problem;
  const busy = find.running || save.running || camps.loading;
  const blocker = campsBlocker(draft);
  const approved = flow?.stages['3']?.state === 'approved';
  const actions = { onCancel: find.cancel, onRetry: () => void step.suggest(), onRaiseBudget: (usd: number) => void step.raiseBudget(usd), onStop: find.clear, onOpenSettings };

  return (
    <SetupFrame flow={flow} stage="3" purpose="Choose the ways of seeing the issue that will debate it."
      onOpenStep={stage => step.leave(() => onOpenStep(stage))} onLeave={() => step.leave(onLeave)}
      primary={{ label: 'Approve and continue', disabled: busy || store.saving || camps.problem !== null || !!blocker, onPress: () => void step.approve() }}>
      <DraftFailure failure={store.failure} onLeaveAnyway={store.leaveAnyway} onStay={store.dismiss} />
      {problem && <p className="topic-status topic-status--error" role="alert">⚠ {problem}</p>}
      {draft.camps.length === 0 && !approved && <button type="button" className="btn" disabled={busy} onClick={() => void step.suggest()}>Suggest perspectives</button>}
      <StepStatusPanel running={find.running} progress={find.progress} result={find.result} actions={actions} />
      <StepStatusPanel running={false} progress={{}} result={save.result} actions={{ ...actions, onRetry: () => void step.approve() }} />
      {draft.camps.length > 0 && (
        <>
          <ul className="topic-camps">
            {draft.camps.map((camp, i) => <CampCard key={camp.key} camp={camp} hintId={HINT} subjectLike={step.subjectLike.includes(camp.key)} onChange={next => step.setCamp(i, next)} />)}
          </ul>
          <p id={HINT} className="topic-status-note">Key texts: the tool doesn't suggest any, because AI can invent them. Add ones you know. Real sources come later, when you add documents.</p>
          <CampTeaching camps={draft.camps} contrast={step.contrast} subtopics={subtopics} busy={busy} onShowPair={ids => void step.showPair(ids)} />
          <YesNo question="Will this topic recommend policy actions?" value={draft.policyActions} onChange={policyActions => step.edit({ ...draft, policyActions })} />
          <YesNo question="Can its claims be checked against evidence?" value={draft.factCheck} onChange={factCheck => step.edit({ ...draft, factCheck })} />
        </>
      )}
      {draft.camps.length > 0 && blocker && <p aria-live="polite">{blocker}</p>}
    </SetupFrame>
  );
}
