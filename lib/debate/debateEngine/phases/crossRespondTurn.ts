// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The speaker's turn in a cross-respond round: its source card, the turn itself and over-generation (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import { type SpeakerId, type DebatePhase, type DraftWorkProduct } from '../../types.js';
import { runOvergenPipeline, type OvergenDiagnostics } from '../../overgenPipeline.js';
import { parseJsonRobust, formatRecentTranscript } from '../../helpers.js';
import { resolveTurnValidationConfig } from '../../turnValidator.js';
import { executeTurnWithRetry, type TurnRetryCallbacks, type TurnRetryInput } from '../../orchestration.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { runTurnPipeline, assemblePipelineResult, type TurnPipelineInput } from '../../turnPipeline.js';
import { DEFAULT_TEMPERATURE } from '../../../ai-client/defaults.js';
import { resolveModelForSpeaker, recordRateLimit, clearRateLimitBackoff, isRateLimitError } from '../modelResolution.js';
import { JUDGE_TIMEOUT_MS, OVERGEN_TRANSCRIPT_WINDOW_TURNS } from '../../debateConfig.js';
import { retrieveTalmudicReference, formatTalmudicSourceDirective } from '../../talmudicReferences.js';
import type { TalmudicReferenceSelection } from '../../types.js';
import type { ModeratorResult } from './crossRespondModerator.js';

export type TurnResult = Awaited<ReturnType<typeof executeTurnWithRetry>>;

/** The Talmudic source cards this debate has already used. */
function usedTalmudicCardIds(engine: DebateEngineInternals): Set<string> {
  return new Set<string>(
    (engine.session.dialectical_diagnostics ?? [])
      .map(d => d.reference_selection?.selected_card?.id)
      .filter((id): id is string => !!id)
  );
}

/** Offers the speaker a Talmudic source card that fits the moderator's diagnosis, when there is a corpus and one fits. */
export function offerTalmudicCard(engine: DebateEngineInternals, { selectionResult, diagnostics }: ModeratorResult, label: string, pipelineInput: TurnPipelineInput): { selection?: TalmudicReferenceSelection; cardEntryId?: string } {
  const dialecticalDiag = selectionResult.dialectical_diagnostic;
  if (!dialecticalDiag || !engine._talmudicCorpus) return {};
  const selection = retrieveTalmudicReference({
    corpus: engine._talmudicCorpus,
    resolution: engine.session.topic.final,
    diagnostic: dialecticalDiag,
    recentScheme: diagnostics.recentScheme ?? null,
    usedCardIds: usedTalmudicCardIds(engine),
    minScore: engine.config.talmudicReferences?.minScore,
  });
  if (!selection.selected_card) return { selection };
  const directive = formatTalmudicSourceDirective(selection, label, engine.topic);
  const cardEntry = engine.addEntry({ type: 'system', speaker: 'system', content: directive, taxonomy_refs: [] });
  pipelineInput.talmudicReferenceDirective = directive;
  pipelineInput.talmudicReferenceCardId = selection.selected_card.id;
  return { selection, cardEntryId: cardEntry.id };
}

/** Sends a whole request to the adapter, counting calls and time; undefined when the adapter can't take one. */
function envelopeGenerateFor(engine: DebateEngineInternals) {
  return engine.adapter.generate
    ? async (request: import('../../cacheTypes.js').GenerateRequest, label: string) => {
        await engine.throttle();
        engine.progress('generating', undefined, label);
        const start = Date.now();
        try {
          const resp = await engine.adapter.generate!(request);
          engine.lastApiCallTime = Date.now();
          engine.apiCallCount++;
          engine.totalResponseTimeMs += Date.now() - start;
          clearRateLimitBackoff(engine);
          return resp;
        } catch (err) {
          engine.lastApiCallTime = Date.now();
          if (isRateLimitError(err)) recordRateLimit(engine);
          throw err;
        }
      }
    : undefined;
}

/** What the retry loop calls to run, assemble and judge a turn. Also puts the pre-check settings into the turn's input. */
function turnCallbacks(engine: DebateEngineInternals, responder: SpeakerId, pipelineInput: TurnPipelineInput): TurnRetryCallbacks {
  const envelopeGenerate = envelopeGenerateFor(engine);
  const knownIds = engine.getKnownNodeIds();
  const vConfig = resolveTurnValidationConfig(engine.config.turnValidation);

  // Pre-check generate uses the same adapter but with the pre-check model
  const boundStageGenerate = engine.stageGenerate.bind(engine);
  const preCheckGenerate = !vConfig.skipPreCheck
    ? boundStageGenerate
    : undefined;

  // Inject pre-check config into pipeline input
  pipelineInput.preCheckModel = vConfig.preCheckModel;
  pipelineInput.skipPreCheck = vConfig.skipPreCheck;

  return {
    runPipeline: (input) => runTurnPipeline(
      input, boundStageGenerate,
      (_stage, label) => engine.progress('generating', responder, label),
      envelopeGenerate,
      preCheckGenerate,
    ),
    assembleResult: (result) => assemblePipelineResult(result, knownIds, new Set((engine.session.argument_network?.nodes ?? []).map(n => n.id)), engine.getPolicyIds()),
    callJudge: (p, l) => engine.generateWithModel(p, l, vConfig.judgeModel, JUDGE_TIMEOUT_MS),
    callJudgeFallback: engine.config.model !== vConfig.judgeModel
      ? (p, l) => engine.generateWithModel(p, l, engine.config.model, JUDGE_TIMEOUT_MS)
      : undefined,
  };
}

