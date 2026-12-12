// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { setActiveDebateId } from '@bridge';
import { trackDebateAbandon } from '../../../lib/analyticsEmitter';
import type { DebateStore } from '../types';

// t/1590 step 4: the bookkeeping deleteDebate does once the server has deleted the debate, split out so the method is under the
// complexity budget. A leaf: slices/sessionSlice.ts imports it, never the reverse. The catch blocks stay in deleteDebate (ADR-003:
// the system.error record is written where the failure is handled). Behaviour is the original inline code, moved.

type StoreGet = () => DebateStore;
type StoreSet = (partial: Partial<DebateStore>) => void;

/** When the deleted debate is the open one: empties the session state (`reset` is the personal-session reset the slice owns), the bridge's active id and the recorder's event context. */
export function clearActiveIfDeleted(get: StoreGet, set: StoreSet, id: string, reset: Partial<DebateStore>): void {
  if (get().activeDebateId !== id) return;
  set({ activeDebateId: null, activeDebate: null, ...reset, debateModel: null });
  setActiveDebateId(null);
  getGlobalRecorder()?.setEventContext({ debate_id: undefined, run_id: undefined, phase: undefined, round: undefined, turn_index: undefined, speaker: undefined });
}

/** The two lifecycle records of a finished delete, and the analytics event. */
export function recordDebateDeleted(id: string): void {
  getGlobalRecorder()?.record({ type: 'lifecycle', component: 'debate-store', level: 'info', debate_id: id, message: 'Debate deleted' });
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: id, message: 'debate.ended', data: { reason: 'deleted' } });
  trackDebateAbandon(id, 'deleted');
}
