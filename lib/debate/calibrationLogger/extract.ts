// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Calibration data extraction (ADR-007 file-size split, t/1686).
 *
 * `extractCalibrationData` — the pure function that reads a completed debate
 * session and computes one CalibrationDataPoint (~16 metric blocks). The
 * cohesive per-metric computations live in ./extract-metrics.ts as pure
 * helpers; this module wires them into the returned data point. No side
 * effects, no file I/O — behavior is byte-for-byte unchanged from the split.
 */

import type { DebateSession, ArgumentNetworkNode, SpeakerId, TrackedCrux, EntryDiagnostics, EntailmentRepairEvent } from '../types.js';
import type { NeutralEvaluation } from '../neutralEvaluator.js';
import { classifyClaimOutcomes, summarizeOutcomes } from '../claimOutcomes.js';
import { computeSourceAuthority } from '../sourceAuthority.js';
import type { DocMetaMap } from '../evidenceFromSummaries.js';
import type { ConflictFile } from '../taxonomyLoader.js';
import { PROMPT_VERSION } from '../prompts.js';
import { DEFAULT_ATTACK_WEIGHTS } from '../qbaf.js';
import { POLARITY_RESOLVED_THRESHOLD, SEMANTIC_RECYCLING_THRESHOLD, ATTACK_DEDUP_THRESHOLD } from '../constants.js';
import { weightedSituationScore, MID_DEBATE_WEIGHTS } from '../situationScoring.js';
import { DEFAULT_TEMPERATURE } from '../../ai-client/defaults.js';
import { computeAgentUtility } from '../agentUtility.js';
import type { AgentUtility } from '../agentUtility.js';
import { computeOperationalClosure } from '../operationalClosure.js';
import type { CalibrationDataPoint } from './schema.js';
import {
  computeUtilizationRates,
  computeValidationRates,
  computeAnStructuralMetrics,
  computeQbafConcordance,
  computeSituationAlignment,
  computeTopicCoherence,
  computeClarityMetrics,
  computeAffectSignals,
  computeAffectProfileByPhase,
  computeCampInsularity,
  computePeerReferencing,
  computeLocalSufficiency,
  computeCruxSemanticDivergence,
  computeFrameSurvivalMetrics,
  computeAifB5Metrics,
} from './extract-metrics.js';

// ── Shared types ─────────────────────────────────────────────

/** Closed union of all possible debate termination reasons (t/1671, t/3502, t/3585). */
export type TerminationReason =
  | 'natural_conclusion'
  | 'max_iterations'
  | 'situation_cap'
  | 'api_ceiling'
  | 'first_round_exit'
  | 'fixed_rounds_completed'
  | 'unknown';

// ── Extraction logic ────────────────────────────────────────

/**
 * Derive the termination reason from a completed debate session.
 * Pure function — no side effects. Used by extractCalibrationData and
 * runHeadlessDebate (t/3599) so the derivation is not duplicated.
 */
function reasonFromAdaptivePhase(phase: { exit_reason: string; force_active?: boolean } | undefined): TerminationReason | null {
  if (phase === undefined || phase.force_active === undefined) return null;
  return phase.force_active
    ? (/^Max /i.test(phase.exit_reason) ? 'max_iterations' : 'situation_cap')
    : 'natural_conclusion';
}

function hasApiCeiling(session: DebateSession): boolean {
  return session.transcript.some((e: { content: string }) =>
    typeof e.content === 'string' && e.content.includes('API hard ceiling hit'),
  );
}

export function deriveTerminationReason(session: DebateSession): TerminationReason {
  const asd = (session as any).adaptive_staging_diagnostics as {
    phases?: { phase: string; rounds: number[]; exit_reason: string; force_active?: boolean }[];
  } | undefined;
  const rounds = session.transcript.filter((e: { type: string }) => e.type === 'statement').length;
  const lastAsdPhase = asd?.phases && asd.phases.length > 0 ? asd.phases[asd.phases.length - 1] : undefined;
  if (hasApiCeiling(session)) return 'api_ceiling';
  const adaptiveReason = reasonFromAdaptivePhase(lastAsdPhase);
  if (adaptiveReason) return adaptiveReason;
  if (rounds <= 1) return 'first_round_exit';
  // Only a run with no adaptive diagnostics at all was a fixed-rounds run. Legacy adaptive records
  // (phases without force_active) stay 'unknown' even when they reached synthesis (t/580 review).
  if (asd === undefined && fixedRoundsCompleted(session)) return 'fixed_rounds_completed';
  return 'unknown';
}

/**
 * t/580: a debate without adaptive staging (fixed rounds, e.g. the quick profile) writes no
 * adaptive diagnostics, so its end was labelled 'unknown'. The fixed loop has no early exit, so it
 * completed when it ran every configured round. New sessions record that in
 * fixed_rounds_diagnostics; older sessions without it count as completed when they reached the
 * synthesis (a 'concluding' entry), which only happens after the loop finishes.
 */
function fixedRoundsCompleted(session: DebateSession): boolean {
  const frd = session.fixed_rounds_diagnostics;
  if (frd) return frd.rounds_configured > 0 && frd.rounds_completed >= frd.rounds_configured;
  return session.transcript.some((e: { type: string }) => e.type === 'concluding');
}

/**
 * Extract calibration data from a completed debate session.
 * Pure function — no side effects, no file I/O.
 */
function extractNeutralEvaluation(session: DebateSession) {
  const finalEvalRaw = (session.neutral_evaluations ?? []).find((e: NeutralEvaluation) => e.checkpoint === 'final');
  const finalEval = finalEvalRaw && finalEvalRaw.evaluation_invalid !== true ? finalEvalRaw : undefined;
  const engaging = finalEval?.overall_assessment.debate_is_engaging_real_disagreement ?? null;
  const cruxRatio = finalEval
    ? finalEval.cruxes.length > 0
      ? finalEval.cruxes.filter((c: { status: string }) => c.status === 'addressed').length / finalEval.cruxes.length
      : null
    : null;
  const cruxStatusCounts = finalEval && finalEval.cruxes.length > 0
    ? finalEval.cruxes.reduce(
        (acc: { addressed: number; partially_addressed: number; unaddressed: number }, c: { status: string }) => {
          if (c.status === 'addressed') acc.addressed++;
          else if (c.status === 'partially_addressed') acc.partially_addressed++;
          else if (c.status === 'unaddressed') acc.unaddressed++;
          return acc;
        },
        { addressed: 0, partially_addressed: 0, unaddressed: 0 },
      )
    : undefined;
  return { finalEval, engaging, cruxRatio, cruxStatusCounts };
}

