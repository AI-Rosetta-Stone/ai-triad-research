// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193 (docs/ux/new-topic-flow.md 3.1): what the stepper shows, derived from setup/flow.json. The page reads that file and never writes it.

import type { SetupFlow, StageId } from '@lib/topic/setupSchema';

/** Setup is stages 1 to 5. Stages 6 to 9 are a loop that lives on Topic Home, never in the stepper. */
export const SETUP_STEPS: readonly { stage: StageId; name: string; subtitle: string }[] = [
  { stage: '1', name: 'Frame the topic', subtitle: 'The issue and its scope' },
  { stage: '2', name: 'Sub-topics', subtitle: 'What the issue is made of' },
  { stage: '3', name: 'Perspectives', subtitle: 'Three ways of seeing it' },
  { stage: '4', name: 'Starting points', subtitle: 'What each perspective holds' },
  { stage: '5', name: 'Voices', subtitle: 'How each one argues' },
];

/** The step's state for the stepper. `current` is the first step not approved. */
export type StepState = 'approved' | 'reopened' | 'current' | 'later';

export function stepStates(flow: SetupFlow | null): StepState[] {
  let currentFound = false;
  return SETUP_STEPS.map(({ stage }) => {
    const state = flow?.stages[stage]?.state;
    if (state === 'approved') return 'approved';
    if (currentFound) return state === 'reopened' ? 'reopened' : 'later';
    currentFound = true;
    return state === 'reopened' ? 'reopened' : 'current';
  });
}

/** The first step the person has not approved; the last one once all are. */
export function currentStage(flow: SetupFlow | null): StageId {
  return SETUP_STEPS.find(s => flow?.stages[s.stage]?.state !== 'approved')?.stage ?? '5';
}

export function spentUsd(flow: SetupFlow | null): number {
  return Object.values(flow?.stages ?? {}).reduce<number>((sum, stage) => sum + ((stage as { costUsd?: number } | undefined)?.costUsd ?? 0), 0);
}

export function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}
