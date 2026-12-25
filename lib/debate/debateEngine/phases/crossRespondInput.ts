// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a speaker is given for their turn in a cross-respond round (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import { citeTaxonomyOf } from '../../turnPipeline/citeShortlist.js';
import { anClaimLookupFor } from '../../turnPipeline/targetedClaims.js';
import { seatInfoFor, seatLabelFor } from '../../seatInfo.js';
import { opponentNodeFields } from '../../turnPipeline/stage-evidence.js';
import { type SpeakerId, type DebatePhase } from '../../types.js';
import { loadProvisionalWeights, buildPhaseContext, computeSaturationScore, computeConvergenceScore } from '../../phaseTransitions.js';
import { extractSpeakerVocabulary, formatVocabularyExclusion } from '../../prompts.js';
import { formatConcessionCandidatesHint } from '../../argumentNetwork.js';
import { computeStrategicHints } from '../../strategicHints.js';
import { formatCruxResolutionContext } from '../../cruxResolution.js';
import { formatVocabularyContextIn } from '../../vocabularyContext.js';
import { formatRecentTranscript, getMoveName } from '../../helpers.js';
import { computeCampInsularityRateIn, isInsularityCritical, selectCrossCampNode } from '../../schemeStagnation.js';
import { nodePovFromIdIn } from '../../nodeIdUtils.js';
import { effectiveCamp } from '../../argumentNetwork/utils.js';
import { buildInterventionBriefInjection, MOVE_RESPONSE_CONFIG, DIRECT_RESPONSE_PATTERNS } from '../../moderator.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { type TurnPipelineInput } from '../../turnPipeline.js';
import { resolveModelForSpeaker } from '../modelResolution.js';
import { buildSignalContext } from '../adaptiveStaging.js';
import { getRelevantTaxonomyContext, formatDebaterEdgeContext } from '../taxonomyContext.js';
import { getCommitmentContext, getEstablishedPointsContext } from '../context.js';
import { CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH, RECENT_TRANSCRIPT_WINDOW_TURNS, PRIOR_MOVES_DIVERSITY_WINDOW, CROSS_POV_CITATION_ACTIVATION_ROUND, CROSS_POV_NODE_DIVERSITY_LIMIT, INSULARITY_INTERVENTION_COOLDOWN_ROUNDS, INSULARITY_INTERVENTION_PER_SPEAKER_CAP } from '../../debateConfig.js';
import { leadInFields } from '../leadInContext.js';
import { getDefinedTermsContext } from '../definedTerms.js';
import { campEntries, speakerCampNodes, type CampSource } from '../../campAccessors.js';
import type { ModeratorResult } from './crossRespondModerator.js';

/**
 * t/2764 (PA t/2764#7): the insularity intervention's candidate nodes, every camp but the speaker's, camps in declared order. Read through campEntries, so a
 * topic's `camps` map gives its camps too (the walk over the whole object it replaces found no camp in that shape); on the legacy shape the nodes are the same.
 */
export function otherCampNodes(taxonomy: CampSource, pov: string): { id: string; label: string; description?: string }[] {
  return campEntries(taxonomy).filter(c => c.key !== pov).flatMap(c => [...c.nodes]);
}

/** t/2331: the CLI's evidence-stage keys, passed on only when set (kept out of runCrossRespondRound's complexity budget). */
export function evidenceConfigFields(config: Pick<DebateEngineInternals['config'], 'evidenceBudget' | 'contradictFacts' | 'planTargetNodes'>): { evidenceBudget?: { facts: number; keyPoints: number }; contradictFacts?: number; planTargetNodes?: true } {
  return {
    ...(config.planTargetNodes ? { planTargetNodes: true as const } : {}),
    ...(config.evidenceBudget ? { evidenceBudget: config.evidenceBudget } : {}),
    ...(config.contradictFacts !== undefined ? { contradictFacts: config.contradictFacts } : {}),
  };
}