function computeTransitionSignals(session: DebateSession) {
  const asd = (session as any).adaptive_staging_diagnostics as {
    signal_telemetry?: {
      composite?: { argumentative_saturation_score?: number; convergence_score?: number };
      signals?: Record<string, number>;
    }[];
  } | undefined;
  if (!asd?.signal_telemetry || asd.signal_telemetry.length === 0) {
    return { argumentativeSaturationAtTransition: null, convergenceScoreAtTermination: null, signalsAtTransition: null };
  }
  const last = asd.signal_telemetry[asd.signal_telemetry.length - 1];
  return {
    argumentativeSaturationAtTransition: last.composite?.argumentative_saturation_score ?? null,
    convergenceScoreAtTermination: last.composite?.convergence_score ?? null,
    signalsAtTransition: last.signals ?? null,
  };
}

function computeCompressionMetrics(session: DebateSession, an: DebateSession['argument_network']) {
  const ledger = session.unanswered_claims_ledger ?? [];
  const totalClaims = an?.nodes.length ?? 0;
  const forgottenClaims = ledger.filter((c: { addressed_round?: number }) => !c.addressed_round).length;
  const gcEvents = (session as any).adaptive_staging_diagnostics?.gc_events;
  return {
    claimsForgottenRate: totalClaims > 0 ? forgottenClaims / totalClaims : null,
    gcRuns: typeof gcEvents === 'number' ? gcEvents : (Array.isArray(gcEvents) ? gcEvents.length : 0),
  };
}

function computeCruxMetrics(session: DebateSession, finalEval: NeutralEvaluation | undefined, an: DebateSession['argument_network']) {
  const rawCruxTracker = (session as any).crux_tracker;
  const engineCruxes = Array.isArray(rawCruxTracker) ? rawCruxTracker as { id?: string; state?: string; status?: string; description?: string }[] : [];
  const { cruxDivergenceRate, cruxMatchStats } = computeCruxSemanticDivergence(engineCruxes, finalEval?.cruxes ?? [], an);
  const cruxStates = Array.isArray(rawCruxTracker) ? rawCruxTracker as { state?: string }[] : [];
  const cruxUndecidedRate = cruxStates.length > 0
    ? cruxStates.filter(c => c.state === 'undecided').length / cruxStates.length : null;
  const cfTypeDist = engineCruxes.length > 0
    ? engineCruxes.reduce(
        (acc, c) => {
          const ct = (c as Record<string, unknown>).counterfactual_type;
          if (ct === 'interventional') acc.interventional++;
          else if (ct === 'backtracking') acc.backtracking++;
          else if (ct === 'normative') acc.normative++;
          else if (ct === 'none') acc.none++;
          return acc;
        },
        { interventional: 0, backtracking: 0, normative: 0, none: 0 },
      )
    : null;
  return { engineCruxes, cruxDivergenceRate, cruxMatchStats, cruxUndecidedRate, cfTypeDist };
}

function computeRelevanceVariance(session: DebateSession): number | null {
  const scores: number[] = [];
  for (const entry of session.transcript) {
    const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as { node_scores?: number[] } | undefined;
    if (manifest?.node_scores) scores.push(...manifest.node_scores);
  }
  if (scores.length <= 2) return null;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return scores.reduce((s, v) => s + (v - mean) ** 2, 0) / scores.length;
}

function computeRecyclingAgreement(session: DebateSession): number | null {
  const recyclingFlags: boolean[] = [];
  const noveltyFlags: boolean[] = [];
  for (const entry of session.transcript) {
    if (entry.type !== 'statement') continue;
    const meta = entry.metadata as Record<string, unknown> | undefined;
    recyclingFlags.push(meta?.recycling_detected === true);
    noveltyFlags.push(meta?.no_new_refs === true);
  }
  if (recyclingFlags.length === 0) return null;
  let agreements = 0;
  for (let i = 0; i < recyclingFlags.length; i++) if (recyclingFlags[i] === noveltyFlags[i]) agreements++;
  return agreements / recyclingFlags.length;
}

function computeClaimsPer1k(session: DebateSession, an: DebateSession['argument_network']): number | null {
  const docAnalysis = (session as any).document_analysis as { word_count?: number } | undefined;
  if (docAnalysis?.word_count && an && an.nodes.length > 0) return (an.nodes.length / docAnalysis.word_count) * 1000;
  if (!an || an.nodes.length === 0) return null;
  const transcriptWords = session.transcript
    .filter((e: { type: string }) => e.type === 'opening' || e.type === 'statement')
    .reduce((sum: number, e: { content: string }) => sum + (e.content?.split(/\s+/).length ?? 0), 0);
  return transcriptWords > 0 ? (an.nodes.length / transcriptWords) * 1000 : null;
}

function computeAgentUtilities(session: DebateSession, an: DebateSession['argument_network']): Record<string, AgentUtility> | null {
  if (!an || an.nodes.length === 0) return null;
  const speakers = [...new Set(an.nodes.map((n: ArgumentNetworkNode) => n.speaker).filter((s): s is SpeakerId => s !== 'system' && s !== 'document'))];
  if (speakers.length === 0) return null;
  const cruxes = (session as any).crux_tracker as TrackedCrux[] | undefined;
  const utilities: Record<string, AgentUtility> = {};
  for (const sp of speakers) utilities[sp] = computeAgentUtility(sp, an.nodes, an.edges, cruxes ?? []);
  return utilities;
}

function countConcessionCascades(session: DebateSession): number {
  const signals = session.convergence_signals ?? [];
  const concessionTurns: { speaker: string; index: number }[] = [];
  for (let i = 0; i < signals.length; i++) {
    if (signals[i].concession_opportunity?.concession_used) concessionTurns.push({ speaker: signals[i].speaker, index: i });
  }
  let cascades = 0;
  for (let i = 1; i < concessionTurns.length; i++) {
    const prev = concessionTurns[i - 1];
    const curr = concessionTurns[i];
    if (curr.speaker !== prev.speaker && (curr.index - prev.index) <= 2) cascades++;
  }
  return cascades;
}

function collectPromptCharSamples(diagEntries: Record<string, any>): number[] {
  const samples: number[] = [];
  for (const entryDiag of Object.values(diagEntries)) {
    const stages = (entryDiag as { stage_diagnostics?: { prompt?: string }[] }).stage_diagnostics;
    if (stages) for (const sd of stages) if (sd.prompt) samples.push(sd.prompt.length);
    const et = (entryDiag as { extraction_trace?: { prompt_chars?: number } }).extraction_trace;
    if (et?.prompt_chars) samples.push(et.prompt_chars);
  }
  return samples;
}

