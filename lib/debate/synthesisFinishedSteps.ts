// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3728: the replies of the synthesis steps that finished, kept in memory so that running a failed synthesis again starts at the step that
 * failed. A step is found again only for the same debate, model, step and the exact prompt, so any change to what the model would be sent
 * asks it again. A debate's steps are dropped when its synthesis succeeds, so a deliberate re-run is asked afresh. Nothing is written to disk.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';

/** The most debates whose finished steps are kept; the one kept longest ago is dropped first. */
export const FINISHED_STEP_DEBATES = 5;

export interface FinishedStep { text: string; stopReason?: string }

const kept = new Map<string, Map<string, FinishedStep>>();

/** Test seam: forget every kept step. */
export function resetFinishedSteps(): void { kept.clear(); }

const keyOf = (step: string, model: string | undefined, prompt: string): string => JSON.stringify([step, model ?? '', prompt]);

/** The steps of one synthesis run. A run with no debate id keeps and finds nothing. */
export interface FinishedSteps {
  find(step: string, model: string | undefined, prompt: string): FinishedStep | undefined;
  /** Keep a step's reply. Only for a reply that was complete and parsed whole. */
  keep(step: string, model: string | undefined, prompt: string, reply: FinishedStep): void;
  /** The synthesis succeeded: its steps are done with. */
  done(): void;
}

export function finishedStepsFor(debateId: string | undefined): FinishedSteps {
  return {
    find(step, model, prompt) {
      const found = debateId === undefined ? undefined : kept.get(debateId)?.get(keyOf(step, model, prompt));
      if (found) {
        getGlobalRecorder()?.record({
          type: 'system.info', component: 'synthesis-phases', level: 'info', debate_id: debateId,
          message: `Synthesis: ${step} finished in an earlier run of this debate, so its kept reply is used and the model is not asked again`,
          data: { step, model },
        });
      }
      return found;
    },
    keep(step, model, prompt, reply) {
      if (debateId === undefined) return;
      const steps = kept.get(debateId) ?? new Map<string, FinishedStep>();
      steps.set(keyOf(step, model, prompt), reply);
      kept.delete(debateId); // re-inserted last: the newest
      kept.set(debateId, steps);
      for (const oldest of kept.keys()) {
        if (kept.size <= FINISHED_STEP_DEBATES) break;
        kept.delete(oldest);
      }
    },
    done() { if (debateId !== undefined) kept.delete(debateId); },
  };
}
