// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals } from '../internals.js';
import { type SpeakerId, type DebatePhase, getDebatePhase } from '../../types.js';
import { loadProvisionalWeights, advanceRound } from '../../phaseTransitions.js';
import { pruneArgumentNetwork, needsGc } from '../../networkGc.js';
import { pruneSessionData, pruneModeratorState } from '../../sessionPruning.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { embedTexts } from '../embedTexts.js';
import { accumulateContextManifest } from '../adaptiveStaging.js';
import { enrichTaxonomyRefs, routeTurnValidatorHints } from '../taxonomyContext.js';
import { MIDPOINT_NEUTRAL_EVAL_ROUND_CAP } from '../../debateConfig.js';
import { injectPerturbation } from '../perturbation.js';
import { shouldTriggerDiversityRound, runDiversityRound, maybeRunDifferenceCheck } from './diversityInjection.js';
import { updateNarrativeSimilarity } from './narrativeVoicing.js';
import { runModeratorStep } from './crossRespondModerator.js';
import { buildTurnInput } from './crossRespondInput.js';
import { offerTalmudicCard, overgenStatement, takeTurn } from './crossRespondTurn.js';
import { caveatsFor, checkScopeDrift, saveTurnEntry, sourceCardOutcome, recordDialecticalDiagnostic } from './crossRespondSave.js';
import { updateFrameSimilarity, recordTurnDiagnostic, recordDriftTelemetry, countMoves } from './crossRespondRecord.js';
import { linkConfirmedRevoice, recordLookahead, startClaimChecks, updateModeratorAfterTurn } from './crossRespondClaims.js';
import { runMidRoundSteps, recordRoundPeaks, evaluateRound, recordOutcome, pruneNetworkOncePerPhase } from './crossRespondLoopSteps.js';

export { evidenceConfigFields, otherCampNodes } from './crossRespondInput.js';

// ── Phase: Cross-respond round ─────────────────────────────

export async function runFixedCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(engine.config.rounds / 2));
  const w = loadProvisionalWeights();
  let gcRan = false;
  let roundsCompleted = 0;

  for (let round = 1; round <= engine.config.rounds; round++) {
    engine.checkAborted();
    const phase = getDebatePhase(round, engine.config.rounds);
    engine.progress('debate', undefined, `Cross-respond round ${round}/${engine.config.rounds} [${phase}]`, round);
    await runCrossRespondRound(engine, round, phase);

    // Perturbation injection (evaluation/benchmark only)
    if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) {
      injectPerturbation(engine, round);
    }

    // Network GC — same topology-aware pruning as adaptive mode
    const an = engine.session.argument_network;
    if (an && !gcRan && needsGc(an.nodes.length, w.network.gc_trigger)) {
      const gcResult = pruneArgumentNetwork(an.nodes, an.edges, w.network.gc_target);
      an.nodes = gcResult.nodes;
      an.edges = gcResult.edges;
      gcRan = true;
      engine.progress('debate', undefined,
        `Network GC: ${gcResult.before} → ${gcResult.after} nodes`);
    }

    engine.checkAborted();
    await runMidRoundSteps(engine, round, engine.config.rounds, midpointRound, round < engine.config.rounds);

    engine.emitSnapshot('round_complete');

    if (shouldTriggerDiversityRound(engine, round, phase)) {
      await runDiversityRound(engine, round + 1);
    }
    await maybeRunDifferenceCheck(engine, round, phase);
    roundsCompleted = round;
  }

  // t/580: the fixed loop writes no adaptive diagnostics, so record what it ran for deriveTerminationReason.
  engine.session.fixed_rounds_diagnostics = { rounds_configured: engine.config.rounds, rounds_completed: roundsCompleted };
}

export async function runAdaptiveCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const config = engine._adaptiveConfig!;
  const diag = engine._adaptiveDiagnostics!;
  const w = loadProvisionalWeights();
  let state = engine._phaseState!;

  let round = 0;
  let terminated = false;
  let currentPhaseStartRound = 1;

  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(config.maxTotalRounds / 2));

  while (!terminated) {
    engine.checkAborted();
    round++;
    state = advanceRound(state);
    state.api_calls_used = engine.apiCallCount;
    engine._phaseState = state;

    const phase = state.current_phase;
    engine.progress('debate', undefined,
      `Round ${round} [${phase}] (adaptive)`, round);

    // Run the cross-respond round
    await runCrossRespondRound(engine, round, phase);

    // Perturbation injection (evaluation/benchmark only)
    if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) {
      injectPerturbation(engine, round);
    }

    recordRoundPeaks(engine, round);

    const evaluation = evaluateRound(engine, round, state, w);
    state = evaluation.state;
    currentPhaseStartRound = recordOutcome(engine, round, currentPhaseStartRound, evaluation);
    terminated = evaluation.result.action === 'terminate';

    pruneNetworkOncePerPhase(engine, round, state, w);

    // Mid-round hooks (gap injection, neutral eval, probing, compression)
    engine.checkAborted();
    await runMidRoundSteps(engine, round, config.maxTotalRounds, midpointRound, !terminated);

    engine.emitSnapshot('round_complete');

    if (!terminated && shouldTriggerDiversityRound(engine, round, state.current_phase)) {
      await runDiversityRound(engine, round + 1);
    }
    if (!terminated) await maybeRunDifferenceCheck(engine, round, state.current_phase);
  }

  // Store adaptive diagnostics on session
  engine.session.adaptive_staging_diagnostics = diag;
}

