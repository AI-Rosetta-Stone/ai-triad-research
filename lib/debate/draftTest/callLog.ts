// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// One record for each try of each AI call (t/3990), so the author can read what was sent and what came back. A record
// holds the whole draft: it goes to the host's record function and nowhere else, never a log. Browser-safe.

import type { DraftCallRecord } from '../types/diagnostics.js';

/** The host adds the model and saves the record with the debate's diagnostics. */
export type RecordCall = (call: Omit<DraftCallRecord, 'model'>) => void | Promise<void>;

type About = Pick<DraftCallRecord, 'step' | 'part_id' | 'run' | 'round' | 'camp' | 'try' | 'prompt'>;
type Outcome = Pick<DraftCallRecord, 'answer' | 'unused' | 'entry_id'>;

/** Called as a try is sent; what it returns is called once with how the try ended. */
export function startCall(record: RecordCall | undefined, about: About): (outcome: Outcome) => Promise<void> {
  const started = Date.now();
  return async outcome => {
    if (!record) return;
    try {
      await record({ ...about, ...outcome, started_at: new Date(started).toISOString(), ms: Date.now() - started });
    } catch (err) {
      // The error's name only: its message can quote the record, which holds the draft.
      console.warn(`[draftTest] WARN: the ${about.step} call was not saved to the debate's diagnostics (${err instanceof Error ? err.name : 'unknown error'})`);
    }
  };
}
