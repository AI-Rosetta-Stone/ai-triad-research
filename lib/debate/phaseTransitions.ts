// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type {
  DebatePhase,
  PhaseState,
  PhaseContext,
  PhaseTransitionConfig,
  SignalContext,
  Signal,
  PredicateResult,
  PredicateAction,
  SignalTelemetryRecord,
  AdaptiveStagingDiagnostics,
  ConvergenceSignals,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  TranscriptEntry,
  DialecticalStyle,
  DebateSession,
} from './types.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { computePragmaticConvergence, computeConcludingPragmaticSignal } from './pragmaticSignals.js';
import { computeSchemeStagnationCombined, computeSchemeCoverageFactor } from './schemeStagnation.js';
import {
  computeExtractionConfidence,
  computeStabilityConfidence,
  computeGlobalConfidence,
  isConfidenceDeferred,
  evaluateConfidenceGate,
  updateConfidenceState,
  initConfidenceState,
  DEFAULT_CONFIDENCE_FLOOR,
  type ConfidenceState,
} from './signalConfidence.js';
import { needsGc, needsHardCap } from './networkGc.js';
import { computeUncertaintyMetric } from './convergenceSignals.js';
import { effectiveCamp } from './argumentNetwork/utils.js';
import calibrationConfigJson from './calibration-config.json' with { type: 'json' };
// ── Weight Loading ──────────────────────────────────────────

interface ProvisionalWeights {
  [key: string]: unknown;
  schema_version: number;
  argumentative_saturation: Record<string, number>;
  convergence: Record<string, number>;
  thresholds: Record<string, number>;
  phase_bounds: Record<string, number>;
  pacing_presets: Record<string, { maxTotalRounds: number; argumentationExit: number; concludingExit: number }>;
  network: Record<string, number>;
  budget: Record<string, number>;
  crux_detection?: { min_base_strength: number; min_cross_pov_attackers: number; min_total_cross_pov_edges: number };
  relevance?: { embedding_threshold: number; lexical_threshold: number; min_per_category: number; max_pov_nodes: number; max_desires: number; max_situations: number; adaptation_enabled: boolean; adaptation_history: unknown[] };
  /** Pinned neutral-evaluator model — calibration invariant (t/1846). */
  evaluator?: { model: string; version: number };
}

let _cachedWeights: ProvisionalWeights | null = null;

export function loadProvisionalWeights(): ProvisionalWeights {
  if (!_cachedWeights) {
    _cachedWeights = { ...calibrationConfigJson } as ProvisionalWeights;
  }
  return _cachedWeights;
}

export function resetWeightsCache(): void {
  _cachedWeights = null;
}

// ── Phase State Management ──────────────────────────────────

export function initPhaseState(config: PhaseTransitionConfig): PhaseState {
  const w = loadProvisionalWeights();
  const pacing = w.pacing_presets[config.pacing] ?? w.pacing_presets.moderate;

  return {
    current_phase: 'confrontation',
    rounds_in_phase: 0,
    total_rounds_elapsed: 0,
    regression_count: 0,
    argumentation_exit_threshold: config.argumentationExitThreshold ?? pacing.argumentationExit,
    concluding_exit_threshold: config.concludingExitThreshold ?? pacing.concludingExit,
    prior_crux_clusters: [],
    veto_history: [],
    gc_ran_this_phase: false,
    api_calls_used: 0,
    confidence_state: initConfidenceState(),
  };
}

export function validatePhaseState(state: PhaseState): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const w = loadProvisionalWeights();

  const validPhases: DebatePhase[] = ['confrontation', 'argumentation', 'concluding', 'terminated'];
  if (!validPhases.includes(state.current_phase)) {
    errors.push(`Invalid phase: ${state.current_phase}`);
  }
  if (state.rounds_in_phase < 0 || !Number.isInteger(state.rounds_in_phase)) {
    errors.push(`Invalid rounds_in_phase: ${state.rounds_in_phase}`);
  }
  if (state.regression_count > w.phase_bounds.max_regressions) {
    errors.push(`Regression count ${state.regression_count} exceeds budget ${w.phase_bounds.max_regressions}`);
  }
  if (state.argumentation_exit_threshold < (w.thresholds.argumentation_exit - 0.01)) {
    errors.push(`Exploration threshold ${state.argumentation_exit_threshold} below baseline`);
  }

  return { valid: errors.length === 0, errors };
}

// ── Cap Helpers ──────────────────────────────────────────────

/**
 * Effective round cap in turns for a debate session.
 * When phaseBoundsOverride is active: max(maxTotalRounds, Σ scaled max bounds).
 * When no override: maxTotalRounds. Units: turns.
 * Pass the real speaker count for accurate results.
 */
export function effectiveRoundCap(config: PhaseTransitionConfig, speakers: number): number {
  const w = loadProvisionalWeights();
  const rawPb = { ...w.phase_bounds };
  const ov = config.phaseBoundsOverride;
  if (ov == null) return config.maxTotalRounds;
  if (ov.maxConfrontationRounds != null) rawPb.max_confrontation_rounds = ov.maxConfrontationRounds;
  if (ov.maxArgumentationRounds != null) rawPb.max_argumentation_rounds = ov.maxArgumentationRounds;
  if (ov.maxConcludingRounds != null) rawPb.max_concluding_rounds = ov.maxConcludingRounds;
  const s = Math.max(1, speakers);
  return Math.max(
    config.maxTotalRounds,
    (rawPb.max_confrontation_rounds + rawPb.max_argumentation_rounds + rawPb.max_concluding_rounds) * s,
  );
}

/**
 * The renderer loop's iteration cap; normal endings come from `phase_terminated`,
 * this is the safety net. Adds scaled min_concluding to effectiveRoundCap so a
 * debate force-transitioned into concluding at the cap can finish its minimum.
 * Units: turns. Pass the real speaker count for accurate results.
 */
export function maxTurnCeiling(config: PhaseTransitionConfig, speakers: number): number {
  const w = loadProvisionalWeights();
  const rawPb = { ...w.phase_bounds };
  const ov = config.phaseBoundsOverride;
  if (ov?.maxConcludingRounds != null) rawPb.max_concluding_rounds = ov.maxConcludingRounds;
  const s = Math.max(1, speakers);
  const scaledMinConcluding = Math.min(rawPb.min_concluding_rounds, rawPb.max_concluding_rounds) * s;
  return effectiveRoundCap(config, speakers) + scaledMinConcluding;
}

// ── Config Validation ───────────────────────────────────────

/**
 * Validate a PhaseTransitionConfig. Pass the real speaker count for accurate
 * floor checking; defaults to 1 (conservative, always safe to validate).
 */
