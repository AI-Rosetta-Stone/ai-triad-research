// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a cross-respond round saves of a turn: its caveats, the scope check, its entry and the dialectical record (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import { type ExtendedAIAdapter } from '../../aiAdapter.js';
import { type SpeakerId, type EntryDiagnostics, type DebatePhase } from '../../types.js';
import { checkDraftScopeBoundary, SCOPE_BOUNDARY_THRESHOLD } from '../../exclusionGuard.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { resolveModelForSpeaker } from '../modelResolution.js';
import { validateTalmudicReferenceResponse } from '../../talmudicReferences.js';
import type { ModeratorResult } from './crossRespondModerator.js';
import type { TurnResult, offerTalmudicCard } from './crossRespondTurn.js';

export function caveatsFor({ validation, pipelineResult }: TurnResult): string[] {
  // Extract caveats: all validation hints + ungrounded claims.
  // Surfaced to readers as "Caveats" alongside the statement.
  const caveats = [...(validation.repairHints ?? [])];

  // Add ungrounded claims from the evidence work product
  const evidenceDiagForCaveats = pipelineResult.stage_diagnostics.find(s => s.stage === 'evidence');
  const ungroundedClaims = (evidenceDiagForCaveats?.work_product as Record<string, unknown>)?.ungrounded_claims as
    Array<{ claim: string; reason: string }> | undefined;
  if (ungroundedClaims?.length) {
    for (const uc of ungroundedClaims) {
      caveats.push(`[Ungrounded] ${uc.claim}`);
    }
  }
  return caveats;
}

/** Checks the draft against the scope its cited nodes exclude, and adds a caveat for each overlap. */
export async function checkScopeDrift(engine: DebateEngineInternals, responder: SpeakerId, statement: string, { taxonomyRefs }: TurnResult, caveats: string[]) {
  // Draft scope boundary check (t/451): flag when draft drifts into excluded scope
  const result: { warnings?: { debater: string; node_id: string; similarity: number; draft_excerpt: string }[]; check?: EntryDiagnostics['scope_drift_check'] } = {};
  const adapterForScope = engine.adapter as ExtendedAIAdapter;
  if (!adapterForScope.computeQueryEmbedding || !statement) return result;
  try {
    const { vector: draftVec } = await adapterForScope.computeQueryEmbedding(statement.slice(0, 500));
    if (draftVec?.length) {
      const refIds = taxonomyRefs.map(r => r.node_id);
      const refsWithExclusionVector = refIds.filter(id => (engine.taxonomy.embeddings[id] as { exclusion_vector?: number[] })?.exclusion_vector).length;
      const warnings = checkDraftScopeBoundary(
        draftVec, refIds, engine.taxonomy.embeddings, responder, statement,
      );
      result.check = {
        checked: true,
        refs_checked: refIds.length,
        refs_with_exclusion_vector: refsWithExclusionVector,
        warnings: warnings,
        threshold: SCOPE_BOUNDARY_THRESHOLD,
      };
      if (warnings.length > 0) {
        result.warnings = warnings;
        for (const w of warnings) {
          caveats.push(`[Scope drift] Draft may overlap excluded scope of ${w.node_id} (similarity=${w.similarity.toFixed(2)})`);
        }
        getGlobalRecorder()?.record({
          type: 'turn.scope_drift', component: 'debate-engine', level: 'warn',
          speaker: responder, debate_id: engine.session?.id,
          message: `${warnings.length} scope drift warning(s)`,
          data: { warnings },
        });
      }
    }
  } catch { /* scope check is advisory — never block turn commit */ }
  return result;
}

/** What a turn's own work adds to its saved entry. */
interface TurnToSave { statement: string; caveats: string[]; concessionCandidateIds: string[] }