// QBAF-grounded concession hint: surface strong opposing claims this debater
// hasn't attacked or already conceded. Counterbalances the rotation rule
// that blocks consecutive CONCEDE openings.
function concessionCandidates(engine: DebateEngineInternals, responder: SpeakerId) {
  const concessionAN = engine.session.argument_network;
  const priorConceded = engine.session.commitments?.[responder]?.conceded ?? [];
  const concessionHint = concessionAN
    ? formatConcessionCandidatesHint(concessionAN.nodes, concessionAN.edges, responder, priorConceded)
    : '';
  const concessionCandidateIds = concessionHint
    ? (concessionAN!.nodes
        .filter(n => effectiveCamp(n) !== responder)
        .filter(n => (n.computed_strength ?? n.base_strength ?? 0) >= CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH)
        .filter(n => !concessionAN!.edges.some(e => e.type === 'attacks' && e.source && concessionAN!.nodes.find(x => x.id === e.source)?.speaker === responder && e.target === n.id))
        .filter(n => !priorConceded.includes(n.id) && !priorConceded.includes(n.text))
        .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0))
        .slice(0, 2)
        .map(n => n.id))
    : [];
  return { concessionHint, concessionCandidateIds };
}

function priorMovesOf(engine: DebateEngineInternals, responder: SpeakerId) {
  // Collect this debater's prior move_types for diversity enforcement
  const debaterTurns = engine.session.transcript
    .filter(e => e.speaker === responder && (e.type === 'opening' || e.type === 'statement'));
  const priorMoves = debaterTurns
    .filter(e => e.metadata)
    .flatMap(e => ((e.metadata as Record<string, unknown>)?.move_types as (string | import('../../helpers.js').MoveAnnotation)[]) ?? [])
    .map(m => getMoveName(m))
    .slice(-PRIOR_MOVES_DIVERSITY_WINDOW); // Last 3 turns × ~2 moves each

  // Count turns since this debater last used a CONCEDE move
  let turnsSinceLastConcession = debaterTurns.length; // default: never conceded
  for (let i = debaterTurns.length - 1; i >= 0; i--) {
    const moves = ((debaterTurns[i].metadata as Record<string, unknown>)?.move_types as (string | import('../../helpers.js').MoveAnnotation)[]) ?? [];
    if (moves.some(m => getMoveName(m).includes('CONCEDE'))) {
      turnsSinceLastConcession = debaterTurns.length - 1 - i;
      break;
    }
  }
  return { priorMoves, turnsSinceLastConcession };
}

// Gather cross-POV node IDs for late-round citation diversity (Rec 3)
function crossPovNodeIdsFor(engine: DebateEngineInternals, round: number, pov: string, priorRefsEarly: string[]): string[] | undefined {
  return round >= CROSS_POV_CITATION_ACTIVATION_ROUND
    ? [...campEntries(engine.taxonomy).filter(c => c.key !== pov).flatMap(c => c.nodes), ...(engine.taxonomy.situations?.nodes ?? [])]
        .map(n => n.id)
        .filter(id => !priorRefsEarly.includes(id))
        .sort(() => Math.random() - 0.5)
        .slice(0, CROSS_POV_NODE_DIVERSITY_LIMIT)
    : undefined;
}

/** Whether the speaker has cited their own camp so much that another camp's view is due: critical, off cooldown and under the cap. */
function insularityDue(engine: DebateEngineInternals, round: number, responder: SpeakerId, pov: string, allSpeakerRefs: string[]): boolean {
  const insRate = computeCampInsularityRateIn(engine.topic, allSpeakerRefs, pov);   // t/2778: the topic's camps
  const campSpecificCount = allSpeakerRefs.filter(id => {
    const p = nodePovFromIdIn(engine.topic, id);
    return p && p !== 'situations' && p !== 'conflicts';
  }).length;
  if (insRate == null || !isInsularityCritical(insRate, campSpecificCount)) return false;

  const speakerInterventions = engine._insularityInterventions.filter(i => i.speaker === responder);
  const lastRoundForSpeaker = speakerInterventions.length > 0
    ? Math.max(...speakerInterventions.map(i => i.round))
    : -Infinity;
  const cooldownOk = round - lastRoundForSpeaker >= INSULARITY_INTERVENTION_COOLDOWN_ROUNDS;
  const capOk = speakerInterventions.length < INSULARITY_INTERVENTION_PER_SPEAKER_CAP;
  return cooldownOk && capOk;
}

