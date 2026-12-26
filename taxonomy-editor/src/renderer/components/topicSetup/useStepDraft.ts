// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3334: what a person typed but did not approve is kept when they leave the step, through Save-TopicDraft. The command replaces the
// stage's whole draft, so the stored suggestion is sent back with it.
// t/3194: every step also saves shortly after each edit and when the screen goes away, so the left rail or a closed window does not
// drop what was decided (new-topic-flow.md 3.2).
// t/3497: a command that runs meanwhile writes the stage's record too. A save that waited for it reads the flow again first, so it
// carries the run's new suggestion and new time; one that still fails after its screen has gone is said on the next setup screen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { clearLostSave, reportLostSave } from './lostSaves';
import { readSetupFlow } from './readSetupFlow';
import { setEditWaiting } from './waitingEdits';
import type { SetupFlow, StageId } from './setupTypes';
import { heldTyped, topicIsWriting, useTopicStep, useTopicWriting, whenTopicIdle } from './useTopicStep';

export const AUTOSAVE_MS = 1_000;

/** What was typed into this stage and not approved, if anything. Approving removes the draft, so one found on an approved stage was typed since. */
export function typedDraft<T>(flow: SetupFlow | null, stage: StageId): T | undefined {
  return (heldTyped.get(stage) as T | undefined) ?? (flow?.stages[stage]?.draft as { typed?: T } | undefined)?.typed;
}

/** Waits until no other command runs. When one ran, also reads what it left for this stage; null if that can't be read. */
async function settled(stage: StageId) {
  let record: SetupFlow['stages'][StageId] | undefined;
  let waited = false;
  while (topicIsWriting()) {
    waited = true;
    await whenTopicIdle();
    const { flow } = await readSetupFlow();
    if (!flow) return null;
    record = flow.stages[stage];
  }
  return { waited, record };
}

/** What the next save sends: from the screen's own flow and time, or from what the run it waited for left behind. */
function draftParams(stage: StageId, typed: unknown, after: { waited: boolean; record: SetupFlow['stages'][StageId] | undefined }, shown: SetupFlow | null, stamp: string) {
  const record = after.waited ? after.record : shown?.stages[stage];
  return {
    Stage: Number(stage),
    Draft: { ...record?.draft, schemaVersion: 1, typed },
    DraftUpdatedAt: after.waited ? record?.draftUpdatedAt ?? '' : stamp,
  };
}

/** Nobody is left to see this failure on the screen that had it. */
function sayLost(stage: StageId) {
  reportLostSave(stage);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'error', message: `Step ${stage}'s draft was not saved after its screen closed` });
}

export function useStepDraft(flow: SetupFlow | null, stage: StageId, typed: unknown, changed: boolean, onStored: () => void) {
  const writing = useTopicWriting(); // no save beside another command: it would be refused as Busy
  const save = useTopicStep(`draft-${stage}`);
  const [failed, setFailed] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const wanted = useRef<() => void>(() => {});
  const text = JSON.stringify(typed);
  const latest = useRef({ flow, typed, text, changed });
  latest.current = { flow, typed, text, changed };
  const abandoned = useRef(false);
  const sent = useRef<string | null>(null);
  const gone = useRef(false);
  const stored = useRef(onStored);
  stored.current = onStored;
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  // The time of the draft this screen's next save starts from: each save's own, or the flow's when it was read again.
  const read = flow?.stages[stage]?.draftUpdatedAt ?? '';
  const stamp = useRef(read);
  const seen = useRef(read);
  if (seen.current !== read) { seen.current = read; stamp.current = read; }

  const { run, clear } = save;
  const [owner] = useState(() => ({}));
  /** Typed and not yet stored. Not once it has been given up: left unsaved, or lost after its screen went (which is said). */
  const settle = useCallback((givenUp = false) => {
    const now = latest.current;
    setEditWaiting(owner, !givenUp && now.changed && !abandoned.current && sent.current !== now.text);
  }, [owner]);
  useEffect(() => { settle(); }, [settle, changed, text]);
  /** One save at a time, of whatever is typed when its turn comes. False when it was refused. */
  const store = useCallback((): Promise<boolean> => {
    // Behind a running command: hold it where a screen opened meanwhile will find it.
    const held = latest.current;
    if (topicIsWriting() && held.changed && !abandoned.current && sent.current !== held.text) heldTyped.set(stage, held.typed);
    const next = queue.current.then(async () => {
      const after = await settled(stage);
      const now = latest.current;
      if (!now.changed || abandoned.current || sent.current === now.text) { settle(); return true; }
      const failedSave = () => { setUnsaved(true); if (gone.current) sayLost(stage); settle(gone.current); return false; };
      if (!after) return failedSave();
      const outcome = await run('Save-TopicDraft', draftParams(stage, now.typed, after, now.flow, stamp.current));
      if (outcome?.status !== 'Completed') return failedSave();
      sent.current = now.text;
      stamp.current = (outcome.result as { DraftUpdatedAt?: string } | undefined)?.DraftUpdatedAt ?? stamp.current;
      setUnsaved(false);
      clearLostSave(stage);
      clear();
      settle();
      // The screen that asked is gone: have the flow read again, so the one there now starts from the new time.
      if (after.waited && gone.current) stored.current();
      return true;
    });
    void next.finally(() => { if (heldTyped.get(stage) === held.typed) heldTyped.delete(stage); });
    queue.current = next;
    return next;
  }, [run, clear, stage, settle]);

  useEffect(() => {
    if (writing || !changed || sent.current === text) return;
    const timer = setTimeout(() => void store(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  // `read` too: a save refused because the draft moved on is tried again once the flow has been read again.
  }, [writing, changed, text, read, store]);

  useEffect(() => { gone.current = false; return () => { gone.current = true; void store(); }; }, [store]);

  /** Before a command: save now, unless one is running already, which the save would wait for. */
  const flush = useCallback(() => (topicIsWriting() ? Promise.resolve(true) : store()), [store]);

  /** Saves first, then goes. A save that fails keeps the person here and says why; they can still go without saving. */
  const leave = async (go: () => void) => {
    if (!changed) { go(); return; }
    // While a command runs (a test debate can take half an hour) the person goes now and the save follows it.
    if (topicIsWriting()) { void store(); go(); return; }
    setLeaving(true);
    const kept = await store();
    setLeaving(false);
    if (kept) { onStored(); go(); return; }
    wanted.current = go;
    setFailed(true);
  };

  /** An approval takes what is on screen: call before it starts, then call the answer once it has succeeded. */
  const taking = () => { const taken = latest.current.text; return () => { sent.current = taken; settle(); }; };

  const dismiss = () => { setFailed(false); save.clear(); };
  /** Goes where the person was going, without saving. */
  const leaveAnyway = () => { abandoned.current = true; settle(); dismiss(); wanted.current(); };

  return { leave, leaveAnyway, flush, taking, saving: leaving, unsaved, failure: failed ? save.result : null, dismiss };
}
