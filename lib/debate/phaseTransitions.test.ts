// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadProvisionalWeights,
  resetWeightsCache,
  initPhaseState,
  validatePhaseState,
  validateAdaptiveConfig,
  effectiveRoundCap,
  maxTurnCeiling,
  buildSignalRegistry,
  computeSaturationScore,
  computeConvergenceScore,
  detectCruxNodes,
  evaluatePhaseTransition,
  applyTransition,
  advanceRound,
  buildPhaseContext,
  buildSignalTelemetry,
  initAdaptiveDiagnostics,
} from './phaseTransitions.js';
import type {
  PhaseState,
  PhaseTransitionConfig,
  SignalContext,
  Signal,
  PredicateResult,
  DebatePhase,
} from './types.js';

// ── Helpers ───────────────────────────────────────────────

function makeConfig(overrides: Partial<PhaseTransitionConfig> = {}): PhaseTransitionConfig {
  return {
    useAdaptiveStaging: true,
    maxTotalRounds: 12,
    pacing: 'moderate',
    dialecticalStyle: 'deliberative',
    argumentationExitThreshold: 0.72,
    concludingExitThreshold: 0.70,
    allowEarlyTermination: true,
    ...overrides,
  };
}

function makePhaseState(overrides: Partial<PhaseState> = {}): PhaseState {
  return {
    current_phase: 'argumentation',
    rounds_in_phase: 7,  // past min_argumentation_rounds (2 × 3 speakers = 6)
    total_rounds_elapsed: 10,
    regression_count: 0,
    argumentation_exit_threshold: 0.72,
    concluding_exit_threshold: 0.70,
    prior_crux_clusters: [],
    veto_history: [],
    gc_ran_this_phase: false,
    api_calls_used: 0,
    ...overrides,
  };
}

function makeSignalContext(overrides: Partial<SignalContext> = {}): SignalContext {
  const defaults: SignalContext = {
    network: {
      nodes: [],
      edges: [],
      nodeCount: 10,
    },
    transcript: {
      currentRound: 5,
      roundsInPhase: 3,
      activePovsCount: 3,
      lastNRounds: (_n: number) => [
        {
          round: 4, speaker: 'accelerationist', text: 'We should accelerate.',
          extraction_status: 'ok', claims_accepted: 3, claims_rejected: 1,
          category_validity_ratio: 0.9,
        },
        {
          round: 5, speaker: 'safetyist', text: 'Safety must come first.',
          extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0,
          category_validity_ratio: 1.0,
        },
      ],
    },
    priorSignals: {
      get: (_signalId: string, _roundsBack: number) => 0.5,
      // Return null to bypass stability confidence gating (returns 1.0 when null)
      movingAverage: (_signalId: string, _window: number) => null,
    },
    convergenceSignals: {
      argument_redundancy: { avg_self_overlap: 0.2, semantic_max_similarity: 0.3 },
      dialectical_engagement: { ratio: 0.8 },
      position_drift: { drift: 0.2 },
      concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
    },
    processRewards: [],
    phase: {
      current: 'argumentation',
      allPovsResponded: true,
      cruxNodes: [],
      cruxResolution: [],
      priorCruxClusters: [],
      regressionCount: 0,
      argumentationExitThreshold: 0.72,
      concludingExitThreshold: 0.70,
    },
    extraction: {
      lastRoundStatus: 'ok',
      lastRoundClaimsAccepted: 2,
      lastRoundCategoryValidityRatio: 1.0,
    },
  };

  // Deep merge for nested overrides
  const merged = { ...defaults };
  if (overrides.network) merged.network = { ...defaults.network, ...overrides.network };
  if (overrides.transcript) merged.transcript = { ...defaults.transcript, ...overrides.transcript };
  if (overrides.priorSignals) merged.priorSignals = { ...defaults.priorSignals, ...overrides.priorSignals };
  if (overrides.convergenceSignals) merged.convergenceSignals = { ...defaults.convergenceSignals, ...overrides.convergenceSignals };
  if (overrides.processRewards) merged.processRewards = overrides.processRewards;
  if (overrides.phase) merged.phase = { ...defaults.phase, ...overrides.phase };
  if (overrides.extraction) merged.extraction = { ...defaults.extraction, ...overrides.extraction };
  return merged;
}

function makeNode(id: string, speaker: string, turn: number, strength = 0.7, overrides: Record<string, unknown> = {}) {
  return {
    id,
    speaker,
    computed_strength: strength,
    taxonomy_refs: [] as { node_id: string; relevance: string }[],
    turn_number: turn,
    ...overrides,
  };
}

function makeEdge(id: string, source: string, target: string, type: 'supports' | 'attacks', weight = 0.5) {
  return { id, source, target, type, weight };
}

// ── loadProvisionalWeights / resetWeightsCache ─────────────