function turnRetryInput(engine: DebateEngineInternals, round: number, { responder, intervention: activeIntervention }: ModeratorResult, pipelineInput: TurnPipelineInput): TurnRetryInput {
  return {
    pipelineInput,
    validationConfig: engine.config.turnValidation,
    model: resolveModelForSpeaker(engine, responder),
    speaker: responder,
    round,
    priorTurns: engine.session.transcript
      .filter(e => e.speaker === responder && e.type !== 'opening')
      .slice(-2),
    recentTurns: engine.session.transcript
      .filter(e => e.speaker !== 'system' && e.speaker !== 'user')
      .slice(-2),
    knownNodeIds: engine.getKnownNodeIds(),
    policyIds: engine.getPolicyIds(),
    audience: engine.config.audience,
    pendingIntervention: activeIntervention,
  };
}

/** The speaker's turn, checked and retried, on another model when the first one fails. */
export async function takeTurn(engine: DebateEngineInternals, round: number, phase: DebatePhase, modResult: ModeratorResult, pipelineInput: TurnPipelineInput): Promise<TurnResult> {
  const { responder } = modResult;
  const retryCallbacks = turnCallbacks(engine, responder, pipelineInput);
  const retryInput = turnRetryInput(engine, round, modResult, pipelineInput);

  engine.checkAborted();
  getGlobalRecorder()?.setEventContext({
    debate_id: engine.session.id,
    run_id: engine.session.run_id,
    speaker: responder,
    phase,
    round,
    turn_index: engine.session.transcript.length,
  });
  return engine.executeWithModelFailover(responder, async (model) => {
    pipelineInput.model = model;
    retryInput.model = model;
    return executeTurnWithRetry(retryInput, retryCallbacks);
  });
}

function parseOvergenDraft(raw: string): DraftWorkProduct {
  const parsed = parseJsonRobust(raw) as Record<string, unknown>;
  return {
    statement: (parsed.statement as string) ?? '',
    turn_symbols: Array.isArray(parsed.turn_symbols) ? parsed.turn_symbols : [],
    claim_sketches: Array.isArray(parsed.claim_sketches) ? parsed.claim_sketches : [],
    key_assumptions: Array.isArray(parsed.key_assumptions) ? parsed.key_assumptions : [],
    disagreement_type: (parsed.disagreement_type as string) ?? '',
  } as DraftWorkProduct;
}

function overgenInput(engine: DebateEngineInternals, responder: SpeakerId): Parameters<typeof runOvergenPipeline>[3] {
  const poverInfo = engine.getSoulForSpeaker(responder);
  return {
    speaker: responder,
    camps: engine.topic,
    topicId: engine.topic.id,
    existingNodes: engine.session.argument_network?.nodes ?? [],
    existingEdges: engine.session.argument_network?.edges ?? [],
    cruxes: engine.session.crux_tracker,
    label: poverInfo.label,
    pov: poverInfo.pov,
    topic: engine.session.topic.final,
    domainPhrase: engine.config.domainPhrase,
    recentTranscript: formatRecentTranscript(engine.session.transcript, engine.topic, OVERGEN_TRANSCRIPT_WINDOW_TURNS, engine.session.context_summaries),
    audience: engine.config.audience,
    currentCruxContext: engine.session.crux_tracker?.length
      ? engine.session.crux_tracker.map(c => `- ${c.description} [${c.state}]`).join('\n')
      : undefined,
    topicScope: engine.session.topic.scope,
  };
}

function runOvergen(engine: DebateEngineInternals, responder: SpeakerId, draftPromptText: string, embedFn: (text: string) => Promise<number[]>) {
  const draftModel = engine.config.stageModels?.draft ?? resolveModelForSpeaker(engine, responder);
  const draftTemp = engine.config.temperature ?? DEFAULT_TEMPERATURE;
  const draftFn = async () => {
    const raw = await engine.stageGenerate(
      draftPromptText, draftModel,
      { temperature: draftTemp },
      `${responder} overgen-draft`,
    );
    return parseOvergenDraft(raw);
  };

  const rewriteGenerateFn = async (prompt: string) =>
    engine.stageGenerate(prompt, draftModel, { temperature: draftTemp }, `${responder} overgen-rewrite`);

  return runOvergenPipeline(draftFn, rewriteGenerateFn, embedFn, overgenInput(engine, responder));
}

function recordOvergen(engine: DebateEngineInternals, responder: SpeakerId, diagnostics: OvergenDiagnostics): void {
  getGlobalRecorder()?.record({
    type: 'system.info', component: 'overgen-pipeline', level: 'info',
    speaker: responder, debate_id: engine.session?.id,
    message: `Over-gen pipeline complete: ${diagnostics.claims_pooled} pooled → ${diagnostics.claims_after_dedup} deduped → ${diagnostics.claims_selected} selected`,
    data: diagnostics as unknown as Record<string, unknown>,
  });
}

/** The statement to save: the first draft, or, when the over-generation experiment is on and works, the one it wrote. */
export async function overgenStatement(engine: DebateEngineInternals, responder: SpeakerId, { statement, pipelineResult }: TurnResult) {
  const result: { statement: string; diagnostics?: OvergenDiagnostics } = { statement };
  const embedFn = engine.config.embedFn;
  if (!engine.config.experiment_overgen_select_rewrite || !embedFn) return result;
  try {
    const draftDiagnostic = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
    const draftPromptText = draftDiagnostic?.prompt;
    if (!draftPromptText) return result;
    const overgenResult = await runOvergen(engine, responder, draftPromptText, embedFn);
    result.diagnostics = overgenResult.diagnostics;
    if (overgenResult.coherence_gate_miss) engine._overgenCoherenceGateMiss = true;
    result.statement = overgenResult.draft.statement;
    recordOvergen(engine, responder, overgenResult.diagnostics);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'overgen-pipeline', level: 'warn',
      debate_id: engine.session?.id, speaker: responder,
      message: 'Over-gen pipeline failed — using original draft',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  return result;
}
