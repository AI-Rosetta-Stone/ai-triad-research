// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a cross-respond round records about a saved turn: its frame similarity, its diagnostics, drift telemetry and move counts (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import type { SpeakerId, EntryDiagnostics } from '../../types.js';
import { getMoveName } from '../../helpers.js';
import type { DriftTelemetryEntry } from '../../calibrationLogger/schema.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { embedTexts } from '../embedTexts.js';
import { resolveModelForSpeaker } from '../modelResolution.js';
import { recordFigureCheck } from './figureRecord.js';
import type { TurnResult } from './crossRespondTurn.js';
import type { saveTurnEntry } from './crossRespondSave.js';

type PipelineResult = TurnResult['pipelineResult'];
type SavedTurn = ReturnType<typeof saveTurnEntry>;

/** The highest cosine similarity between a frame and any paragraph of the same length. */
function maxSimilarity(fv: number[], paraVecs: number[][]): number {
  let maxSim = 0;
  for (const pv of paraVecs) {
    if (pv.length !== fv.length) continue;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < fv.length; i++) { dot += fv[i] * pv[i]; na += fv[i] * fv[i]; nb += pv[i] * pv[i]; }
    const d = Math.sqrt(na) * Math.sqrt(nb);
    const s = d > 0 ? dot / d : 0;
    if (s > maxSim) maxSim = s;
  }
  return maxSim;
}

function scoreFrames(engine: DebateEngineInternals, frameEmbeddings: NonNullable<DebateEngineInternals['session']['frame_embeddings']>, paraVecs: number[][], entryId: string): void {
  engine.session.frame_similarity_series ??= {};
  for (const [speakerKey, frameData] of Object.entries(frameEmbeddings)) {
    engine.session.frame_similarity_series[speakerKey] ??= frameData.frames.map(f => ({ frame: f.frame, sims: {} as Record<string, number> }));
    const series = engine.session.frame_similarity_series[speakerKey];
    for (let fi = 0; fi < frameData.frames.length; fi++) {
      const fv = frameData.frames[fi].embedding;
      const maxSim = maxSimilarity(fv, paraVecs);
      // Only write when ≥1 paragraph was actually compared — guards empty content and full dim-mismatch
      const anyCompared = paraVecs.some(pv => pv.length === fv.length);
      if (series[fi] && anyCompared) series[fi].sims[entryId] = maxSim;
    }
  }
}

export async function updateFrameSimilarity(engine: DebateEngineInternals, entry: SavedTurn): Promise<void> {
  // Compute per-(frame,turn) cosine similarity series for frame survival metrics — t/2045
  if (engine.session.frame_embeddings && Object.keys(engine.session.frame_embeddings).length > 0) {
    try {
      const paras = entry.content.split(/\n\n+/).filter(p => p.trim().length > 0);
      const paraVecs = paras.length > 0 ? await embedTexts(engine.adapter, paras, engine.session.id) : [];
      scoreFrames(engine, engine.session.frame_embeddings, paraVecs, entry.id);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Frame similarity series update failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
    }
  }
}

/** What the round knows about a turn besides its result, for the diagnostics. */
interface TurnContext {
  taxonomyContext: EntryDiagnostics['taxonomy_context'];
  commitmentContext: EntryDiagnostics['commitment_context'];
  responderEdgesUsed: EntryDiagnostics['edges_used'];
  scopeDriftWarnings: EntryDiagnostics['scope_drift_warnings'];
  scopeDriftCheck: EntryDiagnostics['scope_drift_check'];
  overgenDiagnostics: EntryDiagnostics['overgen'];
  statement: string;
}

