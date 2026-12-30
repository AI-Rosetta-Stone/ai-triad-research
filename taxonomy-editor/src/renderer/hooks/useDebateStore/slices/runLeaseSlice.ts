// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ── Run-lease entry points (t/3917) ────────────────────────────────────
// Everything that advances a debate automatically runs under the debate's run lease
// (shared/debateRunLease.ts): the openings + auto-loop (`runOpeningStatements`), a
// Cross-respond batch, and every single cross-respond turn. This slice holds the leased
// `crossRespond` wrapper; the turn body is `_crossRespondLeased` in debatePhaseSlice.

import type { StateCreator } from 'zustand';
import type { DebateStore } from '../types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { acquireRunLease, getRunLeaseWindowId, isRunLeaseHeldLocally, revokeLocalRunLease, type RunLease } from '../shared/debateRunLease';
import { _abortController } from '../shared/guards';
// t/4691, per TL p/864#1: registerRun must be called from the store-level run loop itself, never
// a view effect, so a run survives the view that started it unmounting. Pre-approved call site —
// see t/4688#1 (naming this exact wrapper) and p/864#1.
import { registerRun } from '../../../navigation/runningSignal';
import type { RunOutcome } from '../../../navigation/runningSignal';

export interface CrossRespondOpts {
  /** The run lease the caller already holds (the auto-loop, a Cross-respond batch). Without one, the turn takes its own. */
  lease?: RunLease;
  /** Who asked, for the flight recorder when the lease is refused. */
  caller?: string;
}

export interface RunLeaseSlice {
  /** t/3774: Stop. Ends this window's run of the active debate (openings, auto loop, cross-respond batch) and aborts the
   *  call in flight. What is already in the transcript stays; no error shows. `isRunning('debate', id)`
   *  (navigation/runningSignal) says whether a run is in progress, between turns too. */
  stopDebateRun: () => void;
  /** t/3774: the debate last stopped with Stop, until its next run starts. `stopping` while that run is still ending. */
  runStop: { debateId: string; stopping: boolean } | null;
  /** One cross-respond turn. Runs only under the debate's run lease: pass the held lease, or the turn acquires one and is refused if another run owns the debate. */
  crossRespond: (opts?: CrossRespondOpts) => Promise<void>;
  /**
   * Run `fn` holding the active debate's run lease. Returns false, with a user-visible
   * `debateError`, when another run owns the debate; the refusal itself is logged by the
   * lease. `supersedeLocal` replaces this window's own run (model-switch retry).
   */
  runUnderDebateLease: (caller: string, fn: (lease: RunLease) => Promise<void>, opts?: { supersedeLocal?: boolean }) => Promise<boolean>;
}

/** t/4691: the shell's toast/rail-dot label — same precedence `placeOf()`'s debate resolver uses. */
function debateRunTitle(topic: { final?: string | null; refined?: string | null; original?: string | null } | undefined, debateId: string): string {
  return topic?.final || topic?.refined || topic?.original || debateId;
}

function refusalLine(holderWindow: string): string {
  return holderWindow === getRunLeaseWindowId() ? 'This debate is already running.' : 'This debate is already running in another window.';
}

/** A run of `debateId` that Stop ended, with no newer run holding the debate. */
function isStoppedRun(runStop: RunLeaseSlice['runStop'], debateId: string): boolean {
  return runStop?.debateId === debateId && !isRunLeaseHeldLocally(debateId);
}

/** The indicators belong to the debate on screen, so another debate's are left alone. */
function stoppedRunState(get: () => DebateStore, debateId: string): Partial<DebateStore> {
  const runStop = { debateId, stopping: false };
  if (get().activeDebate?.id !== debateId) return { runStop };
  return { runStop, debateGenerating: null, debateActivity: null, debateProgress: null, debateGeneratingStartedAt: null, debateStepStartedAt: null };
}