// ── Insularity intervention (BEA RUE, t/1130) ──
/** The other-camp perspective to add to the turn's context, or ''. When there is one, it is recorded and its node becomes citable. */
function insularityInjectionFor(engine: DebateEngineInternals, round: number, responder: SpeakerId, pov: string, availablePovNodeIds: string[]): string {
  let insularityInjection = '';
  if (!engine.config.enableInsularityIntervention) return insularityInjection;
  const allSpeakerRefs = engine.session.transcript
    .filter(e => e.speaker === responder && e.type !== 'opening')
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));
  if (!insularityDue(engine, round, responder, pov, allSpeakerRefs)) return insularityInjection;

  const allCampNodes = otherCampNodes(engine.taxonomy, pov);

  const injection = selectCrossCampNode(engine.topic, pov, allSpeakerRefs, allCampNodes, engine._lastRelevanceScores ?? undefined);
  if (!injection) return insularityInjection;
  insularityInjection = `\n\n=== CROSS-CAMP PERSPECTIVE ===\nThe following perspective from the ${injection.target_camp} camp may offer a productive contrast to your current line of reasoning. Consider engaging with it:\n- [${injection.node_id}] ${injection.node_label}`;
  engine._insularityInterventions.push({
    speaker: responder,
    round,
    injected_node_id: injection.node_id,
    target_camp: injection.target_camp,
  });
  availablePovNodeIds.push(injection.node_id);
  getGlobalRecorder()?.record({
    type: 'turn.insularity_intervention', component: 'debate-engine', level: 'info',
    debate_id: engine.session?.id,
    message: `Insularity intervention: injected ${injection.node_id} (${injection.target_camp}) for ${responder}`,
    data: { speaker: responder, round, ...injection },
  });
  return insularityInjection;
}

// Rec 6: Carry forward repair hints from prior accept_with_flag turns
function flaggedHintsFor(engine: DebateEngineInternals, responder: SpeakerId): string[] | undefined {
  let priorFlaggedHints: string[] | undefined;
  if (engine.session.turn_validations) {
    const priorSpeakerEntries = engine.session.transcript
      .filter(e => e.speaker === responder && e.type !== 'opening');
    const lastEntry = priorSpeakerEntries[priorSpeakerEntries.length - 1];
    if (lastEntry) {
      const trail = engine.session.turn_validations[lastEntry.id];
      if (trail?.final?.outcome === 'accept_with_flag' && trail.final.repairHints?.length) {
        priorFlaggedHints = trail.final.repairHints;
      }
    }
  }
  return priorFlaggedHints;
}

// Extract last opponent statement for the draft quality pre-check
function lastOpponentTurn(engine: DebateEngineInternals, responder: SpeakerId) {
  const lastOpponentEntry = engine.session.transcript
    .filter(e => e.speaker !== responder && e.speaker !== 'system' && e.speaker !== 'user' && e.type !== 'opening')
    .slice(-1)[0];
  const lastOpponentStatement = lastOpponentEntry
    ? (typeof lastOpponentEntry.content === 'string' ? lastOpponentEntry.content : JSON.stringify(lastOpponentEntry.content))
    : undefined;
  return { lastOpponentEntry, lastOpponentStatement };
}

// Opponent-aware strategic hints (t/20): computed from AN + commitments, no LLM calls
function strategicHintsFor(engine: DebateEngineInternals, responder: SpeakerId, round: number) {
  const anForHints = engine.session.argument_network;
  const hintsResult = anForHints && engine.session.commitments
    ? computeStrategicHints(
        responder,
        anForHints.nodes,
        anForHints.edges,
        engine.session.commitments,
        round,
        engine.topic,
      )
    : undefined;
  if (hintsResult && hintsResult.dropped > 0) {
    console.log(`[strategic-hints] Dropped ${hintsResult.dropped} hint(s) due to char budget`);
  }
  return hintsResult?.hints;
}

function stageModelFields(engine: DebateEngineInternals) {
  return {
    briefModel: engine.config.stageModels?.brief,
    planModel: engine.config.stageModels?.plan,
    draftModel: engine.config.stageModels?.draft,
    citeModel: engine.config.stageModels?.cite,
  };
}

function pendingInterventionFields({ intervention: activeIntervention, responder }: ModeratorResult) {
  return activeIntervention ? {
    pendingIntervention: {
      move: activeIntervention.move,
      family: activeIntervention.family,
      targetDebater: activeIntervention.target_debater,
      responseField: MOVE_RESPONSE_CONFIG[activeIntervention.move]?.field ?? undefined,
      responseSchema: MOVE_RESPONSE_CONFIG[activeIntervention.move]?.schema ?? undefined,
      directResponsePattern: DIRECT_RESPONSE_PATTERNS[activeIntervention.move] ?? undefined,
      isTargeted: activeIntervention.target_debater === responder,
    },
  } : {};
}

