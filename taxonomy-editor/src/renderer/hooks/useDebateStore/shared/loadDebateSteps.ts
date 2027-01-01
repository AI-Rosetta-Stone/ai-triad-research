// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { loggable } from './loggable';
import { storeSeatLabel } from './storeSeatLabel';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { normalizeBdiLayer } from '@lib/debate';
import { normalizeActivePovers, migrateSpeakerId } from '../../../types/debate';
import type { DebateSession, SpeakerId } from '../../../types/debate';
import { isStateAhead } from './phaseOrder';
import type { DebateStore } from '../types';
import { rememberedSpentPool } from '../../../utils/freePoolNotice';
import { reportRetiredModel } from '../../../utils/retiredModelNotice';
import { liveModelId } from '../../useTaxonomyStore/slices/settingsSlice';
import { api } from '@bridge';
import { getRemoteRunLeaseHolder, isRunLeaseHeldLocally } from './debateRunLease';

// t/1590 step 3: the steps loadDebate (its runLoad) and loadDebateFromData share or split out, so neither method
// is over the complexity budget. A leaf: slices/sessionSlice.ts imports it, never the reverse (dependency-cruiser
// debate-shared-not-to-slices). Behaviour is the original inline code, moved.

type StoreGet = () => DebateStore;
type StoreSet = (partial: Partial<DebateStore>) => void;

/** Maps legacy speaker ids to the current ones across the session: active_povers, transcript, opening_order, argument-network nodes. Mutates the session, as the inline code did. */
function migrateSpeakers(session: DebateSession): void {
  session.active_povers = normalizeActivePovers(session.active_povers);
  for (const entry of session.transcript) {
    entry.speaker = migrateSpeakerId(entry.speaker) as SpeakerId;
  }
  if (session.opening_order) {
    session.opening_order = session.opening_order.map(s => migrateSpeakerId(s)) as typeof session.opening_order;
  }
  for (const node of session.argument_network?.nodes ?? []) {
    node.speaker = migrateSpeakerId(node.speaker) as typeof node.speaker;
  }
}

type Synthesis = { areas_of_disagreement?: { bdi_layer?: string }[] };

/** Rewrites a legacy BDI layer (value, conceptual) to the current one on each dispute of every concluding synthesis. */
function normalizeSynthesisLayers(session: DebateSession): void {
  for (const entry of session.transcript) {
    const synthesis = entry.type === 'concluding' ? (entry.metadata?.synthesis as Synthesis | undefined) : undefined;
    if (!synthesis || !Array.isArray(synthesis.areas_of_disagreement)) continue;
    for (const d of synthesis.areas_of_disagreement) {
      if (d.bdi_layer) d.bdi_layer = normalizeBdiLayer(d.bdi_layer as Parameters<typeof normalizeBdiLayer>[0]);
    }
  }
}

/** t/3963: a draft section saved as running with nobody running it (the app closed, or the author left the debate) is
 *  stopped. Continue carries it on. */
function stopAbandonedSections(session: DebateSession): void {
  if (isRunLeaseHeldLocally(session.id) || getRemoteRunLeaseHolder(session.id)) return;
  for (const part of session.draft_test?.parts ?? []) {
    if (part.state === 'running') part.state = 'stopped';
  }
}

/** The legacy-id, BDI-layer and abandoned-run fixes both load paths apply to a freshly read session. */
export function migrateLoadedSession(session: DebateSession): void {
  migrateSpeakers(session);
  normalizeSynthesisLayers(session);
  stopAbandonedSections(session);
}

/** t/2326 load-guard: the in-memory session is the same debate and already AHEAD of the loaded snapshot, so applying the snapshot would regress it. */
export function isLoadStale(inMemory: DebateSession, id: string, loaded: DebateSession): boolean {
  return inMemory.id === id && isStateAhead(inMemory, loaded);
}

function loadedDebateModel(saved: string | undefined): string | null {
  if (!saved) return null;
  const live = liveModelId(saved);
  if (live !== saved) reportRetiredModel(saved, live);
  return live;
}

/** The store fields every load installs for a session (the personal-load path adds communityReadOnly:false, the raw-data path its own readOnly). */
export function loadedSessionState(session: DebateSession, id: string): Partial<DebateStore> {
  return {
    activeDebateId: id,
    activeDebate: session,
    debateLoading: false,
    // t/3872: a saved retired model runs as its replacement, and that is what the run records. The saved field stays.
    debateModel: loadedDebateModel(session.debate_model),
    debateTemperature: session.debate_temperature ?? null,
    // t/2193: a stored session with no audience was created and run under the old default, so it keeps reading at that level (the new default is for new debates; a mid-debate drop in grade target would read differently from the turns before).
    audience: session.audience ?? 'policymakers',
    openingOrder: session.opening_order ?? [],
    selectedDiagEntry: null,
    _lastSyncedVersion: session._saveVersion ?? 0,
    _lastSyncedSnapshot: structuredClone(session),
  };
}

/** The state.load event's argument-network node count (0 when the session has none). */
export function argumentNetworkNodeCount(session: DebateSession): number {
  return session.argument_network?.nodes?.length ?? 0;
}

/** The post-load recorder events of a personal load: state.load, then debate.start with resumed:true. */
export function recordPersonalLoad(session: DebateSession, id: string, runId: string): void {
  getGlobalRecorder()?.record({ type: 'state.load', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'Debate loaded', data: { phase: session.phase, transcript_length: session.transcript.length, an_nodes: argumentNetworkNodeCount(session) } });
  getGlobalRecorder()?.record({ type: 'debate.phase', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'debate.start', data: { phase: session.phase, topic: loggable(session, session.topic.final), povers: session.active_povers, protocol: session.protocol_id, model: session.debate_model, transcript_length: session.transcript.length, resumed: true } });
}