export function validateAdaptiveConfig(
  config: PhaseTransitionConfig,
  speakers = 1,
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (config.argumentationExitThreshold > 0.95) {
    errors.push('argumentationExitThreshold > 0.95: exploration will almost never exit organically');
  }
  if (config.concludingExitThreshold < 0.30 && config.dialecticalStyle !== 'socratic') {
    errors.push('concludingExitThreshold < 0.30: synthesis will exit before meaningful convergence');
  }
  // Floor: Σ min(min,max) per phase × speakers — same scaling as engine (t/3936 fix).
  // Compare against effectiveRoundCap so override-extended bounds are in scope.
  const _wv = loadProvisionalWeights();
  const _rawPb = { ..._wv.phase_bounds };
  const _ov = config.phaseBoundsOverride;
  if (_ov?.maxConfrontationRounds != null) _rawPb.max_confrontation_rounds = _ov.maxConfrontationRounds;
  if (_ov?.maxArgumentationRounds != null) _rawPb.max_argumentation_rounds = _ov.maxArgumentationRounds;
  if (_ov?.maxConcludingRounds != null) _rawPb.max_concluding_rounds = _ov.maxConcludingRounds;
  const _s = Math.max(1, speakers);
  const _scaledFloor = (
    Math.min(_rawPb.min_confrontation_rounds, _rawPb.max_confrontation_rounds) +
    Math.min(_rawPb.min_argumentation_rounds, _rawPb.max_argumentation_rounds) +
    Math.min(_rawPb.min_concluding_rounds, _rawPb.max_concluding_rounds)
  ) * _s;
  const _cap = effectiveRoundCap(config, speakers);
  if (_cap < _scaledFloor) {
    errors.push(`effectiveRoundCap ${_cap} < ${_scaledFloor}: below minimum phase sequence (Σ scaled phase minimums)`);
  }
  if (config.maxTotalRounds > 20) {
    warnings.push('maxTotalRounds > 20: unusually long debate');
  }
  if (config.pacing === 'tight' && config.dialecticalStyle === 'integrative') {
    warnings.push('tight pacing conflicts with integrative style\'s higher exploration threshold');
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ── Signal Registry ─────────────────────────────────────────

// Saturation weights renormalized for Socratic mode — pragmatic_convergence is zeroed
// (concessive language signals elenchus working, not a reason to exit argumentation).
// Remaining weights sum to 0.67; renormalized to 1.00 so the threshold is reachable.
// Dominant signals: scheme_stagnation (0.537) + crux_maturity (0.418) = exit elenchus
// when argumentation schemes stop diversifying and cruxes are examined — inquiry maturation.
// Provenance: stipulated — registered in research/comp-linguist/docs/metric-provenance-register.md (t/2515).
const SOCRATIC_SATURATION_WEIGHTS = {
  recycling_pressure: 0.015,
  crux_maturity: 0.418,
  concession_plateau: 0.015,
  engagement_fatigue: 0.015,
  pragmatic_convergence: 0,
  scheme_stagnation: 0.537,
} as const;

export function buildSignalRegistry(dialecticalStyle?: DialecticalStyle): Signal[] {
  const w = loadProvisionalWeights();
  const sat = dialecticalStyle === 'socratic' ? SOCRATIC_SATURATION_WEIGHTS : w.argumentative_saturation;

  return [
    // Saturation signals (exploration exit)
    {
      id: 'recycling_pressure',
      weight: sat.recycling_pressure,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const lexical = ctx.convergenceSignals.argument_redundancy.avg_self_overlap;
        const semantic = ctx.convergenceSignals.argument_redundancy.semantic_max_similarity;
        if (semantic != null) return Math.max(lexical, semantic);
        return lexical;
      },
    },
    {
      id: 'crux_maturity',
      weight: sat.crux_maturity,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const expectedCruxes = Math.max(1, ctx.transcript.activePovsCount - 1);
        const cruxCount = ctx.phase.cruxNodes.length;
        const cruxRatio = Math.min(1, cruxCount / expectedCruxes);

        // Follow-through: cruxes that received cross-POV edges within 2 rounds
        let followThroughCount = 0;
        for (const crux of ctx.phase.cruxNodes) {
          const cruxNodeEdges = ctx.network.edges.filter(
            e => (e.source === crux.id || e.target === crux.id),
          );
          if (cruxNodeEdges.length >= 2) followThroughCount++;
        }
        const followThroughRatio = cruxCount > 0 ? followThroughCount / cruxCount : 0;

        // Scheme coverage
        const allSchemes = ctx.network.nodes
          .map(n => n.argumentation_scheme)
          .filter((s): s is string => !!s);
        const schemeCoverage = computeSchemeCoverageFactor(allSchemes);

        // Resolution progress from crux tracker
        const cruxResolution = ctx.phase.cruxResolution;
        const resolvedCount = cruxResolution.filter(c =>
          c.state === 'resolved' || c.state === 'irreducible'
        ).length;
        const trackedCount = cruxResolution.length;
        const resolutionRatio = trackedCount > 0 ? resolvedCount / trackedCount : 0;

        const baseMaturity = cruxRatio * followThroughRatio * schemeCoverage;
        return trackedCount > 0
          ? 0.6 * baseMaturity + 0.4 * resolutionRatio
          : baseMaturity;
      },
    },
    {
      id: 'concession_plateau',
      weight: sat.concession_plateau,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const { outcome, strong_attacks_faced } = ctx.convergenceSignals.concession_opportunity;
        return (outcome === 'missed' && strong_attacks_faced > 0) ? 1.0 : 0.0;
      },
    },
    {
      id: 'engagement_fatigue',
      weight: sat.engagement_fatigue,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const currentRatio = ctx.convergenceSignals?.dialectical_engagement?.ratio ?? 0;
        const peakRatio = ctx.priorSignals.get('_peak_engagement_ratio', 0) ?? currentRatio;
        if (peakRatio <= 0) return 0;
        return 1 - (currentRatio / peakRatio);
      },
    },
    {
      id: 'pragmatic_convergence',
      weight: sat.pragmatic_convergence,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const recentRounds = ctx.transcript.lastNRounds(2);
        const allRounds = ctx.transcript.lastNRounds(999);
        const recentTexts = recentRounds.map(r => r.text);
        const allTexts = allRounds.map(r => r.text);
        const peakConcessive = ctx.priorSignals.get('_peak_concessive_rate', 0) ?? 0;
        return computePragmaticConvergence(recentTexts, allTexts, peakConcessive);
      },
    },
    {
      id: 'scheme_stagnation',
      weight: sat.scheme_stagnation,
      enabled: true,
      maturity: 'v1-ship' as const,
      compute: (ctx: SignalContext) => {
        const recentRounds = ctx.transcript.lastNRounds(2);
        const allRounds = ctx.transcript.lastNRounds(999);
        const recentTurnNumbers = new Set(recentRounds.map(r => r.round));
        const recentSchemes = ctx.network.nodes
          .filter(n => recentTurnNumbers.has(n.turn_number) && n.argumentation_scheme)
          .map(n => n.argumentation_scheme!);
        const allSchemes = ctx.network.nodes
          .filter(n => n.argumentation_scheme)
          .map(n => n.argumentation_scheme!);
        // Group recent schemes by turn for bigram diversity
        const byTurn = new Map<number, string[]>();
        for (const n of ctx.network.nodes) {
          if (recentTurnNumbers.has(n.turn_number) && n.argumentation_scheme) {
            const list = byTurn.get(n.turn_number) ?? [];
            list.push(n.argumentation_scheme);
            byTurn.set(n.turn_number, list);
          }
        }
        return computeSchemeStagnationCombined(recentSchemes, allSchemes, [...byTurn.values()]);
      },
    },
    {
      id: 'process_reward_trend',
      weight: w.argumentative_saturation.process_reward_trend ?? 0.10,
      enabled: true,
      maturity: 'post-validation' as const,
      compute: (ctx: SignalContext) => {
        // Declining process rewards → higher saturation (debate exhaustion).
        // Uses the last 4 turns. If fewer than 2 data points, returns 0 (no signal).
        const recent = ctx.processRewards.slice(-4);
        if (recent.length < 2) return 0;

        // Simple linear slope over the window
        const n = recent.length;
        const xMean = (n - 1) / 2;
        const yMean = recent.reduce((s, r) => s + r.score, 0) / n;
        let numerator = 0, denominator = 0;
        for (let i = 0; i < n; i++) {
          numerator += (i - xMean) * (recent[i].score - yMean);
          denominator += (i - xMean) ** 2;
        }
        const slope = denominator > 0 ? numerator / denominator : 0;

        // Negative slope (declining rewards) → saturation signal ∈ (0, 1]
        // Positive slope (improving rewards) → 0 (no saturation pressure)
        return slope < 0 ? Math.min(1, Math.abs(slope) * 4) : 0;
      },
    },
    {
      id: 'topic_coherence',
      weight: w.argumentative_saturation.topic_coherence ?? 0.08,
      enabled: true,
      maturity: 'post-validation' as const,
      compute: (ctx: SignalContext) => {
        // Mean embedding similarity of recent claims to crux centroid.
        // Low coherence → high signal (debate has drifted from core disagreements).
        const recentRounds = ctx.transcript.lastNRounds(2);
        const recentTurnNumbers = new Set(recentRounds.map(r => r.round));
        const recentClaims = ctx.network.nodes.filter(n =>
          recentTurnNumbers.has(n.turn_number) && n.embedding,
        );
        if (recentClaims.length === 0) return 0;

        // Crux centroid: mean embedding of crux-identified nodes
        const cruxEmbeddings = (ctx.phase.cruxNodes ?? [])
          .map(c => ctx.network.nodes.find(n => n.id === c.id)?.embedding)
          .filter((e): e is number[] => !!e);
        if (cruxEmbeddings.length === 0) return 0;

        const centroid = meanEmbedding(cruxEmbeddings);
        const similarities = recentClaims.map(c => cosineSimilarity(c.embedding!, centroid));
        const meanSim = similarities.reduce((a, b) => a + b, 0) / similarities.length;

        // Invert: high coherence (focused) → low signal, low coherence (drift) → high signal
        return 1 - Math.max(0, Math.min(1, meanSim));
      },
    },
  ];
}