function temperatureFields(engine: DebateEngineInternals) {
  return engine.config.temperature != null ? {
    stageTemperatures: {
      brief_temperature: engine.config.temperature,
      plan_temperature: engine.config.temperature,
      draft_temperature: engine.config.temperature,
      cite_temperature: engine.config.temperature,
    },
  } : {};
}

/** How far the current phase has run, for an adaptive debate only. */
function phaseContextOf(engine: DebateEngineInternals, round: number) {
  const w = loadProvisionalWeights();
  const coldStart = engine._phaseState!.rounds_in_phase < (
    engine._phaseState!.current_phase === 'confrontation' ? w.phase_bounds.min_confrontation_rounds
    : engine._phaseState!.current_phase === 'argumentation' ? w.phase_bounds.min_argumentation_rounds
    : w.phase_bounds.min_concluding_rounds
  );
  const satScore = engine._signalRegistry
    ? computeSaturationScore(engine._signalRegistry, buildSignalContext(engine, round), coldStart) : 0;
  const convScore = engine._signalRegistry
    ? computeConvergenceScore(buildSignalContext(engine, round), coldStart) : 0;
  const pc = buildPhaseContext(engine._phaseState!, engine._adaptiveConfig!, satScore, convScore);
  return { rationale: pc.rationale, phase_progress: pc.phase_progress, approaching_transition: pc.approaching_transition };
}

function phaseContextFields(engine: DebateEngineInternals, round: number) {
  return engine._phaseState && engine._adaptiveConfig ? { phaseContext: phaseContextOf(engine, round) } : {};
}

function cruxFields(engine: DebateEngineInternals) {
  return {
    priorCruxContext: engine._priorCruxContext || undefined,
    currentCruxContext: engine.session.crux_tracker?.length
      ? formatCruxResolutionContext(engine.session.crux_tracker)
      : undefined,
    explorationPriming: engine._explorationPriming || undefined,
  };
}

function sourceFields(engine: DebateEngineInternals) {
  return {
    topicScope: engine.session.topic.scope ?? undefined,
    topicStructure: engine.session.topic_structure ?? undefined,
    salienceBeacon: engine.config.salienceBeacon ?? false,
    sourceContent: engine.session.document_analysis ? undefined : engine.config.sourceContent,
    documentAnalysis: engine.session.document_analysis,
  };
}

// Read prior turn's ignored evidence so the pipeline can penalise those docs
function ignoredDocIdsOf(engine: DebateEngineInternals, responder: SpeakerId): string[] | undefined {
  const priorSamePoV = engine.session.transcript
    .filter(e => e.speaker === responder && e.type === 'statement')
    .slice(-1)[0];
  return (priorSamePoV?.metadata as Record<string, unknown> | undefined)
    ?.ignored_evidence_doc_ids as string[] | undefined;
}

function citableNodeIds(engine: DebateEngineInternals, pov: string): string[] {
  return [
    ...speakerCampNodes(engine.taxonomy, pov).map(n => n.id),
    ...(engine.taxonomy.situations?.nodes?.map(n => n.id) ?? []),
  ];
}