export async function runCrossRespondRound(engine: DebateEngineInternals, round: number, phase: DebatePhase = 'argumentation'): Promise<void> {
  engine.checkAborted();

  const { modResult, modEntry } = await runModeratorStep(engine, round, phase);
  const { responder, intervention: activeIntervention } = modResult;
  const an = engine.session.argument_network;

  // Generate response
  const info = engine.getSoulForSpeaker(responder);
  engine.progress('debate', responder, `${info.label} responding (round ${round})`);

  const { pipelineInput, taxonomyContext, commitmentContext, responderEdgesUsed, concessionCandidateIds } = await buildTurnInput(engine, round, phase, modResult, info);

  // ── Talmudic source card injection (requires pipelineInput + info to be defined) ──
  const sourceCard = offerTalmudicCard(engine, modResult, info.label, pipelineInput);

  // ── Cross-respond with per-turn validation + retry loop ──
  const turnResult = await takeTurn(engine, round, phase, modResult, pipelineInput);
  const { taxonomyRefs, meta, validation, attempts } = turnResult;
  enrichTaxonomyRefs(engine, taxonomyRefs);

  // ── Over-generate/select/rewrite pipeline (t/1581) ──
  const { statement, diagnostics: overgenDiagnostics } = await overgenStatement(engine, responder, turnResult);

  // Update per-speaker hint streaks for hopeless hint suppression.
  // Uses the final validation's repairHints — these are the hints that persisted
  // through all retry attempts (i.e., the model couldn't fix them).
  engine.updateHintStreaks(responder, validation.repairHints ?? []);

  const caveats = caveatsFor(turnResult);

  const { warnings: scopeDriftWarnings, check: scopeDriftCheck } = await checkScopeDrift(engine, responder, statement, turnResult, caveats);

  const entry = saveTurnEntry(engine, round, phase, modResult, turnResult, { statement, caveats, concessionCandidateIds });

  // ── Talmudic reference response + dialectical diagnostic record ──
  recordDialecticalDiagnostic(engine, round, modResult, modEntry.id, sourceCardOutcome(sourceCard, entry, turnResult, statement));

  await updateFrameSimilarity(engine, entry);

  // h3: similarity of this turn to the speaker's own camp narrative (drift from the opening baseline)
  await updateNarrativeSimilarity(engine, entry);

  // Accumulate context manifest for taxonomy gap analysis
  accumulateContextManifest(engine, round, responder, info.pov, taxonomyRefs.map(r => r.node_id));

  engine.session.turn_validations ||= {};
  engine.session.turn_validations[entry.id] = { attempts, final: validation };

  if (validation.clarifies_taxonomy.length > 0) {
    routeTurnValidatorHints(engine, validation, entry.id);
  }

  recordTurnDiagnostic(engine, responder, entry.id, turnResult, { taxonomyContext, commitmentContext, responderEdgesUsed, scopeDriftWarnings, scopeDriftCheck, overgenDiagnostics, statement });

  recordDriftTelemetry(engine, round, responder, turnResult);

  countMoves(engine, turnResult);

  // Track situation citation rate (t/192)
  engine.updateSituationCitations(taxonomyRefs);

  // Extract claims
  engine.checkAborted();
  const anNodesBefore = engine.session.argument_network!.nodes.length;
  await engine._claimPipeline.extractClaims(statement, responder, entry.id, taxonomyRefs.map(r => r.node_id), meta.my_claims);
  const newNodes = engine.session.argument_network!.nodes.slice(anNodesBefore);

  linkConfirmedRevoice(engine, round, entry.id, activeIntervention, turnResult);

  recordLookahead(engine, responder, entry.id, turnResult, anNodesBefore, newNodes);

  startClaimChecks(engine, round, responder, statement, newNodes);

  // Post-turn summarization (DT-2)
  engine.summarizeEntry(entry).catch(err => engine.warn('Summarization', String(err), 'Entry summarization skipped'));

  updateModeratorAfterTurn(engine, round, phase, modResult, an);

  pruneSessionData(engine.session);
  pruneModeratorState(engine._moderatorState!);
}
