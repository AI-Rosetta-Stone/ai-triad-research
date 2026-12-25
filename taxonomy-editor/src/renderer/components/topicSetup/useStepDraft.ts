// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3334: what a person typed but did not approve is kept when they leave the step, through Save-TopicDraft. The command replaces the
// stage's whole draft, so the stored suggestion is sent back with it.

import { useState } from 'react';
import type { SetupFlow, StageId } from './setupTypes';
import { useTopicStep } from './useTopicStep';

/** What was typed into this stage and not approved, if anything. */
export function typedDraft<T>(flow: SetupFlow | null, stage: StageId): T | undefined {
  if (flow?.stages[stage]?.state === 'approved') return undefined;
  return (flow?.stages[stage]?.draft as { typed?: T } | undefined)?.typed;
}

export function useStepDraft(flow: SetupFlow | null, stage: StageId, typed: unknown, changed: boolean) {
  const save = useTopicStep(`draft-${stage}`);
  const [failed, setFailed] = useState(false);

  /** Saves first, then goes. A save that fails keeps the person here and says why; they can still go without saving. */
  const leave = async (go: () => void) => {
    if (!changed) { go(); return; }
    const entry = flow?.stages[stage];
    const outcome = await save.run('Save-TopicDraft', {
      Stage: Number(stage),
      Draft: { ...entry?.draft, schemaVersion: 1, typed },
      DraftUpdatedAt: entry?.draftUpdatedAt ?? '',
    });
    if (outcome?.status === 'Completed') { save.clear(); go(); return; }
    setFailed(true);
  };

  return { leave, saving: save.running, failure: failed ? save.result : null, dismiss: () => { setFailed(false); save.clear(); } };
}
