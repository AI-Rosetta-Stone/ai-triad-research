// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// "Ask a question" store (t/3583). Own lifecycle (ask → poll → result) — deliberately NOT folded
// into useDebateStore, which is session-shaped and has none of this concept.

import { create } from 'zustand';
import { api } from '@bridge';
import { skipForAnonymous } from '../utils/anonRouteGate';
import { isSignInRequiredError } from '../bridge/sourceAccess';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { deriveDebateConfig } from '@lib/debate/inquiryConfig';
import type { InquiryJobStatus, InquiryResult, InquiryStatusResponse, InquiryResultSummary } from '../bridge/types';
import type { Fidelity, InquiryPipelineStage } from '@lib/inquiry';
import { advanceStageTimings, type InquiryStageTimings } from '@lib/inquiry/jobStatus';
import type { TagSelection } from '@lib/schema/povTags';
import type { ModelRegistry } from '@lib/ai-client/registry';
import aiModelsRegistry from '../../../../ai-models.json';

const registry = aiModelsRegistry as unknown as ModelRegistry;

/** Poll bounds (TL, t/3583#4): interval + backoff on poll errors, and a hard ceiling so a lost
 *  job (server swept it, network partition) doesn't spin forever. */
const POLL_INTERVAL_MS = 3_000;
const MAX_POLL_BACKOFF_MS = 30_000;
const POLL_CEILING_MS = 60 * 60_000; // 1 hour — comfortably above Deep fidelity's own ~45 min estimate

export type InquiryScreen = 'ask' | 'running' | 'answer' | 'list';

/** t/4667 (Design, p/29#187): the store's own default, so the Options change-badge compares
 *  against this instead of a hard-coded guess. */
export const DEFAULT_FIDELITY: Fidelity = 'standard';

interface InquiryStoreState {
  question: string;
  fidelity: Fidelity;
  /** Explicit model overrides (t/3583#2 revision — both pickable on the Ask screen). Undefined = use
   *  the fidelity tier default. */
  debaterModel?: string;
  evaluatorModel?: string;
  /** Optional POV tag for one camp (t/4246, contract t/3965). Undefined = an untagged inquiry, as before. */
  tagSelection?: TagSelection;
  /** Optional debater temperature override (0–2, t/4770/t/4771). Undefined = fidelity tier default. */
  temperature?: number;

  jobId: string | null;
  /** t/4888: the community result's id, set by openCommunityResult() alongside jobId: null
   *  (there's no job to poll for a community item). placeOf.ts's inquiry resolver reads this
   *  when jobId is null, so a community answer still becomes a navigation place. */
  communityResultId: string | null;
  status: InquiryJobStatus | null;
  progressPct: number;
  /** t/4714: a short human line for the currently-running stage (e.g. "Round 2 of 4 · Skeptic
   *  responding"). Null when the server/Electron build omits it, or the stage has none. */
  stageDetail: string | null;
  /** t/328: every distinct stageDetail seen per stage, oldest first. Only covers what the poll
   *  actually saw — a detail that came and went between two polls is not recorded. */
  stageDetailHistory: Partial<Record<InquiryPipelineStage, string[]>>;
  /** t/324: per-stage start/end timestamps (ms). Phase 1 is client-observed (Date.now() at the
   *  poll that saw the transition); server-supplied `stageTimings` on a status response win. */
  stageTimings: InquiryStageTimings;
  terminationReason: string | null;
  /** Job-level failure (status === 'failed') — distinct from pollError (TL point 3: poll-error ≠
   *  job-failed). A transient network blip while polling must not read as "the inquiry failed". */
  error: string | null;
  /** t/719: the start was refused because the visitor isn't signed in (403 anon_route_blocked). The dialog shows
   *  a sign-in notice, never the server's text. */
  signInRequired: boolean;
  /** Set when a POLL request itself fails (network, 5xx) — surfaced separately from `error` so the
   *  UI can show "still trying to check status" rather than a false failure. Cleared on the next
   *  successful poll. */
  pollError: string | null;
  result: InquiryResult | null;