// ── Embedding helpers (topic coherence) ────────────────────

function meanEmbedding(embeddings: number[][]): number[] {
  const dim = embeddings[0].length;
  const result = new Array(dim).fill(0) as number[];
  for (const emb of embeddings) {
    for (let i = 0; i < dim; i++) result[i] += emb[i];
  }
  return result.map(v => v / embeddings.length);
}

import { cosineSimilarity } from '../embeddings/similarity.js';

// ── Composite Scores ────────────────────────────────────────

export function computeSaturationScore(signals: Signal[], ctx: SignalContext, coldStart: boolean): number {
  if (coldStart) return 0.5;

  let score = 0;
  for (const signal of signals) {
    if (!signal.enabled) continue;
    const value = Math.max(0, Math.min(1, signal.compute(ctx)));
    score += signal.weight * value;
  }
  return Math.max(0, Math.min(1, score));
}

export function computeConvergenceScore(ctx: SignalContext, coldStart: boolean): number {
  if (coldStart) return 0.5;
  const w = loadProvisionalWeights();

  // QBAF agreement density: cross-POV support edges in last 2 rounds
  const recentRounds = ctx.transcript.lastNRounds(2);
  const recentTurnNumbers = new Set(recentRounds.map(r => r.round));
  const recentSupportEdges = ctx.network.edges.filter(e => {
    const sourceNode = ctx.network.nodes.find(n => n.id === e.source);
    const targetNode = ctx.network.nodes.find(n => n.id === e.target);
    if (!sourceNode || !targetNode) return false;
    return e.type === 'supports'
      && effectiveCamp(sourceNode) !== effectiveCamp(targetNode)
      && (recentTurnNumbers.has(sourceNode.turn_number) || recentTurnNumbers.has(targetNode.turn_number));
  });

  let qbafAgreementDensity = 0;
  for (const edge of recentSupportEdges) {
    const sourceNode = ctx.network.nodes.find(n => n.id === edge.source);
    const targetNode = ctx.network.nodes.find(n => n.id === edge.target);
    const sourceGrounding = sourceNode?.taxonomy_refs.some(r => r.relevance === 'high') ? 1.0 : 0.5;
    const targetGrounding = targetNode?.taxonomy_refs.some(r => r.relevance === 'high') ? 1.0 : 0.5;
    qbafAgreementDensity += (sourceGrounding + targetGrounding) / 2;
  }
  qbafAgreementDensity = Math.min(1, qbafAgreementDensity / Math.max(1, ctx.transcript.activePovsCount));

  // Position stability
  const positionStability = 1 - ctx.convergenceSignals.position_drift.drift;

  // Irreducible disagreement ratio
  const recentCrossPovEdges = ctx.network.edges.filter(e => {
    const sn = ctx.network.nodes.find(n => n.id === e.source);
    const tn = ctx.network.nodes.find(n => n.id === e.target);
    return sn && tn && effectiveCamp(sn) !== effectiveCamp(tn)
      && (recentTurnNumbers.has(sn.turn_number) || recentTurnNumbers.has(tn.turn_number));
  });
  const strongAttackEdges = recentCrossPovEdges.filter(e => {
    if (e.type !== 'attacks') return false;
    const sn = ctx.network.nodes.find(n => n.id === e.source);
    const tn = ctx.network.nodes.find(n => n.id === e.target);
    return sn && tn && (sn.computed_strength ?? 0) > 0.6 && (tn.computed_strength ?? 0) > 0.6;
  });
  const irreducibleRatio = recentCrossPovEdges.length > 0
    ? strongAttackEdges.length / recentCrossPovEdges.length
    : 0;

  // Synthesis pragmatic signal
  const recentTexts = recentRounds.map(r => r.text);
  const allTexts = ctx.transcript.lastNRounds(999).map(r => r.text);
  const concludingPragmatic = computeConcludingPragmaticSignal(recentTexts, allTexts);

  // Crux resolution ratio: proportion of tracked cruxes genuinely adjudicated (resolved or
  // irreducible). `undecided` (t/1676) is terminal but was NOT adjudicated — deliberately
  // excluded here so a cap-terminated / never-cross-engaged crux does not inflate convergence
  // (the R-2 false-convergence distortion this verdict exists to prevent).
  const cruxResolution = ctx.phase.cruxResolution;
  const cruxResolutionRatio = cruxResolution.length > 0
    ? cruxResolution.filter(c => c.state === 'resolved' || c.state === 'irreducible').length / cruxResolution.length
    : 0.5;

  return Math.max(0, Math.min(1,
    w.convergence.qbaf_agreement_density * qbafAgreementDensity
    + w.convergence.position_stability * Math.max(0, positionStability)
    + w.convergence.irreducible_disagreement_ratio * irreducibleRatio
    + w.convergence.concluding_pragmatic_signal * concludingPragmatic
    + (w.convergence.crux_resolution_ratio ?? 0) * cruxResolutionRatio
  ));
}

