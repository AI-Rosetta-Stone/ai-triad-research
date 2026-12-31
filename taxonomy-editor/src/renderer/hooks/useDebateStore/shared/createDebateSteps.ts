// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { loggable } from './loggable';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { trackDebateStart } from '../../../lib/analyticsEmitter';
import type { DebateSession, DebateSourceType, DebateAudience, SpeakerId, SeatTag } from '../../../types/debate';
import { sessionModelFingerprint } from './sessionFingerprint';
import { storeSeatKeys } from './storeSeats';

declare const __APP_VERSION__: string;

// t/3958: kept out of createDebate's own body so it doesn't push that method past the
// ESLint complexity-budget baseline (t/3821). Returns a spreadable fragment, not a bare
// value — `seat_tags: undefined` would still leave the KEY present on the session object
// (JSON.stringify drops it, but in-memory `'seat_tags' in session` would be true); spreading
// `{}` keeps the key genuinely absent when every seat is untagged (p/521#34, Rosetta Stone).
function normalizeSeatTags(options?: { seatTags?: Partial<Record<SpeakerId, SeatTag>> }): { seat_tags?: Partial<Record<SpeakerId, SeatTag>> } {
  const t = options?.seatTags;
  return t && Object.keys(t).length > 0 ? { seat_tags: t } : {};
}

/** createDebate's `options` parameter (the 11th). Declared here, a leaf, so slices/sessionSlice.ts depends on shared/ and not the reverse (dependency-cruiser debate-shared-not-to-slices). */
export interface CreateDebateOptions {
  title?: string; evaluatorModel?: string; pacing?: string; useAdaptiveStaging?: boolean;
  phaseBoundsOverride?: { maxConfrontationRounds?: number; maxArgumentationRounds?: number; maxConcludingRounds?: number };
  speakerModels?: Record<string, string>; modelTier?: 'basic' | 'advanced';
  /** t/4046: backends eligible for a multi-provider run; keys model_pool (t/4044). */
  eligibleBackends?: string[]; stepMode?: boolean; stageModels?: { brief?: string; plan?: string; cite?: string };
  background?: string; excludeGreatestHits?: boolean; narrativeVoicing?: boolean;
  /** t/3958: absent => every seat untagged. Never pass `{}`: t/3975's seatSouls treats any key presence as "tagged". */
  seatTags?: Partial<Record<SpeakerId, SeatTag>>;
  /** t/3772: what the debate is for; absent => 'explore'. */
  use?: DebateSession['use'];
  /** t/3772: the author's own answers in Test my draft. Saved on the debate only: no export, share copy, log or prompt. */
  authorPrivate?: DebateSession['author_private'];
  /** t/3839: the draft cut into parts, with the AI companies the author kept. */
  draftTest?: DebateSession['draft_test'];
}

// t/1590: createDebate's steps, kept as small functions so the method stays under the complexity budget.
// The catch blocks keep their own recorder calls (the renderer lint rule wants the record inside the catch).

