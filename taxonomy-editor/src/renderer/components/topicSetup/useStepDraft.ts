// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3334: what a person typed but did not approve is kept when they leave the step, through Save-TopicDraft. The command replaces the
// stage's whole draft, so the stored suggestion is sent back with it.

import { useRef, useState } from 'react';
import type { SetupFlow, StageId } from './setupTypes';
import { useTopicStep } from './useTopicStep';

/** What was typed into this stage and not approved, if anything. Approving removes the draft, so one found on an approved stage was typed since. */
export function typedDraft<T>(flow: SetupFlow | null, stage: StageId): T | undefined {
  return (flow?.stages[stage]?.draft as { typed?: T } | undefined)?.typed;
}

export function useStepDraft(flow: SetupFlow | null, stage: StageId, typed: unknown, changed: boolean, onStored: () => void) {
  const save = useTopicStep(`draft-${stage}`);
  const [failed, setFailed] = useState(false);
  const wanted = useRef<() => void>(() => {});

  /** Saves first, then goes. A save that fails keeps the person here and says why; they can still go without saving. */
  const leave = async (go: () => void) => {
    if (!changed) { go(); return; }
    const entry = flow?.stages[stage];
    const outcome = await save.run('Save-TopicDraft', {
      Stage: Number(stage),
      Draft: { ...entry?.draft, schemaVersion: 1, typed },
      DraftUpdatedAt: entry?.draftUpdatedAt ?? '',
    });
    if (outcome?.status === 'Completed') { save.clear(); onStored(); go(); return; }
    wanted.current = go;
    setFailed(true);
  };

  const dismiss = () => { setFailed(false); save.clear(); };
  /** Goes where the person was going, without saving. */
  const leaveAnyway = () => { dismiss(); wanted.current(); };

  return { leave, leaveAnyway, saving: save.running, failure: failed ? save.result : null, dismiss };
}