/** t/3774: an opening Stop left unfinished reads as stopped, not as still being written; saved, so a reload reads the same. */
function markStoppedOpenings(get: () => DebateStore, debateId: string): void {
  const debate = get().activeDebate;
  if (debate?.id !== debateId) return; // switched away: another debate's cards are not this run's
  const unfinished = debate.transcript.filter(e => e.type === 'opening' && (e.status === 'generating' || e.status === 'retrying'));
  if (unfinished.length === 0) return;
  for (const e of unfinished) get().updateTranscriptEntry(e.id, { status: 'stopped', errorMessage: undefined });
  void get().saveDebate('stopDebateRun');
}

export const createRunLeaseSlice: StateCreator<DebateStore, [], [], RunLeaseSlice> = (set, get) => ({
  runStop: null,

  stopDebateRun: () => {
    const debateId = get().activeDebate?.id;
    if (debateId) {
      // Set before the abort, so the run that wakes knows it was stopped. The lease goes first too, so no loop can
      // start another turn.
      set({ runStop: { debateId, stopping: isRunLeaseHeldLocally(debateId) } });
      revokeLocalRunLease(debateId);
    }
    get().cancelDebate();
    if (debateId) markStoppedOpenings(get, debateId);
  },

  runUnderDebateLease: async (caller, fn, opts) => {
    const debateId = get().activeDebate?.id;
    if (!debateId) {
      getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'run-lease', level: 'warn', message: 'runUnderDebateLease called with no activeDebate', data: { caller } });
      return false;
    }
    set({ runStop: null });
    const acquired = await acquireRunLease(debateId, caller, opts);
    if (!acquired.ok) {
      // Stopped while the lease was still being claimed: not a refusal to show.
      if (get().runStop?.debateId === debateId) set({ runStop: { debateId, stopping: false } });
      else set({ debateError: refusalLine(acquired.holder.windowId) });
      return false;
    }

    const finishRun = registerRun('debate', debateId, debateRunTitle(get().activeDebate?.topic, debateId));
    let outcome: RunOutcome = 'aborted';

    try {
      // Both leased bodies (_crossRespondLeased, _runOpeningStatementsLeased) call
      // newAbortController() synchronously as their first action, before their first await —
      // so capturing `_abortController` is split from the `await` on purpose: calling fn() first
      // (which runs synchronously up to its own first await) lets its fresh controller land in
      // `_abortController` before we pin it. Capturing any earlier would pin the PREVIOUS run's
      // stale controller, not this one (same "pin, don't read live" idiom as createDebateGuard
      // in guards.ts, which captures from inside the leased body for the same reason).
      const runPromise = fn(acquired.lease);
      const capturedAbort = _abortController;
      await runPromise;
      outcome = capturedAbort?.signal.aborted || !acquired.lease.isValid() ? 'aborted' : 'done';
    } catch (err) {
      outcome = 'error';
      // Pass-through — fn()'s own slices already record their own errors; this records the
      // outcome-tracking wrapper's view before rethrowing unchanged (ADR-003).
      getGlobalRecorder()?.record({ type: 'system.error', component: 'run-lease', level: 'error', debate_id: debateId, message: `runUnderDebateLease(${caller}) threw`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      throw err;
    } finally {
      finishRun(outcome);
      acquired.lease.release();
      // The stopped run has ended: clear whatever it set while unwinding, so nothing keeps spinning.
      if (isStoppedRun(get().runStop, debateId)) {
        set(stoppedRunState(get, debateId));
        markStoppedOpenings(get, debateId); // the run may have touched a card again while it unwound
      }
    }
    return true;
  },

  crossRespond: async (opts) => {
    const debateId = get().activeDebate?.id;
    // No debate: let the body log and exit exactly as before.
    if (!debateId) return get()._crossRespondLeased();
    if (opts?.lease) {
      if (opts.lease.debateId === debateId && opts.lease.isValid()) return get()._crossRespondLeased();
      getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'run-lease', level: 'warn', debate_id: debateId, message: 'crossRespond refused — the passed run lease is no longer valid', data: { lease_debate_id: opts.lease.debateId, lease_caller: opts.lease.caller, caller: opts.caller } });
      return;
    }
    await get().runUnderDebateLease(`crossRespond:${opts?.caller ?? 'unspecified'}`, () => get()._crossRespondLeased());
  },
});
