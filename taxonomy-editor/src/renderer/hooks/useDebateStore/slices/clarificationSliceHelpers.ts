// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pure helpers of clarificationSlice.ts (t/1035, ADR-007 item 2): no store access, no I/O. Moved out unchanged to free
// lines in the slice file, which sits at its 1500-line cap; clarificationSlice.ts imports them.

import { seatInfoFor } from '@lib/debate/seatInfo';
import { storeTopic } from '../shared/storeTopic';
import { storeSeatLabel } from '../shared/storeSeatLabel';
import type { DebateSession, TranscriptEntry, SpeakerId, DocumentAnalysis, ArgumentNetworkNode } from '../../../types/debate';
import type { TopicScope, TopicScopeRiskLevel } from '@lib/debate/types';
import type { PhaseTransitionConfig } from '@lib/debate/types';
import type { RunLease } from '../shared/debateRunLease';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { buildClarificationPrompt } from '../shared/prompts';
import { situationClarificationPrompt, documentClarificationPrompt } from '../../../prompts/debate';
import { parseAIJson } from '@lib/debate/helpers';
import { effectiveRoundCap, maxTurnCeiling } from '@lib/debate/phaseTransitions';
import { storeSeatKeys, type SeatKey } from '../shared/storeSeats';

/** The AI's clarification response is spec'd as `questions: string[]`, but some models return
 *  structured items (`{ question, options }`) instead — normalize to a display string rather
 *  than let template interpolation produce "[object Object]" (t/3753). */
export function normalizeClarificationQuestion(q: unknown): string {
  if (typeof q === 'string') return q;
  if (q !== null && typeof q === 'object' && 'question' in q) return String((q as Record<string, unknown>).question);
  return String(q);
}

// ── runOpeningStatements sub-steps (t/1848 batch 4) ──────────────────
// Behavior-preserving extraction of the escape-free blocks (topic-scope,
// opening-embedding cache, auto-run cross-respond). Bodies moved verbatim.
// The per-speaker retry engine (method-exiting returns/breaks) is left for
// a follow-up — it needs a return-protocol refactor, higher risk.
/** Constructs a TopicScope from a raw AI JSON response object. Pure — no side effects. */
export function buildTopicScopeFromJson(scopeParsed: Record<string, unknown>, topic: string): TopicScope {
  const validRiskLevels: TopicScopeRiskLevel[] = ['low', 'medium', 'high', 'catastrophic', 'unspecified'];
  const toArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  return {
    core_proposition: typeof scopeParsed.core_proposition === 'string' ? scopeParsed.core_proposition : topic,
    relevant_disciplines: toArr(scopeParsed.relevant_disciplines),
    on_scope_evidence: toArr(scopeParsed.on_scope_evidence),
    key_tensions: toArr(scopeParsed.key_tensions),
    off_scope_topics: toArr(scopeParsed.off_scope_topics),
    drift_signatures: toArr(scopeParsed.drift_signatures),
    example_ceiling: typeof scopeParsed.example_ceiling === 'string' ? scopeParsed.example_ceiling : '',
    risk_level: validRiskLevels.includes(scopeParsed.risk_level as TopicScopeRiskLevel) ? scopeParsed.risk_level as TopicScopeRiskLevel : 'unspecified',
    domain: typeof scopeParsed.domain === 'string' ? scopeParsed.domain : '',
    product_type: typeof scopeParsed.product_type === 'string' ? scopeParsed.product_type : null,
    time_horizon: typeof scopeParsed.time_horizon === 'string' ? scopeParsed.time_horizon : null,
    excluded_scenarios: toArr(scopeParsed.excluded_scenarios),
    explicit_qualifiers: toArr(scopeParsed.explicit_qualifiers),
    constraint_confidence: scopeParsed.constraint_confidence === 'explicit' ? 'explicit' : 'inferred',
  };
}

/** The user-configurable opening order (randomized at proceedToOpening).
 *  Priority: Zustand state > persisted on the debate object > default order. */
export function resolveOpeningOrder(openingOrder: readonly string[], debate: DebateSession): readonly string[] {
  if (openingOrder.length > 0) return openingOrder;
  if (debate.opening_order && debate.opening_order.length > 0) return debate.opening_order;
  return storeSeatKeys();
}

/** t/3937: the adaptive loop's caps, in turns. `effectiveCap` is the engine's round cap
 *  (Σ phase bounds × speakers when a phaseBoundsOverride is set, else the preset).
 *  `turnCeiling` adds the scaled minimum concluding rounds, so a debate force-transitioned
 *  into concluding at the cap can still finish it. It's the engine's real terminate point
 *  and the loop's iteration limit. Normal endings come from phase_terminated. */
export function resolveLoopCaps(
  presetMax: number,
  phaseBoundsOverride: PhaseTransitionConfig['phaseBoundsOverride'],
  debate: DebateSession | null | undefined,
): { presetMax: number; effectiveCap: number; turnCeiling: number; speakers: number } {
  const speakers = (debate?.active_povers ?? []).filter(p => (storeSeatKeys() as readonly string[]).includes(p)).length;
  const config = { maxTotalRounds: presetMax, phaseBoundsOverride } as PhaseTransitionConfig; // the only fields the cap functions read
  return { presetMax, effectiveCap: effectiveRoundCap(config, speakers), turnCeiling: maxTurnCeiling(config, speakers), speakers };
}