  /** "My Questions" history list (t/3620). Explicit view flag — independent of jobId/status,
   *  since a user can browse history while a fresh inquiry has never been started. */
  viewingList: boolean;
  history: InquiryResultSummary[];
  historyLoading: boolean;
  historyError: string | null;

  setQuestion: (q: string) => void;
  setFidelity: (f: Fidelity) => void;
  setDebaterModel: (m: string | undefined) => void;
  setEvaluatorModel: (m: string | undefined) => void;
  setTagSelection: (t: TagSelection | undefined) => void;
  setTemperature: (t: number | undefined) => void;
  /** The debater/evaluator models this run will actually use — the override if set, else the
   *  fidelity tier default (single source of truth: lib/debate/inquiryConfig's deriveDebateConfig,
   *  same function the server-side pipeline uses to resolve the same request). */
  resolvedModels: () => { debaters: string; evaluator: string; callBudget: number };
  screen: () => InquiryScreen;
  startInquiry: () => Promise<void>;
  /** Returns to the Ask screen for a fresh question. Stops any in-flight poll. */
  reset: () => void;

  /** Opens the "My Questions" list screen and fetches history. */
  openList: () => void;
  /** Leaves the list screen without disturbing any in-flight ask/poll state. */
  closeList: () => void;
  fetchHistory: () => Promise<void>;
  /** My-row rename/delete (t/4898). Optimistic, same shape as useCommunityStore's
   *  removeItem/renameItem — rethrow on failure so the caller (InquiryTab) can map a delete's
   *  409 "still running" to a friendlier message; this store doesn't special-case it. */
  renameHistoryItem: (jobId: string, title: string) => Promise<void>;
  deleteHistoryItem: (jobId: string) => Promise<void>;
  /** Opens a past question from history directly onto the Answer screen (t/3620). */
  openFromHistory: (jobId: string) => Promise<void>;
  /** t/4562: opens a community question directly onto the Answer screen — mirrors
   *  openFromHistory, but loads the full result from the community store rather than the
   *  caller's own history. jobId stays null (not the caller's own run), which naturally hides
   *  the Share-link control (My-only) without a separate "community source" flag. */
  openCommunityResult: (id: string) => Promise<void>;