/** The quota pre-check. A refused quota sets debateError and throws INSIDE the try, so the catch records it as a failed pre-check and creation goes on (the save-time check is the safety net). */
export async function checkDebateQuota(setError: (msg: string) => void): Promise<void> {
  try {
    const quota = await api.getDebateQuotaStatus();
    if (!quota.allowed) {
      const msg = `You've reached the debate limit (${quota.current}/${quota.limit}). Delete existing debates to start a new one.`;
      setError(msg);
      throw new Error(msg);
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: 'Quota pre-check failed — proceeding (save-time check is safety net)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

export function createDebateTitle(topic: string, options?: CreateDebateOptions): string {
  return options?.title?.trim() || (topic.length > 60 ? topic.slice(0, 57) + '...' : topic);
}

export function newSessionIdentity(id: string, runId: string, title: string, now: string, audience: DebateAudience) {
  return {
    id,
    run_id: runId,
    title,
    created_at: now,
    updated_at: now,
    app_version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined,
    audience,
    phase: 'setup' as const,
  };
}

export function newSessionSource(topic: string, povers: SpeakerId[], userIsPover: boolean, sourceType: DebateSourceType, sourceRef: string, sourceContent: string, options?: CreateDebateOptions) {
  return {
    topic: {
      original: topic,
      refined: null,
      final: topic,
      background: options?.background || undefined,
    },
    source_type: sourceType,
    source_ref: sourceRef,
    source_content: sourceContent,
    active_povers: povers,
    user_is_pover: userIsPover,
    transcript: [],
    context_summaries: [],
    generated_with_prompt_version: 'dolce-phase-1',
  };
}

export function newSessionModels(effectiveModel: string, options?: CreateDebateOptions) {
  return {
    debate_model: effectiveModel,
    evaluator_model: options?.evaluatorModel || undefined,
    speaker_models: options?.speakerModels || undefined,
    stage_models: options?.stageModels ? { ...options.stageModels } as Record<string, string> : undefined,
    model_tier: options?.modelTier || undefined,
    // t/4044: calibration model fingerprint, computed here at creation and never on save.
    ...sessionModelFingerprint(effectiveModel, options),
  };
}

function newAdaptiveStaging(options?: CreateDebateOptions) {
  return options?.useAdaptiveStaging
    ? { enabled: true, pacing: (options.pacing as 'tight' | 'moderate' | 'thorough') ?? 'moderate', phase_bounds_override: options.phaseBoundsOverride, step_mode: options.stepMode || undefined }
    : undefined;
}

export function newSessionSettings(protocolId: string | undefined, debateTemperature: number | undefined, options?: CreateDebateOptions) {
  return {
    protocol_id: protocolId || 'structured',
    // Greatest-hits exclusion toggle (t/1980, parent t/1979; engine rescope t/1438).
    // Store is the single writer for app-created debates (which orchestrate via
    // useDebateStore + in-renderer taxonomyRelevance, never the lib DebateEngine —
    // t/1779); the CLI engine writes it for CLI-created sessions. Persisted here so
    // it round-trips via save/load; absent on old debates ⇒ readers coalesce to false.
    exclude_greatest_hits: options?.excludeGreatestHits ?? false,
    // h3 opening narrative voicing (experiment). Absent ⇒ off.
    ...(options?.narrativeVoicing ? { narrative_voicing_enabled: true } : {}),
    // Per-seat POV tag (t/3958). Threaded through unchanged — buildDebateOptions already
    // normalizes {} to undefined, but coalesce again here so no caller can regress it.
    ...normalizeSeatTags(options),
    ...(options?.use ? { use: options.use } : {}),
    ...(options?.authorPrivate ? { author_private: options.authorPrivate } : {}),
    ...(options?.draftTest ? { draft_test: options.draftTest } : {}),
    debate_temperature: debateTemperature ?? undefined,
    adaptive_staging: newAdaptiveStaging(options),
    origin: { mode: 'gui' as const },
  };
}

export function trackDebateCreated(session: DebateSession, protocolId: string | undefined): void {
  api.trackEvent('debate_start', 'debate', { topic: loggable(session, session.title), protocol: protocolId || 'structured' });
  trackDebateStart(session.id, loggable(session, session.title), protocolId || 'structured');
}

/** The AI seats that are in the debate, in a random opening order (Fisher-Yates). */
export function shuffledAiPovers(povers: SpeakerId[]) {
  const order = storeSeatKeys().filter(p => povers.includes(p));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function pushDebateTemperature(debateTemperature: number | undefined): void {
  api.setDebateTemperature(debateTemperature ?? null).catch((err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: 'setDebateTemperature failed (non-critical)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
}

export function recordDebateCreated(session: DebateSession, c: { povers: SpeakerId[]; protocolId: string | undefined; effectiveModel: string; sourceType: DebateSourceType; sourceRef: string }): void {
  const id = session.id;
  const runId = session.run_id;
  getGlobalRecorder()?.setEventContext({ debate_id: id, run_id: runId });
  getGlobalRecorder()?.record({ type: 'lifecycle', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'Debate created', data: { topic: loggable(session, session.title), povers: c.povers, protocol: c.protocolId, model: c.effectiveModel } });
  getGlobalRecorder()?.record({ type: 'debate.phase', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'debate.start', data: { phase: 'setup', topic: loggable(session, session.title), povers: c.povers, protocol: c.protocolId, model: c.effectiveModel, audience: session.audience, source_type: c.sourceType, source_ref: session.use === 'test_draft' ? '' : c.sourceRef } });
}
