// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a cross-respond round does once the turn's claims are extracted: the revoiced claim, the lookahead gate, the checks it does not wait for, and the moderator's state (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import type { SpeakerId, DebatePhase, InterventionMove, ArgumentNetworkNode } from '../../types.js';
import { evaluateLookahead, type LookaheadDiagnostics } from '../../lookaheadGate.js';
import { scorePlannedClaims } from '../../planLookahead.js';
import { updateModeratorState, updateCruxEngagement } from '../../moderator.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import type { runModeratorStep } from './crossRespondModerator.js';
import type { TurnResult } from './crossRespondTurn.js';

type ModeratorResult = Awaited<ReturnType<typeof runModeratorStep>>['modResult'];
type Intervention = ModeratorResult['intervention'];

/** Adds the revoiced text to the argument network, linked to the claim it restates. */
function addRevoicedClaim(engine: DebateEngineInternals, round: number, entryId: string, text: string, originalClaimText: string): void {
  const an = engine.session.argument_network!;
  const revoiceNodeId = `revoice-${an.nodes.length}`;
  const revoiceNode: import('../../types.js').ArgumentNetworkNode = {
    id: revoiceNodeId,
    text,
    speaker: 'system' as import('../../types.js').SpeakerId,
    source_entry_id: entryId,
    taxonomy_refs: [],
    turn_number: round,
  };
  const originalNodeId = an.nodes.find(n => n.text === originalClaimText)?.id;
  if (originalNodeId) {
    an.nodes.push(revoiceNode);
    an.edges.push({
      id: `${revoiceNodeId}-revoice-${originalNodeId}`,
      source: revoiceNodeId,
      target: originalNodeId,
      type: 'revoice_of',
      weight: 1.0,
    });
    getGlobalRecorder()?.record({
      type: 'debate.moderate', component: 'revoice-linkage', level: 'info',
      message: `REVOICE confirmed: linked ${revoiceNodeId} → ${originalNodeId}`,
    });
  }
}

export function linkConfirmedRevoice(engine: DebateEngineInternals, round: number, entryId: string, activeIntervention: Intervention, { meta }: TurnResult): void {
  // Conditional AN linkage: if debater confirmed a REVOICE, add the
  // revoiced text as a linked node with a revoice_of edge.
  if (activeIntervention?.move === 'REVOICE' || activeIntervention?.move === 'CHECK') {
    const revoiceResp = (meta as Record<string, unknown>).revoice_response as { accurate?: boolean } | undefined;
    if (revoiceResp?.accurate === true && activeIntervention.original_claim_text && activeIntervention.text) {
      addRevoicedClaim(engine, round, entryId, activeIntervention.text, activeIntervention.original_claim_text);
    }
  }
}

export function recordLookahead(engine: DebateEngineInternals, responder: SpeakerId, entryId: string, { pipelineResult }: TurnResult, anNodesBefore: number, newNodes: ArgumentNetworkNode[]): void {
  // Lookahead gate: evaluate move quality of extracted claims (t/21)
  if (newNodes.length > 0) {
    const lookaheadStart = Date.now();
    try {
      const anNow = engine.session.argument_network!;
      const existingNodes = anNow.nodes.slice(0, anNodesBefore);
      const existingEdges = anNow.edges.filter(e => {
        const newIds = new Set(newNodes.map(n => n.id));
        return !newIds.has(e.source) && !newIds.has(e.target);
      });
      const tentativeEdges = anNow.edges.filter(e => {
        const newIds = new Set(newNodes.map(n => n.id));
        return newIds.has(e.source) || newIds.has(e.target);
      });
      const gateResult = evaluateLookahead({
        speaker: responder,
        topicId: engine.topic.id,
        existingNodes,
        existingEdges,
        tentativeClaims: newNodes.map(n => ({ text: n.text, base_strength: n.base_strength ?? 0.5 })),
        tentativeEdges,
        cruxes: engine.session.crux_tracker,
      });
      const lookaheadDiag: LookaheadDiagnostics = {
        stage: 'lookahead',
        first_attempt: gateResult,
        regen_triggered: false,
        final_pass: gateResult.pass,
        elapsed_ms: Date.now() - lookaheadStart,
        // t/3056: the same score taken from the plan, on the same pre-turn network. Recorded only.
        plan: scorePlannedClaims(pipelineResult.plan?.planned_claims, { speaker: responder, topicId: engine.topic.id, existingNodes, existingEdges, cruxes: engine.session.crux_tracker }),
      };
      engine.recordDiagnostic(entryId, { lookahead: lookaheadDiag });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Lookahead gate failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      engine.warn('Lookahead gate', err, 'Lookahead evaluation skipped — does not affect debate flow');
    }
  }
}

/** Starts the checks that the round does not wait for. */
export function startClaimChecks(engine: DebateEngineInternals, round: number, responder: ModeratorResult['responder'], statement: string, newNodes: ArgumentNetworkNode[]): void {
  // Post-extraction interventions (non-blocking)
  if (newNodes.length > 0) {
    engine._claimPipeline.validateSteelmans(newNodes, responder).catch(err => engine.warn('Steelman validation', String(err), 'Steelman check skipped'));
    // t/1781: non-awaited (latency stays off the turn path) but tracked so the
    // completion path can settle it before the calibration extract. .catch()
    // makes the tracked promise resolve on failure (no unhandled rejection).
    engine._pendingClaimVerifications.push(engine._claimPipeline.verifyPreciseClaims(newNodes).catch(err => { engine.warn('Precise claims', String(err), 'Precision check skipped'); }));
  }

  // Position drift detection (non-blocking)
  engine._claimPipeline.trackPositionDrift(responder, statement, round).catch(err => engine.warn('Position drift', String(err), 'Drift tracking skipped'));
  engine._claimPipeline.trackPerClaimDrift(responder, round).catch(err => engine.warn('Per-claim drift', String(err), 'Per-claim drift tracking skipped'));
}

export function updateModeratorAfterTurn(engine: DebateEngineInternals, round: number, phase: DebatePhase, { responder, intervention: activeIntervention }: ModeratorResult, an: DebateEngineInternals['session']['argument_network']): void {
  // ── Update active moderator state for next round ──
  if (engine.session.crux_tracker && engine.session.crux_tracker.length > 0) {
    updateCruxEngagement(engine._moderatorState!, engine.session.crux_tracker as unknown as ReadonlyArray<{ id: string; speakers_involved: SpeakerId[]; attacking_claim_ids: string[] }>, engine.config.activePovers, an!.nodes);
  }
  const validationResult = activeIntervention
    ? { proceed: true, validated_move: activeIntervention.move, validated_family: activeIntervention.family, validated_target: activeIntervention.target_debater } as import('../../types.js').EngineValidationResult
    : { proceed: false, validated_move: 'PIN' as InterventionMove, validated_family: 'elicitation' as import('../../types.js').InterventionFamily, validated_target: responder } as import('../../types.js').EngineValidationResult;
  updateModeratorState(engine._moderatorState!, activeIntervention, validationResult, round, phase);
  engine.session.moderator_state = engine._moderatorState!;
}