  /** Internal — exposed for the unmount-cleanup effect in InquiryTab.tsx. */
  _stopPolling: () => void;
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollStartedAt = 0;
let consecutivePollFailures = 0;

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

/** Same formula schedulePoll() uses — shared so the poll-failed FR event can report the exact
 *  backoff it's about to apply, instead of forcing a reader to recompute it (t/3725). */
function computeBackoffDelay(failures: number): number {
  return failures === 0
    ? POLL_INTERVAL_MS
    : Math.min(POLL_INTERVAL_MS * 2 ** failures, MAX_POLL_BACKOFF_MS);
}

/** The store fields a status response sets — shared by poll() and openFromHistory(). An absent
 *  `stageDetail` (an older server/Electron build) reads as null (t/4714 AC4). */
function statusFields(view: InquiryStatusResponse) {
  return {
    status: view.status,
    progressPct: view.progressPct,
    stageDetail: view.stageDetail ?? null,
    terminationReason: view.terminationReason,
    error: view.status === 'failed' ? view.error : null,
    result: view.result ?? null,
  };
}

const PIPELINE_STAGES: readonly InquiryPipelineStage[] = ['grounding', 'debating', 'judging', 'synthesizing'];

function asStage(status: InquiryJobStatus | null): InquiryPipelineStage | undefined {
  return PIPELINE_STAGES.find(s => s === status);
}

export function emptyStageTimings(): InquiryStageTimings {
  return { grounding: {}, debating: {}, judging: {}, synthesizing: {} };
}

/** t/324/t/328: folds one observed status response into the timings and the sub-step history.
 *  Pure (no store access) so the transition rules are testable on their own. */
export function observeStatus(
  prev: { status: InquiryJobStatus | null; stageTimings: InquiryStageTimings; stageDetailHistory: Partial<Record<InquiryPipelineStage, string[]>> },
  view: InquiryStatusResponse,
  now: number,
): { stageTimings: InquiryStageTimings; stageDetailHistory: Partial<Record<InquiryPipelineStage, string[]>> } {
  const timings = emptyStageTimings();
  for (const s of PIPELINE_STAGES) timings[s] = { ...prev.stageTimings[s] };

  const prevStage = asStage(prev.status);
  const nextStage = asStage(view.status);
  observeStageTransition(timings, prevStage, nextStage, now);
  mergeServerTimings(timings, view);
  return { stageTimings: timings, stageDetailHistory: appendStageDetail(prev.stageDetailHistory, nextStage, view.stageDetail) };
}

function observeStageTransition(timings: InquiryStageTimings, prevStage: InquiryPipelineStage | undefined, nextStage: InquiryPipelineStage | undefined, now: number): void {
  if (nextStage && nextStage !== prevStage) {
    advanceStageTimings(timings, prevStage, nextStage, now);
  } else if (!nextStage && prevStage && timings[prevStage].endedAt === undefined) {
    timings[prevStage].endedAt = now; // terminal status: the last running stage ends here
  }
}

function mergeServerTimings(timings: InquiryStageTimings, view: InquiryStatusResponse): void {
  for (const s of PIPELINE_STAGES) {
    const server = view.stageTimings?.[s];
    if (server) timings[s] = { ...timings[s], ...server };
  }
}

function appendStageDetail(
  prevHistory: Partial<Record<InquiryPipelineStage, string[]>>, nextStage: InquiryPipelineStage | undefined, detail: string | null | undefined,
): Partial<Record<InquiryPipelineStage, string[]>> {
  let history = prevHistory;
  if (nextStage && detail) {
    const steps = history[nextStage] ?? [];
    if (steps[steps.length - 1] !== detail) history = { ...history, [nextStage]: [...steps, detail] };
  }
  return history;
}

function finishPollStep(status: InquiryJobStatus | null, schedule: () => void): void {
  if (isTerminalStatus(status)) clearPollTimer();
  else schedule();
}

function whenCurrentJob(current: string | null, jobId: string, run: () => void): void {
  if (current === jobId) run();
}

function pollErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function pollCeilingFailure() {
  return {
    status: 'failed' as const,
    error: 'Timed out waiting for a status update — the inquiry may still be running server-side, but this client gave up polling.',
  };
}

function isTerminalStatus(status: InquiryJobStatus | null): boolean {
  return status === 'done' || status === 'done_truncated' || status === 'failed';
}

function polledViewUpdate(prev: InquiryStoreState, view: InquiryStatusResponse) {
  return {
    ...statusFields(view),
    ...observeStatus(prev, view, Date.now()),
    // t/4714: defensive clamp — the lib-side mapping is monotonic by contract, but an
    // out-of-order poll response (retry landing after a newer one) must never visually move
    // the bar backwards.
    progressPct: Math.max(prev.progressPct, view.progressPct),
    pollError: null,
  };
}

export const useInquiryStore = create<InquiryStoreState>((set, get) => {
  function schedulePoll(jobId: string): void {
    clearPollTimer();
    const delay = computeBackoffDelay(consecutivePollFailures);
    pollTimer = setTimeout(() => void poll(jobId), delay);
  }

  /** poll()'s terminal 404 tail (t/3723): stop the loop and, unless superseded, show the
   *  "no longer available" failure. The record() stays in poll()'s catch (ADR-003). */
  function handleInquiryNotFound(jobId: string): void {
    clearPollTimer();
    if (get().jobId === jobId) {
      set({
        status: 'failed',
        error: 'This inquiry is no longer available. The server restarted while it was running, so the run was lost. Starting a new inquiry will re-run it.',
        pollError: null,
      });
    }
  }

  async function poll(jobId: string): Promise<void> {
    // Ceiling: a lost job (swept server-side, or a stuck desktop process) must not poll forever.
    if (performance.now() - pollStartedAt > POLL_CEILING_MS) {
      clearPollTimer();
      set(pollCeilingFailure());
      return;
    }
    // Stale poll guard: a reset()/new startInquiry() during this poll's flight must not clobber
    // the newer state when this response lands.
    if (get().jobId !== jobId) return;

    let view: InquiryStatusResponse;
    try {
      view = await api.getInquiry(jobId);
    } catch (err) {
      // A 404 means the job definitively does not exist (e.g. the server process was replaced
      // while the inquiry was in flight, t/3723) — not a transient error. Retrying it can never
      // succeed, so unlike other poll failures this terminates the loop on first occurrence
      // instead of backing off and retrying.
      const httpStatus = (err as { httpStatus?: number }).httpStatus;
      if (httpStatus === 404) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'warn',
          message: `Inquiry ${jobId} not found (HTTP 404) — stopping poll`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          data: { attempt: consecutivePollFailures + 1, backoff_interval_ms: null, is_terminal: true },
        });
        handleInquiryNotFound(jobId);
        return;
      }

      consecutivePollFailures++;
      const backoffIntervalMs = computeBackoffDelay(consecutivePollFailures);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'inquiry-store',
        level: 'warn',
        message: `Poll failed for inquiry ${jobId} (attempt ${consecutivePollFailures})`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        data: { attempt: consecutivePollFailures, backoff_interval_ms: backoffIntervalMs, is_terminal: false },
      });
      whenCurrentJob(get().jobId, jobId, () => {
        set({ pollError: pollErrorText(err) });
        schedulePoll(jobId);
      });
      return;
    }
    if (get().jobId !== jobId) return; // superseded while this request was in flight

    consecutivePollFailures = 0;
    set(polledViewUpdate(get(), view));

    finishPollStep(view.status, () => schedulePoll(jobId));
  }

  return {
    question: '',
    fidelity: DEFAULT_FIDELITY,
    debaterModel: undefined,
    evaluatorModel: undefined,
    tagSelection: undefined,
    temperature: undefined,
    jobId: null,
    communityResultId: null,
    status: null,
    progressPct: 0,
    stageDetail: null,
    stageDetailHistory: {},
    stageTimings: emptyStageTimings(),
    terminationReason: null,
    error: null,
    signInRequired: false,
    pollError: null,
    result: null,

    // t/4562: the library page (My/Community) is now the tab's default landing view, matching
    // Op-Eds/Chats/Debates — true rather than false. A fresh startInquiry()/openFromHistory()
    // flips this to false explicitly; reset() returns here too ("Ask another question"/"+ New
    // Question" from any screen).
    viewingList: true,
    history: [],
    historyLoading: false,
    historyError: null,

    setQuestion: (q) => set({ question: q }),
    setFidelity: (f) => set({ fidelity: f }),
    setDebaterModel: (m) => set({ debaterModel: m }),
    setEvaluatorModel: (m) => set({ evaluatorModel: m }),
    setTagSelection: (t) => set({ tagSelection: t }),
    setTemperature: (t) => set({ temperature: t }),

    resolvedModels: () => {
      const { fidelity, debaterModel, evaluatorModel } = get();
      const { derivation } = deriveDebateConfig(
        { question: '_', fidelity, models: { debaters: debaterModel, evaluator: evaluatorModel } },
        registry,
      );
      return { debaters: derivation.models.debaters, evaluator: derivation.models.evaluator, callBudget: derivation.callBudget };
    },

    screen: () => {
      const { jobId, status, viewingList } = get();
      if (viewingList) return 'list';
      if (status === 'done' || status === 'done_truncated' || status === 'failed') return 'answer';
      // t/4823: 'ask' only means "nothing has been started at all" (status still null, the
      // fresh/reset state) — NOT "no jobId yet". openCommunityResult() legitimately sets
      // jobId: null with status: 'queued' while it fetches a community result (there's no
      // job to poll for a community item), and InquiryTab.tsx's screen-switch has no 'ask'
      // case (t/4666 retired it in favor of the New Question dialog's own showAskDialog
      // state) — so the old `jobId === null` check here produced an 'ask' screen() value
      // nothing renders for, intermittently blanking the panel for the fetch's duration.
      if (jobId === null && status === null) return 'ask';
      return 'running';
    },

    startInquiry: async () => {
      const { question, fidelity, debaterModel, evaluatorModel, tagSelection, temperature } = get();
      set({ error: null, signInRequired: false, pollError: null, result: null, communityResultId: null, status: 'queued', progressPct: 0, stageDetail: null, stageDetailHistory: {}, stageTimings: emptyStageTimings(), terminationReason: null });
      try {
        const { jobId } = await api.startInquiry({
          question,
          fidelity,
          models: (debaterModel || evaluatorModel) ? { debaters: debaterModel, evaluator: evaluatorModel } : undefined,
          ...(tagSelection ? { tagSelection } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
        });
        set({ jobId });
        clearPollTimer();
        consecutivePollFailures = 0;
        pollStartedAt = performance.now();
        void poll(jobId);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: 'startInquiry failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({
          jobId: null,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
          signInRequired: isSignInRequiredError(err),
        });
      }
    },

    reset: () => {
      clearPollTimer();
      consecutivePollFailures = 0;
      set({
        jobId: null, communityResultId: null, status: null, progressPct: 0, stageDetail: null, stageDetailHistory: {}, stageTimings: emptyStageTimings(), terminationReason: null,
        error: null, signInRequired: false, pollError: null, result: null, viewingList: false,
      });
    },

    openList: () => {
      set({ viewingList: true });
      void get().fetchHistory();
    },

    closeList: () => set({ viewingList: false }),

    fetchHistory: async () => {
      set({ historyLoading: true, historyError: null });
      try {
        // t/678: GET /api/inquiry is denied to anonymous visitors, who have no questions.
        if (await skipForAnonymous('/api/inquiry', 'inquiry-store')) { set({ history: [], historyLoading: false }); return; }
        const history = await api.listInquiries();
        set({ history, historyLoading: false });
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: 'fetchHistory failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({ historyLoading: false, historyError: err instanceof Error ? err.message : String(err) });
      }
    },

    renameHistoryItem: async (jobId, title) => {
      const prev = get().history;
      set({ history: prev.map(h => (h.jobId === jobId ? { ...h, title } : h)) });
      try {
        await api.renameInquiry(jobId, title);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: `renameHistoryItem failed for ${jobId}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({ history: prev });
        throw err;
      }
    },

    deleteHistoryItem: async (jobId) => {
      const prev = get().history;
      set({ history: prev.filter(h => h.jobId !== jobId) });
      try {
        await api.deleteInquiry(jobId);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: `deleteHistoryItem failed for ${jobId}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({ history: prev });
        throw err;
      }
    },

    openFromHistory: async (jobId: string) => {
      clearPollTimer();
      consecutivePollFailures = 0;
      set({ viewingList: false, error: null, pollError: null, result: null, jobId, communityResultId: null, status: 'queued', progressPct: 0, stageDetail: null, stageDetailHistory: {}, stageTimings: emptyStageTimings(), terminationReason: null });
      try {
        const view = await api.getInquiry(jobId);
        set({ ...statusFields(view), ...observeStatus(get(), view, Date.now()) });
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: `openFromHistory failed for ${jobId}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({ status: 'failed', error: err instanceof Error ? err.message : String(err) });
      }
    },

    openCommunityResult: async (id: string) => {
      clearPollTimer();
      consecutivePollFailures = 0;
      set({ viewingList: false, error: null, pollError: null, result: null, jobId: null, communityResultId: id, status: 'queued', progressPct: 0, stageDetail: null, stageDetailHistory: {}, stageTimings: emptyStageTimings(), terminationReason: null });
      try {
        const result = await api.loadCommunityInquiry(id);
        set({ status: 'done', progressPct: 100, result });
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'inquiry-store',
          level: 'error',
          message: `openCommunityResult failed for ${id}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        set({ status: 'failed', error: err instanceof Error ? err.message : String(err) });
      }
    },

    _stopPolling: () => { clearPollTimer(); },
  };
});