describe('loadProvisionalWeights', () => {
  beforeEach(() => resetWeightsCache());

  it('returns hardcoded fallback with schema_version 1', () => {
    const w = loadProvisionalWeights();
    expect(w.schema_version).toBe(1);
  });

  it('returns consistent weights across calls (caching)', () => {
    const w1 = loadProvisionalWeights();
    const w2 = loadProvisionalWeights();
    expect(w1).toBe(w2); // same object reference
  });

  it('saturation weights sum to 1.0', () => {
    const w = loadProvisionalWeights();
    const sum = Object.values(w.argumentative_saturation).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it('convergence weights sum to 1.0', () => {
    const w = loadProvisionalWeights();
    const sum = Object.values(w.convergence).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it('has all three pacing presets', () => {
    const w = loadProvisionalWeights();
    expect(w.pacing_presets).toHaveProperty('tight');
    expect(w.pacing_presets).toHaveProperty('moderate');
    expect(w.pacing_presets).toHaveProperty('thorough');
  });
});

describe('resetWeightsCache', () => {
  it('forces a fresh load on next call', () => {
    const w1 = loadProvisionalWeights();
    resetWeightsCache();
    const w2 = loadProvisionalWeights();
    expect(w1).not.toBe(w2); // different object references
    expect(w1).toEqual(w2); // but same content
  });
});

// ── initPhaseState ──────────────────────────────────────────

describe('initPhaseState', () => {
  beforeEach(() => resetWeightsCache());

  it('starts in confrontation with zero counters', () => {
    const state = initPhaseState(makeConfig());
    expect(state.current_phase).toBe('confrontation');
    expect(state.rounds_in_phase).toBe(0);
    expect(state.total_rounds_elapsed).toBe(0);
    expect(state.regression_count).toBe(0);
    expect(state.api_calls_used).toBe(0);
  });

  it('uses config thresholds when provided', () => {
    const state = initPhaseState(makeConfig({ argumentationExitThreshold: 0.80, concludingExitThreshold: 0.90 }));
    expect(state.argumentation_exit_threshold).toBe(0.80);
    expect(state.concluding_exit_threshold).toBe(0.90);
  });

  it('falls back to pacing preset when thresholds are absent', () => {
    const state = initPhaseState(makeConfig({
      argumentationExitThreshold: undefined as unknown as number,
      concludingExitThreshold: undefined as unknown as number,
      pacing: 'tight',
    }));
    const w = loadProvisionalWeights();
    expect(state.argumentation_exit_threshold).toBe(w.pacing_presets.tight.argumentationExit);
    expect(state.concluding_exit_threshold).toBe(w.pacing_presets.tight.concludingExit);
  });

  it('falls back to moderate when pacing preset is unknown', () => {
    const state = initPhaseState(makeConfig({ pacing: 'unknown' as 'moderate' }));
    const w = loadProvisionalWeights();
    expect(state.argumentation_exit_threshold).toBe(w.pacing_presets.moderate.argumentationExit);
  });

  it('initializes empty veto_history and prior_crux_clusters', () => {
    const state = initPhaseState(makeConfig());
    expect(state.veto_history).toEqual([]);
    expect(state.prior_crux_clusters).toEqual([]);
  });
});

// ── validatePhaseState ──────────────────────────────────────

describe('validatePhaseState', () => {
  beforeEach(() => resetWeightsCache());

  it('accepts a valid state', () => {
    const result = validatePhaseState(makePhaseState());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects invalid phase name', () => {
    const result = validatePhaseState(makePhaseState({ current_phase: 'invalid' as DebatePhase }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('Invalid phase'))).toBe(true);
  });

  it('rejects negative rounds_in_phase', () => {
    const result = validatePhaseState(makePhaseState({ rounds_in_phase: -1 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('rounds_in_phase'))).toBe(true);
  });

  it('rejects non-integer rounds_in_phase', () => {
    const result = validatePhaseState(makePhaseState({ rounds_in_phase: 2.5 }));
    expect(result.valid).toBe(false);
  });

  it('rejects regression count exceeding max', () => {
    const w = loadProvisionalWeights();
    const result = validatePhaseState(makePhaseState({ regression_count: w.phase_bounds.max_regressions + 1 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('Regression count'))).toBe(true);
  });

  it('rejects exploration threshold below baseline', () => {
    const result = validatePhaseState(makePhaseState({ argumentation_exit_threshold: 0.10 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('Exploration threshold'))).toBe(true);
  });

  it('accumulates multiple errors', () => {
    const result = validatePhaseState(makePhaseState({
      current_phase: 'invalid' as DebatePhase,
      rounds_in_phase: -1,
    }));
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });
});

// ── validateAdaptiveConfig ──────────────────────────────────

describe('validateAdaptiveConfig', () => {
  it('accepts valid config', () => {
    const result = validateAdaptiveConfig(makeConfig());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects argumentationExitThreshold > 0.95', () => {
    const result = validateAdaptiveConfig(makeConfig({ argumentationExitThreshold: 0.96 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('argumentationExitThreshold'))).toBe(true);
  });

  it('rejects concludingExitThreshold < 0.30', () => {
    const result = validateAdaptiveConfig(makeConfig({ concludingExitThreshold: 0.29 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('concludingExitThreshold'))).toBe(true);
  });

  it('rejects maxTotalRounds below Σ(phase minimums) (t/3882)', () => {
    // Σ minimums = min_conf(1) + min_arg(2) + min_concl(1) = 4; floor is derived not hardcoded
    const result = validateAdaptiveConfig(makeConfig({ maxTotalRounds: 2 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('below minimum phase sequence'))).toBe(true);
  });

  it('warns for maxTotalRounds > 20', () => {
    const result = validateAdaptiveConfig(makeConfig({ maxTotalRounds: 25 }));
    expect(result.valid).toBe(true);
    expect(result.warnings.some(w => w.includes('maxTotalRounds > 20'))).toBe(true);
  });

  it('warns for tight pacing with integrative style', () => {
    const result = validateAdaptiveConfig(makeConfig({ pacing: 'tight', dialecticalStyle: 'integrative' }));
    expect(result.valid).toBe(true);
    expect(result.warnings.some(w => w.includes('tight pacing'))).toBe(true);
  });
});

// ── effectiveRoundCap / maxTurnCeiling (t/3936) ─────────────

describe('effectiveRoundCap / maxTurnCeiling', () => {
  beforeEach(() => resetWeightsCache());

  it('effectiveRoundCap with no override equals maxTotalRounds', () => {
    const config = makeConfig({ maxTotalRounds: 12 });
    expect(effectiveRoundCap(config, 3)).toBe(12);
  });

  it('effectiveRoundCap TIGHT override (1/1/1), 3 speakers = 9', () => {
    const config = makeConfig({
      maxTotalRounds: 3,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 },
    });
    expect(effectiveRoundCap(config, 3)).toBe(9);
  });

  it('effectiveRoundCap MODERATE override (1/3/1), 3 speakers = 15', () => {
    const config = makeConfig({
      maxTotalRounds: 10,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 3, maxConcludingRounds: 1 },
    });
    expect(effectiveRoundCap(config, 3)).toBe(15);
  });

  it('effectiveRoundCap THOROUGH override (2/4/2), 3 speakers = 24', () => {
    const config = makeConfig({
      maxTotalRounds: 8,
      phaseBoundsOverride: { maxConfrontationRounds: 2, maxArgumentationRounds: 4, maxConcludingRounds: 2 },
    });
    expect(effectiveRoundCap(config, 3)).toBe(24);
  });

  it('maxTurnCeiling = effectiveRoundCap + min_concluding×speakers (TIGHT/3 = 12)', () => {
    // effectiveRoundCap=9, min_concluding=min(1,1)×3=3, ceiling=12
    const config = makeConfig({
      maxTotalRounds: 3,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 },
    });
    expect(maxTurnCeiling(config, 3)).toBe(12);
  });

  it('engine activeCap matches effectiveRoundCap (no override, 3 speakers)', () => {
    const config = makeConfig({ maxTotalRounds: 12 });
    // At total_rounds=12 in argumentation → force_transition (cap hit)
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 9, total_rounds_elapsed: 12 });
    const ctx = makeSignalContext();
    const result = evaluatePhaseTransition(state, ctx, [], config);
    expect(result.action).toBe('force_transition');
    expect(result.new_phase).toBe('concluding');
  });

  it('validateAdaptiveConfig TIGHT/3 speakers passes floor check', () => {
    // effectiveRoundCap(TIGHT,3)=9, scaledFloor=(1+1+1)×3=9 → valid
    const config = makeConfig({
      maxTotalRounds: 3,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 },
    });
    const result = validateAdaptiveConfig(config, 3);
    expect(result.valid).toBe(true);
    expect(result.errors.some(e => e.includes('below minimum phase sequence'))).toBe(false);
  });

  it('validateAdaptiveConfig maxTotalRounds=2 with no override fails floor check (t/3936)', () => {
    // effectiveRoundCap=2, scaledFloor=(1+2+1)×1=4 → invalid
    const result = validateAdaptiveConfig(makeConfig({ maxTotalRounds: 2 }), 1);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('below minimum phase sequence'))).toBe(true);
  });

  it('debate forced into concluding at effectiveRoundCap terminates at maxTurnCeiling (t/3936)', () => {
    // TIGHT/3: effectiveRoundCap=9, maxTurnCeiling=12
    const config = makeConfig({
      maxTotalRounds: 3,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 },
    });
    const cap = effectiveRoundCap(config, 3);
    const ceiling = maxTurnCeiling(config, 3);
    expect(cap).toBe(9);
    expect(ceiling).toBe(12);

    // At the cap in argumentation → must force_transition
    const atCapState = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 3, total_rounds_elapsed: cap });
    const ctx = makeSignalContext({ transcript: { activePovsCount: 3, lastNRounds: () => [], currentRound: cap, roundsInPhase: 3 } });
    const forceResult = evaluatePhaseTransition(atCapState, ctx, [], config);
    expect(forceResult.action).toBe('force_transition');
    expect(forceResult.new_phase).toBe('concluding');

    // At the ceiling in concluding (min_concluding turns completed) → must terminate
    const atCeilingState = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 3, total_rounds_elapsed: ceiling });
    const result = evaluatePhaseTransition(atCeilingState, ctx, [], config);
    expect(result.action).toBe('terminate');
    expect(atCeilingState.total_rounds_elapsed).toBe(ceiling);
  });
});

// ── buildSignalRegistry ─────────────────────────────────────

describe('buildSignalRegistry', () => {
  beforeEach(() => resetWeightsCache());

  it('returns 8 signals', () => {
    const signals = buildSignalRegistry();
    expect(signals).toHaveLength(8);
  });

  it('all signals are enabled by default', () => {
    const signals = buildSignalRegistry();
    expect(signals.every(s => s.enabled)).toBe(true);
  });

  it('all v1-ship signals are enabled; post-validation signals are also enabled', () => {
    const signals = buildSignalRegistry();
    expect(signals.filter(s => s.maturity === 'v1-ship')).toHaveLength(6);
    expect(signals.filter(s => s.maturity === 'post-validation')).toHaveLength(2);
    expect(signals.every(s => s.enabled)).toBe(true);
  });

  it('signal weights match saturation weights (or documented fallback)', () => {
    const signals = buildSignalRegistry();
    const w = loadProvisionalWeights();
    for (const sig of signals) {
      const configuredWeight = w.argumentative_saturation[sig.id];
      if (configuredWeight != null) {
        expect(sig.weight).toBe(configuredWeight);
      } else {
        // Signal uses a hardcoded fallback (e.g. process_reward_trend)
        expect(sig.weight).toBeGreaterThan(0);
      }
    }
  });

  it('signal IDs are unique', () => {
    const signals = buildSignalRegistry();
    const ids = signals.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ── computeSaturationScore ──────────────────────────────────

describe('computeSaturationScore', () => {
  beforeEach(() => resetWeightsCache());

  it('returns 0.5 during cold start', () => {
    const signals = buildSignalRegistry();
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, true)).toBe(0.5);
  });

  it('returns 0 when all signals return 0', () => {
    const signals: Signal[] = [
      { id: 'test', weight: 1.0, enabled: true, maturity: 'v1-ship', compute: () => 0 },
    ];
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, false)).toBe(0);
  });

  it('returns weight when single signal returns 1', () => {
    const signals: Signal[] = [
      { id: 'test', weight: 0.4, enabled: true, maturity: 'v1-ship', compute: () => 1.0 },
    ];
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, false)).toBeCloseTo(0.4);
  });

  it('clamps signal values to [0,1]', () => {
    const signals: Signal[] = [
      { id: 'test', weight: 1.0, enabled: true, maturity: 'v1-ship', compute: () => 2.0 },
    ];
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, false)).toBeLessThanOrEqual(1);
  });

  it('clamps negative signal values to 0', () => {
    const signals: Signal[] = [
      { id: 'test', weight: 1.0, enabled: true, maturity: 'v1-ship', compute: () => -0.5 },
    ];
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, false)).toBe(0);
  });

  it('skips disabled signals', () => {
    const signals: Signal[] = [
      { id: 'a', weight: 0.5, enabled: true, maturity: 'v1-ship', compute: () => 1.0 },
      { id: 'b', weight: 0.5, enabled: false, maturity: 'v1-ship', compute: () => 1.0 },
    ];
    const ctx = makeSignalContext();
    expect(computeSaturationScore(signals, ctx, false)).toBeCloseTo(0.5);
  });
});

