// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateStore } from '../types';
import { usePromptConfigStore } from '../../usePromptConfigStore';
import { isPublishedCommunityCopy } from './compressionTrigger';
import { getRemoteRunLeaseHolder } from './debateRunLease';

// t/1590 step 5: the checks saveDebate (sessionSlice.ts) makes before it writes, and the small bookkeeping around the write, split
// out so the function is under the complexity budget. A leaf: the slice imports it, never the reverse. Behaviour is the original
// inline code, moved (the t/2401, t/925 and t/3917 notes are kept where they explain a rule).

type StoreSet = (partial: Partial<DebateStore> | ((state: DebateStore) => Partial<DebateStore>)) => void;
type StoreGet = () => DebateStore;

/** Viewer-save skips already logged, one per (debate, holder run), so auto-save ticks don't flood the recorder. */
const _viewerSaveSkipLogged = new Set<string>();
/** Automatic saves a viewer skips quietly (t/3917): timers, coalescing/retry, background
 *  compression, load recovery, and run-internal saves. Any OTHER caller is a user edit, and the
 *  user is told it wasn't saved; the next refresh from the holder would otherwise silently undo
 *  it. The live run caught compressOldTranscript missing from an earlier version of this list,
 *  which would have shown a false "your change wasn't saved" notice. */
const BACKGROUND_SAVE_CALLERS = new Set(['auto-save', 'DebateWorkspace:autoSave', 'coalesced-followup', 'breaker-cooldown-retry', 'compressOldTranscript', 'loadDebate:interrupted_turn_recovery', 'news-report-save-retry', 'synthesis-complete', 'updatePhase']);
const BACKGROUND_SAVE_PREFIXES = ['crossRespond:', 'runOpeningStatements:', 'extractClaimsAndUpdateAN', 'extractTopicScope'];
const isBackgroundSave = (caller: string): boolean =>
  BACKGROUND_SAVE_CALLERS.has(caller) || BACKGROUND_SAVE_PREFIXES.some(p => caller.startsWith(p));

type ActiveDebate = NonNullable<DebateStore['activeDebate']>;

/** t/925: a published community copy must never be written to the personal store whatever `communityReadOnly` says. A copy saved
 *  there turns up in the visitor's own list, and from then on opens as a personal session with the flag off. */
function refusePublishedCopy(activeDebate: ActiveDebate, caller: string): boolean {
  if (!isPublishedCommunityCopy(activeDebate)) return false;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-store', level: 'warn', debate_id: activeDebate.id,
    message: `WARN: refused to save a published community debate to the personal store (caller ${caller}; fallback: no write)`,
  });
  return true;
}

/**
 * t/3917: one writer per running debate. While another window holds this debate's run lease, this window is a viewer whose copy
 * trails the holder's, so its (auto-)save would roll the file back. In the 09-30 dump a pop-out auto-save wrote phase=opening /
 * transcript 3 over the main window's debate / 6. The viewer refreshes from the holder's saves instead.
 */
function skipAsViewer(activeDebate: ActiveDebate, caller: string, set: StoreSet): boolean {
  const runHolder = getRemoteRunLeaseHolder(activeDebate.id);
  if (!runHolder) return false;
  const userEdit = !isBackgroundSave(caller);
  const key = `${activeDebate.id}:${runHolder.windowId}:${runHolder.startedAt}`;
  if (userEdit || !_viewerSaveSkipLogged.has(key)) {
    _viewerSaveSkipLogged.add(key);
    getGlobalRecorder()?.record({ type: 'state.save', component: 'debate-store', level: 'warn', debate_id: activeDebate.id, message: 'Save skipped — another window holds this debate\'s run lease (viewer)', data: { caller, user_edit: userEdit, holder: { window: runHolder.windowId, caller: runHolder.caller } } });
  }
  if (userEdit) set({ debateError: 'This debate is running in another window, so this change wasn\'t saved. Make it in that window, or after the run finishes.' });
  return true;
}

/** A save already in flight: mark the debate dirty so one follow-up save runs after it, and say so. */
function coalesceIntoInFlight(activeDebate: ActiveDebate, caller: string, set: StoreSet): void {
  set({ _saveDirty: true });
  getGlobalRecorder()?.record({ type: 'state.save-coalesced', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: `Save coalesced (in-flight), caller: ${caller}` });
}

/**
 * True when this save must not write, after doing what each refusal does (a record, an error for the user, the dirty flag):
 * a read-only community debate (t/2401: the authoritative guard for ALL callers; the component-level auto-save timer and
 * ClarificationPanel bypass the store.ts subscriber's own guard), a published community copy, a viewer window, or a save
 * already in flight.
 */
export function saveIsRefused(activeDebate: ActiveDebate, state: { _saveInFlight: boolean; communityReadOnly: boolean }, caller: string, set: StoreSet): boolean {
  if (state.communityReadOnly) return true;
  if (refusePublishedCopy(activeDebate, caller)) return true;
  if (skipAsViewer(activeDebate, caller, set)) return true;
  if (!state._saveInFlight) return false;
  coalesceIntoInFlight(activeDebate, caller, set);
  return true;
}

/** Stamp the session's prompt config on the debate when the prompt store has one. */
export function stampPromptConfig(activeDebate: ActiveDebate): void {
  const promptConfig = usePromptConfigStore.getState().exportSessionConfig();
  if (Object.keys(promptConfig).length > 0) {
    (activeDebate as unknown as Record<string, unknown>).prompt_config = promptConfig;
  }
}

/**
 * The save reached the server: clear any breaker-retry degradation left by prior blocked attempts (t/3073). Only touch
 * debateError when we were actually retrying, so a successful save never clobbers an unrelated error.
 */
export function clearBreakerDegradation(get: StoreGet, set: StoreSet): void {
  if (get()._breakerRetryCount > 0) {
    set({ _breakerRetryCount: 0, debateError: null });
  }
}