/** t/3917: an openings run is valid only while BOTH its abort guard and its run lease hold.
 *  A superseded lease then stops the run at every existing isStillValid() check: after
 *  voicing, after a retry backoff, and after each speaker's pipeline, before delivery. Without
 *  it, a superseded run re-delivers an opening and re-completes the openings phase alongside
 *  its replacement, the dump's duplicate-opening shape. */
export function guardWithLease(debateGuard: () => boolean, lease: RunLease): () => boolean {
  return () => debateGuard() && lease.isValid();
}

/** Selects the clarification prompt function appropriate for this debate's source type. */
export function selectClarificationPrompt(activeDebate: DebateSession, lineageCtx: string): string {
  const { topic, source_type, source_content, audience } = activeDebate;
  const t = topic.final;
  if (source_type === 'situations') return situationClarificationPrompt(storeTopic(), t, source_content, audience, lineageCtx);
  if (source_type === 'document' || source_type === 'url') return documentClarificationPrompt(storeTopic(), t, source_content, audience, lineageCtx);
  return buildClarificationPrompt(t, source_content || undefined, audience, lineageCtx);
}

/** Parses clarifying questions out of raw AI text, normalising both array and object shapes. */
export function parseClarificationResponse(text: string): string[] {
  const clarParsed = parseAIJson<{ questions?: unknown[] } | unknown[]>(text);
  if (clarParsed && typeof clarParsed === 'object' && 'questions' in clarParsed && Array.isArray(clarParsed.questions)) {
    return clarParsed.questions.slice(0, 3).map(normalizeClarificationQuestion);
  }
  if (Array.isArray(clarParsed)) {
    return clarParsed.slice(0, 3).map(normalizeClarificationQuestion);
  }
  return [text.trim()];
}

/**
 * Checks whether clarification generation should be skipped.
 * Returns the skip reason string (for recording) or null if generation should proceed.
 */
export function checkClarificationGuards(
  debateGenerating: SpeakerId | null,
  transcript: TranscriptEntry[],
): 'already_generating' | 'clarification_exists' | null {
  if (debateGenerating) return 'already_generating';
  if (transcript.some(e => e.type === 'clarification')) return 'clarification_exists';
  return null;
}

export function needsDocumentAnalysis(debate: DebateSession | null | undefined): debate is DebateSession {
  return !!debate && !debate.document_analysis &&
    (debate.source_type === 'document' || debate.source_type === 'url');
}

/** Returns true when an opening entry has been fully delivered (has prose content). */
export function isDeliveredOpening(e: TranscriptEntry): boolean {
  return e.type === 'opening' && e.speaker !== 'system' && !!e.content && e.content.trim().length > 0;
}

/** A round whose new entries hold no debater statement and are not all system notes ends the watch-only loop. */
export function roundIsDeadEnd(transcript: TranscriptEntry[], preLen: number): boolean {
  const hasStatement = transcript.slice(preLen).some(e => e.type === 'statement');
  const onlySystemEntries = transcript.slice(preLen).every(e => e.type === 'system');
  return !hasStatement && !onlySystemEntries;
}

export function hasDocumentClaims(analysis: DocumentAnalysis | null): analysis is DocumentAnalysis {
  return !!analysis && !!analysis.i_nodes && analysis.i_nodes.length > 0;
}

export function baselineScoreOf(baselineCritique: { composite_score?: number } | null | undefined): number {
  return baselineCritique?.composite_score ?? 0;
}

export function baselineCritiqueOf(activeDebate: DebateSession) {
  return activeDebate.topic.critique ?? null;
}

export function refinementOutcome(bestTopic: string | null, activeDebate: DebateSession, baselineCritique: unknown): { refinedTopic: string; keptOriginal: boolean } {
  const refinedTopic = bestTopic ?? activeDebate.topic.final;
  const keptOriginal = bestTopic === null && baselineCritique != null;
  return { refinedTopic, keptOriginal };
}

export function isTerminatedPhase(d: DebateSession): boolean {
  return d.adaptive_staging?.phase_state?.current_phase === 'terminated';
}

export function lineageStatusMessage(boostWillBeApplied: boolean, expectedNoFrame: boolean): string {
  return boostWillBeApplied
    ? 'Lineage pipeline ready'
    : expectedNoFrame
      ? 'Lineage pipeline: no topic-specific frame (expected for URL/document/situations debate)'
      : 'Lineage pipeline incomplete';
}

export function lineageTraditions(lineageFrame: Array<{ cluster_id: string; label?: string }> | undefined): string[] {
  return lineageFrame?.map((f: { cluster_id: string; label?: string }) => f.label ?? f.cluster_id) ?? [];
}

