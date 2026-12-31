// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { create } from 'zustand';
import type { DebateStore } from './types';
import { createConfigSlice } from './slices/configSlice';
import { createSessionSlice } from './slices/sessionSlice';
import { createTopicCritiqueSlice } from './slices/topicCritiqueSlice';
import { createClarificationSlice } from './slices/clarificationSlice';
import { createArgumentNetworkSlice } from './slices/argumentNetworkSlice';
import { createSynthesisSlice } from './slices/synthesisSlice';
import { createDebateLoopSlice } from './slices/debateLoopSlice';
import { createDebatePhaseSlice } from './slices/debatePhaseSlice';
import { createRunLeaseSlice } from './slices/runLeaseSlice';
import { createDebateReflectionSlice } from './slices/debateReflectionSlice';
import { createExplorationSlice } from './slices/explorationSlice';
import { createDraftSlice } from './slices/draftSlice';
import { createDraftRunSlice } from './slices/draftRunSlice';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { api } from '@bridge';
import { PHASE_ORDER } from './shared/phaseOrder';
import { isPublishedCommunityCopy } from './shared/compressionTrigger';
import { setDraftConfinement, holdingDraftWork, isDraftDebate } from '../../bridge/draftConfinement';
import { offDraftModel, draftOffLine } from '../../bridge/draftModel';
import { useTaxonomyStore } from '../useTaxonomyStore';

/** t/3823: work an action started on a draft keeps the draft's rule until it finishes. Opening or making
 *  another debate is not the draft's work, so it takes no hold. */
function holdDraftActions<T extends object>(actions: T): T {
  const entries = Object.entries(actions).map(([name, value]) => [name, typeof value === 'function' && name !== 'loadDebate' && name !== 'createDebate' ? holdingDraftWork(value as (...args: unknown[]) => unknown) : value]);
  return Object.fromEntries(entries) as T;
}

/** t/4905: actions that start AI generation. A read-only community debate is someone else's —
 *  saves are already blocked, so a run would bill the viewer and then be thrown away. */
export const COMMUNITY_READ_ONLY_BLOCKED_ACTIONS = [
  'askQuestion', 'beginDebate', 'compressOldTranscript', 'crossRespond', 'debateDraftAgenda', 'debateDraftFurther', 'debateDraftPart', 'lookAtDraft', 'factCheckSelection',
  'generateNewsReport', 'reEvaluateSuggestedTopic', 'reExtractClaims', 'requestProbingQuestions',
  'requestReflections', 'requestSynthesis', 'retryEnrichment', 'retryReflectionEditAfterFix',
  'runClarification', 'runOpeningStatements', 'runTopicCritique', 'submitAnswersAndSynthesize',
  'submitUserOpening',
] as const satisfies readonly (keyof DebateStore)[];

function guardCommunityReadOnly(store: DebateStore, get: () => DebateStore): DebateStore {
  const guarded = { ...store } as Record<string, unknown>;
  for (const name of COMMUNITY_READ_ONLY_BLOCKED_ACTIONS) {
    const action = store[name] as unknown as (...args: unknown[]) => unknown;
    guarded[name] = (...args: unknown[]) => {
      if (!get().communityReadOnly) return action(...args);
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-store', level: 'warn',
        debate_id: get().activeDebateId ?? undefined,
        message: `WARN: blocked ${name} on a read-only community debate (fallback: no generation)`,
      });
      return Promise.resolve(undefined);
    };
  }
  return guarded as unknown as DebateStore;
}

/** t/3868: a draft debate runs only on a model allowed for it. Checked here as each run starts, as well as on screen. */
function guardDraftModel(store: DebateStore, get: () => DebateStore, set: (partial: Partial<DebateStore>) => void): DebateStore {
  const guarded = { ...store } as Record<string, unknown>;
  for (const name of COMMUNITY_READ_ONLY_BLOCKED_ACTIONS) {
    const action = store[name] as unknown as (...args: unknown[]) => unknown;
    guarded[name] = (...args: unknown[]) => {
      const { activeDebate, debateModel } = get();
      const off = isDraftDebate(activeDebate)
        ? offDraftModel([debateModel || useTaxonomyStore.getState().geminiModel, ...Object.values(activeDebate?.speaker_models ?? {})])
        : undefined;
      if (off === undefined) return action(...args);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: activeDebate?.id, message: `Refused ${name}: ${off} may not run Test my draft` });
      set({ debateError: draftOffLine(off) });
      return Promise.resolve(undefined);
    };
  }
  return guarded as unknown as DebateStore;
}

export const useDebateStore = create<DebateStore>()((...a) => holdDraftActions(guardCommunityReadOnly(guardDraftModel({
  ...createConfigSlice(...a),
  ...createSessionSlice(...a),
  ...createTopicCritiqueSlice(...a),
  ...createClarificationSlice(...a),
  ...createArgumentNetworkSlice(...a),
  ...createSynthesisSlice(...a),
  ...createDebateLoopSlice(...a),
  ...createDebatePhaseSlice(...a),
  ...createRunLeaseSlice(...a),
  ...createDebateReflectionSlice(...a),
  ...createExplorationSlice(...a),
  ...createDraftSlice(...a),
  ...createDraftRunSlice(...a),
}, a[1], a[0]), a[1])));

((window as unknown as { __ZUSTAND_STORES__?: Record<string, unknown> }).__ZUSTAND_STORES__ ??= {} as Record<string, unknown>).debate = useDebateStore;

const ACTIVE_DEBATE_KEY = 'activeDebateId';

