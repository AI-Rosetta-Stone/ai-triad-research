// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useEffect, useCallback } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { cancelAndResetAbort } from '../../hooks/useDebateStore/shared/guards';
import type { SpeakerId } from '@lib/debate/types';
import { useTopicSeats, type Seat } from '../../topic/seats';

// Event shapes shared with the bridge layer (Rosetta Stone e/62 adds these to AppAPI).
// Defined locally here until types.ts is updated; the guard below keeps this safe at runtime.
export interface BriefTimeoutEvent {
  debateId: string;
  speaker: string; // stable pov key: "safetyist" | "accelerationist" | "skeptic"
  attempt: number;
  maxAttempts: number;
  currentModel: string;
}

export interface BriefRetriesExhaustedEvent {
  debateId: string;
  speaker: string; // stable pov key
  totalAttempts: number;
  currentModel: string;
}

export interface BriefTimeoutToastData extends BriefTimeoutEvent {
  speakerLabel: string;
}

export interface BriefTimeoutDialogData extends BriefRetriesExhaustedEvent {
  speakerLabel: string;
}

export interface UseBriefTimeoutEventsResult {
  toastData: BriefTimeoutToastData | null;
  dialogData: BriefTimeoutDialogData | null;
  dismissToast: () => void;
  dismissDialog: () => void;
  retryWithModel: (model: string) => void;
  promoteToDiag: () => void; // promote mid-retry toast to exhausted dialog
}

function speakerLabel(seats: readonly Seat[], speakerId: string): string {
  return seats.find((seat) => seat.key === speakerId)?.label ?? speakerId;
}

type BriefTimeoutBridge = {
  onBriefTimeout: (cb: (e: BriefTimeoutEvent) => void) => () => void;
  onBriefRetriesExhausted: (cb: (e: BriefRetriesExhaustedEvent) => void) => () => void;
};

// Both bridges expose onBriefTimeout / onBriefRetriesExhausted directly on `api`,
// each feeding its own renderer-local event bus (t/2307: web-bridge and
// electron-bridge are aligned via @bridge — no IPC, no electronAPI dependency).
// Confirm the @bridge api provides both before subscribing.
function briefTimeoutBridge(): BriefTimeoutBridge | null {
  const a = api as unknown as Record<string, unknown>;
  if (typeof a['onBriefTimeout'] === 'function' && typeof a['onBriefRetriesExhausted'] === 'function') {
    return api as unknown as BriefTimeoutBridge;
  }
  return null;
}

export function useBriefTimeoutEvents(activeDebateId: string | null): UseBriefTimeoutEventsResult {
  const seats = useTopicSeats();
  const [toastData, setToastData] = useState<BriefTimeoutToastData | null>(null);
  const [dialogData, setDialogData] = useState<BriefTimeoutDialogData | null>(null);

  useEffect(() => {
    const bridge = briefTimeoutBridge();
    if (!bridge) return; // no-op until Rosetta Stone lands the bridge additions

    const unsubTimeout = bridge.onBriefTimeout((e) => {
      if (activeDebateId && e.debateId !== activeDebateId) return;
      setToastData({ ...e, speakerLabel: speakerLabel(seats, e.speaker) });
    });

    const unsubExhausted = bridge.onBriefRetriesExhausted((e) => {
      if (activeDebateId && e.debateId !== activeDebateId) return;
      setToastData(null);
      setDialogData({ ...e, speakerLabel: speakerLabel(seats, e.speaker) });
    });

    return () => {
      unsubTimeout();
      unsubExhausted();
    };
  }, [activeDebateId, seats]);

  const dismissToast = useCallback(() => setToastData(null), []);
  const dismissDialog = useCallback(() => setDialogData(null), []);

  // Centralized retry action (t/2210#3 — don't duplicate setState across containers).
  // An explicit debateModel from retry wins over any reset-to-global (t/2213 compat:
  // that reset only fires on new debate creation, not mid-run setState calls).
  const retryWithModel = useCallback((model: string) => {
    setDialogData(null);
    setToastData(null);
    // Abort the in-flight opening pipeline before restarting (t/2505). It was started with
    // the old model captured at pipeline start (makeStageGenerate), so a bare debateModel
    // update can't redirect it — it would keep burning attempts on the old model, and the
    // runOpeningStatements re-entry guard (debateGenerating) would then block the restart as
    // a silent no-op. cancelAndResetAbort() lets the superseded pipeline self-discard
    // (createDebateGuard captures its own controller); clearing debateGenerating reopens the
    // guard so the fresh run proceeds. Set debateModel first so the new run picks it up.
    // supersedeLocal (t/3917): the aborted run still holds this window's run lease until
    // its awaits unwind; without superseding it, the restart would be refused.
    cancelAndResetAbort();
    useDebateStore.setState({ debateModel: model, debateGenerating: null });
    void useDebateStore.getState().runOpeningStatements('briefTimeout.retryWithModel', { supersedeLocal: true });
    // Log the outcome — the abort + restart we just performed — not intent. Previously this
    // fired ahead of a guard that could swallow the retry, so the FR event overstated it.
    getGlobalRecorder()?.record({
      type: 'debate.lifecycle',
      component: 'brief-timeout',
      level: 'info',
      message: 'Aborted in-flight opening pipeline and restarted with new model after brief timeout',
      data: { model },
    });
  }, []);

  // User clicks "Switch model" on the toast before retries are exhausted —
  // promote to the dialog early so they can act without waiting for final failure.
  const promoteToDiag = useCallback(() => {
    if (!toastData) return;
    setDialogData({
      debateId: toastData.debateId,
      speaker: toastData.speaker,
      speakerLabel: toastData.speakerLabel,
      totalAttempts: toastData.attempt,
      currentModel: toastData.currentModel,
    });
    setToastData(null);
  }, [toastData]);

  return { toastData, dialogData, dismissToast, dismissDialog, retryWithModel, promoteToDiag };
}