// ── Crux Detection ──────────────────────────────────────────

export function detectCruxNodes(
  nodes: ReadonlyArray<SignalContext['network']['nodes'][0]>,
  edges: ReadonlyArray<SignalContext['network']['edges'][0]>,
): { id: string; crossPovAttackCount: number; computedStrength: number }[] {
  const w = loadProvisionalWeights();
  const cd = w.crux_detection ?? { min_base_strength: 0.3, min_cross_pov_attackers: 1, min_total_cross_pov_edges: 1 };

  // P5: O(N+E) via pre-built indexes instead of O(N*E) nested scans
  const nodeById = new Map<string, SignalContext['network']['nodes'][0]>();
  for (const n of nodes) nodeById.set(n.id, n);

  const attacksByTarget = new Map<string, string[]>();
  for (const e of edges) {
    if (e.type === 'attacks') {
      let arr = attacksByTarget.get(e.target);
      if (!arr) { arr = []; attacksByTarget.set(e.target, arr); }
      arr.push(e.source);
    }
  }

  const cruxes: { id: string; crossPovAttackCount: number; computedStrength: number }[] = [];
  for (const node of nodes) {
    // Filter by base_strength (not computed_strength — QBAF reduces strength under attack,
    // which would exclude the most contested nodes, the exact opposite of what we want)
    const baseStr = node.base_strength ?? node.computed_strength ?? 0.5;
    if (baseStr < cd.min_base_strength) continue;

    const sources = attacksByTarget.get(node.id);
    if (!sources) continue;

    // Count cross-POV attackers (different speaker than node owner)
    const crossPovSources: string[] = [];
    const attackerSpeakers = new Set<string>();
    for (const srcId of sources) {
      const src = nodeById.get(srcId);
      if (src?.speaker && src.speaker !== node.speaker) {
        crossPovSources.push(srcId);
        attackerSpeakers.add(src.speaker);
      }
    }

    if (attackerSpeakers.size >= cd.min_cross_pov_attackers && crossPovSources.length >= cd.min_total_cross_pov_edges) {
      cruxes.push({ id: node.id, crossPovAttackCount: attackerSpeakers.size, computedStrength: node.computed_strength ?? baseStr });
    }
  }

  return cruxes;
}

// ── Predicate Evaluation ────────────────────────────────────

