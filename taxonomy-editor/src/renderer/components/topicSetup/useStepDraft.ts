// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3334: what a person typed but did not approve is kept when they leave the step, through Save-TopicDraft. The command replaces the
// stage's whole draft, so the stored suggestion is sent back with it.
// t/3194: every step also saves shortly after each edit and when the screen goes away, so the left rail or a closed window does not
// drop what was decided (new-topic-flow.md 3.2).

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetupFlow, StageId } from './setupTypes';
import { useTopicStep } from './useTopicStep';

export const AUTOSAVE_MS = 1_000;

/** What was typed into this stage and not approved, if anything. Approving removes the draft, so one found on an approved stage was typed since. */
export function typedDraft<T>(flow: SetupFlow | null, stage: StageId): T | undefined {
  return (flow?.stages[stage]?.draft as { typed?: T } | undefined)?.typed;
}

export function useStepDraft(flow: SetupFlow | null, stage: StageId, typed: unknown, changed: boolean, onStored: () => void, /** A command is running on this step: don't save beside it. */ hold = false) {
  const save = useTopicStep(`draft-${stage}`);
  const [failed, setFailed] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const wanted = useRef<() => void>(() => {});
  const text = JSON.stringify(typed);
  const latest = useRef({ flow, typed, text, changed, hold });
  latest.current = { flow, typed, text, changed, hold };
  const abandoned = useRef(false);
  const sent = useRef<string | null>(null);
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  // The time of the draft this screen's next save starts from: each save's own, or the flow's when it was read again.
  const read = flow?.stages[stage]?.draftUpdatedAt ?? '';
  const stamp = useRef(read);
  const seen = useRef(read);
  if (seen.current !== read) { seen.current = read; stamp.current = read; }

  const { run, clear } = save;
  /** One save at a time, of whatever is typed when its turn comes. False when it was refused. */
  const store = useCallback((): Promise<boolean> => {
    const next = queue.current.then(async () => {
      const now = latest.current;
      if (!now.changed || abandoned.current || sent.current === now.text) return true;
      const outcome = await run('Save-TopicDraft', {
        Stage: Number(stage),
        Draft: { ...now.flow?.stages[stage]?.draft, schemaVersion: 1, typed: now.typed },
        DraftUpdatedAt: stamp.current,
      });
      if (outcome?.status !== 'Completed') { setUnsaved(true); return false; }
      sent.current = now.text;
      stamp.current = (outcome.result as { DraftUpdatedAt?: string } | undefined)?.DraftUpdatedAt ?? stamp.current;
      setUnsaved(false);
      clear();
      return true;
    });
    queue.current = next;
    return next;
  }, [run, clear, stage]);

  useEffect(() => {
    if (hold || !changed || sent.current === text) return;
    const timer = setTimeout(() => void store(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  // `read` too: a save refused because the draft moved on is tried again once the flow has been read again.
  }, [hold, changed, text, read, store]);

  useEffect(() => () => { if (!latest.current.hold) void store(); }, [store]);

  /** Saves first, then goes. A save that fails keeps the person here and says why; they can still go without saving. */
  const leave = async (go: () => void) => {
    if (!changed) { go(); return; }
    setLeaving(true);
    const kept = await store();
    setLeaving(false);
    if (kept) { onStored(); go(); return; }
    wanted.current = go;
    setFailed(true);
  };

  const dismiss = () => { setFailed(false); save.clear(); };
  /** Goes where the person was going, without saving. */
  const leaveAnyway = () => { abandoned.current = true; dismiss(); wanted.current(); };

  return { leave, leaveAnyway, flush: store, saving: leaving, unsaved, failure: failed ? save.result : null, dismiss };
}