function collectGroundingConfidences(diagEntries: Record<string, any>): number[] {
  const confidences: number[] = [];
  for (const entryDiag of Object.values(diagEntries)) {
    const stages = (entryDiag as { stage_diagnostics?: { stage: string; work_product: Record<string, unknown> }[] }).stage_diagnostics;
    if (!stages) continue;
    for (const sd of stages) {
      if (sd.stage === 'cite' && typeof sd.work_product?.grounding_confidence === 'number') confidences.push(sd.work_product.grounding_confidence);
    }
  }
  return confidences;
}

function collectMaxComponentChars(diagEntries: Record<string, any>): CalibrationDataPoint['max_component_chars'] {
  let maxComponentChars: CalibrationDataPoint['max_component_chars'] = null;
  for (const entryDiag of Object.values(diagEntries)) {
    const stages = (entryDiag as { stage_diagnostics?: { prompt_component_chars?: { taxonomy_chars: number; transcript_chars: number; hints_chars: number; edge_chars: number; commitment_chars: number; an_summary_chars: number } }[] }).stage_diagnostics;
    if (!stages) continue;
    for (const sd of stages) {
      const cc = sd.prompt_component_chars;
      if (!cc) continue;
      if (!maxComponentChars) {
        maxComponentChars = { ...cc };
      } else {
        maxComponentChars.taxonomy_chars = Math.max(maxComponentChars.taxonomy_chars, cc.taxonomy_chars);
        maxComponentChars.transcript_chars = Math.max(maxComponentChars.transcript_chars, cc.transcript_chars);
        maxComponentChars.hints_chars = Math.max(maxComponentChars.hints_chars, cc.hints_chars);
        maxComponentChars.edge_chars = Math.max(maxComponentChars.edge_chars, cc.edge_chars);
        maxComponentChars.commitment_chars = Math.max(maxComponentChars.commitment_chars, cc.commitment_chars);
        maxComponentChars.an_summary_chars = Math.max(maxComponentChars.an_summary_chars, cc.an_summary_chars);
      }
    }
  }
  return maxComponentChars;
}

function computeSpeakers(session: DebateSession): Set<string> {
  const speakers = new Set<string>();
  for (const entry of session.transcript ?? []) {
    if (entry.type !== 'opening' && entry.type !== 'statement') continue;
    speakers.add(entry.speaker);
  }
  return speakers;
}

function computeSituationComponentScores(session: DebateSession) {
  const scoreMap = session.situation_score_map;
  if (!scoreMap || Object.keys(scoreMap).length === 0) return null;
  const referencedSitIds = new Set(
    session.transcript.flatMap(e => e.taxonomy_refs ?? []).map(r => r.node_id).filter(id => id.startsWith('sit-')),
  );
  return Object.entries(scoreMap).map(([node_id, comp]) => ({
    node_id, composite: weightedSituationScore(comp, MID_DEBATE_WEIGHTS), referenced: referencedSitIds.has(node_id),
    relevance: comp.relevance, diversity: comp.diversity, freshness: comp.freshness,
    bdi_entropy: comp.bdi_entropy, conflict_openness: comp.conflict_openness,
  }));
}

function addStructuralWeaknesses(weak: string[], critique: NonNullable<DebateSession['topic']['critique']>): void {
  const ss = critique.structural_score;
  if (ss.crux_density === 0) weak.push('crux_density');
  if (ss.evidence_coverage === 0) weak.push('evidence_coverage');
  if (ss.bdi_heterogeneity === 0) weak.push('bdi_heterogeneity');
  if (ss.abstraction_level === 0) weak.push('abstraction_level');
  if (ss.situation_activation === 0) weak.push('situation_activation');
}

function addFrameWeaknesses(weak: string[], critique: NonNullable<DebateSession['topic']['critique']>): void {
  if (!critique.frame_score) return;
  if (critique.frame_score.conditionality === 0) weak.push('conditionality');
  if (critique.frame_score.mechanism === 0) weak.push('mechanism');
  if (critique.frame_score.stakeholder === 0) weak.push('stakeholder');
  if (critique.frame_score.tension === 0) weak.push('tension');
  if (critique.frame_score.scope === 0) weak.push('scope');
}

function computeTopicWeakest(session: DebateSession): string[] {
  const critique = session.topic.critique;
  if (!critique) return [];
  const weak: string[] = [];
  addStructuralWeaknesses(weak, critique);
  addFrameWeaknesses(weak, critique);
  return weak;
}

function addManifestLineage(manifest: { lineage_boost?: { boostedNodeIds?: string[]; promotedNodeIds?: string[] }; povNodeIds?: string[] }, sets: { allBoosted: Set<string>; allPromoted: Set<string>; allInjected: Set<string> }): void {
  for (const id of manifest.povNodeIds ?? []) sets.allInjected.add(id);
  const lb = manifest.lineage_boost;
  if (lb) {
    for (const id of lb.boostedNodeIds ?? []) sets.allBoosted.add(id);
    for (const id of lb.promotedNodeIds ?? []) sets.allPromoted.add(id);
  }
}

function collectEntryLineage(entry: DebateSession['transcript'][number], sets: { allBoosted: Set<string>; allPromoted: Set<string>; allInjected: Set<string>; allReferenced: Set<string> }): void {
  if (entry.type !== 'opening' && entry.type !== 'statement') return;
  const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as {
    lineage_boost?: { boostedNodeIds?: string[]; promotedNodeIds?: string[] };
    povNodeIds?: string[];
  } | undefined;
  if (!manifest) return;
  for (const id of new Set((entry.taxonomy_refs ?? []).map((r: { node_id: string }) => r.node_id))) sets.allReferenced.add(id);
  addManifestLineage(manifest, sets);
}

function collectLineageSets(session: DebateSession) {
  const allBoosted = new Set<string>();
  const allPromoted = new Set<string>();
  const allInjected = new Set<string>();
  const allReferenced = new Set<string>();
  for (const entry of session.transcript) collectEntryLineage(entry, { allBoosted, allPromoted, allInjected, allReferenced });
  return { allBoosted, allPromoted, allInjected, allReferenced };
}

function computeLineageEffectiveness(session: DebateSession) {
  const { allBoosted, allPromoted, allInjected, allReferenced } = collectLineageSets(session);
  if (allBoosted.size === 0) return null;
  const promotedReferenced = [...allPromoted].filter(id => allReferenced.has(id)).length;
  const promotedRefRate = allPromoted.size > 0 ? promotedReferenced / allPromoted.size : 0;
  const baselineRefRate = allInjected.size > 0 ? allReferenced.size / allInjected.size : 0;
  return {
    boosted_node_count: allBoosted.size, promoted_node_count: allPromoted.size, promoted_referenced_count: promotedReferenced,
    promoted_reference_rate: Math.round(promotedRefRate * 1000) / 1000,
    baseline_reference_rate: Math.round(baselineRefRate * 1000) / 1000,
  };
}