function recordLifecycle(id: string, message: string, data?: Record<string, unknown>): void {
  getGlobalRecorder()?.record({ type: 'lifecycle', component: 'debate-store', level: 'info', debate_id: id, message, ...(data ? { data } : {}) });
}

/** t/3761: a reload forgets the free-pool pause, and the openings would then offer a Resume that cannot work. Put the
 *  pause back until its reset time, unless a signed-in user now has their own key. */
export async function restoreSpentPoolPause(get: StoreGet, set: StoreSet, session: DebateSession): Promise<void> {
  if (session.phase !== 'opening') return;
  let line: string | null;
  try {
    // Asked, not read: a reload loads the debate before the app's bootstrap has noted whether this is a guest.
    const guest = await api.checkAnonymousSession();
    line = rememberedSpentPool(session.id, guest);
    if (!line || (!guest && (await api.getApiKeys('gemini')).length > 0)) return;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: session.id, message: 'Could not check the session or its Gemini key; the free-pool pause stays off', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return;
  }
  if (get().activeDebateId === session.id && !get().debateError) set({ debateError: line, dailyLimitPaused: true });
}

/** True when the session names a model that lives on an Ollama server (`ollama:<server>:<name>`). */
function usesServerOllamaModel(session: DebateSession): boolean {
  return [session.debate_model, ...Object.values(session.speaker_models ?? {}), ...Object.values(session.stage_models ?? {})].some((m) => m?.startsWith('ollama:'));
}

/** t/3428: list the Ollama server's models before a loaded session calls one. Does nothing for any other session. */
export async function ensureSessionModels(session: DebateSession): Promise<void> {
  if (!usesServerOllamaModel(session)) return;
  try {
    const { registerSavedOllamaModels } = await import('../../useAvailableModels');
    await registerSavedOllamaModels();
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: session.id, message: 'Could not list the Ollama models of a loaded debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

/** What the 100ms timer after an interrupted-turn recovery does: finish the openings if it was interrupted in them (t/3428), else skip a socratic debate (user-driven), resume an editable idle debate through crossRespond, or record why it did not. */
function autoResumeInterruptedTurn(get: StoreGet, set: StoreSet, id: string, resumeSpeaker: SpeakerId, speakerLabel: string): void {
  const s = get();
  const inOpenings = s.activeDebate?.phase === 'opening';
  if (!inOpenings && s.activeDebate?.protocol_id === 'socratic') {
    // Socratic is user-driven (ask/probe/summarize) with a single AI debater; crossRespond requires >=2 AI debaters and would bail with a
    // "Need at least 2 AI debaters" error toast. The interrupted_turn field is already cleared, so there is nothing to auto-resume. (t/2539)
    recordLifecycle(id, 'Interrupted-turn auto-resume skipped for socratic protocol');
    return;
  }
  if (s.activeDebateId !== id || s.debateGenerating) {
    recordLifecycle(id, 'Loop not auto-resumed', { reason: s.activeDebateId !== id ? 'debate_switched' : 'already_generating', activeDebateId: s.activeDebateId, debateGenerating: s.debateGenerating });
    return;
  }
  recordLifecycle(id, 'Auto-resuming after interrupted turn recovery');
  if (inOpenings) {
    // Delivered openings are skipped, and the run owns the generating indicator.
    void s.runOpeningStatements('loadDebate:interrupted_turn');
    return;
  }
  // Engage the generating indicator up front so Continue is disabled during crossRespond's ramp-up; crossRespond owns the flag from here and clears it (t/1656).
  set({ debateGenerating: resumeSpeaker, debateActivity: `${speakerLabel} is resuming…`, debateStepStartedAt: Date.now() });
  void s.crossRespond().finally(() => {
    // Safety net: if crossRespond bailed before taking ownership of the indicator, our sentinel is still set; clear it so it is not stuck on.
    if (get().debateGenerating === resumeSpeaker) {
      set({ debateGenerating: null, debateActivity: null });
    }
  });
}

/** loadDebate's recovery of a turn that was interrupted when the window closed: a [Recovered] system entry, interrupted_turn cleared, a recovery save, and the 100ms auto-resume. */
export function recoverInterruptedTurn(get: StoreGet, set: StoreSet, session: DebateSession, id: string): void {
  const interrupted = session.interrupted_turn;
  if (!interrupted) return;
  const resumeSpeaker = interrupted.speaker as SpeakerId;
  const speakerLabel = storeSeatLabel(interrupted.speaker);
  recordLifecycle(id, 'Interrupted turn detected on load', interrupted as unknown as Record<string, unknown>);
  get().addTranscriptEntry({
    type: 'system',
    speaker: 'system',
    content: `[Recovered] ${speakerLabel}'s turn was interrupted when the window closed (round ${interrupted.round}, ${interrupted.phase} phase). Auto-resuming…`,
    taxonomy_refs: [],
    metadata: { interrupted_turn_recovery: true, ...interrupted },
  });
  const fresh = get().activeDebate;
  if (fresh) {
    const { interrupted_turn: _, ...cleaned } = fresh;
    set({ activeDebate: cleaned as DebateSession });
  }
  void get().saveDebate('loadDebate:interrupted_turn_recovery');
  const resume = (): void => autoResumeInterruptedTurn(get, set, id, resumeSpeaker, speakerLabel);
  setTimeout(() => { if (usesServerOllamaModel(session)) void ensureSessionModels(session).then(resume); else resume(); }, 100);
}