// ── computeConvergenceScore ─────────────────────────────────

describe('computeConvergenceScore', () => {
  beforeEach(() => resetWeightsCache());

  it('returns 0.5 during cold start', () => {
    const ctx = makeSignalContext();
    expect(computeConvergenceScore(ctx, true)).toBe(0.5);
  });

  it('returns a value in [0,1] for normal context', () => {
    const ctx = makeSignalContext();
    const score = computeConvergenceScore(ctx, false);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it('steelman→own-camp support edge does NOT inflate qbaf_agreement_density (t/3789)', () => {
    // Pre-fix: steelmanNode.speaker='accelerationist', targetNode.speaker='skeptic'
    //   → 'accelerationist' !== 'skeptic' = true → counted as cross-POV agreement
    // Post-fix: effectiveCamp(steelmanNode)='skeptic' (steelman_of), effectiveCamp(targetNode)='skeptic'
    //   → 'skeptic' !== 'skeptic' = false → NOT counted; same-camp support excluded
    const steelmanNode = makeNode('AN-10', 'accelerationist', 4, 0.8, { steelman_of: 'skeptic' });
    const ownCampTarget = makeNode('AN-11', 'skeptic', 4, 0.7);
    const steelmanSupportEdge = makeEdge('E-1', 'AN-10', 'AN-11', 'supports');

    const ctxNoEdges = makeSignalContext({ network: { nodes: [steelmanNode, ownCampTarget], edges: [], nodeCount: 2 } });
    const ctxSteelmanEdge = makeSignalContext({ network: { nodes: [steelmanNode, ownCampTarget], edges: [steelmanSupportEdge], nodeCount: 2 } });

    const scoreNoEdges = computeConvergenceScore(ctxNoEdges, false);
    const scoreSteelmanEdge = computeConvergenceScore(ctxSteelmanEdge, false);

    // Steelman→own-camp support must not increase qbaf_agreement_density
    expect(scoreSteelmanEdge).toBeCloseTo(scoreNoEdges, 5);
  });

  it('position stability contributes based on drift', () => {
    // Low drift = high stability = higher convergence
    const ctxLowDrift = makeSignalContext({
      convergenceSignals: {
        argument_redundancy: { avg_self_overlap: 0, semantic_max_similarity: 0 },
        dialectical_engagement: { ratio: 1 },
        position_drift: { drift: 0.0 },
        concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
      },
    });
    const ctxHighDrift = makeSignalContext({
      convergenceSignals: {
        argument_redundancy: { avg_self_overlap: 0, semantic_max_similarity: 0 },
        dialectical_engagement: { ratio: 1 },
        position_drift: { drift: 0.9 },
        concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
      },
    });
    const lowDriftScore = computeConvergenceScore(ctxLowDrift, false);
    const highDriftScore = computeConvergenceScore(ctxHighDrift, false);
    expect(lowDriftScore).toBeGreaterThan(highDriftScore);
  });
});

// ── detectCruxNodes ─────────────────────────────────────────

describe('detectCruxNodes', () => {
  it('returns empty for no nodes', () => {
    expect(detectCruxNodes([], [])).toEqual([]);
  });

  it('identifies node attacked by 2+ different speakers', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7),
      makeNode('B', 'safetyist', 2, 0.6),
      makeNode('C', 'skeptic', 2, 0.8),
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'attacks'),
      makeEdge('e2', 'C', 'A', 'attacks'),
    ];
    const cruxes = detectCruxNodes(nodes, edges);
    expect(cruxes).toHaveLength(1);
    expect(cruxes[0].id).toBe('A');
    expect(cruxes[0].crossPovAttackCount).toBe(2);
  });

  it('detects a node attacked by 1 cross-POV speaker (default threshold)', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7),
      makeNode('B', 'safetyist', 2, 0.6),
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'attacks'),
    ];
    const cruxes = detectCruxNodes(nodes, edges);
    expect(cruxes).toHaveLength(1);
    expect(cruxes[0].id).toBe('A');
    expect(cruxes[0].crossPovAttackCount).toBe(1);
  });

  it('uses base_strength for filtering (not computed_strength)', () => {
    // Node A has low computed_strength (attacked by QBAF) but decent base_strength
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.2, { base_strength: 0.5 }),
      makeNode('B', 'safetyist', 2, 0.6),
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'attacks'),
    ];
    const cruxes = detectCruxNodes(nodes, edges);
    expect(cruxes).toHaveLength(1);
    expect(cruxes[0].id).toBe('A');
  });

  it('excludes nodes with base_strength below min threshold', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7, { base_strength: 0.2 }), // below 0.3
      makeNode('B', 'safetyist', 2, 0.6),
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'attacks'),
    ];
    expect(detectCruxNodes(nodes, edges)).toEqual([]);
  });

  it('ignores support edges', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7),
      makeNode('B', 'safetyist', 2, 0.6),
      makeNode('C', 'skeptic', 2, 0.8),
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'supports'),
      makeEdge('e2', 'C', 'A', 'supports'),
    ];
    expect(detectCruxNodes(nodes, edges)).toEqual([]);
  });

  it('counts distinct attacker speakers, not edges', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7),
      makeNode('B1', 'safetyist', 2, 0.6),
      makeNode('B2', 'safetyist', 3, 0.5), // same speaker
    ];
    const edges = [
      makeEdge('e1', 'B1', 'A', 'attacks'),
      makeEdge('e2', 'B2', 'A', 'attacks'),
    ];
    const cruxes = detectCruxNodes(nodes, edges);
    expect(cruxes).toHaveLength(1);
    expect(cruxes[0].crossPovAttackCount).toBe(1); // 1 distinct speaker, 2 edges
  });

  it('ignores same-speaker attacks (not cross-POV)', () => {
    const nodes = [
      makeNode('A', 'accelerationist', 1, 0.7),
      makeNode('B', 'accelerationist', 2, 0.6), // same speaker
    ];
    const edges = [
      makeEdge('e1', 'B', 'A', 'attacks'),
    ];
    expect(detectCruxNodes(nodes, edges)).toEqual([]);
  });
});

// ── evaluatePhaseTransition ─────────────────────────────────

