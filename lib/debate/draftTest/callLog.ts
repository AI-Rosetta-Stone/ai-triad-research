// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// One record for each try of each AI call (t/3990), so the author can read what was sent and what came back. A record
// holds the whole draft: it goes to the host's record function and nowhere else, never a log. Browser-safe.

import type { DebateDiagnostics, DraftCallRecord, StoredDraftCall } from '../types/diagnostics.js';

/** The part of a debate's diagnostics that holds the calls. */
export type DraftCallLog = Pick<DebateDiagnostics, 'draft_calls' | 'draft_prompt_blocks'>;

const BETWEEN = '\n\n';

/** Saved calls past this size are warned of once; there is no limit (ruling on t/3990). */
export const CALLS_WARN_BYTES = 5_000_000;

const savedBytes = (log: DraftCallLog): number =>
  new TextEncoder().encode(JSON.stringify([log.draft_calls ?? [], log.draft_prompt_blocks ?? []])).length;

/** `log` with one more call. The app adds it to the debate's `diagnostics`, the command to the part's calls.json. */
export function addDraftCall<T extends DraftCallLog>(log: T, call: DraftCallRecord): T {
  const blocks = [...(log.draft_prompt_blocks ?? [])];
  const at = new Map(blocks.map((block, i) => [block, i]));
  const prompt = call.prompt.split(BETWEEN).map(block => {
    const found = at.get(block);
    if (found !== undefined) return found;
    at.set(block, blocks.length);
    return blocks.push(block) - 1;
  });
  const added = { ...log, draft_calls: [...(log.draft_calls ?? []), { ...call, prompt }], draft_prompt_blocks: blocks };
  const bytes = savedBytes(added);
  if (bytes > CALLS_WARN_BYTES && savedBytes(log) <= CALLS_WARN_BYTES) {
    console.warn(`[draftTest] WARN: the saved AI calls of this draft test now take ${(bytes / 1_000_000).toFixed(1)} MB of the debate (${added.draft_calls.length} calls)`);
  }
  return added;
}

/** The prompt of a saved call, word for word as it was sent. */
export function draftCallPrompt(log: DraftCallLog, call: StoredDraftCall): string {
  return call.prompt.map(i => log.draft_prompt_blocks?.[i] ?? '').join(BETWEEN);
}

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