function computeClaimsAbandonedRate(session: DebateSession): number {
  const snapshots = session.per_claim_drift ?? [];
  if (snapshots.length === 0) return 0;
  const bySpeaker = new Map<string, typeof snapshots[0]>();
  for (const s of snapshots) bySpeaker.set(s.speaker, s);
  let total = 0, abandoned = 0;
  for (const s of bySpeaker.values()) {
    total += s.claims.length;
    abandoned += s.claims.filter(c => c.status === 'abandoned').length;
  }
  return total > 0 ? abandoned / total : 0;
}

function computeConfidenceEscalations(session: DebateSession): number {
  const telemetry = session.adaptive_staging_diagnostics?.signal_telemetry ?? [];
  return telemetry.filter((t: { confidence?: { global?: number } }) => t.confidence?.global !== undefined)
    .reduce((count: number, t: { predicate_result?: { components?: Record<string, number> } }) => {
      const ef = t.predicate_result?.components?.effective_floor;
      return ef !== undefined && ef < 0.40 ? count + 1 : count;
    }, 0);
}

function classifyConfidence(t: unknown): 'extraction' | 'stability' | null {
  const conf = (t as { confidence?: { extraction?: number; stability?: number } }).confidence;
  if (!conf) return null;
  if ((conf.extraction ?? 1) < (conf.stability ?? 1)) return 'extraction';
  if ((conf.stability ?? 1) < (conf.extraction ?? 1)) return 'stability';
  return null;
}

function computeConfidenceBottleneck(session: DebateSession): 'none' | 'extraction' | 'stability' {
  const telemetry = session.adaptive_staging_diagnostics?.signal_telemetry ?? [];
  let extLow = 0, stabLow = 0;
  for (const t of telemetry) {
    const kind = classifyConfidence(t);
    if (kind === 'extraction') extLow++;
    else if (kind === 'stability') stabLow++;
  }
  if (extLow === 0 && stabLow === 0) return 'none';
  return extLow >= stabLow ? 'extraction' : 'stability';
}

function computeProcessRewardStats(session: DebateSession) {
  const prs = session.process_rewards;
  if (!prs || prs.length === 0) return { series: null, mean: null, stddev: null, min: null };
  const mean = prs.reduce((s, pr) => s + pr.score, 0) / prs.length;
  const variance = prs.reduce((s, pr) => s + (pr.score - mean) ** 2, 0) / prs.length;
  return {
    series: prs.map(pr => ({ round: pr.round, speaker: pr.speaker, score: pr.score, components: pr.components })),
    mean, stddev: Math.sqrt(variance), min: Math.min(...prs.map(pr => pr.score)),
  };
}

function computeTopicAlignmentRate(session: DebateSession): number | null {
  const diagEntries = getDiagEntries(session);
  const entries = session.transcript?.filter(e => diagEntries[e.id]?.topic_alignment) ?? [];
  if (entries.length === 0) return null;
  const aligned = entries.filter(e => diagEntries[e.id]!.topic_alignment!.topic_aligned).length;
  return Math.round((aligned / entries.length) * 1000) / 1000;
}

function computeScopeExtractionPopulated(session: DebateSession): number | null {
  const s = session.topic?.scope;
  if (!s) return null;
  const fields = [
    s.core_proposition, s.relevant_disciplines?.length, s.key_tensions?.length,
    s.off_scope_topics?.length, s.drift_signatures?.length, s.example_ceiling,
  ];
  return Math.round((fields.filter(v => v != null && v !== '' && v !== 0).length / fields.length) * 1000) / 1000;
}

function computeDraftRepairRate(session: DebateSession): number | null {
  const diagEntries = getDiagEntries(session);
  const entries = session.transcript?.filter(e => diagEntries[e.id]?.topic_alignment) ?? [];
  if (entries.length === 0) return null;
  const repaired = entries.filter(e => diagEntries[e.id]!.topic_alignment!.repaired).length;
  return Math.round((repaired / entries.length) * 1000) / 1000;
}

function demotionCountsForEntry(entry: DebateSession['transcript'][number]): { injected: number; demoted: number } {
  const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as Record<string, unknown> | undefined;
  const filterTrace = manifest?.scope_filter_trace as { demoted?: unknown[] } | undefined;
  const povNodes = manifest?.povNodeIds as string[] | undefined;
  return {
    injected: povNodes?.length ?? 0,
    demoted: filterTrace?.demoted?.length ?? 0,
  };
}

function computeTaxonomyDemotionRate(session: DebateSession): number | null {
  const diagEntries = getDiagEntries(session);
  let totalInjected = 0;
  let totalDemoted = 0;
  for (const e of session.transcript ?? []) {
    const counts = demotionCountsForEntry(e);
    totalInjected += counts.injected;
    totalDemoted += counts.demoted;
  }
  return totalInjected > 0 ? Math.round((totalDemoted / totalInjected) * 1000) / 1000 : null;
}

function collectDemotedForEntry(entry: DebateSession['transcript'][number], allDemoted: Set<string>, referencedDemoted: Set<string>): void {
  const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as Record<string, unknown> | undefined;
  const filterTrace = manifest?.scope_filter_trace as { demoted?: { nodeId: string }[] } | undefined;
  if (!filterTrace?.demoted) return;
  for (const d of filterTrace.demoted) allDemoted.add(d.nodeId);
  const refs = new Set((entry.taxonomy_refs ?? []).map((r: { node_id: string }) => r.node_id));
  for (const d of filterTrace.demoted) if (refs.has(d.nodeId)) referencedDemoted.add(d.nodeId);
}

function computeDemotedNodeReferenceRate(session: DebateSession): number | null {
  const diagEntries = getDiagEntries(session);
  const allDemoted = new Set<string>();
  const referencedDemoted = new Set<string>();
  for (const e of session.transcript ?? []) collectDemotedForEntry(e, allDemoted, referencedDemoted);
  return allDemoted.size > 0 ? Math.round((referencedDemoted.size / allDemoted.size) * 1000) / 1000 : null;
}

function computeModeratorDriftInterventionRate(session: DebateSession): number | null {
  const modEntries = (session.transcript ?? []).filter(e => (e.metadata as Record<string, unknown>)?.moderator_trace != null);
  if (modEntries.length === 0) return null;
  let driftCount = 0;
  for (const me of modEntries) {
    const trace = (me.metadata as Record<string, unknown>).moderator_trace as Record<string, unknown>;
    if (trace.drift_detected) driftCount++;
  }
  return Math.round((driftCount / modEntries.length) * 1000) / 1000;
}