describe('evaluatePhaseTransition', () => {
  beforeEach(() => resetWeightsCache());

  const signals = buildSignalRegistry();

  describe('global guards', () => {
    it('terminates on catastrophic health collapse (< 0.10)', () => {
      const state = makePhaseState();
      const ctx = makeSignalContext();
      const config = makeConfig();
      const health = { value: 0.05, consecutive_decline: 1 };
      const result = evaluatePhaseTransition(state, ctx, signals, config, health);
      expect(result.action).toBe('terminate');
      expect(result.reason).toContain('Catastrophic health');
      expect(result.force_active).toBe(true);
    });

    it('terminates on sustained health decline (< 0.20 for 3 rounds)', () => {
      const state = makePhaseState();
      const ctx = makeSignalContext();
      const config = makeConfig();
      const health = { value: 0.15, consecutive_decline: 3 };
      const result = evaluatePhaseTransition(state, ctx, signals, config, health);
      expect(result.action).toBe('terminate');
      expect(result.reason).toContain('Sustained health decline');
    });

    it('does not terminate on low health if allowEarlyTermination is false', () => {
      const state = makePhaseState();
      const ctx = makeSignalContext();
      const config = makeConfig({ allowEarlyTermination: false });
      const health = { value: 0.05, consecutive_decline: 5 };
      const result = evaluatePhaseTransition(state, ctx, signals, config, health);
      expect(result.action).not.toBe('terminate');
    });

    it('terminates on API hard ceiling', () => {
      const w = loadProvisionalWeights();
      const hardCeiling = 12 * w.budget.hard_multiplier;
      const state = makePhaseState({ api_calls_used: hardCeiling });
      const ctx = makeSignalContext();
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('terminate');
      expect(result.reason).toContain('API hard ceiling');
    });

    it('force transitions to synthesis on network hard cap (non-synthesis)', () => {
      const w = loadProvisionalWeights();
      const state = makePhaseState({ current_phase: 'argumentation' });
      const ctx = makeSignalContext({
        network: { nodes: [], edges: [], nodeCount: w.network.hard_cap },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('force_transition');
      expect(result.new_phase).toBe('concluding');
    });

    it('does not force-transition on network hard cap in synthesis', () => {
      const w = loadProvisionalWeights();
      const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 2 });
      const ctx = makeSignalContext({
        network: { nodes: [], edges: [], nodeCount: w.network.hard_cap },
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).not.toBe('force_transition');
    });

    // Round-count-based termination (maxTotalRounds hard cap) was removed —
    // debates now terminate via signal-based exits (convergence, saturation,
    // health, per-phase max rounds, or API budget).
  });

  describe('confrontation phase', () => {
    it('stays during cold start (below min rounds)', () => {
      const state = makePhaseState({ current_phase: 'confrontation', rounds_in_phase: 1 });
      const ctx = makeSignalContext({ phase: { current: 'confrontation', allPovsResponded: true, cruxNodes: [], cruxResolution: [], priorCruxClusters: [], regressionCount: 0, argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70 } });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Cold start');
    });

    it('force-transitions on max thesis turns', () => {
      const w = loadProvisionalWeights();
      const speakers = 3; // activePovsCount in test context
      const state = makePhaseState({
        current_phase: 'confrontation',
        rounds_in_phase: w.phase_bounds.max_confrontation_rounds * speakers,
      });
      const ctx = makeSignalContext({ phase: { current: 'confrontation', allPovsResponded: true, cruxNodes: [], cruxResolution: [], priorCruxClusters: [], regressionCount: 0, argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70 } });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('transition');
      expect(result.new_phase).toBe('argumentation');
      expect(result.force_active).toBe(true);
    });

    it('stays when not all POVs have responded', () => {
      const w = loadProvisionalWeights();
      const speakers = 3;
      const state = makePhaseState({
        current_phase: 'confrontation',
        rounds_in_phase: w.phase_bounds.min_confrontation_rounds * speakers,
      });
      const ctx = makeSignalContext({ phase: { current: 'confrontation', allPovsResponded: false, cruxNodes: [], cruxResolution: [], priorCruxClusters: [], regressionCount: 0, argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70 } });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Not all POVs');
    });

    it('transitions when crux is found and all POVs responded', () => {
      const w = loadProvisionalWeights();
      const speakers = 3;
      const state = makePhaseState({
        current_phase: 'confrontation',
        rounds_in_phase: w.phase_bounds.min_confrontation_rounds * speakers,
      });
      const ctx = makeSignalContext({
        phase: {
          current: 'confrontation',
          allPovsResponded: true,
          cruxNodes: [{ id: 'crux-1', crossPovAttackCount: 2, computedStrength: 0.8 }],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('transition');
      expect(result.new_phase).toBe('argumentation');
      expect(result.reason).toContain('Crux identified');
    });
  });

  describe('exploration phase', () => {
    it('stays during cold start', () => {
      const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 1 });
      const ctx = makeSignalContext();
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Cold start');
    });

    it('force-transitions on max exploration turns', () => {
      const w = loadProvisionalWeights();
      const speakers = 3;
      const state = makePhaseState({
        current_phase: 'argumentation',
        rounds_in_phase: w.phase_bounds.max_argumentation_rounds * speakers,
      });
      const ctx = makeSignalContext();
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('transition');
      expect(result.new_phase).toBe('concluding');
      expect(result.force_active).toBe(true);
    });

    it('force-transitions on soft API budget', () => {
      const w = loadProvisionalWeights();
      const softBudget = 12 * w.budget.soft_multiplier;
      const config = makeConfig({ phaseBoundsOverride: { maxArgumentationRounds: 4 } });
      const state = makePhaseState({
        current_phase: 'argumentation',
        rounds_in_phase: 7, // past min (2×3=6), below max (4×3=12)
        api_calls_used: softBudget,
      });
      const ctx = makeSignalContext();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('transition');
      expect(result.new_phase).toBe('concluding');
      expect(result.reason).toContain('API soft budget');
    });

    it('force-transitions when debate is dead (recycling > 0.8 AND fatigue > 0.8)', () => {
      const config = makeConfig({ phaseBoundsOverride: { maxArgumentationRounds: 4 } });
      const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 7 });
      const ctx = makeSignalContext({
        convergenceSignals: {
          argument_redundancy: { avg_self_overlap: 0.85, semantic_max_similarity: 0.9 },
          dialectical_engagement: { ratio: 0.1 }, // very low current ratio
          position_drift: { drift: 0.2 },
          concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
        },
        priorSignals: {
          get: (id: string) => id === '_peak_engagement_ratio' ? 0.9 : 0.5,
          movingAverage: () => null, // null bypasses stability confidence gating
        },
      });
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('transition');
      expect(result.new_phase).toBe('concluding');
      expect(result.reason).toContain('Debate is dead');
    });

    it('fires fresh-crux veto when saturation above threshold but crux just discovered', () => {
      const config = makeConfig({ phaseBoundsOverride: { maxArgumentationRounds: 4 } });
      const state = makePhaseState({
        current_phase: 'argumentation',
        rounds_in_phase: 7, // past min (2×3=6), below max (4×3=12)
        argumentation_exit_threshold: 0.01, // very low so saturation exceeds it
      });
      // Need a crux node that was added at the current round
      const cruxNode = makeNode('crux-1', 'accelerationist', 5, 0.8);
      const ctx = makeSignalContext({
        network: {
          nodes: [cruxNode],
          edges: [],
          nodeCount: 1,
        },
        phase: {
          current: 'argumentation',
          allPovsResponded: true,
          cruxNodes: [{ id: 'crux-1', crossPovAttackCount: 2, computedStrength: 0.8 }],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.01,
          concludingExitThreshold: 0.70,
        },
        transcript: {
          currentRound: 5,
          roundsInPhase: 3,
          activePovsCount: 3,
          lastNRounds: () => [
            { round: 4, speaker: 'accelerationist', text: 'X', extraction_status: 'ok', claims_accepted: 3, claims_rejected: 1, category_validity_ratio: 0.9 },
            { round: 5, speaker: 'safetyist', text: 'Y', extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0, category_validity_ratio: 1.0 },
          ],
        },
      });
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.veto_active).toBe(true);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Veto');
    });
  });

  describe('synthesis phase', () => {
    it('stays during cold start', () => {
      const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 1 });
      const ctx = makeSignalContext({
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Cold start');
    });

    it('terminates on max synthesis turns', () => {
      const w = loadProvisionalWeights();
      const speakers = 3;
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: w.phase_bounds.max_concluding_rounds * speakers,
      });
      const ctx = makeSignalContext({
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('terminate');
      expect(result.force_active).toBe(true);
    });

    it('regresses on novel crux discovered in synthesis', () => {
      const w = loadProvisionalWeights();
      const cruxNode = makeNode('novel-crux', 'accelerationist', 5, 0.8);
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: 4, // past min (1×3=3), below overridden max (3×3=9)
        total_rounds_elapsed: 4, // enough remaining budget for regression
        regression_count: 0,
      });
      const ctx = makeSignalContext({
        network: {
          nodes: [cruxNode],
          edges: [],
          nodeCount: 1,
        },
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [{ id: 'novel-crux', crossPovAttackCount: 2, computedStrength: 0.8 }],
          cruxResolution: [],
          priorCruxClusters: [], // not in prior clusters
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
        transcript: {
          currentRound: 5,
          roundsInPhase: 2,
          activePovsCount: 3,
          lastNRounds: () => [
            { round: 4, speaker: 'accelerationist', text: 'X', extraction_status: 'ok', claims_accepted: 3, claims_rejected: 0, category_validity_ratio: 1.0 },
            { round: 5, speaker: 'safetyist', text: 'Y', extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0, category_validity_ratio: 1.0 },
          ],
        },
        // Make convergence look stable; null movingAverage bypasses stability confidence gating
        priorSignals: {
          get: (id: string, _rb: number) => id === '_convergence_score' ? 0.50 : 0.5,
          movingAverage: () => null,
        },
        convergenceSignals: {
          argument_redundancy: { avg_self_overlap: 0.1, semantic_max_similarity: 0.1 },
          dialectical_engagement: { ratio: 0.8 },
          position_drift: { drift: 0.2 },
          concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
        },
      });
      // maxConcludingRounds override widens concluding window; no maxArgumentationRounds → regression allowed
      // maxTotalRounds raised so remainingBudget > minNeededForRegression (min_arg + min_conc = 6+3 = 9)
      const config = makeConfig({ maxTotalRounds: 14, phaseBoundsOverride: { maxConcludingRounds: 3 } });
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('regress');
      expect(result.new_phase).toBe('argumentation');
      expect(result.reason).toContain('Novel crux');
    });

    it('suppresses regression when user capped argumentation rounds', () => {
      const w = loadProvisionalWeights();
      const cruxNode = makeNode('novel-crux', 'accelerationist', 5, 0.8);
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: 4,
        regression_count: 0,
      });
      const ctx = makeSignalContext({
        network: { nodes: [cruxNode], edges: [], nodeCount: 1 },
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [{ id: 'novel-crux', crossPovAttackCount: 2, computedStrength: 0.8 }],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: 0,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
        transcript: {
          currentRound: 5,
          roundsInPhase: 2,
          activePovsCount: 3,
          lastNRounds: () => [
            { round: 4, speaker: 'accelerationist', text: 'X', extraction_status: 'ok', claims_accepted: 3, claims_rejected: 0, category_validity_ratio: 1.0 },
            { round: 5, speaker: 'safetyist', text: 'Y', extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0, category_validity_ratio: 1.0 },
          ],
        },
        priorSignals: {
          get: (id: string, _rb: number) => id === '_convergence_score' ? 0.50 : 0.5,
          movingAverage: () => null,
        },
        convergenceSignals: {
          argument_redundancy: { avg_self_overlap: 0.1, semantic_max_similarity: 0.1 },
          dialectical_engagement: { ratio: 0.8 },
          position_drift: { drift: 0.2 },
          concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
        },
      });
      const config = makeConfig({ phaseBoundsOverride: { maxArgumentationRounds: 4, maxConcludingRounds: 3 } });
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).not.toBe('regress');
    });

    it('does not regress when max regressions exhausted', () => {
      const w = loadProvisionalWeights();
      const cruxNode = makeNode('novel-crux', 'accelerationist', 5, 0.8);
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: 2,
        regression_count: w.phase_bounds.max_regressions, // already at max
      });
      const ctx = makeSignalContext({
        network: { nodes: [cruxNode], edges: [], nodeCount: 1 },
        phase: {
          current: 'concluding',
          allPovsResponded: true,
          cruxNodes: [{ id: 'novel-crux', crossPovAttackCount: 2, computedStrength: 0.8 }],
          cruxResolution: [],
          priorCruxClusters: [],
          regressionCount: w.phase_bounds.max_regressions,
          argumentationExitThreshold: 0.72,
          concludingExitThreshold: 0.70,
        },
        transcript: {
          currentRound: 5,
          roundsInPhase: 2,
          activePovsCount: 3,
          lastNRounds: () => [
            { round: 4, speaker: 'a', text: 'x', extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0, category_validity_ratio: 1.0 },
            { round: 5, speaker: 'b', text: 'y', extraction_status: 'ok', claims_accepted: 2, claims_rejected: 0, category_validity_ratio: 1.0 },
          ],
        },
        priorSignals: {
          get: () => 0.5,
          movingAverage: () => 0.5,
        },
        convergenceSignals: {
          argument_redundancy: { avg_self_overlap: 0.1, semantic_max_similarity: 0.1 },
          dialectical_engagement: { ratio: 0.8 },
          position_drift: { drift: 0.2 },
          concession_opportunity: { outcome: 'none', strong_attacks_faced: 0 },
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).not.toBe('regress');
    });
  });

  describe('confidence gating', () => {
    it('defers when extraction confidence is low', () => {
      const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 7 });
      const ctx = makeSignalContext({
        extraction: {
          lastRoundStatus: 'parse_error',
          lastRoundClaimsAccepted: 0,
          lastRoundCategoryValidityRatio: 0.0,
        },
      });
      const config = makeConfig();
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.confidence_deferred).toBe(true);
      expect(result.action).toBe('stay');
    });
  });
});