export function recordTurnDiagnostic(engine: DebateEngineInternals, responder: SpeakerId, entryId: string, { pipelineResult }: TurnResult, context: TurnContext): void {
  const { taxonomyContext, commitmentContext, responderEdgesUsed, scopeDriftWarnings, scopeDriftCheck, overgenDiagnostics, statement } = context;
  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  engine.recordDiagnostic(entryId, {
    prompt: draftDiag?.prompt ?? '',
    raw_response: draftDiag?.raw_response ?? '',
    model: resolveModelForSpeaker(engine, responder),
    response_time_ms: pipelineResult.total_time_ms,
    taxonomy_context: taxonomyContext,
    commitment_context: commitmentContext,
    stage_diagnostics: pipelineResult.stage_diagnostics,
    edges_used: responderEdgesUsed,
    topic_alignment: pipelineResult.topicAlignmentResult
      ? {
          topic_aligned: pipelineResult.topicAlignmentResult.topic_aligned,
          repaired: pipelineResult.topicAlignmentResult.repaired || undefined,
          draft_attempt: (pipelineResult.topicAlignmentResult as Record<string, unknown>).draft_attempt as number | undefined,
          scope_used: engine.session.topic.scope ?? null,
        }
      : undefined,
    quality_gate: pipelineResult.qualityGateResult,
    scope_drift_warnings: scopeDriftWarnings,
    scope_drift_check: scopeDriftCheck,
    overgen: overgenDiagnostics,
  });
  recordFigureCheck(engine, entryId, statement);   // t/3394
}

function qualityAction(qr: PipelineResult['qualityGateResult']): DriftTelemetryEntry['quality_action'] {
  if (!qr) {
    return 'no_gate';
  } else if (!qr.post_repair) {
    return 'accepted';
  } else {
    return (
      qr.repair_outcome === 'fixed' ? 'repair_fixed' :
      qr.repair_outcome === 'partial' ? 'repair_partial' :
      'repair_unchanged');
  }
}

function totalTokens(stageDiagnostics: PipelineResult['stage_diagnostics']): number | null {
  // Token sum: add input+output per stage; null only when zero stages have usage data
  let tokenSum = 0;
  let stagesWithUsage = 0;
  for (const d of stageDiagnostics) {
    const diag = d as Record<string, unknown>;
    const inp = typeof diag.input_tokens === 'number' ? diag.input_tokens : 0;
    const out = typeof diag.output_tokens === 'number' ? diag.output_tokens : 0;
    if (typeof diag.input_tokens === 'number' || typeof diag.output_tokens === 'number') {
      stagesWithUsage++;
    }
    tokenSum += inp + out;
  }
  return stagesWithUsage > 0 ? tokenSum : null;
}

export function recordDriftTelemetry(engine: DebateEngineInternals, round: number, responder: SpeakerId, { pipelineResult }: TurnResult): void {
  // Drift telemetry shadow log (t/3603) — observations only, no behaviour change
  // crux_engaged: last convergence signal for this speaker (pushed by claimExtractionPipeline)
  const lastConvSig = engine.session.convergence_signals?.slice(-1)[0];
  const crux_engaged = lastConvSig?.crux_engagement_rate.used_this_turn ?? null;

  const entry: DriftTelemetryEntry = {
    round,
    speaker: responder,
    quality_action: qualityAction(pipelineResult.qualityGateResult),
    topic_aligned: pipelineResult.topicAlignmentResult?.topic_aligned ?? null,
    alignment_repair_triggered: pipelineResult.topicAlignmentResult?.repaired ?? false,
    crux_engaged,
    tokens_total: totalTokens(pipelineResult.stage_diagnostics),
    latency_ms_total: pipelineResult.total_time_ms,
    topical_state: null,   // populated by CL's t/3630 estimator when it ships
    topical_drift_score: null,
  };
  (engine.session.drift_telemetry ??= []).push(entry);
}

export function countMoves(engine: DebateEngineInternals, { meta }: TurnResult): void {
  // Track move types and disagreement types
  if (meta.move_types) {
    for (const m of meta.move_types) {
      const name = getMoveName(m);
      engine.session.diagnostics!.overview.move_type_counts[name] = (engine.session.diagnostics!.overview.move_type_counts[name] ?? 0) + 1;
    }
  }
  if (meta.disagreement_type) {
    engine.session.diagnostics!.overview.disagreement_type_counts[meta.disagreement_type] =
      (engine.session.diagnostics!.overview.disagreement_type_counts[meta.disagreement_type] ?? 0) + 1;
  }
}