export function evaluatePhaseTransition(
  state: PhaseState,
  ctx: SignalContext,
  signals: Signal[],
  config: PhaseTransitionConfig,
  healthScore?: { value: number; consecutive_decline: number },
): PredicateResult {
  const w = loadProvisionalWeights();
  const rawPb = { ...w.phase_bounds };
  // Apply per-session overrides from user config
  const ov = config.phaseBoundsOverride;
  if (ov?.maxConfrontationRounds != null) rawPb.max_confrontation_rounds = ov.maxConfrontationRounds;
  if (ov?.maxArgumentationRounds != null) rawPb.max_argumentation_rounds = ov.maxArgumentationRounds;
  if (ov?.maxConcludingRounds != null) rawPb.max_concluding_rounds = ov.maxConcludingRounds;
  // Phase bounds are expressed in "rounds" (all speakers get one turn).
  // Scale by active debater count so each speaker gets a full turn per round.
  const s = Math.max(1, ctx.transcript.activePovsCount);
  const pb = {
    ...rawPb,
    min_confrontation_rounds: Math.min(rawPb.min_confrontation_rounds, rawPb.max_confrontation_rounds) * s,
    max_confrontation_rounds: rawPb.max_confrontation_rounds * s,
    min_argumentation_rounds: Math.min(rawPb.min_argumentation_rounds, rawPb.max_argumentation_rounds) * s,
    max_argumentation_rounds: rawPb.max_argumentation_rounds * s,
    min_concluding_rounds: Math.min(rawPb.min_concluding_rounds, rawPb.max_concluding_rounds) * s,
    max_concluding_rounds: rawPb.max_concluding_rounds * s,
  };
  const coldStart = state.rounds_in_phase < (
    state.current_phase === 'confrontation' ? pb.min_confrontation_rounds
    : state.current_phase === 'argumentation' ? pb.min_argumentation_rounds
    : pb.min_concluding_rounds
  );

  // Global: early termination
  if (config.allowEarlyTermination && healthScore) {
    if (healthScore.value < 0.10) {
      return { action: 'terminate', reason: 'Catastrophic health collapse (< 0.10)', veto_active: false, force_active: true, confidence_deferred: false, components: { health: healthScore.value } };
    }
    if (healthScore.value < 0.20 && healthScore.consecutive_decline >= 3) {
      return { action: 'terminate', reason: 'Sustained health decline (< 0.20 for 3 rounds)', veto_active: false, force_active: true, confidence_deferred: false, components: { health: healthScore.value, consecutive_decline: healthScore.consecutive_decline } };
    }
  }

  // Global: hard API budget
  const hardCeiling = config.maxTotalRounds * w.budget.hard_multiplier;
  if (state.api_calls_used >= hardCeiling) {
    return { action: 'terminate', reason: `API hard ceiling hit (${state.api_calls_used} >= ${hardCeiling})`, veto_active: false, force_active: true, confidence_deferred: false, components: { api_calls: state.api_calls_used, ceiling: hardCeiling } };
  }

  // Global: network hard cap
  if (needsHardCap(ctx.network.nodeCount, w.network.hard_cap) && state.current_phase !== 'concluding') {
    return { action: 'force_transition', new_phase: 'concluding', reason: `Network hard cap (${ctx.network.nodeCount} >= ${w.network.hard_cap})`, veto_active: false, force_active: true, confidence_deferred: false, components: { network_size: ctx.network.nodeCount } };
  }

  // Global: maxTotalRounds hard cap — safety net when per-phase signals don't converge.
  // When phaseBoundsOverride is active, effectiveRoundCap scales up so the cap is never
  // hit during normal bounded progression (t/3882). maxTurnCeiling adds min_concluding
  // headroom so a forced concluding phase can always finish its minimum (t/3936).
  const activeCap = effectiveRoundCap(config, s);
  const ceiling = maxTurnCeiling(config, s);
  if (state.total_rounds_elapsed >= activeCap) {
    if (state.current_phase === 'concluding') {
      if (state.rounds_in_phase >= pb.min_concluding_rounds ||
          state.total_rounds_elapsed >= ceiling) {
        return { action: 'terminate', reason: `Max total rounds (${state.total_rounds_elapsed} >= ${activeCap})`, veto_active: false, force_active: true, confidence_deferred: false, components: { total_rounds: state.total_rounds_elapsed, max: activeCap } };
      }
      // Already concluding — do NOT force_transition (resets rounds_in_phase → infinite loop).
      // Fall through to normal concluding evaluation below.
    } else {
      // Cap reached before concluding — force transition rather than terminate (t/3882 regression fix).
      return { action: 'force_transition', new_phase: 'concluding', reason: `Max total rounds (${state.total_rounds_elapsed} >= ${activeCap}) — forcing concluding phase`, veto_active: false, force_active: true, confidence_deferred: false, components: { total_rounds: state.total_rounds_elapsed, max: activeCap } };
    }
  }

  // Confidence gating (with escalation)
  const extractionConf = computeExtractionConfidence(
    ctx.extraction.lastRoundStatus,
    ctx.extraction.lastRoundClaimsAccepted,
    ctx.extraction.lastRoundCategoryValidityRatio,
  );
  const satScore = computeSaturationScore(signals, ctx, coldStart);
  const convScore = computeConvergenceScore(ctx, coldStart);
  const activeScore = state.current_phase === 'concluding' ? convScore : satScore;
  const stabilityConf = computeStabilityConfidence(
    activeScore,
    ctx.priorSignals.movingAverage(state.current_phase === 'concluding' ? '_convergence_score' : '_argumentative_saturation_score', 3),
    state.rounds_in_phase,
  );

  const confState = state.confidence_state ?? initConfidenceState();
  const { shouldDefer, diagnostics: confDiag } = evaluateConfidenceGate(extractionConf, stabilityConf, confState);

  if (shouldDefer && !coldStart) {
    if (confDiag.escalated) {
      console.warn(`[confidence-escalation] Floor lowered from ${DEFAULT_CONFIDENCE_FLOOR} to ${confDiag.effective_floor} after ${confDiag.consecutive_deferrals} consecutive deferrals`);
    }
    return {
      action: 'stay', reason: `Confidence deferred (${confDiag.global_conf.toFixed(2)} < ${confDiag.effective_floor.toFixed(2)})`,
      veto_active: false, force_active: false, confidence_deferred: true,
      components: { extraction_conf: extractionConf, stability_conf: stabilityConf, global_conf: confDiag.global_conf, effective_floor: confDiag.effective_floor, consecutive_deferrals: confDiag.consecutive_deferrals },
    };
  }

  // Anti-sycophancy: block premature transitions when uncertainty is high
  // but superficial agreement masks genuine disagreement (t/26)
  if (!coldStart && state.current_phase !== 'concluding') {
    const uncertainty = computeUncertaintyMetric(
      ctx.network.nodes,
      ctx.network.edges,
      ctx.convergenceSignals,
      state.current_phase,
    );
    if (uncertainty.collapse_warning) {
      return {
        action: 'stay',
        reason: `Anti-sycophancy hold: uncertainty=${uncertainty.composite.toFixed(2)} with superficial agreement (intra=${uncertainty.intra_agent.toFixed(2)}, inter=${uncertainty.inter_agent.toFixed(2)}, system=${uncertainty.system_level.toFixed(2)})`,
        veto_active: true, force_active: false, confidence_deferred: false,
        components: {
          uncertainty_composite: uncertainty.composite,
          uncertainty_intra: uncertainty.intra_agent,
          uncertainty_inter: uncertainty.inter_agent,
          uncertainty_system: uncertainty.system_level,
        },
      };
    }
  }

  // Phase-specific predicates
  switch (state.current_phase) {
    case 'confrontation':
      return evaluateThesisExit(state, ctx, signals, pb, s, coldStart, satScore);
    case 'argumentation':
      return evaluateExplorationExit(state, ctx, signals, config, w, pb, s, coldStart, satScore);
    case 'concluding':
      return evaluateConcludingExit(state, ctx, config, w, pb, s, coldStart, convScore);
    default:
      return { action: 'stay', reason: `Phase ${state.current_phase} does not support transitions`, veto_active: false, force_active: false, confidence_deferred: false, components: {} };
  }
}