// ── applyTransition ─────────────────────────────────────────

describe('applyTransition', () => {
  beforeEach(() => resetWeightsCache());

  it('stays with no changes', () => {
    const state = makePhaseState();
    const result: PredicateResult = {
      action: 'stay', reason: 'Test', veto_active: false, force_active: false,
      confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe(state.current_phase);
    expect(next.rounds_in_phase).toBe(state.rounds_in_phase);
  });

  it('transitions to specified phase and resets rounds', () => {
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 5 });
    const result: PredicateResult = {
      action: 'transition', new_phase: 'concluding', reason: 'Test',
      veto_active: false, force_active: false, confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe('concluding');
    expect(next.rounds_in_phase).toBe(0);
    expect(next.gc_ran_this_phase).toBe(false);
  });

  it('defaults to synthesis when new_phase is absent', () => {
    const state = makePhaseState({ current_phase: 'argumentation' });
    const result: PredicateResult = {
      action: 'transition', reason: 'Test',
      veto_active: false, force_active: false, confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe('concluding');
  });

  it('records veto in history when veto_active', () => {
    const state = makePhaseState({ veto_history: [] });
    const result: PredicateResult = {
      action: 'transition', new_phase: 'concluding', reason: 'Veto reason',
      veto_active: true, force_active: false, confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.veto_history).toHaveLength(1);
    expect(next.veto_history[0].veto_type).toBe('Veto reason');
  });

  it('regression increments regression_count and ratchets threshold', () => {
    const w = loadProvisionalWeights();
    const state = makePhaseState({ regression_count: 0, argumentation_exit_threshold: 0.72 });
    const result: PredicateResult = {
      action: 'regress', new_phase: 'argumentation', reason: 'Novel crux',
      veto_active: false, force_active: false, confidence_deferred: false, components: { novel_cruxes: 0 },
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe('argumentation');
    expect(next.regression_count).toBe(1);
    expect(next.argumentation_exit_threshold).toBeCloseTo(0.72 + w.phase_bounds.regression_ratchet);
    expect(next.rounds_in_phase).toBe(1);
  });

  it('terminate returns state unchanged', () => {
    const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 3 });
    const result: PredicateResult = {
      action: 'terminate', reason: 'Done', veto_active: false, force_active: true,
      confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe('concluding');
    expect(next.rounds_in_phase).toBe(3);
  });

  it('force_transition works like transition', () => {
    const state = makePhaseState({ current_phase: 'argumentation' });
    const result: PredicateResult = {
      action: 'force_transition', new_phase: 'concluding', reason: 'Hard cap',
      veto_active: false, force_active: true, confidence_deferred: false, components: {},
    };
    const next = applyTransition(state, result);
    expect(next.current_phase).toBe('concluding');
    expect(next.rounds_in_phase).toBe(0);
  });
});

// ── advanceRound ────────────────────────────────────────────

describe('advanceRound', () => {
  it('increments both round counters', () => {
    const state = makePhaseState({ rounds_in_phase: 2, total_rounds_elapsed: 5 });
    const next = advanceRound(state);
    expect(next.rounds_in_phase).toBe(3);
    expect(next.total_rounds_elapsed).toBe(6);
  });

  it('does not mutate original state', () => {
    const state = makePhaseState({ rounds_in_phase: 2, total_rounds_elapsed: 5 });
    advanceRound(state);
    expect(state.rounds_in_phase).toBe(2);
    expect(state.total_rounds_elapsed).toBe(5);
  });
});

// ── buildPhaseContext ───────────────────────────────────────

describe('buildPhaseContext', () => {
  beforeEach(() => resetWeightsCache());

  it('returns confrontation with establishing message', () => {
    const state = makePhaseState({ current_phase: 'confrontation', rounds_in_phase: 1 });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 0, 0);
    expect(pc.phase).toBe('confrontation');
    expect(pc.rationale).toContain('establishing positions');
  });

  it('returns exploration with saturation percentage', () => {
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 3 });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 0.45, 0);
    expect(pc.phase).toBe('argumentation');
    expect(pc.rationale).toContain('45%');
  });

  it('returns synthesis with convergence percentage', () => {
    const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 1 });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 0, 0.60);
    expect(pc.phase).toBe('concluding');
    expect(pc.rationale).toContain('60%');
  });

  it('progress is clamped to [0,1]', () => {
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 100 });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 2.0, 0);
    expect(pc.phase_progress).toBeGreaterThanOrEqual(0);
    expect(pc.phase_progress).toBeLessThanOrEqual(1);
  });

  it('approaching_transition fires at >= 85% progress', () => {
    const w = loadProvisionalWeights();
    const state = makePhaseState({
      current_phase: 'argumentation',
      rounds_in_phase: w.phase_bounds.max_argumentation_rounds,
      argumentation_exit_threshold: 0.72,
    });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 0.60, 0);
    expect(pc.approaching_transition).toBe(true);
  });

  it('includes regression note when regressions > 0', () => {
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 3, regression_count: 1 });
    const config = makeConfig();
    const pc = buildPhaseContext(state, config, 0.3, 0);
    expect(pc.rationale).toContain('1 regression');
  });
});