/** Everything the speaker's turn is given, and the parts of it the round records afterwards. */
export async function buildTurnInput(engine: DebateEngineInternals, round: number, phase: DebatePhase, modResult: ModeratorResult, info: ReturnType<typeof engine.getSoulForSpeaker>) {
  const { responder, focusPoint, addressing, intervention: activeIntervention } = modResult;
  // priorRefs is also fed to the prompt below; computing it here lets
  // retrieval diversify AGAINST recently-cited nodes as well.
  const priorRefsEarly = engine.session.transcript
    .filter(e => e.speaker === responder && e.type !== 'opening')
    .slice(-2)
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));

  const citeCapture: { render?: (allow: ReadonlySet<string>) => string; candidates?: { id: string; text: string; situation: boolean }[] } = {};
  const taxonomyContext = await getRelevantTaxonomyContext(engine, info.pov, priorRefsEarly, citeCapture);
  const commitmentContext = getCommitmentContext(engine, responder);
  const establishedPoints = getEstablishedPointsContext(engine, responder) + getDefinedTermsContext(engine);
  const { text: debaterEdgeContext, edges_used: responderEdgesUsed } = formatDebaterEdgeContext(engine, info.pov);

  const { concessionHint, concessionCandidateIds } = concessionCandidates(engine, responder);
  const updatedTranscript = formatRecentTranscript(engine.session.transcript, engine.topic, RECENT_TRANSCRIPT_WINDOW_TURNS, engine.session.context_summaries);

  const { priorMoves, turnsSinceLastConcession } = priorMovesOf(engine, responder);

  // Reuse priorRefsEarly (computed before retrieval) for prompt-side rotation guidance.
  const priorRefs = priorRefsEarly;
  const availablePovNodeIds = citableNodeIds(engine, info.pov);

  const crossPovNodeIds = crossPovNodeIdsFor(engine, round, info.pov, priorRefsEarly);

  const insularityInjection = insularityInjectionFor(engine, round, responder, info.pov, availablePovNodeIds);

  const priorFlaggedHints = flaggedHintsFor(engine, responder);

  // ── 4-stage pipeline: BRIEF → PLAN → DRAFT → CITE ──
  const turnVocabContext = engine.config.vocabulary
    ? '\n' + formatVocabularyContextIn(engine.topic, { pov: info.pov, ...engine.config.vocabulary })
    : '';
  // Inject moderator intervention context into the debater's BRIEF stage
  const interventionInjection = activeIntervention
    ? buildInterventionBriefInjection(activeIntervention, undefined, seatLabelFor(engine.topic, activeIntervention.target_debater))   // t/2880: the target's label from the topic
    : '';

  const { lastOpponentEntry, lastOpponentStatement } = lastOpponentTurn(engine, responder);

  const strategicHints = strategicHintsFor(engine, responder, round);

  const priorIgnoredDocIds = ignoredDocIdsOf(engine, responder);

  const vocabTerms = extractSpeakerVocabulary(engine.session.transcript, responder);
  const vocabularyExclusion = formatVocabularyExclusion(vocabTerms);

  const pipelineInput: TurnPipelineInput = {
    label: info.label,
    pov: info.pov,
    soul: info,
    personality: info.personality,
    camps: engine.topic,
    opponentSouls: Object.fromEntries(
      engine.config.activePovers
        .filter(id => id !== responder && (id as string) !== 'user')
        .map(id => [id, engine.getSoulForSpeaker(id)]),
    ),
    topic: engine.session.topic.final,
    domainPhrase: engine.config.domainPhrase,
    background: engine.session.topic.background || undefined,
    taxonomyContext: taxonomyContext + turnVocabContext + interventionInjection + insularityInjection,
    anClaimLookup: anClaimLookupFor(engine.session.argument_network, seatInfoFor(engine.topic)),
    citeTaxonomy: citeTaxonomyOf(citeCapture, taxonomyContext, turnVocabContext, interventionInjection + insularityInjection),
    commitmentContext,
    establishedPoints,
    edgeContext: debaterEdgeContext,
    concessionHint,
    recentTranscript: updatedTranscript,
    focusPoint,
    addressing,
    phase,
    round, // t/2575, t/2577: the real round, shown in the draft-quality check prompts
    priorMoves,
    turnsSinceLastConcession,
    priorRefs,
    availablePovNodeIds,
    availablePolicyIds: [...engine.getPolicyIds()],
    crossPovNodeIds,
    priorFlaggedHints,
    vocabularyExclusion,
    ...cruxFields(engine),
    useBackgroundPrompt: engine.config.useBackgroundPrompt,
    ...sourceFields(engine),
    audience: engine.config.audience,
    model: resolveModelForSpeaker(engine, responder),
    ...stageModelFields(engine),
    ...pendingInterventionFields(modResult),
    lastOpponentStatement,
    ...opponentNodeFields(lastOpponentEntry),
    ...evidenceConfigFields(engine.config),
    ...leadInFields(engine),
    strategicHints: strategicHints?.length ? strategicHints : undefined,
    sourceEvidenceIndex: engine.sourceEvidenceIndex,
    docTitles: engine.docTitles as unknown as import('../../evidenceFromSummaries.js').DocTitleMap | undefined,
    ignoredEvidenceDocIds: priorIgnoredDocIds,
    suppressedHints: engine.getSuppressedHints(),
    ...temperatureFields(engine),
    ...phaseContextFields(engine, round),
  };
  return { pipelineInput, taxonomyContext, commitmentContext, responderEdgesUsed, concessionCandidateIds };
}