export function assertOpeningStatementLongEnough(statement: string | undefined): void {
  const trimmedLen = statement?.trim().length ?? 0;
  if (!statement || trimmedLen < 50) {
    throw new Error(`Opening statement was empty or too short (${trimmedLen} chars). The AI may have returned only structural metadata without prose content.`);
  }
}

export function clarificationsFromTranscript(transcript: TranscriptEntry[], answers: string): { speaker: string; questions: string[]; answers: string }[] {
  const clarifications: { speaker: string; questions: string[]; answers: string }[] = [];
  const clarEntries = transcript.filter((e) => e.type === 'clarification');
  for (const entry of clarEntries) {
    const rawQs = entry.metadata?.questions;
    // Handle both old format (string[]) and new format ({question, options}[])
    const qs: string[] = Array.isArray(rawQs)
      ? rawQs.map((q: unknown) => typeof q === 'string' ? q : (q as { question: string }).question ?? String(q))
      : [entry.content];
    clarifications.push({
      speaker: storeSeatLabel(entry.speaker),
      questions: qs,
      answers,
    });
  }
  return clarifications;
}

export function priorStatementsBlock(priorStatements: { speaker: string; statement: string }[]): string {
  let priorBlock = '';
  if (priorStatements.length > 0) {
    priorBlock = '\n\n=== PRIOR OPENING STATEMENTS ===\n';
    for (const ps of priorStatements) priorBlock += `\n${ps.speaker}:\n${ps.statement}\n`;
  }
  return priorBlock;
}

export function stageModelOverrides(activeDebate: DebateSession) {
  return {
    draftModel: activeDebate.stage_models?.draft || undefined,
    briefModel: activeDebate.stage_models?.brief || undefined,
    planModel: activeDebate.stage_models?.plan || undefined,
    citeModel: activeDebate.stage_models?.cite || undefined,
  };
}

export function documentNodesFor(debate: DebateSession, analysis: DocumentAnalysis): ArgumentNetworkNode[] {
  const sourceEntryId = debate.transcript.slice(-1)[0]?.id ?? '';
  return analysis.i_nodes.map(inode => ({
    id: inode.id, text: inode.text,
    speaker: 'document' as ArgumentNetworkNode['speaker'],
    source_entry_id: sourceEntryId, taxonomy_refs: inode.taxonomy_refs, turn_number: 0,
  }));
}

export function documentActivePovers(activeDebate: DebateSession) {
  const activePovers = activeDebate.active_povers
    .filter(p => p !== 'user')
    .map(p => seatInfoFor(storeTopic())[p]?.pov)
    .filter(Boolean);
  return activePovers;
}

export function deliveredOpeningsOf(activeDebate: DebateSession, aiPovers: readonly SeatKey[]) {
  const existingOpenings = new Set(
    activeDebate.transcript.filter(isDeliveredOpening).map(e => e.speaker as string),
  ) as Set<string>;
  const priorStatements: { speaker: string; statement: string }[] = [];
  for (const poverId of aiPovers) {
    const existing = activeDebate.transcript.find(e => isDeliveredOpening(e) && e.speaker === poverId);
    if (existing) priorStatements.push({ speaker: storeSeatLabel(poverId), statement: existing.content });
  }
  return { existingOpenings, priorStatements };
}

export type AdaptiveIterResult =
  | { kind: 'continue'; consecutiveNoStatement: number }
  | { kind: 'break'; reason: string }
  | { kind: 'daily_limit' };

export function assessAdaptiveRound(post: DebateSession, preLen: number, i: number, loopDebateId: string | undefined, consecutiveNoStatement: number): { result: AdaptiveIterResult; loopExitReason: string } {
  const phase = post.adaptive_staging?.phase_state?.current_phase;
  if (post.transcript.length === preLen) {
    const reason = `no_transcript_growth(preLen=${preLen},postLen=${post.transcript.length})`;
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'warn', debate_id: loopDebateId, message: 'Loop break: no transcript growth', data: { iteration: i, preLen, postLen: post.transcript.length, phase } });
    return { result: { kind: 'break', reason }, loopExitReason: reason };
  }
  if (!post.transcript.slice(preLen).some(e => e.type === 'statement')) {
    const newCount = consecutiveNoStatement + 1;
    const newEntryTypes = post.transcript.slice(preLen).map(e => e.type);
    if (newCount >= 3) {
      const reason = `consecutive_no_statement(count=${newCount},types=${newEntryTypes.join(',')})`;
      getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'warn', debate_id: loopDebateId, message: 'Loop break: 3 consecutive rounds without debater statement', data: { iteration: i, consecutiveNoStatement: newCount, preLen, postLen: post.transcript.length, newEntryTypes, phase } });
      return { result: { kind: 'break', reason }, loopExitReason: reason };
    }
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'debug', debate_id: loopDebateId, message: 'No statement in new entries — continuing', data: { iteration: i, consecutiveNoStatement: newCount, newEntryTypes, phase } });
    return { result: { kind: 'continue', consecutiveNoStatement: newCount }, loopExitReason: '' };
  }
  return { result: { kind: 'continue', consecutiveNoStatement: 0 }, loopExitReason: '' };
}