// ── initAdaptiveDiagnostics ─────────────────────────────────

describe('initAdaptiveDiagnostics', () => {
  it('starts with all counters at zero and enabled', () => {
    const diag = initAdaptiveDiagnostics();
    expect(diag.enabled).toBe(true);
    expect(diag.total_predicate_evaluations).toBe(0);
    expect(diag.confidence_deferrals).toBe(0);
    expect(diag.vetoes_fired).toBe(0);
    expect(diag.forces_fired).toBe(0);
    expect(diag.network_size_peak).toBe(0);
    expect(diag.phases).toEqual([]);
    expect(diag.regressions).toEqual([]);
    expect(diag.gc_events).toEqual([]);
    expect(diag.signal_telemetry).toEqual([]);
    expect(diag.human_overrides).toEqual([]);
  });
});

// ── buildSignalTelemetry ────────────────────────────────────

describe('buildSignalTelemetry', () => {
  beforeEach(() => resetWeightsCache());

  it('produces a telemetry record with all fields', () => {
    const state = makePhaseState({ current_phase: 'argumentation', rounds_in_phase: 3, total_rounds_elapsed: 5 });
    const ctx = makeSignalContext();
    const signals = buildSignalRegistry();
    const result: PredicateResult = {
      action: 'stay', reason: 'Test', veto_active: false, force_active: false,
      confidence_deferred: false, components: {},
    };
    const record = buildSignalTelemetry(state, ctx, signals, result, 0.5, 100);
    expect(record.round).toBe(5);
    expect(record.phase).toBe('argumentation');
    expect(record.phase_progress).toBe(0.5);
    expect(record.elapsed_ms).toBe(100);
    expect(record.predicate_result).toBe(result);
    expect(record.network_size).toBe(10);
  });

  it('fills both composite scores for non-concluding phase', () => {
    const state = makePhaseState({ current_phase: 'argumentation' });
    const ctx = makeSignalContext();
    const signals = buildSignalRegistry();
    const result: PredicateResult = {
      action: 'stay', reason: 'Test', veto_active: false, force_active: false,
      confidence_deferred: false, components: {},
    };
    const record = buildSignalTelemetry(state, ctx, signals, result, 0.5, 50);
    expect(record.composite.argumentative_saturation_score).not.toBeNull();
    expect(record.composite.convergence_score).not.toBeNull();
  });

  it('fills convergence_score for synthesis phase', () => {
    const state = makePhaseState({ current_phase: 'concluding' });
    const ctx = makeSignalContext({
      phase: {
        current: 'concluding',
        allPovsResponded: true,
        cruxNodes: [],
        cruxResolution: [],
        priorCruxClusters: [],
        regressionCount: 0,
        argumentationExitThreshold: 0.72,
        concludingExitThreshold: 0.70,
      },
    });
    const signals = buildSignalRegistry();
    const result: PredicateResult = {
      action: 'stay', reason: 'Test', veto_active: false, force_active: false,
      confidence_deferred: false, components: {},
    };
    const record = buildSignalTelemetry(state, ctx, signals, result, 0.5, 50);
    expect(record.composite.convergence_score).not.toBeNull();
    expect(record.composite.argumentative_saturation_score).toBeNull();
  });

  it('records signal values for each enabled signal', () => {
    const state = makePhaseState();
    const ctx = makeSignalContext();
    const signals = buildSignalRegistry();
    const result: PredicateResult = {
      action: 'stay', reason: 'Test', veto_active: false, force_active: false,
      confidence_deferred: false, components: {},
    };
    const record = buildSignalTelemetry(state, ctx, signals, result, 0.5, 50);
    for (const sig of signals) {
      expect(record.signals).toHaveProperty(sig.id);
    }
  });
});

// ── Integration: full lifecycle ─────────────────────────────

describe('lifecycle integration', () => {
  beforeEach(() => resetWeightsCache());

  it('thesis -> exploration -> synthesis via advanceRound + applyTransition', () => {
    const config = makeConfig();
    let state = initPhaseState(config);

    // Advance through confrontation
    expect(state.current_phase).toBe('confrontation');
    const w = loadProvisionalWeights();
    for (let i = 0; i < w.phase_bounds.max_confrontation_rounds; i++) {
      state = advanceRound(state);
    }
    expect(state.rounds_in_phase).toBe(w.phase_bounds.max_confrontation_rounds);

    // Apply thesis -> exploration transition
    const thesisResult: PredicateResult = {
      action: 'transition', new_phase: 'argumentation', reason: 'Max rounds',
      veto_active: false, force_active: true, confidence_deferred: false, components: {},
    };
    state = applyTransition(state, thesisResult);
    expect(state.current_phase).toBe('argumentation');
    expect(state.rounds_in_phase).toBe(0);
    expect(state.total_rounds_elapsed).toBe(w.phase_bounds.max_confrontation_rounds);

    // Advance through exploration
    for (let i = 0; i < w.phase_bounds.max_argumentation_rounds; i++) {
      state = advanceRound(state);
    }

    // Apply exploration -> synthesis transition
    const argumentationResult: PredicateResult = {
      action: 'transition', new_phase: 'concluding', reason: 'Saturation',
      veto_active: false, force_active: false, confidence_deferred: false, components: {},
    };
    state = applyTransition(state, argumentationResult);
    expect(state.current_phase).toBe('concluding');
    expect(state.rounds_in_phase).toBe(0);
  });

  it('regression from synthesis -> exploration ratchets threshold', () => {
    const config = makeConfig();
    const w = loadProvisionalWeights();
    let state = makePhaseState({
      current_phase: 'concluding',
      rounds_in_phase: 2,
      regression_count: 0,
      argumentation_exit_threshold: 0.72,
    });

    const regressResult: PredicateResult = {
      action: 'regress', new_phase: 'argumentation', reason: 'Novel crux',
      veto_active: false, force_active: false, confidence_deferred: false,
      components: { novel_cruxes: 0 },
    };
    state = applyTransition(state, regressResult);
    expect(state.current_phase).toBe('argumentation');
    expect(state.regression_count).toBe(1);
    expect(state.argumentation_exit_threshold).toBeCloseTo(0.72 + w.phase_bounds.regression_ratchet);

    // Second regression ratchets further
    state = { ...state, current_phase: 'concluding', rounds_in_phase: 2 };
    state = applyTransition(state, regressResult);
    expect(state.regression_count).toBe(2);
    expect(state.argumentation_exit_threshold).toBeCloseTo(0.72 + 2 * w.phase_bounds.regression_ratchet);
  });
});

// ── t/1256 regression: max-rounds cap must not starve concluding phase ──