function computeExtractionCoverage(diagEntries: Record<string, any>) {
  const coverageSamples: number[] = [];
  for (const entryDiag of Object.values(diagEntries)) {
    const ec = (entryDiag as EntryDiagnostics).extraction_coverage;
    if (ec) coverageSamples.push(ec.coverage_rate);
  }
  return {
    extraction_coverage_rate: coverageSamples.length > 0
      ? Math.round((coverageSamples.reduce((a, b) => a + b, 0) / coverageSamples.length) * 1000) / 1000 : null,
    extraction_coverage_samples: coverageSamples.length,
  };
}

function computeExtractionConfidences(an: DebateSession['argument_network']) {
  const confidences = (an?.nodes ?? []).map((n: ArgumentNetworkNode) => n.extraction_confidence).filter((c): c is number => c != null);
  const meanConf = confidences.length > 0 ? confidences.reduce((a, b) => a + b, 0) / confidences.length : null;
  const lowConfRate = confidences.length > 0 ? confidences.filter(c => c < 0.6).length / confidences.length : null;
  return { meanConf, lowConfRate };
}

function computeEntailmentMetrics(diagEntries: Record<string, any>, an: DebateSession['argument_network']) {
  const allRepairs: EntailmentRepairEvent[] = [];
  for (const entryDiag of Object.values(diagEntries)) {
    const repairs = (entryDiag as EntryDiagnostics).entailment_repairs;
    if (repairs) allRepairs.push(...repairs);
  }
  const totalAnNodes = an?.nodes.length ?? 0;
  return {
    entailPassRate: allRepairs.length > 0 ? allRepairs.filter(r => r.verdict === 'entailed').length / allRepairs.length : null,
    entailRepairRate: allRepairs.length > 0 ? allRepairs.filter(r => r.repaired_text != null).length / allRepairs.length : null,
    entailSamplingCoverage: totalAnNodes > 0 ? Math.round((allRepairs.length / totalAnNodes) * 1000) / 1000 : null,
  };
}

function computeExtractionQuality(session: DebateSession, an: DebateSession['argument_network'], diagEntries: Record<string, any>) {
  const { meanConf, lowConfRate } = computeExtractionConfidences(an);
  const { entailPassRate, entailRepairRate, entailSamplingCoverage } = computeEntailmentMetrics(diagEntries, an);
  return {
    mean_extraction_confidence: meanConf != null ? Math.round(meanConf * 1000) / 1000 : null,
    low_confidence_claims_rate: lowConfRate != null ? Math.round(lowConfRate * 1000) / 1000 : null,
    entailment_pass_rate: entailPassRate != null ? Math.round(entailPassRate * 1000) / 1000 : null,
    entailment_repair_rate: entailRepairRate != null ? Math.round(entailRepairRate * 1000) / 1000 : null,
    entailment_sampling_coverage: entailSamplingCoverage,
  };
}

function computeInsularityInterventions(session: DebateSession, config: { insularityInterventions?: { speaker: string; round: number; injected_node_id: string; target_camp: string }[] }) {
  if (!config.insularityInterventions?.length) return null;
  return config.insularityInterventions.map(iv => {
    const engaged = session.transcript.some(e =>
      e.speaker === iv.speaker && e.type !== 'opening'
      && ((e.metadata as Record<string, unknown>)?.round as number ?? 0) > iv.round
      && (e.taxonomy_refs ?? []).some(r => r.node_id === iv.injected_node_id),
    );
    return { ...iv, engaged };
  });
}

function computeAifB5(session: DebateSession, an: DebateSession['argument_network'], conflicts: readonly ConflictFile[] | undefined) {
  const nodes = an?.nodes ?? [];
  if (nodes.length === 0 || !conflicts) return null;
  return computeAifB5Metrics(nodes, conflicts, session.convergence_signals);
}

function summarizeClaimOutcomes(an: DebateSession['argument_network']) {
  if (!an || an.nodes.length === 0) return null;
  return summarizeOutcomes(classifyClaimOutcomes(an.nodes, an.edges));
}

function valueOr<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}