function turnMetadata(engine: DebateEngineInternals, round: number, phase: DebatePhase, { focusPoint, addressing }: ModeratorResult, { meta, validation, attempts, pipelineResult }: TurnResult, concessionCandidateIds: string[]) {
  return {
    cross_respond: true,
    round,
    focus_point: focusPoint,
    addressing_label: addressing,
    move_types: meta.move_types,
    relations: meta.relations,
    disagreement_type: meta.disagreement_type,
    my_claims: meta.my_claims,
    key_assumptions: meta.key_assumptions?.length ? meta.key_assumptions : undefined,
    turn_symbols: meta.turn_symbols,
    injection_manifest: engine._lastInjectionManifest ?? undefined,
    debate_phase: phase,
    position_update: meta.position_update,
    turn_validation_outcome: validation.outcome,
    turn_validation_score: validation.process_reward,
    turn_validation_attempts: attempts.length,
    turn_validation_flagged: validation.outcome === 'accept_with_flag' ? true : undefined,
    concession_candidates_offered: concessionCandidateIds.length > 0 ? concessionCandidateIds : undefined,
    concession_considered: (meta as Record<string, unknown>)?.concession_considered as string | undefined,
    anticipated_responses: pipelineResult.plan.anticipated_responses?.length
      ? pipelineResult.plan.anticipated_responses : undefined,
    ignored_evidence_doc_ids: pipelineResult.ignoredEvidenceDocIds,
  };
}

export function saveTurnEntry(engine: DebateEngineInternals, round: number, phase: DebatePhase, modResult: ModeratorResult, turnResult: TurnResult, { statement, caveats, concessionCandidateIds }: TurnToSave) {
  const { responder, addressing } = modResult;
  const { taxonomyRefs, meta, pipelineResult } = turnResult;
  return engine.addEntry({
    type: 'statement',
    speaker: responder,
    content: statement,
    taxonomy_refs: taxonomyRefs,
    policy_refs: meta.policy_refs,
    addressing: addressing as SpeakerId | 'all',
    caveats: caveats.length > 0 ? caveats : undefined,
    model: engine.config.speakerModels ? resolveModelForSpeaker(engine, responder) : undefined,
    provider_model: engine.adapter.lastProviderModel,
    metadata: turnMetadata(engine, round, phase, modResult, turnResult, concessionCandidateIds),
    degraded: pipelineResult.degraded_turn,
  });
}

type SourceCardOffer = ReturnType<typeof offerTalmudicCard>;
type SourceCardRecord = import('../../types.js').DialecticalDiagnosticRecord['reference_selection'];

/** The source card that was offered and how the speaker answered it; also puts the answer on the turn's entry. */
export function sourceCardOutcome({ selection, cardEntryId }: SourceCardOffer, entry: ReturnType<typeof saveTurnEntry>, { pipelineResult }: TurnResult, statement: string): SourceCardRecord {
  if (!selection) return undefined;
  if (!selection.selected_card) return { selected_card: undefined };
  const rawResponse = pipelineResult.draft.talmudic_reference_response;
  const validatedResponse = validateTalmudicReferenceResponse(rawResponse, selection, statement);
  (entry.metadata as Record<string, unknown>).talmudic_reference_response = validatedResponse;
  return {
    selected_card: selection.selected_card,
    response: validatedResponse,
    moderator_entry_id: cardEntryId,
    responding_entry_id: entry.id,
  };
}

export function recordDialecticalDiagnostic(engine: DebateEngineInternals, round: number, { selectionResult }: ModeratorResult, moderatorEntryId: string, referenceSelection: ReturnType<typeof sourceCardOutcome>): void {
  // ── Talmudic dialectical state ────────────────────────
  const dialecticalDiag = selectionResult.dialectical_diagnostic;
  if (!dialecticalDiag) return;
  engine.session.dialectical_diagnostics ??= [];
  engine.session.dialectical_diagnostics.push({
    round,
    moderator_mode: engine.config.moderatorMode ?? 'talmudic',
    moderator_entry_id: moderatorEntryId,
    focused_crux: dialecticalDiag.focused_crux,
    disagreement_type: dialecticalDiag.disagreement_type,
    premise_under_examination: dialecticalDiag.premise_under_examination,
    distinction_or_analogy_tested: dialecticalDiag.distinction_or_analogy_tested,
    unresolved_outcome: dialecticalDiag.unresolved_outcome,
    reference_selection: referenceSelection,
  });
}
