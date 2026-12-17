// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2331: the plan's `target_nodes` pick which source evidence the draft is shown. An id the model made up would silently change that
// evidence, so every id dropped from the plan is reported at WARN (Comp-Linguist p/183#267).

import { getGlobalRecorder } from '../../flight-recorder/index.js';

/** WARN for plan target_nodes dropped because they are not in the taxonomy list; the caller has already removed them. No-op for none. */
export function warnDroppedTargetNodes(speaker: string, debateId: string | undefined, removed: readonly string[]): void {
  if (removed.length === 0) return;
  const message = `Plan target_nodes: dropped ${removed.length} id(s) not in the taxonomy list (${removed.join(', ')}); the evidence for them is not retrieved`;
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker, debate_id: debateId,
    message,
    data: { stage: 'plan', removed: [...removed] },
  });
  for (const id of removed) console.log(`[pipeline] Plan target_nodes removed (unknown): ${id}`);
  console.warn(`[pipeline] WARN ${message}`);
}