function ratioOrNull(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function ratioOrZero(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

function roundNullable(value: number | null | undefined, factor = 1000): number | null {
  return value == null ? null : Math.round(value * factor) / factor;
}

function meanOrNull(values: number[]): number | null {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function minOrNull(values: number[]): number | null {
  return values.length > 0 ? Math.min(...values) : null;
}

function sessionModel(session: DebateSession): string {
  return (session as any).debate_model ?? (session as any).config?.model ?? (session as any).model ?? 'unknown';
}

function optionalSessionMetadata(session: DebateSession) {
  return {
    ...(session.evaluator_model_id ? { evaluator_model_id: session.evaluator_model_id } : {}),
    ...(session.initial_speaker_models ? { speaker_models: session.initial_speaker_models } : {}),
    ...(session.speaker_model_failovers ? { speaker_model_failovers: session.speaker_model_failovers } : {}),
    ...(session.model_pool ? { model_pool: session.model_pool } : {}),
    ...(session.model_api_id ? { model_api_id: session.model_api_id } : {}),
    ...(session.failover_tracking ? { failover_tracking: session.failover_tracking } : {}),
  };
}

function cruxStatusField(counts: { addressed: number; partially_addressed: number; unaddressed: number } | undefined) {
  return counts ? { crux_status_counts: counts } : {};
}

function getLowValueRejected(session: DebateSession): number {
  return ((session as any).argument_network_diagnostics?.rejectionReasons?.low_marginal_value as number) ?? 0;
}

function argumentNodes(session: DebateSession): ArgumentNetworkNode[] {
  return session.argument_network?.nodes ?? [];
}

function argumentEdges(session: DebateSession) {
  return session.argument_network?.edges ?? [];
}

function getDiagEntries(session: DebateSession): Record<string, any> {
  return session.diagnostics?.entries ?? {};
}

function summarizePromptChars(samples: number[]) {
  return {
    maxPromptChars: samples.length > 0 ? Math.max(...samples) : null,
    meanPromptChars: samples.length > 0 ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : null,
  };
}

function computeConcessionAsymmetry(agentUtilities: Record<string, AgentUtility> | null) {
  return agentUtilities
    ? Object.fromEntries(Object.entries(agentUtilities).map(([k, v]) => [k, v.concession_asymmetry])) : null;
}

function computeQbafOscillationRate(session: DebateSession): number {
  return ratioOrZero(session.qbaf_runs_oscillated ?? 0, session.qbaf_runs_total ?? 0);
}

function computePeerReferencingPerSpeaker(anNodes: ArgumentNetworkNode[], peerRefValues: number[], peerRefPerSpeaker: Record<string, number>) {
  return anNodes.length > 0 && peerRefValues.length > 0
    ? Object.fromEntries(Object.entries(peerRefPerSpeaker).map(([k, v]) => [k, Math.round(v * 1000) / 1000])) : null;
}

function computeLocalSufficiencyBySpeaker(localSufficiencyBySpeaker: Record<string, number> | null) {
  return localSufficiencyBySpeaker
    ? Object.fromEntries(Object.entries(localSufficiencyBySpeaker).map(([k, v]) => [k, Math.round(v * 1000) / 1000])) : null;
}

function computeOperationalClosureFields(anNodes: ArgumentNetworkNode[], anEdges: ReturnType<typeof argumentEdges>) {
  const oc = computeOperationalClosure(anNodes, anEdges);
  return {
    operational_closure_rate: oc.debateMean,
    operational_closure_per_speaker: Object.keys(oc.perSpeaker).length > 0 ? oc.perSpeaker : null,
  };
}

function computeExplorationFields(config: { explorationSummary?: import('../explorationSummary.js').ExplorationSummary }) {
  const summary = config.explorationSummary;
  return summary ? {
    exploration_source_id: summary.source_debate_id,
    exploration_source_model: summary.source_model,
    seeded_crux_count: summary.cruxes.length,
    seeded_effective_situation_count: summary.effective_situations.length,
    seeded_ineffective_situation_count: summary.ineffective_situations.length,
    seeded_an_node_count: summary.argument_sketch.nodes.length,
  } : {};
}

function computeFrameFields(session: DebateSession, finalEval: NeutralEvaluation | undefined, an: DebateSession['argument_network']) {
  const fs = computeFrameSurvivalMetrics(session, finalEval, an);
  return {
    frames_declared_per_speaker: Object.keys(fs.framesDeclaredPerSpeaker).length > 0 ? fs.framesDeclaredPerSpeaker : undefined,
    frame_persistence_per_speaker: Object.keys(fs.framePersistencePerSpeaker).length > 0 ? fs.framePersistencePerSpeaker : undefined,
    frame_engagement_per_speaker: Object.keys(fs.frameEngagementPerSpeaker).length > 0 ? fs.frameEngagementPerSpeaker : undefined,
    frame_crux_alignment: fs.frameCruxAlignment,
    frame_reframe_targeted_count: fs.frameReframeTargetedCount,
    frame_survival: fs.frameSurvival,
  };
}

function computeDriftTelemetry(session: DebateSession) {
  return session.drift_telemetry && session.drift_telemetry.length > 0 ? session.drift_telemetry : null;
}

function getAnNodesAtSynthesis(an: DebateSession['argument_network']): number {
  return an?.nodes.length ?? 0;
}

function getTotalApiCalls(session: DebateSession): number {
  return session.diagnostics?.overview?.total_ai_calls ?? 0;
}

function getCritiqueMetadata(session: DebateSession) {
  return {
    topic_wisdom_total: session.topic.critique?.composite_score ?? null,
    topic_reframed: session.topic.critique?.reframe_applied ?? false,
    lineage_frame: session.topic.critique?.lineage_frame ?? null,
  };
}

function getScopeMetadata(session: DebateSession) {
  return {
    topic_scope_confidence: session.topic.scope?.constraint_confidence ?? null,
    topic_scope_disciplines: session.topic.scope?.relevant_disciplines.length ?? null,
    topic_scope_off_topics: session.topic.scope?.off_scope_topics.length ?? null,
    topic_scope_drift_sigs: session.topic.scope?.drift_signatures.length ?? null,
  };
}

function getQbafRunMetadata(session: DebateSession) {
  return {
    qbaf_iterations: session.last_qbaf_result?.iterations ?? 0,
    qbaf_damping_level: session.max_qbaf_damping_level ?? 0,
  };
}

function getConfidenceDeferrals(session: DebateSession): number {
  return session.adaptive_staging_diagnostics?.confidence_deferrals ?? 0;
}

function getSituationMaxNodes(config: { explorationSummary?: import('../explorationSummary.js').ExplorationSummary; situationMaxNodes?: number }): number {
  return config.explorationSummary?.recommended_config?.situation_cap ?? config.situationMaxNodes ?? 8;
}

export function extractCalibrationData(
  session: DebateSession,
  origin: string,
  config: {
    argumentationExitThreshold?: number;
    relevanceThreshold?: number;
    draftTemperature?: number;
    attackWeights?: [number, number, number];
    argumentativeSaturationWeights?: Record<string, number>;
    recentWindow?: number;
    gcTrigger?: number;
    polarityResolvedThreshold?: number;
    maxNodesCap?: number;
    semanticRecyclingThreshold?: number;
    clusterMinSimilarity?: number;
    duplicateSimilarityThreshold?: number;
    fireConfidenceThreshold?: number;
    cohesionClearTheme?: number;
    kpDivisor?: number;
    budgetHardMultiplier?: number;
    situationMaxNodes?: number;
    explorationSummary?: import('../explorationSummary.js').ExplorationSummary;
    docMeta?: DocMetaMap;
    insularityInterventions?: { speaker: string; round: number; injected_node_id: string; target_camp: string }[];
    conflicts?: readonly ConflictFile[];
  } = {},
): CalibrationDataPoint {
  const now = new Date().toISOString();

  // ── Neutral evaluator metrics ──
  const { finalEval, engaging, cruxRatio, cruxStatusCounts } = extractNeutralEvaluation(session);

  // ── Utilization rates from context injection manifests ──
  const { totalUtil, totalPrimaryUtil, utilCount } = computeUtilizationRates(session);

  // ── Validation error/warning rates ──
  const { totalTurns, structuralErrors, repetitionWarnings } = computeValidationRates(session);

  // ── QBAF concordance with synthesis preferences ──
  const an = session.argument_network;
  const concordance = computeQbafConcordance(session, an);

  // ── Saturation signals at transition ──
  const { argumentativeSaturationAtTransition, convergenceScoreAtTermination, signalsAtTransition } = computeTransitionSignals(session);
  // ── Round count ── (still needed by affect signals below; also derived inside deriveTerminationReason)
  const rounds = session.transcript.filter((e: { type: string }) => e.type === 'statement').length;
  // ── Termination reason (t/1671, t/3502) — delegated to shared pure function ──
  const terminationReason = deriveTerminationReason(session);
  // ── API ceiling flag — also needed at line hit_api_ceiling output field ──
  const hitApiCeiling = hasApiCeiling(session);

  // ── Compression and GC metrics ──
  const { claimsForgottenRate, gcRuns } = computeCompressionMetrics(session, an);
  const anNodesAtSynthesis = getAnNodesAtSynthesis(an);

  // ── Crux metrics ──
  const { engineCruxes, cruxDivergenceRate, cruxMatchStats, cruxUndecidedRate, cfTypeDist } = computeCruxMetrics(session, finalEval, an);

  // ── Relevance score variance ──
  const relevanceVariance = computeRelevanceVariance(session);

  // ── Recycling/novelty agreement ──
  const recyclingAgreement = computeRecyclingAgreement(session);

  // ── Parameters 11-14: AN-structural metrics ──
  const { taxonomyMappedRatio, nearMissDups, borderlineSurvival, avgBranchCohesion } =
    computeAnStructuralMetrics(session, an);

  // ── Extraction density ──
  const claimsPer1k = computeClaimsPer1k(session, an);

  // ── Situation effectiveness — crux alignment ──
  const { sitNodesInjected, sitNodesReferenced, sitCruxAlignment } = computeSituationAlignment(session, finalEval);

  // ── Anti-exploit metrics ──
  // Low-value claims rejected is tracked in argument_network diagnostics
  const lowValueRejected = getLowValueRejected(session);

  // Topic coherence per speaker: mean embedding similarity of each speaker's claims to crux centroid
  const topicCoherencePerSpeaker = computeTopicCoherence(session, an);

  // ── Agent utilities ──
  const agentUtilities = computeAgentUtilities(session, an);

  // ── Premature concession cascading ──
  const concessionCascades = countConcessionCascades(session);

  // ── Prompt diagnostics ──
  const diagEntries = getDiagEntries(session);
  const promptCharSamples = collectPromptCharSamples(diagEntries);
  const { maxPromptChars, meanPromptChars } = summarizePromptChars(promptCharSamples);
  const groundingConfidences = collectGroundingConfidences(diagEntries);
  const maxComponentChars = collectMaxComponentChars(diagEntries);

  // ── Clarity metrics (Wachsmuth: Clarity, t/1120) ──
  const { clarityMSL, clarityLD, clarityJD } = computeClarityMetrics(session, an);

  // ── Affect signals (Wachsmuth: Emotional Appeal, t/1121) ──
  const { affectIntensityMean, affectIntensityVariance, affectAppropMean } = computeAffectSignals(session, rounds);
  const affectProfileByPhase = computeAffectProfileByPhase(session, rounds);

  // ── Source authority (Wachsmuth: Credibility, t/1122) ──
  // Fall back to session-stamped provenance (t/1769) when the caller didn't pass
  // docMeta — the renderer/main-save and server write paths don't have FS-derived
  // doc titles, so without this fallback source_authority/recency come out null.
  const srcAuth = computeSourceAuthority(argumentNodes(session), valueOr(config.docMeta, session.doc_meta));

  // ── Camp insularity ──
  const speakers = computeSpeakers(session);
  const { campInsularityRate, campInsularityMax } = computeCampInsularity(session, speakers);

  // ── Peer referencing rate (Marandi: peer-referencing ↔ diversity, t/1279) ──
  // Fraction of speaker turns with ≥1 cross-POV dialectical edge in the AN.
  const anNodes = argumentNodes(session);
  const anEdges = argumentEdges(session);
  const { peerRefPerSpeaker, peerRefValues, peerReferencingRate } = computePeerReferencing(session, speakers);

  // ── Local sufficiency (Wachsmuth: Local Sufficiency, t/1341) ──
  const { localSufficiencyMean, unsupportedClaimRate, localSufficiencyBySpeaker } =
    computeLocalSufficiency(session, an, anEdges);
  const rewardStats = computeProcessRewardStats(session);

  return {
    schema_version: 1,
    debate_id: session.id,
    timestamp: now,
    origin,
    model: sessionModel(session),
    rounds,

    // Preregistration-by-artifact provenance (t/1672). prompt_version is pure (imported
    // constant); config_revision + working_tree_state are placeholders here and get stamped
    // with real runtime values by appendCalibrationLog (the I/O funnel) — extractor stays pure.
    prompt_version: PROMPT_VERSION,
    config_revision: '',
    working_tree_state: 'unknown',
    // Same-evaluator comparison window key (t/1846); omitted on sessions that predate the pin.
    ...optionalSessionMetadata(session),

    // Multi-provider model tracking is included by optionalSessionMetadata above.

    argumentative_saturation_at_transition: argumentativeSaturationAtTransition,
    argumentation_exit_threshold: valueOr(config.argumentationExitThreshold, 0.65),
    engaging_real_disagreement: engaging,
    crux_addressed_ratio: cruxRatio,
    ...cruxStatusField(cruxStatusCounts),

    avg_utilization_rate: ratioOrNull(totalUtil, utilCount),
    avg_primary_utilization: ratioOrNull(totalPrimaryUtil, utilCount),
    relevance_threshold: valueOr(config.relevanceThreshold, 0.45),

    qbaf_preference_concordance: concordance,
    attack_weights: valueOr(config.attackWeights, [DEFAULT_ATTACK_WEIGHTS.rebut, DEFAULT_ATTACK_WEIGHTS.undercut, DEFAULT_ATTACK_WEIGHTS.undermine]),

    structural_error_rate: ratioOrZero(structuralErrors, totalTurns),
    repetition_rate: ratioOrZero(repetitionWarnings, totalTurns),
    draft_temperature: valueOr(config.draftTemperature, DEFAULT_TEMPERATURE),

    argumentative_saturation_signals_at_transition: signalsAtTransition,
    argumentative_saturation_weights: valueOr(config.argumentativeSaturationWeights, {
      recycling_pressure: 0.30, crux_maturity: 0.25, concession_plateau: 0.15,
      engagement_fatigue: 0.15, pragmatic_convergence: 0.05, scheme_stagnation: 0.10,
    }),

    claims_forgotten_rate: claimsForgottenRate,
    recent_window: valueOr(config.recentWindow, 8),

    an_nodes_at_synthesis: anNodesAtSynthesis,
    gc_runs: gcRuns,
    gc_trigger: valueOr(config.gcTrigger, 175),

    crux_resolution_divergence_rate: cruxDivergenceRate,
    crux_match_stats: cruxMatchStats,
    crux_undecided_rate: cruxUndecidedRate,
    counterfactual_type_distribution: cfTypeDist,
    // t/1288: the four *_threshold / cluster_min_similarity fields below are constant echoes (no caller sets
    // them), not the live values. calibrationEchoGuard.test.ts fails if one becomes an applied optimizer
    // parameter while it is still echoed; pass the live value first (see liveRelevanceThreshold, t/1260).
    polarity_resolved_threshold: valueOr(config.polarityResolvedThreshold, POLARITY_RESOLVED_THRESHOLD),

    relevance_score_variance: relevanceVariance,
    max_nodes_cap: valueOr(config.maxNodesCap, 50),

    recycling_novelty_agreement: recyclingAgreement,
    semantic_recycling_threshold: valueOr(config.semanticRecyclingThreshold, SEMANTIC_RECYCLING_THRESHOLD),

    taxonomy_mapped_ratio: taxonomyMappedRatio,
    cluster_min_similarity: valueOr(config.clusterMinSimilarity, 0.55),

    near_miss_duplicate_count: nearMissDups,
    duplicate_similarity_threshold: valueOr(config.duplicateSimilarityThreshold, ATTACK_DEDUP_THRESHOLD),

    borderline_claim_survival_rate: borderlineSurvival,
    fire_confidence_threshold: valueOr(config.fireConfidenceThreshold, 0.7),

    avg_branch_cohesion: avgBranchCohesion,
    cohesion_clear_theme: valueOr(config.cohesionClearTheme, 0.60),

    claims_per_1k_words: claimsPer1k,
    kp_divisor: valueOr(config.kpDivisor, 500),

    hit_api_ceiling: hitApiCeiling,
    termination_reason: terminationReason,
    convergence_score_at_termination: convergenceScoreAtTermination,
    total_api_calls: getTotalApiCalls(session),
    budget_hard_multiplier: valueOr(config.budgetHardMultiplier, 15),

    situation_nodes_injected: sitNodesInjected,
    situation_nodes_referenced: sitNodesReferenced,
    situation_crux_alignment: sitCruxAlignment,
    situation_reference_rate: ratioOrNull(sitNodesReferenced, sitNodesInjected),
    situation_max_nodes: getSituationMaxNodes(config),
    situation_component_scores: computeSituationComponentScores(session),

    agent_utilities: agentUtilities,
    low_value_claims_rejected: lowValueRejected,
    topic_coherence_per_speaker: topicCoherencePerSpeaker,
    concession_asymmetry_per_speaker: computeConcessionAsymmetry(agentUtilities),
    concession_cascades: concessionCascades,

    ...getCritiqueMetadata(session),
    topic_weakest: computeTopicWeakest(session),
    lineage_effectiveness: computeLineageEffectiveness(session),

    sycophancy_guard_fired: (session.transcript ?? []).some(e => e.type === 'system' && e.content.includes('[Sycophancy guard]')),
    max_sycophancy_score: (session.per_claim_drift ?? []).reduce((max, s) => Math.max(max, s.sycophancy_score), 0),
    claims_abandoned_rate: computeClaimsAbandonedRate(session),

    qbaf_oscillation_detected: (session.qbaf_runs_oscillated ?? 0) > 0,
    ...getQbafRunMetadata(session),
    qbaf_oscillation_rate: computeQbafOscillationRate(session),

    claim_outcome_summary: summarizeClaimOutcomes(an),

    confidence_deferrals: getConfidenceDeferrals(session),
    confidence_escalations: computeConfidenceEscalations(session),
    confidence_bottleneck: computeConfidenceBottleneck(session),

    // Process reward series + summary stats
    process_reward_series: rewardStats.series,
    process_reward_mean: rewardStats.mean,
    process_reward_stddev: rewardStats.stddev,
    process_reward_min: rewardStats.min,

    topic_scope_extracted: !!session.topic.scope,
    ...getScopeMetadata(session),
    topic_alignment_rate: computeTopicAlignmentRate(session),
    scope_extraction_populated: computeScopeExtractionPopulated(session),
    // Fraction of turns that triggered a regen (repaired=true). Higher means more drafts needed repair — does NOT penalize successful repairs vs never-needed ones for TopicHealthScore purposes.
    draft_repair_rate: computeDraftRepairRate(session),
    taxonomy_demotion_rate: computeTaxonomyDemotionRate(session),
    demoted_node_reference_rate: computeDemotedNodeReferenceRate(session),
    moderator_drift_intervention_rate: computeModeratorDriftInterventionRate(session),

    max_prompt_chars: maxPromptChars,
    mean_prompt_chars: meanPromptChars,

    avg_grounding_confidence: meanOrNull(groundingConfidences),
    min_grounding_confidence: minOrNull(groundingConfidences),

    max_component_chars: maxComponentChars,

    // ── Extraction coverage (t/391) ──
    ...computeExtractionCoverage(diagEntries),

    // ── Extraction quality (t/379, t/380) ──
    ...computeExtractionQuality(session, an, diagEntries),

    // ── Clarity metrics (Wachsmuth: Clarity, t/1120) ──
    clarity_mean_sentence_length: roundNullable(clarityMSL, 100),
    clarity_lexical_diversity: roundNullable(clarityLD),
    clarity_jargon_density: roundNullable(clarityJD),

    // ── Affect signals (Wachsmuth: Emotional Appeal, t/1121) ──
    affect_intensity_mean: roundNullable(affectIntensityMean),
    affect_intensity_variance: roundNullable(affectIntensityVariance),
    affect_appropriateness: roundNullable(affectAppropMean),
    affect_profile_by_phase: affectProfileByPhase,

    // ── Source authority (Wachsmuth: Credibility, t/1122) ──
    source_authority_mean: roundNullable(srcAuth.source_authority_mean),
    source_recency_mean: roundNullable(srcAuth.source_recency_mean),
    evidence_breadth_per_claim: roundNullable(srcAuth.evidence_breadth_per_claim, 100),

    // ── Camp insularity (BEA: Reflective User Engagement, t/1117) ──
    camp_insularity_rate: roundNullable(campInsularityRate),
    camp_insularity_max: roundNullable(campInsularityMax),
    insularity_interventions: computeInsularityInterventions(session, config),

    // ── Peer referencing (Marandi: peer-referencing ↔ diversity, t/1279) ──
    peer_referencing_rate: roundNullable(peerReferencingRate),
    peer_referencing_per_speaker: computePeerReferencingPerSpeaker(anNodes, peerRefValues, peerRefPerSpeaker),

    // ── Local sufficiency (Wachsmuth: Local Sufficiency, t/1341) ──
    local_sufficiency_mean: roundNullable(localSufficiencyMean),
    unsupported_claim_rate: roundNullable(unsupportedClaimRate),
    local_sufficiency_by_speaker: computeLocalSufficiencyBySpeaker(localSufficiencyBySpeaker),

    // ── Operational closure (autopoiesis, t/1537) ──
    ...computeOperationalClosureFields(anNodes, anEdges),

    // ── Exploration seeding ──
    ...computeExplorationFields(config),

    // ── Frame survival (t/2045) ──
    ...computeFrameFields(session, finalEval, an),

    // ── Drift telemetry shadow log (t/3603) ──────────────────
    drift_telemetry_series: computeDriftTelemetry(session),

    // ── AIF B5 metrics (t/3715) ─────────────────────────────
    aif_b5_metrics: computeAifB5(session, an, config.conflicts),
  };
}