function evaluateThesisExit(
  state: PhaseState, ctx: SignalContext, _signals: Signal[],
  pb: Record<string, number>, s: number, coldStart: boolean, _satScore: number,
): PredicateResult {
  const components: Record<string, number> = { rounds_in_phase: state.rounds_in_phase };

  // Hard cap (unconditional — overrides cold start)
  if (state.rounds_in_phase >= pb.max_confrontation_rounds) {
    return { action: 'transition', new_phase: 'argumentation', reason: `Max thesis turns (${pb.max_confrontation_rounds / s} rounds × ${s} speakers)`, veto_active: false, force_active: true, confidence_deferred: false, components };
  }

  if (coldStart) {
    return { action: 'stay', reason: `Cold start (turn ${state.rounds_in_phase} < min ${pb.min_confrontation_rounds})`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  // Must have all POVs responded
  if (!ctx.phase.allPovsResponded) {
    components.all_povs_responded = 0;
    return { action: 'stay', reason: 'Not all POVs have responded', veto_active: false, force_active: false, confidence_deferred: false, components };
  }
  components.all_povs_responded = 1;

  // Claim rate declining OR crux identified
  const cruxFound = ctx.phase.cruxNodes.length > 0;
  components.crux_found = cruxFound ? 1 : 0;

  // Claim rate: compare last round's new nodes vs peak
  const recentRounds = ctx.transcript.lastNRounds(2);
  const claimsThisRound = recentRounds.length > 0 ? recentRounds[recentRounds.length - 1].claims_accepted : 0;
  const peakClaims = ctx.priorSignals.get('_peak_claims_per_round', 0) ?? claimsThisRound;
  const claimRateRatio = peakClaims > 0 ? claimsThisRound / peakClaims : 1;
  const claimRateDeclining = claimRateRatio <= 0.3 && peakClaims > 2;
  components.claim_rate_ratio = claimRateRatio;

  if (claimRateDeclining || cruxFound) {
    let reason: string;
    if (cruxFound) {
      const cruxDetails = ctx.phase.cruxNodes.map(c => {
        return `${c.id} (strength: ${c.computedStrength.toFixed(2)}, cross-POV attacks: ${c.crossPovAttackCount})`;
      });
      reason = `Crux identified — ${cruxDetails.join('; ')}`;
    } else {
      reason = `Claim rate declining (${claimRateRatio.toFixed(2)} of peak)`;
    }
    return {
      action: 'transition', new_phase: 'argumentation',
      reason, veto_active: false, force_active: false, confidence_deferred: false, components,
    };
  }

  return { action: 'stay', reason: 'Thesis-antithesis continues', veto_active: false, force_active: false, confidence_deferred: false, components };
}

function evaluateExplorationExit(
  state: PhaseState, ctx: SignalContext, _signals: Signal[],
  config: PhaseTransitionConfig, w: ProvisionalWeights,
  pb: Record<string, number>, s: number, coldStart: boolean, satScore: number,
): PredicateResult {
  const components: Record<string, number> = {
    rounds_in_phase: state.rounds_in_phase,
    argumentative_saturation_score: satScore,
    threshold: state.argumentation_exit_threshold,
  };

  // Hard cap (unconditional — overrides cold start)
  if (state.rounds_in_phase >= pb.max_argumentation_rounds) {
    return { action: 'transition', new_phase: 'concluding', reason: `Max exploration turns (${pb.max_argumentation_rounds / s} rounds × ${s} speakers)`, veto_active: false, force_active: true, confidence_deferred: false, components };
  }

  if (coldStart) {
    return { action: 'stay', reason: `Cold start (turn ${state.rounds_in_phase} < min ${pb.min_argumentation_rounds})`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  const softBudget = config.maxTotalRounds * w.budget.soft_multiplier;
  if (state.api_calls_used >= softBudget) {
    components.api_soft_budget = softBudget;
    return { action: 'transition', new_phase: 'concluding', reason: `API soft budget hit (${state.api_calls_used} >= ${softBudget})`, veto_active: false, force_active: true, confidence_deferred: false, components };
  }

  // "Debate is dead" force — use semantic similarity when available, fallback to lexical
  const lexicalRecycling = ctx.convergenceSignals?.argument_redundancy?.avg_self_overlap ?? 0;
  const semanticRecycling = ctx.convergenceSignals?.argument_redundancy?.semantic_max_similarity;
  const recyclingPressure = semanticRecycling != null ? Math.max(lexicalRecycling, semanticRecycling) : lexicalRecycling;
  const deRatio = ctx.convergenceSignals?.dialectical_engagement?.ratio ?? 0;
  const engagementFatigue = 1 - (deRatio / Math.max(0.01, ctx.priorSignals.get('_peak_engagement_ratio', 0) ?? deRatio));
  components.recycling_pressure = recyclingPressure;
  components.engagement_fatigue = Math.max(0, engagementFatigue);
  if (recyclingPressure > 0.8 && engagementFatigue > 0.8) {
    return { action: 'transition', new_phase: 'concluding', reason: 'Debate is dead (recycling > 0.8 AND fatigue > 0.8)', veto_active: false, force_active: true, confidence_deferred: false, components };
  }

  // Claims dried up (t/2848): every voice has had the minimum rounds (cold start is over) and each of the last
  // `argumentation_dry_turns` debater turns added at most `argumentation_dry_max_new_claims` accepted claims.
  // A turn whose extraction did not finish is not evidence of a dry turn. The hard cap above still bounds the phase.
  const dryTurns = pb.argumentation_dry_turns;
  const dryMax = pb.argumentation_dry_max_new_claims;
  if (dryTurns != null && dryMax != null && dryTurns > 0) {
    const recent = ctx.transcript.lastNRounds(dryTurns);
    if (recent.length >= dryTurns && recent.every(r => r.extraction_status === 'ok' && r.claims_accepted <= dryMax)) {
      components.dry_turns = dryTurns;
      components.dry_max_new_claims = dryMax;
      return { action: 'transition', new_phase: 'concluding', reason: `Claims dried up (last ${dryTurns} turns each added <= ${dryMax} accepted claims)`, veto_active: false, force_active: false, confidence_deferred: false, components };
    }
  }

  // Composite score check
  if (satScore >= state.argumentation_exit_threshold) {
    // Check vetoes
    const freshCrux = ctx.phase.cruxNodes.some(c => {
      const cruxNode = ctx.network.nodes.find(n => n.id === c.id);
      return cruxNode && cruxNode.turn_number === ctx.transcript.currentRound;
    });
    const freshConcession = ctx.convergenceSignals.concession_opportunity.outcome === 'taken';

    const lastVeto = state.veto_history.length > 0 ? state.veto_history[state.veto_history.length - 1] : null;
    const sameVetoLastRound = lastVeto && lastVeto.round === ctx.transcript.currentRound - 1;

    if (freshCrux && !sameVetoLastRound) {
      components.veto_crux = 1;
      return { action: 'stay', reason: 'Veto: fresh crux discovered this round', veto_active: true, force_active: false, confidence_deferred: false, components };
    }
    if (freshConcession && !sameVetoLastRound) {
      components.veto_concession = 1;
      return { action: 'stay', reason: 'Veto: concession made this round', veto_active: true, force_active: false, confidence_deferred: false, components };
    }

    return { action: 'transition', new_phase: 'concluding', reason: `Saturation score ${satScore.toFixed(2)} >= threshold ${state.argumentation_exit_threshold.toFixed(2)}`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  return { action: 'stay', reason: `Saturation ${satScore.toFixed(2)} < threshold ${state.argumentation_exit_threshold.toFixed(2)}`, veto_active: false, force_active: false, confidence_deferred: false, components };
}

function evaluateConcludingExit(
  state: PhaseState, ctx: SignalContext, config: PhaseTransitionConfig,
  w: ProvisionalWeights, pb: Record<string, number>, s: number,
  coldStart: boolean, convScore: number,
): PredicateResult {
  const components: Record<string, number> = {
    rounds_in_phase: state.rounds_in_phase,
    convergence_score: convScore,
    threshold: state.concluding_exit_threshold,
    regression_count: state.regression_count,
  };

  // Hard cap (unconditional — overrides cold start)
  if (state.rounds_in_phase >= pb.max_concluding_rounds) {
    return { action: 'terminate', reason: `Max synthesis turns (${pb.max_concluding_rounds / s} rounds × ${s} speakers)`, veto_active: false, force_active: true, confidence_deferred: false, components };
  }

  // Socratic aporia phase: exit only on hard cap — convergence score and stall logic are
  // inapplicable when the goal is productive irresolution, not consensus.
  if (config.dialecticalStyle === 'socratic') {
    return { action: 'stay', reason: `Aporia phase, turn ${state.rounds_in_phase} — awaiting hard cap`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  if (coldStart) {
    return { action: 'stay', reason: `Cold start (turn ${state.rounds_in_phase} < min ${pb.min_concluding_rounds})`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  // Synthesis stall
  const priorConv = ctx.priorSignals.get('_convergence_score', 1);
  const convDelta = priorConv !== null ? Math.abs(convScore - priorConv) : 1;
  components.convergence_delta = convDelta;
  const synthRecycling = Math.max(
    ctx.convergenceSignals.argument_redundancy.avg_self_overlap,
    ctx.convergenceSignals.argument_redundancy.semantic_max_similarity ?? 0,
  );
  if (convDelta < 0.05 && synthRecycling > 0.5) {
    const priorPriorConv = ctx.priorSignals.get('_convergence_score', 2);
    if (priorPriorConv !== null && Math.abs(convScore - priorPriorConv) < 0.05) {
      return { action: 'terminate', reason: 'Synthesis stall (2 rounds, delta < 0.05, recycling > 0.5)', veto_active: false, force_active: true, confidence_deferred: false, components };
    }
  }

  // Regression check (must be round >= 2 in synthesis)
  // Suppress regression when user capped argumentation rounds — regression returns to
  // argumentation, so it would violate the user's round budget for that phase
  const hasUserOverrides = config.phaseBoundsOverride?.maxArgumentationRounds != null;
  const remainingBudget = config.maxTotalRounds - state.total_rounds_elapsed;
  const minNeededForRegression = pb.min_argumentation_rounds + pb.min_concluding_rounds;
  if (!hasUserOverrides &&
      remainingBudget > minNeededForRegression &&
      state.rounds_in_phase >= 2 &&
      state.regression_count < w.phase_bounds.max_regressions) {
    // Convergence drop
    const convDrop2 = priorConv !== null ? (priorConv - convScore) : 0;
    components.convergence_drop_2r = convDrop2;

    // Novel crux
    const novelCruxes = ctx.phase.cruxNodes.filter(c => {
      const cruxNode = ctx.network.nodes.find(n => n.id === c.id);
      if (!cruxNode || cruxNode.turn_number !== ctx.transcript.currentRound) return false;
      // Check structural novelty against prior clusters
      for (const cluster of ctx.phase.priorCruxClusters) {
        if (cluster.includes(c.id)) return false;
      }
      return true;
    });
    components.novel_cruxes = novelCruxes.length;

    if (convDrop2 > 0.10 || novelCruxes.length > 0) {
      return {
        action: 'regress', new_phase: 'argumentation',
        reason: novelCruxes.length > 0
          ? `Novel crux discovered in synthesis (${novelCruxes.map(c => c.id).join(', ')})`
          : `Convergence drop ${convDrop2.toFixed(2)} > 0.10 over 2 rounds`,
        veto_active: false, force_active: false, confidence_deferred: false, components,
      };
    }
  }

  // Normal exit
  if (convScore >= state.concluding_exit_threshold) {
    return { action: 'transition', reason: `Convergence ${convScore.toFixed(2)} >= threshold ${state.concluding_exit_threshold.toFixed(2)}`, veto_active: false, force_active: false, confidence_deferred: false, components };
  }

  // Soft budget: lower threshold
  const softBudget = config.maxTotalRounds * w.budget.soft_multiplier;
  if (state.api_calls_used >= softBudget) {
    const loweredThreshold = state.concluding_exit_threshold - 0.10;
    if (convScore >= loweredThreshold) {
      components.lowered_threshold = loweredThreshold;
      return { action: 'transition', reason: `Convergence ${convScore.toFixed(2)} >= lowered threshold ${loweredThreshold.toFixed(2)} (soft budget)`, veto_active: false, force_active: false, confidence_deferred: false, components };
    }
  }

  return { action: 'stay', reason: `Convergence ${convScore.toFixed(2)} < threshold ${state.concluding_exit_threshold.toFixed(2)}`, veto_active: false, force_active: false, confidence_deferred: false, components };
}

// ── Phase Transition Application ────────────────────────────

export function applyTransition(state: PhaseState, result: PredicateResult): PhaseState {
  const w = loadProvisionalWeights();
  const next = { ...state };

  switch (result.action) {
    case 'stay':
      return next;
    case 'transition':
    case 'force_transition':
      next.current_phase = result.new_phase ?? 'concluding';
      next.rounds_in_phase = 0;
      next.gc_ran_this_phase = false;
      if (result.veto_active) {
        next.veto_history = [...state.veto_history, { round: state.total_rounds_elapsed, veto_type: result.reason }];
      }
      return next;
    case 'regress':
      next.current_phase = 'argumentation';
      // Skip most cold start: debate already has rich context after regression
      next.rounds_in_phase = 1;
      next.regression_count = state.regression_count + 1;
      const baseThreshold = w.thresholds.argumentation_exit;
      const maxRatcheted = baseThreshold + w.phase_bounds.max_regressions * w.phase_bounds.regression_ratchet;
      next.argumentation_exit_threshold = Math.min(state.argumentation_exit_threshold + w.phase_bounds.regression_ratchet, maxRatcheted);
      next.gc_ran_this_phase = false;
      // Record crux cluster
      const cruxIds = (result.components.novel_cruxes ?? 0) > 0
        ? Object.keys(result.components).filter(k => k.startsWith('crux_'))
        : [];
      if (cruxIds.length > 0) {
        next.prior_crux_clusters = [...state.prior_crux_clusters, cruxIds];
      }
      return next;
    case 'terminate':
      return next;
  }
}

export function advanceRound(state: PhaseState): PhaseState {
  return {
    ...state,
    rounds_in_phase: state.rounds_in_phase + 1,
    total_rounds_elapsed: state.total_rounds_elapsed + 1,
  };
}

// ── Phase Context Generation ────────────────────────────────

export function buildPhaseContext(state: PhaseState, config: PhaseTransitionConfig, satScore: number, convScore: number): PhaseContext {
  const w = loadProvisionalWeights();
  const pb = { ...w.phase_bounds };
  const ov = config.phaseBoundsOverride;
  if (ov?.maxConfrontationRounds != null) pb.max_confrontation_rounds = ov.maxConfrontationRounds;
  if (ov?.maxArgumentationRounds != null) pb.max_argumentation_rounds = ov.maxArgumentationRounds;
  if (ov?.maxConcludingRounds != null) pb.max_concluding_rounds = ov.maxConcludingRounds;

  let timeProgress = 0;
  let scoreProgress = 0;

  switch (state.current_phase) {
    case 'confrontation':
      timeProgress = pb.max_confrontation_rounds > 1 ? (state.rounds_in_phase - 1) / (pb.max_confrontation_rounds - 1) : 0;
      scoreProgress = 0;
      break;
    case 'argumentation':
      timeProgress = pb.max_argumentation_rounds > 1 ? (state.rounds_in_phase - 1) / (pb.max_argumentation_rounds - 1) : 0;
      scoreProgress = state.argumentation_exit_threshold > 0 ? satScore / state.argumentation_exit_threshold : 0;
      break;
    case 'concluding':
      timeProgress = pb.max_concluding_rounds > 1 ? (state.rounds_in_phase - 1) / (pb.max_concluding_rounds - 1) : 0;
      scoreProgress = state.concluding_exit_threshold > 0 ? convScore / state.concluding_exit_threshold : 0;
      break;
  }

  const progress = Math.max(0, Math.min(1, Math.max(timeProgress, scoreProgress)));
  const approaching = progress >= 0.85;

  const rationale = buildPhaseRationale(state, satScore, convScore, config.dialecticalStyle);

  return {
    phase: state.current_phase,
    rationale,
    rounds_in_phase: state.rounds_in_phase,
    phase_progress: progress,
    approaching_transition: approaching,
  };
}

function buildPhaseRationale(state: PhaseState, satScore: number, convScore: number, dialecticalStyle?: DialecticalStyle): string {
  switch (state.current_phase) {
    case 'confrontation':
      return `Thesis-antithesis phase, turn ${state.rounds_in_phase}. Debaters are establishing positions.`;
    case 'argumentation': {
      const pct = (satScore * 100).toFixed(0);
      const threshPct = (state.argumentation_exit_threshold * 100).toFixed(0);
      const regrNote = state.regression_count > 0 ? ` (${state.regression_count} regression${state.regression_count > 1 ? 's' : ''})` : '';
      return `Exploration phase, turn ${state.rounds_in_phase}. Saturation at ${pct}% of ${threshPct}% threshold${regrNote}.`;
    }
    case 'concluding': {
      if (dialecticalStyle === 'socratic') {
        return `Aporia phase, turn ${state.rounds_in_phase}. Articulating productive irresolution and sharpened question.`;
      }
      const pct = (convScore * 100).toFixed(0);
      const threshPct = (state.concluding_exit_threshold * 100).toFixed(0);
      return `Synthesis phase, turn ${state.rounds_in_phase}. Convergence at ${pct}% of ${threshPct}% threshold.`;
    }
    default:
      return `Phase ${state.current_phase}, turn ${state.rounds_in_phase}.`;
  }
}

// ── Telemetry ───────────────────────────────────────────────

export function buildSignalTelemetry(
  state: PhaseState, ctx: SignalContext, signals: Signal[],
  result: PredicateResult, phaseProgress: number, elapsedMs: number,
): SignalTelemetryRecord {
  const signalValues: Record<string, number> = {};
  for (const signal of signals) {
    if (!signal.enabled) continue;
    try {
      signalValues[signal.id] = Math.max(0, Math.min(1, signal.compute(ctx)));
    } catch {
      signalValues[signal.id] = -1;
    }
  }

  const extractionConf = computeExtractionConfidence(
    ctx.extraction.lastRoundStatus, ctx.extraction.lastRoundClaimsAccepted, ctx.extraction.lastRoundCategoryValidityRatio,
  );
  const satScore = computeSaturationScore(signals, ctx, false);
  const convScore = computeConvergenceScore(ctx, false);
  const stabilityConf = computeStabilityConfidence(satScore, null, state.rounds_in_phase);
  const globalConf = computeGlobalConfidence(extractionConf, stabilityConf);

  return {
    round: state.total_rounds_elapsed,
    phase: state.current_phase,
    signals: signalValues,
    composite: {
      argumentative_saturation_score: state.current_phase !== 'concluding' ? satScore : null,
      convergence_score: convScore,
    },
    confidence: { extraction: extractionConf, stability: stabilityConf, global: globalConf },
    predicate_result: result,
    phase_progress: phaseProgress,
    regression_pressure: state.regression_count / (loadProvisionalWeights().phase_bounds.max_regressions || 2),
    human_override: null,
    network_size: ctx.network.nodeCount,
    elapsed_ms: elapsedMs,
  };
}

// ── Diagnostics ─────────────────────────────────────────────

export function initAdaptiveDiagnostics(): AdaptiveStagingDiagnostics {
  return {
    enabled: true,
    phases: [],
    regressions: [],
    total_predicate_evaluations: 0,
    confidence_deferrals: 0,
    vetoes_fired: 0,
    forces_fired: 0,
    human_overrides: [],
    network_size_peak: 0,
    gc_events: [],
    signal_telemetry: [],
  };
}

// ── Session Selectors ────────────────────────────────────────

/**
 * Read the current debate phase from a session.
 * Authoritative source is adaptive_staging.phase_state.current_phase (t/3761).
 * Falls back to the legacy sibling field written by the renderer for old sessions,
 * emitting a WARN so the fallback path is never silent.
 */
export function getCurrentPhase(session: DebateSession): DebatePhase | null {
  if (session.adaptive_staging?.phase_state?.current_phase) {
    return session.adaptive_staging.phase_state.current_phase;
  }
  const legacySibling = (session.adaptive_staging as Record<string, unknown> | undefined)?.['current_phase'] as DebatePhase | undefined;
  if (legacySibling) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-engine',
      level: 'warn',
      message: 'getCurrentPhase: phase_state absent — falling back to legacy sibling current_phase (legacy session)',
      data: { current_phase: legacySibling },
    });
    return legacySibling;
  }
  return null;
}