describe('max-rounds concluding starvation (t/1256)', () => {
  const signals: Signal[] = [];
  const w = loadProvisionalWeights();
  const speakers = 3;
  const minConcluding = Math.min(w.phase_bounds.min_concluding_rounds, w.phase_bounds.max_concluding_rounds) * speakers;

  it('force_transitions to concluding (not terminate) in non-concluding phase at maxTotalRounds (t/3882)', () => {
    // Regression: #2742 changed this to terminate, which prevented concluding phase from running.
    // The cap must FORCE concluding, not end the debate prematurely.
    const state = makePhaseState({
      current_phase: 'argumentation',
      rounds_in_phase: 10,
      total_rounds_elapsed: 10,
    });
    const config = makeConfig({ maxTotalRounds: 10 });
    const ctx = makeSignalContext();
    const result = evaluatePhaseTransition(state, ctx, signals, config);
    expect(result.action).toBe('force_transition');
    expect(result.new_phase).toBe('concluding');
    expect(result.reason).toContain('forcing concluding phase');
  });

  it('does NOT terminate concluding when rounds_in_phase < min_concluding_rounds', () => {
    const state = makePhaseState({
      current_phase: 'concluding',
      rounds_in_phase: 0,
      total_rounds_elapsed: 10,
    });
    const config = makeConfig({ maxTotalRounds: 10 });
    const ctx = makeSignalContext({
      phase: {
        current: 'concluding', allPovsResponded: true, cruxNodes: [],
        cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
        argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70,
      },
    });
    const result = evaluatePhaseTransition(state, ctx, signals, config);
    expect(result.action).not.toBe('terminate');
  });

  it('terminates concluding once min_concluding_rounds are met', () => {
    const state = makePhaseState({
      current_phase: 'concluding',
      rounds_in_phase: minConcluding,
      total_rounds_elapsed: 10 + minConcluding,
    });
    const config = makeConfig({ maxTotalRounds: 10 });
    const ctx = makeSignalContext({
      phase: {
        current: 'concluding', allPovsResponded: true, cruxNodes: [],
        cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
        argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70,
      },
    });
    const result = evaluatePhaseTransition(state, ctx, signals, config);
    expect(result.action).toBe('terminate');
    expect(result.reason).toContain('Max total rounds');
  });

  it('does NOT force_transition concluding→concluding (t/1277 regression)', () => {
    // Simulates the infinite-loop scenario: already concluding, past maxTotalRounds,
    // rounds_in_phase < min_concluding_rounds. Must NOT force_transition (resets rounds_in_phase).
    const state = makePhaseState({
      current_phase: 'concluding',
      rounds_in_phase: 1,
      total_rounds_elapsed: 11,
    });
    const config = makeConfig({ maxTotalRounds: 10 });
    const ctx = makeSignalContext({
      phase: {
        current: 'concluding', allPovsResponded: true, cruxNodes: [],
        cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
        argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70,
      },
    });
    const result = evaluatePhaseTransition(state, ctx, signals, config);
    // Must NOT be force_transition to concluding (that resets rounds_in_phase → infinite loop)
    if (result.action === 'force_transition') {
      expect(result.new_phase).not.toBe('concluding');
    }
  });

  it('terminates at absolute ceiling maxTotalRounds + min_concluding_rounds (t/1277)', () => {
    // Even if rounds_in_phase is somehow reset, the absolute ceiling must terminate.
    const state = makePhaseState({
      current_phase: 'concluding',
      rounds_in_phase: 0,
      total_rounds_elapsed: 10 + minConcluding,
    });
    const config = makeConfig({ maxTotalRounds: 10 });
    const ctx = makeSignalContext({
      phase: {
        current: 'concluding', allPovsResponded: true, cruxNodes: [],
        cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
        argumentationExitThreshold: 0.72, concludingExitThreshold: 0.70,
      },
    });
    const result = evaluatePhaseTransition(state, ctx, signals, config);
    expect(result.action).toBe('terminate');
  });
});

// ── Whole-debate: all presets must reach concluding (t/3882) ──

describe('whole-debate: all presets reach concluding (t/3882)', () => {
  beforeEach(() => resetWeightsCache());

  const SPEAKERS = 3;

  // Drive the phase state machine through a complete debate with no organic exits.
  // Empty signals + low-convergence context ensure only hard caps drive phase transitions.
  function runDebate(config: PhaseTransitionConfig): { reachedConcluding: boolean; totalTurns: number } {
    let state: PhaseState = {
      current_phase: 'confrontation' as DebatePhase,
      rounds_in_phase: 0,
      total_rounds_elapsed: 0,
      regression_count: 0,
      argumentation_exit_threshold: config.argumentationExitThreshold ?? 0.72,
      concluding_exit_threshold: config.concludingExitThreshold ?? 0.70,
      prior_crux_clusters: [],
      veto_history: [],
      gc_ran_this_phase: false,
      api_calls_used: 0,
    };
    const emptySignals: Signal[] = [];
    let reachedConcluding = false;

    for (let iter = 0; iter < 500; iter++) {
      const ctx = makeSignalContext({
        transcript: {
          currentRound: state.total_rounds_elapsed,
          roundsInPhase: state.rounds_in_phase,
          activePovsCount: SPEAKERS,
          lastNRounds: (_n: number) => [],
        },
        phase: {
          current: state.current_phase,
          allPovsResponded: true,
          cruxNodes: [],
          cruxResolution: [],
          priorCruxClusters: state.prior_crux_clusters,
          regressionCount: state.regression_count,
          argumentationExitThreshold: state.argumentation_exit_threshold,
          concludingExitThreshold: state.concluding_exit_threshold,
        },
      });

      const result = evaluatePhaseTransition(state, ctx, emptySignals, config);

      if (result.action === 'terminate') {
        return { reachedConcluding, totalTurns: state.total_rounds_elapsed };
      }

      state = applyTransition(state, result);
      if (state.current_phase === 'concluding') reachedConcluding = true;
      state = advanceRound(state);
    }

    return { reachedConcluding, totalTurns: 500 };
  }

  it('Quick (tight pacing, no override) reaches concluding', () => {
    const config = makeConfig({ maxTotalRounds: 3, pacing: 'tight' });
    const { reachedConcluding } = runDebate(config);
    expect(reachedConcluding).toBe(true);
  });

  it('Deep (moderate pacing, no override) reaches concluding', () => {
    const config = makeConfig({ maxTotalRounds: 10, pacing: 'moderate' });
    const { reachedConcluding } = runDebate(config);
    expect(reachedConcluding).toBe(true);
  });

  it('Socratic (thorough pacing, no override) reaches concluding', () => {
    const config = makeConfig({ maxTotalRounds: 8, pacing: 'thorough', dialecticalStyle: 'socratic' });
    const { reachedConcluding } = runDebate(config);
    expect(reachedConcluding).toBe(true);
  });

  it('TIGHT situation (override 1/1/1) reaches concluding in Σ(maxBounds)×speakers turns', () => {
    const config = makeConfig({
      maxTotalRounds: 3,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 },
    });
    const { reachedConcluding, totalTurns } = runDebate(config);
    expect(reachedConcluding).toBe(true);
    expect(totalTurns).toBe((1 + 1 + 1) * SPEAKERS);
  });

  it('MODERATE situation (override 1/3/1) reaches concluding in Σ(maxBounds)×speakers turns', () => {
    const config = makeConfig({
      maxTotalRounds: 10,
      phaseBoundsOverride: { maxConfrontationRounds: 1, maxArgumentationRounds: 3, maxConcludingRounds: 1 },
    });
    const { reachedConcluding, totalTurns } = runDebate(config);
    expect(reachedConcluding).toBe(true);
    expect(totalTurns).toBe((1 + 3 + 1) * SPEAKERS);
  });

  it('THOROUGH situation (override 2/4/2) reaches concluding in Σ(maxBounds)×speakers turns', () => {
    const config = makeConfig({
      maxTotalRounds: 8,
      phaseBoundsOverride: { maxConfrontationRounds: 2, maxArgumentationRounds: 4, maxConcludingRounds: 2 },
    });
    const { reachedConcluding, totalTurns } = runDebate(config);
    expect(reachedConcluding).toBe(true);
    expect(totalTurns).toBe((2 + 4 + 2) * SPEAKERS);
  });

  it('validation: cap below Σ(phase minimums) fails (t/3882)', () => {
    // Σ minimums from calibration-config: min_conf(1) + min_arg(2) + min_concl(1) = 4
    const result = validateAdaptiveConfig(makeConfig({ maxTotalRounds: 2 }));
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('below minimum phase sequence'))).toBe(true);
  });

  it('validation: cap at Σ(phase minimums) passes (t/3882)', () => {
    const result = validateAdaptiveConfig(makeConfig({ maxTotalRounds: 4 }));
    expect(result.valid).toBe(true);
  });
});

// ── Socratic phase model (t/2515) ────────────────────────────