export function initDebateSessions(): void {
  void useDebateStore.getState().loadSessions().then(() => {
    const stored = sessionStorage.getItem(ACTIVE_DEBATE_KEY);
    if (stored && !useDebateStore.getState().activeDebateId) {
      // t/925: resume only a debate that is in the visitor's OWN session list. A remembered id that isn't
      // (a community debate stored by an older build, or one since deleted) would load as a personal session:
      // not read-only, with comments, autosave and compression running on someone else's debate.
      if (useDebateStore.getState().sessions.some(s => s.id === stored)) {
        void useDebateStore.getState().loadDebate(stored);
      } else {
        sessionStorage.removeItem(ACTIVE_DEBATE_KEY);
        getGlobalRecorder()?.record({ type: 'state.change', component: 'debate-store', level: 'warn', message: 'Not resuming remembered debate: it is not in this session list (WARN: fallback to the library)', debate_id: stored });
      }
    }
  });
}

// Persist activeDebateId to sessionStorage so page refresh can resume
useDebateStore.subscribe(
  (state, prev) => {
    if (state.activeDebateId === prev.activeDebateId) return;
    // t/925: a read-only community debate is not resumable. initDebateSessions reloads this id through the
    // PERSONAL loader on the next boot, so persisting a community id re-opened it as a personal session
    // (communityReadOnly false: editable, comments loaded, compression and autosave running on it).
    if (state.activeDebateId && !state.communityReadOnly) {
      sessionStorage.setItem(ACTIVE_DEBATE_KEY, state.activeDebateId);
    } else {
      sessionStorage.removeItem(ACTIVE_DEBATE_KEY);
    }
  },
);

// Debounced auto-save: persist in-progress debate after transcript/state changes settle
let _autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
const AUTO_SAVE_DEBOUNCE_MS = 3000;

useDebateStore.subscribe(
  (state, prev) => {
    if (!state.activeDebate || state.activeDebate === prev.activeDebate) return;
    if (state.communityReadOnly) return;
    if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
    _autoSaveTimer = setTimeout(() => {
      _autoSaveTimer = null;
      void useDebateStore.getState().saveDebate('auto-save');
    }, AUTO_SAVE_DEBOUNCE_MS);
  },
);

/** t/925: the unload save. It calls api.saveDebateSession directly, so it bypasses every guard in saveDebate:
 *  reloading or leaving a page with a community debate open wrote that debate into the visitor's own store
 *  (Diagnostics: first write 7-10 s after a community view, no personal load before it). A read-only community
 *  view, or a published community copy loaded with the flag off, is never written back; a user's own copy of
 *  one (copied_from_community) still is. */
function saveOnUnload(state: DebateStore, session: DebateStore['activeDebate'], caller: string): void {
  if (!session || state.communityReadOnly || isPublishedCommunityCopy(session)) return;
  void api.saveDebateSession(session, caller);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    const state = useDebateStore.getState();
    if (!state.activeDebate) return;
    const recorder = getGlobalRecorder();

    const isGenerating = !!state.debateGenerating;
    recorder?.record({
      type: 'lifecycle',
      component: 'debate-store',
      level: 'warn',
      debate_id: state.activeDebateId ?? undefined,
      message: 'Window closed with active debate',
      data: {
        phase: state.activeDebate.phase,
        transcript_length: state.activeDebate.transcript?.length ?? 0,
        is_generating: isGenerating,
        generating_speaker: state.debateGenerating ?? null,
        an_nodes: state.activeDebate.argument_network?.nodes?.length ?? 0,
      },
    });

    if (_autoSaveTimer) clearTimeout(_autoSaveTimer);

    if (isGenerating) {
      const round = state.activeDebate.transcript.filter(e => e.type === 'statement').length + 1;
      const session = {
        ...state.activeDebate,
        interrupted_turn: {
          speaker: state.debateGenerating!,
          phase: state.activeDebate.adaptive_staging?.phase_state?.current_phase ?? state.activeDebate.phase,
          round,
          timestamp: new Date().toISOString(),
        },
      };
      saveOnUnload(state, session as DebateStore['activeDebate'], 'beforeunload:interrupted-turn');
    } else {
      saveOnUnload(state, state.activeDebate, 'beforeunload');
    }
  });
}

// State-clobber detection (t/194). PHASE_ORDER is shared with the t/2326 load-guard
// (sessionSlice.loadDebate) via ./shared/phaseOrder so both guards order phases
// identically.
useDebateStore.subscribe((state, prev) => {
  const curr = state.activeDebate;
  const old = prev.activeDebate;
  if (!curr || !old || curr.id !== old.id) return;

  const currPhaseIdx = PHASE_ORDER[curr.phase] ?? -1;
  const oldPhaseIdx = PHASE_ORDER[old.phase] ?? -1;
  if (currPhaseIdx >= 0 && oldPhaseIdx >= 0 && currPhaseIdx < oldPhaseIdx) {
    console.error(`[STATE-GUARD] Phase regression: ${old.phase} → ${curr.phase}`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'state-guard', level: 'error',
      debate_id: curr.id,
      message: `Phase regression detected: ${old.phase} → ${curr.phase}`,
      data: { from: old.phase, to: curr.phase, from_idx: oldPhaseIdx, to_idx: currPhaseIdx, transcript_before: old.transcript.length, transcript_after: curr.transcript.length },
    });
  }

  if (curr.transcript.length < old.transcript.length) {
    console.error(`[STATE-GUARD] Transcript shrinkage: ${old.transcript.length} → ${curr.transcript.length}`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'state-guard', level: 'error',
      debate_id: curr.id,
      message: `Transcript shrinkage: ${old.transcript.length} → ${curr.transcript.length}`,
      data: { before: old.transcript.length, after: curr.transcript.length, phase: curr.phase },
    });
  }
});

// t/3823: every bridge call keeps a draft debate with the chosen company.
setDraftConfinement(() => useDebateStore.getState().activeDebate);