describe('socratic phase model', () => {
  beforeEach(() => resetWeightsCache());

  describe('buildSignalRegistry socratic weights', () => {
    it('pragmatic_convergence weight is 0 for socratic', () => {
      const signals = buildSignalRegistry('socratic');
      const pc = signals.find(s => s.id === 'pragmatic_convergence');
      expect(pc?.weight).toBe(0);
    });

    it('socratic saturation weights sum to 1.0', () => {
      const signals = buildSignalRegistry('socratic');
      const satSignals = signals.filter(s =>
        ['recycling_pressure','crux_maturity','concession_plateau','engagement_fatigue','pragmatic_convergence','scheme_stagnation'].includes(s.id)
      );
      const total = satSignals.reduce((sum, s) => sum + s.weight, 0);
      expect(total).toBeCloseTo(1.0, 2);
    });

    it('scheme_stagnation and crux_maturity dominate the socratic profile', () => {
      const signals = buildSignalRegistry('socratic');
      const ss = signals.find(s => s.id === 'scheme_stagnation')!;
      const cm = signals.find(s => s.id === 'crux_maturity')!;
      const pc = signals.find(s => s.id === 'pragmatic_convergence')!;
      expect(ss.weight).toBeGreaterThan(0.50);
      expect(cm.weight).toBeGreaterThan(0.40);
      expect(pc.weight).toBe(0);
    });

    it('default (non-socratic) weights are unchanged', () => {
      const signals = buildSignalRegistry();
      const w = loadProvisionalWeights();
      const pc = signals.find(s => s.id === 'pragmatic_convergence');
      expect(pc?.weight).toBe(w.argumentative_saturation.pragmatic_convergence);
    });

    it('socratic max reachable saturation is 1.0 (threshold 0.80 is reachable)', () => {
      const signals = buildSignalRegistry('socratic');
      const satSignals = signals.filter(s =>
        ['recycling_pressure','crux_maturity','concession_plateau','engagement_fatigue','pragmatic_convergence','scheme_stagnation'].includes(s.id)
      );
      const maxScore = satSignals.reduce((sum, s) => sum + s.weight * 1.0, 0);
      expect(maxScore).toBeGreaterThanOrEqual(0.80);
    });
  });

  describe('validateAdaptiveConfig socratic carve-out', () => {
    it('allows concludingExitThreshold < 0.30 for socratic (convergence score unused)', () => {
      const result = validateAdaptiveConfig(makeConfig({
        dialecticalStyle: 'socratic',
        concludingExitThreshold: 0.10,
      }));
      expect(result.errors.some(e => e.includes('concludingExitThreshold'))).toBe(false);
    });

    it('still errors on concludingExitThreshold < 0.30 for non-socratic', () => {
      const result = validateAdaptiveConfig(makeConfig({
        dialecticalStyle: 'deliberative',
        concludingExitThreshold: 0.10,
      }));
      expect(result.errors.some(e => e.includes('concludingExitThreshold'))).toBe(true);
    });
  });

  describe('evaluateConcludingExit socratic bypass', () => {
    it('returns stay in socratic concluding regardless of convergence score', () => {
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: 0,
        total_rounds_elapsed: 6,
        concluding_exit_threshold: 0.10,
      });
      const config = makeConfig({ dialecticalStyle: 'socratic', maxTotalRounds: 12 });
      const ctx = makeSignalContext({
        phase: {
          current: 'concluding', allPovsResponded: true, cruxNodes: [],
          cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
          argumentationExitThreshold: 0.80, concludingExitThreshold: 0.10,
        },
      });
      const signals = buildSignalRegistry('socratic');
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('stay');
      expect(result.reason).toContain('Aporia phase');
    });

    it('terminates on hard cap in socratic concluding', () => {
      const w = loadProvisionalWeights();
      // pb.max_concluding_rounds is scaled by s (activePovsCount = 3 in makeSignalContext)
      const activePovsCount = 3;
      const maxConcluding = w.phase_bounds.max_concluding_rounds * activePovsCount;
      const state = makePhaseState({
        current_phase: 'concluding',
        rounds_in_phase: maxConcluding,
        total_rounds_elapsed: 6,
      });
      const config = makeConfig({ dialecticalStyle: 'socratic', maxTotalRounds: 12 });
      const ctx = makeSignalContext({
        phase: {
          current: 'concluding', allPovsResponded: true, cruxNodes: [],
          cruxResolution: [], priorCruxClusters: [], regressionCount: 0,
          argumentationExitThreshold: 0.80, concludingExitThreshold: 0.10,
        },
      });
      const signals = buildSignalRegistry('socratic');
      const result = evaluatePhaseTransition(state, ctx, signals, config);
      expect(result.action).toBe('terminate');
      expect(result.force_active).toBe(true);
    });
  });

  describe('buildPhaseContext socratic rationale', () => {
    it('labels concluding phase "Aporia phase" for socratic', () => {
      const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 0, total_rounds_elapsed: 6 });
      const config = makeConfig({ dialecticalStyle: 'socratic' });
      const ctx = buildPhaseContext(state, config, 0.5, 0.3);
      expect(ctx.rationale).toContain('Aporia phase');
    });

    it('labels concluding phase "Synthesis phase" for non-socratic', () => {
      const state = makePhaseState({ current_phase: 'concluding', rounds_in_phase: 0, total_rounds_elapsed: 6 });
      const config = makeConfig({ dialecticalStyle: 'deliberative' });
      const ctx = buildPhaseContext(state, config, 0.5, 0.3);
      expect(ctx.rationale).toContain('Synthesis phase');
    });
  });
});

// ── Pacing preset values (t/3882) ────────────────────────────
// Static import eliminates the two-source drift problem — loadProvisionalWeights() now
// always reads calibration-config.json at build time (no hardcoded fallback, no runtime fs).
// These tests assert the PI-mandated values and catch any future JSON edits that change them.
describe('pacing preset values', () => {
  beforeEach(() => resetWeightsCache());

  it('tight.maxTotalRounds is 3 (PI decision — t/3882)', () => {
    expect(loadProvisionalWeights().pacing_presets.tight.maxTotalRounds).toBe(3);
  });

  it('moderate.maxTotalRounds is 10 (current JSON value)', () => {
    expect(loadProvisionalWeights().pacing_presets.moderate.maxTotalRounds).toBe(10);
  });

  it('thorough.maxTotalRounds is 8 (current JSON value)', () => {
    expect(loadProvisionalWeights().pacing_presets.thorough.maxTotalRounds).toBe(8);
  });

  it('all three pacing presets are present', () => {
    const p = loadProvisionalWeights().pacing_presets;
    expect(p).toHaveProperty('tight');
    expect(p).toHaveProperty('moderate');
    expect(p).toHaveProperty('thorough');
  });
});

// ── argumentation: claims dried up (t/2848) ───────────────
describe('argumentation exit when claims dry up (t/2848)', () => {
  const turn = (round: number, accepted: number, status = 'ok') => ({
    round, speaker: 'a', text: 't', extraction_status: status, claims_accepted: accepted, claims_rejected: 0, category_validity_ratio: 1,
  });
  const ctxWith = (turns: ReturnType<typeof turn>[]) => makeSignalContext({
    transcript: { currentRound: 8, roundsInPhase: 7, activePovsCount: 3, lastNRounds: (n: number) => turns.slice(-n) },
  });
  // Deep dive: cap 3 rounds x 3 voices = 9 turns, min 2 rounds = 6 turns.
  const config = () => makeConfig({ maxTotalRounds: 12, phaseBoundsOverride: { maxConfrontationRounds: 2, maxArgumentationRounds: 3, maxConcludingRounds: 1 } });

  it('exits to concluding, not forced, when the last two turns each added <= 1 accepted claim', () => {
    const r = evaluatePhaseTransition(makePhaseState({ rounds_in_phase: 7 }), ctxWith([turn(7, 3), turn(8, 1), turn(9, 0)]), [], config());
    expect(r.action).toBe('transition');
    expect(r.new_phase).toBe('concluding');
    expect(r.force_active).toBe(false);
    expect(r.reason).toContain('Claims dried up');
  });
  it('stays when either of the last two turns added 2 or more', () => {
    const r = evaluatePhaseTransition(makePhaseState({ rounds_in_phase: 7 }), ctxWith([turn(7, 0), turn(8, 2)]), [], config());
    expect(r.reason).not.toContain('Claims dried up');
  });
  it('does not count a turn whose extraction did not finish', () => {
    const r = evaluatePhaseTransition(makePhaseState({ rounds_in_phase: 7 }), ctxWith([turn(7, 0), turn(8, 0, 'parse_error')]), [], config());
    expect(r.reason).not.toContain('Claims dried up');
  });
  it('waits out the minimum rounds (cold start)', () => {
    const r = evaluatePhaseTransition(makePhaseState({ rounds_in_phase: 4 }), ctxWith([turn(3, 0), turn(4, 0)]), [], config());
    expect(r.action).toBe('stay');
    expect(r.reason).toContain('Cold start');
  });
  it('the cap still wins at its limit', () => {
    const r = evaluatePhaseTransition(makePhaseState({ rounds_in_phase: 9, total_rounds_elapsed: 12 }), ctxWith([turn(8, 0), turn(9, 0)]), [], config());
    expect(r.force_active).toBe(true);
  });
});
