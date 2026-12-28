// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { tagRegistryFor } from '../../../utils/topicTagRegistry';
import { seatInfoFor } from '@lib/debate/seatInfo';
import { storeSeatLabel } from '../shared/storeSeatLabel';
import type { StateCreator } from 'zustand';
import type { DebateStore } from '../types';
import type { ReflectionEdit, ReflectionResult, ReflectionDecision } from '../types';
import { applyReflectionChangeFields, nodeHistoryFor } from './reflectionInstructions';
import type { ReflectionInstructions, ReflectionNodeHistory } from '@lib/debate/prompts/reflectionScoped';
import type { ReflectionChangeFields } from '@lib/debate/reflectionChange';
import {
  formatSaveError, collectKnownNodeIds, recordApplyEditCalled, recordEditNotFound, recordEditSaveFailure, recordApplyProposalStart, recordProposalFailure,
  recordProposalSaveFailure, ensureEdgesFileLoaded, liveProposalEdges, buildProposalEdges, stageProposalEdges,
} from './reflectionApplyRecords';
import { withReflectionDecision, appliedDecision, dismissedDecision } from './reflectionDecisions';
import { applyEditAsNewItem, type AsNewItemResult } from './reflectionAsNewItem';
import { validatePovTags } from '@lib/schema/povTags';
import { annotateTagChecks, evaluateTagGate, TAG_GATE_ENFORCED, tagsFingerprint, CUSTODIAN_CHECK_BACKEND } from './reflectionTagGate';
import type {
  DebateSession,
  SpeakerId,
  TranscriptEntry,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  GapInjection,
  CrossCuttingProposal,
} from '../../../types/debate';
import { POV_KEYS } from '../../../types/debate';
import type { PovNode, CrossCuttingNode as SituationNode, GraphAttributes, Category, Pov, Edge } from '../../../types/taxonomy';
import type { ModeratorState, SelectionResult, ModeratorIntervention, InterventionMetadata, DebatePhase } from '@lib/debate/types';
import type { PoverResponseMeta, MoveAnnotation } from '@lib/debate/helpers';
import type { PhaseState, PhaseTransitionConfig, SignalContext, Signal } from '@lib/debate/types';
import type { ProcessRewardEntry } from '@lib/debate/types';
import type { ModeratorSelectionCallbacks, ModeratorSelectionInput, TurnRetryCallbacks, TurnRetryInput } from '@lib/debate/orchestration';
import type { TurnPipelineInput } from '@lib/debate/turnPipeline';
import type { TurnAttempt, TurnValidation, TurnValidationTrail, TaxonomySuggestion } from '../../../types/debate';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { trackDebateTurn, trackDebateExtraction } from '../../../lib/analyticsEmitter';
import { triggerManualDump } from '../../../lib/flightRecorderInit';
import { generateId, nowISO, stripCodeFences, parseAIJson, parseAtMention, formatRecentTranscript, parsePoverResponse, hashString, looksTruncated, defaultGraphAttributes } from '@lib/debate/helpers';
import { getMoveName, SUPPORT_MOVES } from '@lib/debate/helpers';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';
import { formatArgumentNetworkContext, formatCommitments, formatEstablishedPoints, updateUnansweredLedger, formatConcessionCandidatesHint, computeClaimTaxonomyAttribution } from '../../../prompts/argumentNetwork';
import { formatAmbiguousWordsRule, formatVocabularyContext } from '@lib/debate/vocabularyContext';
import {
  debateResponsePrompt,
  crossRespondPrompt,
  reflectionPrompt,
  dolceComplianceRetryPrompt,
  midDebateGapPrompt,
  crossCuttingNodePrompt,
} from '../../../prompts/debate';
import { newItemSuggestionsToProposals, filterNoOpReflectionEdits } from '@lib/debate/confidenceEvolution';
import type { RawNewItemSuggestion } from '@lib/debate/confidenceEvolution';
import type { NewPovItemProposal } from '@lib/debate/types/session';
import { checkDolceCompliance } from '../../../utils/dolceCompliance';
import { nodeTypeFromId } from '@lib/debate/nodeIdUtils';
import {
  computeNodeEngagement,
  validateEditEvidence,
  type NodeEngagement,
  type EngagementTranscriptEntry,
} from '@lib/debate/reflectionScope';
import type { ReflectionTaxonomyNode } from '@lib/debate/prompts/reflection';
import { computeQbafStrengths } from '@lib/debate/qbaf';
import type { QbafNode, QbafEdge } from '@lib/debate/qbaf';
import { factCheckToBaseStrength } from '@lib/debate/argumentNetwork';
import { needsGc, pruneArgumentNetwork, GC_TRIGGER, GC_TARGET } from '@lib/debate/networkGc';
import { getDebatePhase } from '@lib/debate/types';
import { resolveTurnValidationConfig } from '@lib/debate/turnValidator';
import { computeConvergenceSignals } from '@lib/debate/convergenceSignals';
import { computeProcessReward } from '@lib/debate/processReward';
import { updateCruxTracker } from '@lib/debate/cruxResolution';
import { computeTaxonomyGapAnalysis } from '@lib/debate/taxonomyGapAnalysis';
import {
  updateModeratorState,
  MOVE_RESPONSE_CONFIG,
  DIRECT_RESPONSE_PATTERNS,
  computeDebateHealthScore,
} from '@lib/debate/moderator';
import { runModeratorSelection, executeTurnWithRetry } from '@lib/debate/orchestration';
import { pruneSessionData, pruneModeratorState } from '@lib/debate/sessionPruning';
import {
  loadProvisionalWeights,
  initPhaseState,
  evaluatePhaseTransition,
  advanceRound,
  applyTransition,
  buildSignalRegistry,
  computeSaturationScore,
  computeConvergenceScore,
  detectCruxNodes,
} from '@lib/debate/phaseTransitions';
import { runTurnPipeline, assemblePipelineResult } from '@lib/debate/turnPipeline';
import { evaluateLookaheadPerClaim, buildClaimAnalysis } from '@lib/debate/lookaheadGate';
import type { LookaheadDiagnostics, LookaheadGateResult, ClaimAnalysis, PerClaimResult } from '@lib/debate/lookaheadGate';
import { shouldRunGapCheck, findUnengagedHighRelevanceNodes, collectEngagedNodeIds, MAX_GAP_INJECTIONS } from '@lib/debate/gapCheck';
import { computeTreePriority } from '@lib/debate/desirePriority';
import { computeOperationality } from '@lib/debate/intentionOperationality';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { allPovNodeIds, resolveNodeId } from '../../useTaxonomyStore/superseded'; // t/4355
import { usePromptConfigStore } from '../../usePromptConfigStore';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { getConfiguredModel, getSpeakerModel } from '../shared/modelConfig';
import { generateTextWithProgress, phaseGuardedSet, summarizeTranscriptEntry, makeStageGenerate, routeTurnValidatorHintsIntoSuggestions, getSourceEvidenceIndex, getDocTitles } from '../shared/generation';
import { createDebateGuard, newAbortController, _abortController, claimDebateDriver, releaseDebateDriver, isDailyLimitError, DAILY_LIMIT_MESSAGE, isCancellationError } from '../shared/guards';
import { pushWarning, recordDiagnostic, recordSignalHistory, getSignalValue, movingAverageSignal, incrementGapInjectionCount, _gapInjectionCount } from '../shared/diagnostics';
import { runNeutralCheckpoint } from '../shared/neutralCheckpoint';
import { seatSouls } from '../shared/seatSouls';
import { enrichPolicyRefs, serializeNodeSourceMap, formatEdgeContext, formatDebaterEdgeContext, getRelevantTaxonomyContext, getAllKnownNodeIds, getAllPolicyIds, findNodeMetaInStore, getTaxonomyContext } from '../shared/taxonomyContext';
import { extractClaimsAndUpdateAN, commitAnNodes, detectZeroClaims } from '../shared/argumentNetwork';
import { debateGenerateText } from '../shared/rateLimitRetry'; // t/916: short-429 retry
import { campFile, campKeysOf } from '../../useTaxonomyStore/campFiles'; // t/2674 PR1
import { storeTopic } from '../shared/storeTopic';
import { storeNodePrefix } from '../shared/storeSeats';

export interface DebateReflectionSlice {
  /** `fullTaxonomySweep` (t/3512) additionally offers the camp's never-engaged nodes — opt-in,
   *  because the debate provides no evidence about them. Default: engaged nodes only. */
  /** The instructions of the last run, so a retry uses the same ones (t/3567). */
  reflectionInstructions: ReflectionInstructions;
  requestReflections: (options?: { fullTaxonomySweep?: boolean; caller?: string; instructions?: ReflectionInstructions }) => Promise<void>;
  /** `allowUnsupportedEvidence` (t/3512) applies an edit the evidence check flagged — the caller
   *  must be an explicit human override; without it such an edit is refused. */
  /** `allowCrossTag` (t/4214 R-3) applies an edit the tag gate flagged (foreign, conflict, unchecked or a stale
   *  check) — again only on an explicit, confirmed human override, which is recorded. While TAG_GATE_ENFORCED is
   *  off, a flagged edit applies and `note` carries the would-block reason. */
  applyReflectionEdit: (pover: string, editIndex: number, overrides?: { label?: string; description?: string }, options?: { regeneratePhrases?: boolean; allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean; leftOut?: string[] }) => Promise<{ ok: boolean; error?: string; enrichNodeId?: string; note?: string; refusedBy?: ApplyRefusal }>;
  retryReflectionEditAfterFix: (pover: string, editIndex: number) => Promise<{ ok: boolean; error?: string }>;
  /** Keep the item and save this text as a narrower one under it, instead of rewriting it (t/3622). */
  applyReflectionEditAsNewItem: (pover: string, editIndex: number, text: { label: string; description: string }, options?: { allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean }) => Promise<AsNewItemResult>;
  dismissReflectionEdit: (pover: string, editIndex: number) => void;
  /** Apply a `propose_new` proposal (t/1773): create the new POV node AND persist its
   *  proposed edges atomically (one save) — no orphaned node. Edge targets are
   *  re-validated against live node ids at apply time. */
  /** `povTags` (t/4214 R-6b) is the reviewer's choice of tags for the new node; omitted, the seat's own tag applies
   *  (R-4). An empty array leaves the node untagged, which takes it out of every wing's Scope (t/3955), so it is
   *  recorded as a coverage gap. */
  applyReflectionProposal: (pover: string, proposalIndex: number, options?: { povTags?: string[] }) => Promise<{ ok: boolean; error?: string; createdNodeId?: string }>;
  dismissReflectionProposal: (pover: string, proposalIndex: number) => void;
  retryEnrichment: (nodeId: string, pov: Pov) => Promise<void>;
}

/** Key for `newItemProposalStatus` — a propose_new item's disposition (t/1773). */
const proposalStatusKey = (pover: string, proposalIndex: number) => `${pover}#${proposalIndex}`;

type ReflectionSet = Parameters<StateCreator<DebateStore, [], [], DebateReflectionSlice>>[0];
type ReflectionGet = Parameters<StateCreator<DebateStore, [], [], DebateReflectionSlice>>[1];

/**
 * Provisional weight assignment (t/148) for a freshly-created reflection node — an
 * initial priority (Desires) or operationality (Intentions) with a history entry; Beliefs get none (t/1121).
 * Shared by the `add` edit path and the propose_new apply path (t/1773).
 */
export function assignProvisionalWeight(povKey: Pov, nodeId: string, category: Category): void {
  // t/1121 (PI t/1093#18): a stored Belief confidence is official and the formula is diagnostic only, so a new
  // Belief stays empty (shown as '?') instead of getting a formula value.
  if (category === 'Beliefs') return;
  const taxStore = useTaxonomyStore.getState();
  const createdNode = campFile(taxStore, povKey)?.nodes.find(n => n.id === nodeId);
  if (!createdNode) return;
  const today = new Date().toISOString().slice(0, 10);
  if (category === 'Desires') {
    const priority = computeTreePriority(createdNode);
    taxStore.updatePovNode(povKey, nodeId, {
      priority,
      priority_history: [{ date: today, value: priority, delta: 0, reason: 'provisional — reflection' }],
    });
  } else if (category === 'Intentions') {
    const operationality = computeOperationality(createdNode);
    taxStore.updatePovNode(povKey, nodeId, {
      operationality,
      operationality_history: [{ date: today, value: operationality, delta: 0, reason: 'provisional — reflection' }],
    });
  }
}

/** The enrichment response's fields in merge order; `true` marks a list field, copied only when non-empty. */
const ENRICHED_ATTRIBUTE_FIELDS: readonly (readonly [string, boolean])[] = [
  ['epistemic_type', false], ['rhetorical_strategy', false], ['assumes', true], ['falsifiability', false], ['audience', false],
  ['emotional_register', false], ['intellectual_lineage', true], ['steelman_vulnerability', false], ['node_scope', false], ['attribution_text', false],
];

/**
 * Merge an AI enrichment response into a node's existing graph attributes — each field
 * copied only when present. Shared by the reflection-apply enrichment path and the
 * retryEnrichment path so both reach identical attribute fidelity.
 */
function buildEnrichedGraphAttributes(currentAttrs: GraphAttributes | undefined, enriched: any): GraphAttributes {
  const merged: Record<string, unknown> = { ...currentAttrs };
  for (const [key, isList] of ENRICHED_ATTRIBUTE_FIELDS) {
    const value = enriched[key];
    if (isList ? value?.length > 0 : value) merged[key] = value;
  }
  return merged as GraphAttributes;
}

/**
 * Clear the `_phrase_regen_pending` dirty flag once attributes + embeddings are fully
 * persisted, then save. No-op if the flag is already gone. Shared by both enrichment paths.
 */
async function clearPhraseRegenPending(povKey: Pov, nodeId: string): Promise<void> {
  const finalNode = campFile(useTaxonomyStore.getState(), povKey)?.nodes.find(n => n.id === nodeId);
  if (finalNode?.graph_attributes?._phrase_regen_pending) {
    const finalAttrs = { ...finalNode.graph_attributes };
    delete finalAttrs._phrase_regen_pending;
    useTaxonomyStore.getState().updatePovNode(povKey, nodeId, { graph_attributes: finalAttrs });
    await useTaxonomyStore.getState().save();
  }
}

/** Format a taxonomy save error with its per-field validation details (shared by the three apply paths). */
/** Mark one reflection edit `approved` in-place, re-reading the freshest reflections (shared by apply + retry-after-fix). */
function markReflectionEditApproved(pover: string, editIndex: number, set: ReflectionSet, get: ReflectionGet): void {
  const freshReflections = get().reflections;
  const updated = freshReflections.map(r => {
    if (r.pover !== pover) return r;
    return {
      ...r,
      edits: r.edits.map((e, i) => i === editIndex ? { ...e, status: 'approved' as const } : e),
    };
  });
  set({ reflections: updated });
}

/**
 * Save a reflection decision into the debate file's reflection snapshot (t/4214 R-5), so the M2 override rate
 * can be measured from saved debates. A missing snapshot (an older debate) is logged and skipped; the
 * in-memory decision stands either way.
 */
async function persistReflectionDecision(
  pover: string, target: { kind: 'edit' | 'proposal'; index: number }, decision: ReflectionDecision,
  set: ReflectionSet, get: ReflectionGet,
): Promise<void> {
  const debate = get().activeDebate;
  const updated = debate ? withReflectionDecision(debate, pover, target, decision) : null;
  if (!updated) {
    getGlobalRecorder()?.record({
      type: 'state.error', component: 'reflection-decision', level: 'warn',
      message: 'reflection decision not saved: the debate has no reflection snapshot for this seat',
      data: { pover, ...target, outcome: decision.outcome },
    });
    return;
  }
  set({ activeDebate: updated });
  await get().saveDebate('reflectionDecision');
}

/**
 * Mark an applied edit approved and save the decision (shared by apply and retry-after-fix). An edit the evidence
 * check flagged can only have been applied through the evidence override, so it is recorded as `overridden`.
 */
async function recordEditApplied(pover: string, editIndex: number, edit: ReflectionEdit, crossTagOverridden: boolean, set: ReflectionSet, get: ReflectionGet): Promise<void> {
  markReflectionEditApproved(pover, editIndex, set, get);
  const overrides: ('evidence' | 'cross_tag')[] = [];
  if (edit.evidence_supported === false) overrides.push('evidence');
  if (crossTagOverridden) overrides.push('cross_tag');
  await persistReflectionDecision(pover, { kind: 'edit', index: editIndex }, appliedDecision(overrides), set, get);
}

/** A node's live `pov_tags` from the taxonomy store. */
function liveNodeTags(pov: string, nodeId: string): string[] | undefined {
  const file = campFile(useTaxonomyStore.getState(), pov) as { nodes?: { id: string; pov_tags?: string[] }[] } | undefined;
  return file?.nodes?.find(n => n.id === nodeId)?.pov_tags;
}

/**
 * R-3 tag gate (t/4214, spec t/4211 §3): refuse a flagged edit unless `allowCrossTag`, recording either the
 * refusal or the override. Returns the refusal message, or whether the gate was overridden. While
 * TAG_GATE_ENFORCED is off, a block is recorded as a would-block WARN and returned as a non-blocking note.
 */
function applyTagGate(
  pover: string, editIndex: number, edit: ReflectionEdit, finalLabel: string, finalDescription: string, allowCrossTag: boolean,
): { refusal: string | null; overridden: boolean; note?: string } {
  const gate = evaluateTagGate(edit, pover, edit.node_id ? liveNodeTags(pover, edit.node_id) : undefined, finalLabel, finalDescription);
  if (!gate.block) return { refusal: null, overridden: false };
  const data = tagGateRecordData(pover, editIndex, edit, gate.block);
  if (!TAG_GATE_ENFORCED) {
    getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEdit.cross_tag_would_block', data: { ...data, reason: gate.reason } });
    return { refusal: null, overridden: false, note: gate.reason };
  }
  if (!allowCrossTag) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEdit.refused_cross_tag', data });
    return { refusal: `${gate.reason} Review it; apply anyway to override.`, overridden: false };
  }
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEdit.cross_tag_overridden', data });
  return { refusal: null, overridden: true };
}

/** The recorder payload shared by the three tag-gate outcomes. */
function tagGateRecordData(pover: string, editIndex: number, edit: ReflectionEdit, block: unknown): Record<string, unknown> {
  return { pover, editIndex, node_id: edit.node_id, block, relation: edit.tag_check?.relation, custodians: edit.tag_check?.custodians, verdicts: edit.tag_check?.verdicts };
}

/**
 * Evidence gate (t/3512): an edit whose cited claims do not reference the node it edits is not applied. The debate
 * did not test that node, so the edit has no warrant — the human can still override deliberately (ReflectionsPanel
 * asks first), which is recorded. Returns the refusal message, or null when the edit passes or was overridden.
 */
function applyEvidenceGate(pover: string, editIndex: number, edit: ReflectionEdit, allowUnsupportedEvidence: boolean): string | null {
  if (edit.evidence_supported !== false) return null;
  if (!allowUnsupportedEvidence) {
    getGlobalRecorder()?.record({
      type: 'state.error', component: 'reflection-edit', level: 'warn',
      message: 'applyReflectionEdit.refused_unsupported_evidence',
      data: { pover, editIndex, node_id: edit.node_id, evidence_entries: edit.evidence_entries, engagement: edit.engagement, note: edit.evidence_note },
    });
    return `Unsupported by debate evidence — ${edit.evidence_note ?? 'no cited claim references this node'}. Review the rationale; apply anyway to override.`;
  }
  getGlobalRecorder()?.record({
    type: 'state.change', component: 'reflection-edit', level: 'warn',
    message: 'applyReflectionEdit.unsupported_evidence_overridden',
    data: { pover, editIndex, node_id: edit.node_id, note: edit.evidence_note },
  });
  return null;
}

/** Which apply-time gate refused an edit; the panel arms the matching override (t/4214 R-6). */
export type ApplyRefusal = 'evidence' | 'cross_tag';

/**
 * The apply-time gates, in order: the evidence gate (t/3512) and the tag gate (t/4214 R-3). Each refuses a flagged
 * edit unless its own override is set, and records the refusal or the override. Returns the text to write.
 */
function runApplyGates(
  pover: string, editIndex: number, edit: ReflectionEdit,
  overrides: { label?: string; description?: string } | undefined,
  options: { allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean } | undefined,
): { refusal: string | null; refusedBy?: ApplyRefusal; finalLabel: string; finalDescription: string; crossTagOverridden: boolean; tagNote?: string } {
  const finalLabel = overrides?.label ?? edit.proposed_label;
  const finalDescription = overrides?.description ?? edit.proposed_description;
  const evidenceRefusal = applyEvidenceGate(pover, editIndex, edit, !!options?.allowUnsupportedEvidence);
  if (evidenceRefusal) return { refusal: evidenceRefusal, refusedBy: 'evidence', finalLabel, finalDescription, crossTagOverridden: false };
  const tagGate = applyTagGate(pover, editIndex, edit, finalLabel, finalDescription, !!options?.allowCrossTag);
  return { refusal: tagGate.refusal, ...(tagGate.refusal ? { refusedBy: 'cross_tag' as const } : {}), finalLabel, finalDescription, crossTagOverridden: tagGate.overridden, tagNote: tagGate.note };
}

/** The DOLCE compliance retries, then the t/4214 R-2 tag check on the final text. True when the run went stale. */
async function runReflectionPostChecks(
  edits: ReflectionEdit[], povKey: string, model: string, info: { label: string }, activeDebate: DebateSession,
  set: ReflectionSet, isStillValid: () => boolean,
): Promise<boolean> {
  if (await runDolceComplianceRetries(edits, model, info, activeDebate, set, isStillValid)) return true;
  set({ debateActivity: `${info.label}: checking edits against the other wings…` });
  await annotateTagChecks(edits, {
    pov: povKey,
    seatTag: activeDebate.seat_tags?.[povKey as SpeakerId]?.pov_tag ?? null,
    nodeTags: (nodeId) => liveNodeTags(povKey, nodeId),
    generateText: (prompt, m, timeoutMs, temperature) => debateGenerateText('reflection tag check', prompt, m, timeoutMs, temperature),
    hasCheckKey: () => api.hasApiKey(CUSTODIAN_CHECK_BACKEND),
    debateId: activeDebate.id,
  }, isStillValid);
  return !isStillValid();
}

/** Fire-and-forget form for the synchronous dismiss actions; a failure is recorded, never thrown. */
function persistReflectionDecisionInBackground(
  pover: string, target: { kind: 'edit' | 'proposal'; index: number }, decision: ReflectionDecision,
  set: ReflectionSet, get: ReflectionGet,
): void {
  persistReflectionDecision(pover, target, decision, set, get).catch((err: unknown) => {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'reflection-decision', level: 'error',
      message: 'saving a dismissed reflection decision failed',
      data: { pover, ...target },
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  });
}

/**
 * The tag a new node from this seat gets (t/4214 R-4, spec t/4211 §3.1): the tagged seat's own tag. An untagged
 * seat on a POV that has tags leaves the node untagged and records a coverage-gap WARN, so the node can't drop
 * out of Scope unnoticed. A POV with no tags (Accelerationist, Safetyist today) is unaffected.
 */
function proposalNodeTags(povKey: Pov, nodeId: string, pover: string, get: ReflectionGet): string[] | undefined {
  const seatTag = get().activeDebate?.seat_tags?.[pover as SpeakerId]?.pov_tag;
  const povHasTags = (tagRegistryFor(storeTopic()).povs[povKey] ?? []).length > 0; // t/3509
  if (!seatTag) {
    if (povHasTags) {
      getGlobalRecorder()?.record({
        type: 'state.change', component: 'reflection-proposal', level: 'warn',
        message: 'reflection.new_node_untagged: an untagged seat created a node on a POV that has tags; it is a coverage gap for the tag-proposal pipeline',
        data: { node_id: nodeId, pov: povKey, pover },
      });
    }
    return undefined;
  }
  const problems = validatePovTags(nodeId, [seatTag]);
  if (problems.length > 0) {
    getGlobalRecorder()?.record({
      type: 'state.error', component: 'reflection-proposal', level: 'warn',
      message: 'reflection.new_node_tag_invalid: the seat tag failed validatePovTags; the node is left untagged',
      data: { node_id: nodeId, pov: povKey, seat_tag: seatTag, problems },
    });
    return undefined;
  }
  return [seatTag];
}

type TaxStore = ReturnType<typeof useTaxonomyStore.getState>;
type AddNodeResult = { ok: true; nodeId: string } | { ok: false; error: string };

/** t/1564 backstop: every id in the three POV files, snapshotted before a node is created, to detect a colliding new id. */
function snapshotPovNodeIds(): Set<string> {
  const ids = new Set<string>();
  for (const p of campKeysOf(useTaxonomyStore.getState())) {
    for (const n of (campFile(useTaxonomyStore.getState(), p)?.nodes ?? []) as { id: string }[]) ids.add(n.id);
  }
  return ids;
}

/** createPovNode, retried once after a loadAll when the POV file isn't resident. Returns the new id, or an empty value. */
async function createPovNodeWithRetry(taxStore: TaxStore, povKey: Pov, category: Category): Promise<string> {
  let newId = taxStore.createPovNode(povKey, category);
  if (!newId && !campFile(useTaxonomyStore.getState(), povKey)) {
    await taxStore.loadAll(true);
    newId = taxStore.createPovNode(povKey, category);
  }
  return newId;
}

/** Record a created id that already exists and return the error the caller re-returns verbatim. */
function recordCollidingNodeId(component: 'reflection-edit' | 'reflection-proposal', newId: string, pover: string): AddNodeResult {
  getGlobalRecorder()?.record({ type: 'system.error', component, level: 'error', message: 'createPovNode generated colliding ID', data: { newId, pover } });
  return { ok: false, error: `Generated ID ${newId} already exists — refusing to overwrite. Please retry.` };
}

/**
 * The `add` edit branch of applyReflectionEdit: create a fresh POV node (with the t/1564
 * collision backstop and a loadAll retry when the pov file isn't resident), stamp its
 * label/description/attrs, and assign a provisional weight (t/148). Returns the new node id
 * or an actionable error the caller re-returns verbatim.
 */
async function createReflectionAddNode(
  opts: { povKey: Pov; edit: ReflectionEdit; finalLabel: string; finalDescription: string; startTime: number; pover: string; editIndex: number },
  taxStore: TaxStore,
  get: ReflectionGet,
): Promise<AddNodeResult> {
  const { povKey, edit, finalLabel, finalDescription, startTime, pover, editIndex } = opts;
  // t/1564 backstop: snapshot existing IDs before creation so we can detect collisions
  const preExistingIds = snapshotPovNodeIds();
  const newId = await createPovNodeWithRetry(taxStore, povKey, edit.category);
  if (!newId) {
    const duration = Math.round(performance.now() - startTime);
    getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'error', message: 'applyReflectionEdit.result', data: { ok: false, error: 'createPovNode returned empty', pover, editIndex, pov_loaded: !!campFile(useTaxonomyStore.getState(), povKey), duration_ms: duration } });
    return { ok: false, error: 'Failed to create taxonomy node. Taxonomy data may not be loaded.' };
  }
  if (preExistingIds.has(newId)) return recordCollidingNodeId('reflection-edit', newId, pover);
  const debateId = get().activeDebateId;
  taxStore.updatePovNode(povKey, newId, {
    label: finalLabel,
    description: finalDescription,
    graph_attributes: defaultGraphAttributes(povKey, edit.category),
    debate_refs: debateId ? [debateId] : [],
  }, { source: 'debate_reflection', debateId: debateId ?? undefined, reason: edit.rationale || undefined });
  // Provisional weight assignment (t/148) — new nodes get an initial weight immediately
  assignProvisionalWeight(povKey, newId, edit.category);
  return { ok: true, nodeId: newId };
}

/** Inverse of idGenerator's CATEGORY_SLUG — maps the genus word used in the mandated
 *  genus-differentia description format (Line 1: "A Belief/Desire/Intention within...")
 *  back to the taxonomy's plural Category value. */
const GENUS_TO_CATEGORY: Record<string, Category> = {
  belief: 'Beliefs',
  desire: 'Desires',
  intention: 'Intentions',
};

/** Parse the proposed category out of a reflection edit's description text (t/3492).
 *  `edit.category` reflects the node's CURRENT category for edit_existing edits — the
 *  reflection prompt never updates it when a QUALIFY/REVISE changes the genus word — so the
 *  only signal for a category change is the mandated Line 1 genus-differentia opening.
 *  Returns null when the description doesn't match the format (graceful no-op, not an error). */
function parseProposedCategory(description: string): Category | null {
  const match = description.trimStart().match(/^An?\s+(Belief|Desire|Intention)\b/i);
  if (!match) return null;
  return GENUS_TO_CATEGORY[match[1].toLowerCase()] ?? null;
}

/** A deprecation's description: the reviewer's text, else a `[DEPRECATED]` marker on the current one. */
function deprecatedDescription(edit: ReflectionEdit, finalDescription: string): string {
  return finalDescription || `[DEPRECATED] ${edit.current_description || ''}`;
}

/**
 * The `edit_existing` branch of applyReflectionEdit: revise/qualify updates label+description;
 * deprecate prefixes a `[DEPRECATED]` marker when no explicit description is supplied.
 * If the proposed description's genus word implies a different BDI category than the node's
 * current one, cascades the rename via `movePovNodeCategory` (t/3492) and returns the new node
 * id so the caller can enrich/track the renamed node instead of the now-stale old id.
 */
function applyReflectionEditToExistingNode(
  povKey: Pov, edit: ReflectionEdit, finalLabel: string, finalDescription: string,
  taxStore: TaxStore, get: ReflectionGet, leftOut?: string[],
): string | null {
  if (!edit.node_id) return null;
  const reflectionSource = { source: 'debate_reflection' as const, debateId: get().activeDebateId ?? undefined, reason: edit.rationale || undefined, leftOut }; // t/3604
  const label = finalLabel || edit.current_label || '';
  if (edit.edit_type === 'deprecate') {
    taxStore.updatePovNode(povKey, edit.node_id, { label, description: deprecatedDescription(edit, finalDescription) }, reflectionSource);
    return null;
  }
  const node = campFile(useTaxonomyStore.getState(), povKey)?.nodes.find(n => n.id === edit.node_id); // as it was before this write
  taxStore.updatePovNode(povKey, edit.node_id, { label, description: finalDescription }, reflectionSource);

  // t/3620: move only when the opening sentence now names another category. An unticked first sentence keeps the old one.
  const proposedCategory = parseProposedCategory(finalDescription);
  if (proposedCategory && proposedCategory !== (node?.category ?? edit.category) && proposedCategory !== parseProposedCategory(node?.description ?? '')) {
    return taxStore.movePovNodeCategory(povKey, edit.node_id, proposedCategory);
  }
  return null;
}

/** Gather all live node ids (every POV file, plus situations when requested) for anti-orphan edge validation / collision detection. */
/**
 * Create the new POV node for an applied propose_new proposal (t/1773) — same collision
 * backstop + loadAll retry as the add path, but proposal-scoped logging. Stamps
 * label/description/attrs and assigns a provisional weight (t/148). Returns the new node id
 * or an actionable error the caller re-returns verbatim.
 */
async function createProposalNode(
  povKey: Pov, proposal: NewPovItemProposal, taxStore: TaxStore, get: ReflectionGet, pover: string, proposalIndex: number,
  reviewerTags?: string[],
): Promise<AddNodeResult> {
  const tagProblems = reviewerTagProblems(povKey, reviewerTags);
  if (tagProblems) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-proposal', level: 'warn', message: 'applyReflectionProposal.result', data: { ok: false, error: 'invalid reviewer pov_tags', pover, proposalIndex, pov_tags: reviewerTags, problems: tagProblems } });
    return { ok: false, error: `Those tags can't be applied: ${tagProblems.join('; ')}` };
  }
  // Create the new POV node (mirrors the add path; t/1564 collision backstop).
  const preExistingIds = collectKnownNodeIds(false);
  const newId = await createPovNodeWithRetry(taxStore, povKey, proposal.category);
  if (!newId) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-proposal', level: 'error', message: 'applyReflectionProposal.result', data: { ok: false, error: 'createPovNode returned empty', pover, proposalIndex } });
    return { ok: false, error: 'Failed to create taxonomy node. Taxonomy data may not be loaded.' };
  }
  if (preExistingIds.has(newId)) return recordCollidingNodeId('reflection-proposal', newId, pover);
  const povTags = reviewerTags !== undefined ? reviewerNodeTags(povKey, newId, pover, reviewerTags, get) : proposalNodeTags(povKey, newId, pover, get);
  stampProposalNode(povKey, newId, proposal, povTags, taxStore, get);
  return { ok: true, nodeId: newId };
}

/** Write a new proposal node's label/description/attrs/debate ref (and tags, when any) and give it a provisional weight (t/148). */
function stampProposalNode(povKey: Pov, newId: string, proposal: NewPovItemProposal, povTags: string[] | undefined, taxStore: TaxStore, get: ReflectionGet): void {
  const debateId = get().activeDebateId;
  taxStore.updatePovNode(povKey, newId, {
    label: proposal.label,
    description: proposal.description,
    graph_attributes: defaultGraphAttributes(povKey, proposal.category),
    debate_refs: debateId ? [debateId] : [],
    ...(povTags ? { pov_tags: povTags } : {}),
  }, { source: 'debate_reflection', debateId: debateId ?? undefined, reason: proposal.rationale || undefined });
  assignProvisionalWeight(povKey, newId, proposal.category);
}

/**
 * Enrich a reflection-applied node with AI-generated graph attributes + synthetic
 * embeddings. Shared by the `add`/`revise`/`qualify` edit path and the propose_new
 * apply path (t/1773) so new nodes reach the taxonomy with the same fidelity. Awaits
 * the dirty-flag pre-save, then runs the enrichment itself detached (fire-and-forget):
 * a `_phrase_regen_pending` flag makes an incomplete enrichment detectable across
 * sessions, and enrichmentStatus drives the in-session UI.
 */
async function startReflectionNodeEnrichment(
  opts: { povKey: Pov; nodeId: string; label: string; description: string; category: Category; editType: string; regeneratePhrases: boolean },
  set: ReflectionSet,
  get: ReflectionGet,
): Promise<void> {
  const { povKey, nodeId, label, description, category, editType, regeneratePhrases } = opts;
  // Set dirty flag before starting enrichment
  const preNode = campFile(useTaxonomyStore.getState(), povKey)?.nodes.find(n => n.id === nodeId);
  if (preNode) {
    useTaxonomyStore.getState().updatePovNode(povKey, nodeId, {
      graph_attributes: { ...preNode.graph_attributes, _phrase_regen_pending: true },
    });
    await useTaxonomyStore.getState().save();
  }
  set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'pending' } } });
  const enrichStartTime = performance.now();
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.start', data: { node_id: nodeId, pov: povKey, edit_type: editType, regeneratePhrases } });

  void (async () => {
    try {
      const { reflectionNodeEnrichmentPrompt } = await import('../../../prompts/analysis');
      const enrichPrompt = reflectionNodeEnrichmentPrompt({
        id: nodeId,
        label,
        description,
        category,
        pov: povKey,
      });
      const enrichModel = getConfiguredModel();
      const { text } = await debateGenerateText('reflection enrichment', enrichPrompt, enrichModel);
      const enriched = JSON.parse(stripCodeFences(text));
      const currentTaxStore = useTaxonomyStore.getState();
      const currentNode = campFile(currentTaxStore, povKey)?.nodes.find(n => n.id === nodeId);
      if (!currentNode) return;
      // Keep dirty flag until embeddings are also done
      currentTaxStore.updatePovNode(povKey, nodeId, { graph_attributes: buildEnrichedGraphAttributes(currentNode.graph_attributes, enriched) });
      await currentTaxStore.save();

      // Clear dirty flag only after attributes + embeddings are fully done
      await clearPhraseRegenPending(povKey, nodeId);

      const enrichDuration = Math.round(performance.now() - enrichStartTime);
      getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.complete', duration_ms: enrichDuration, data: { node_id: nodeId, pov: povKey, fields: Object.keys(enriched), regeneratePhrases } });
      set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'success' } } });
    } catch (err) {
      const enrichDuration = Math.round(performance.now() - enrichStartTime);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'reflection-enrichment', level: 'error', message: 'enrichment.failed', duration_ms: enrichDuration, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack }, data: { node_id: nodeId, pov: povKey, edit_type: editType } });
      set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'error', error: String(err) } } });
    }
  })();
}

/** Raw reflection edit as parsed from the model response (pre-grounding). */
interface RawReflectionEdit {
  disposition?: string;
  edit_type: string;
  node_id: string | null;
  category: string;
  current_label: string | null;
  proposed_label: string;
  current_description: string | null;
  proposed_description: string;
  rationale: string;
  confidence?: string;
  evidence_entries?: string[];
  /** The change fields as read (t/3567). */
  change?: ReflectionChangeFields;
}

/**
 * Assemble the per-camp prompt context blocks for a reflection: the argument-network summary,
 * the camp's commitments, and the recent convergence-signal digest. Any block is `undefined`
 * when its underlying data is absent.
 */
function buildReflectionContextBlocks(
  activeDebate: DebateSession,
  pover: Exclude<SpeakerId, 'user'>,
): { anBlock: string | undefined; commitBlock: string; convBlock: string | undefined } {
  const an = activeDebate.argument_network;
  const anBlock = an
    ? formatArgumentNetworkContext(
        an.nodes.map(n => ({ id: n.id, text: n.text, speaker: storeSeatLabel(n.speaker) })),
        an.edges,
      )
    : undefined;

  const speakerClaims = (an?.nodes || []).filter(n => n.speaker === pover);
  const commitBlock = formatCommitments(
    activeDebate.commitments?.[pover] || { asserted: [], conceded: [], challenged: [] },
    speakerClaims,
  );

  const convSignals = activeDebate.convergence_signals;
  const convBlock = convSignals && convSignals.length > 0
    ? convSignals.slice(-5).map(describeConvergenceSignal).join('\n')
    : undefined;

  return { anBlock, commitBlock, convBlock };
}

/** A signal's value to two decimals, or N/A when the signal is absent. */
const signalValue = (value: number | undefined): string => value?.toFixed(2) ?? 'N/A';

/** One line of the recent convergence-signal digest in the reflection prompt. */
function describeConvergenceSignal(s: NonNullable<DebateSession['convergence_signals']>[number]): string {
  return `Turn ${s.entry_id} (${storeSeatLabel(s.speaker)}): ` +
    `move_polarity=${signalValue(s.move_polarity?.ratio)}, ` +
    `dialectical_engagement=${signalValue(s.dialectical_engagement?.ratio)}, ` +
    `argument_redundancy=${signalValue(s.argument_redundancy?.max_self_overlap)}`;
}

/**
 * Map raw edit_existing reflection edits into ReflectionEdit records, grounding
 * current_label/current_description against the live taxonomy to prevent hallucinated labels
 * (t/1564). propose_new entries are excluded upstream; `add` node_ids are cleared (t/1564).
 */
/** Problems with the reviewer's tags for a new node of this POV (t/4214 R-6b), checked before the node is created. */
function reviewerTagProblems(povKey: Pov, reviewerTags: string[] | undefined): string[] | null {
  if (!reviewerTags || reviewerTags.length === 0) return null;
  const problems = validatePovTags(`${storeNodePrefix(povKey)}new`, reviewerTags);
  return problems.length > 0 ? problems : null;
}

/** The reviewer's (already validated) tags for the new node; a choice that differs from the seat's tag is recorded. */
function reviewerNodeTags(povKey: Pov, nodeId: string, pover: string, reviewerTags: string[], get: ReflectionGet): string[] | undefined {
  const seatTag = get().activeDebate?.seat_tags?.[pover as SpeakerId]?.pov_tag;
  const seatDefault = seatTag ? [seatTag] : [];
  if (tagsFingerprint(reviewerTags) !== tagsFingerprint(seatDefault)) {
    getGlobalRecorder()?.record({
      type: 'state.change', component: 'reflection-proposal', level: 'info',
      message: 'reflection.new_node_tags_set_by_reviewer',
      data: { node_id: nodeId, pov: povKey, pover, seat_tag: seatTag ?? null, pov_tags: reviewerTags },
    });
  }
  if (reviewerTags.length > 0) return [...reviewerTags];
  // Untagged is out of every wing's Scope, not shared ground (CL #3315): the same coverage-gap WARN as R-4 (spec §3.1).
  getGlobalRecorder()?.record({
    type: 'state.change', component: 'reflection-proposal', level: 'warn',
    message: 'reflection.new_node_untagged: the reviewer cleared every wing tag; the node is out of Scope for every wing and is a coverage gap for the tag-proposal pipeline',
    data: { node_id: nodeId, pov: povKey, pover, reviewer_choice: true },
  });
  return undefined;
}

/**
 * t/4214 R-1 (D-3): the seat's tag and the POV's tag labels for the reflection prompt's tag guidance. A POV with
 * no registry tags gets neither, so its prompt carries no tag lines at all.
 */
export function reflectionTagArgs(activeDebate: DebateSession, povKey: Pov): { seatTag?: string | null; povTagLabels?: Map<string, string> } {
  const entries = tagRegistryFor(storeTopic()).povs[povKey] ?? [];
  if (entries.length === 0) return {};
  return {
    seatTag: activeDebate.seat_tags?.[povKey as SpeakerId]?.pov_tag ?? null,
    povTagLabels: new Map(entries.map(e => [e.id, e.label])),
  };
}

/** A taxonomy node as the reflection prompt shows it, with its debate engagement when it has one. */
function toPromptNode(n: PovNode, e?: NodeEngagement): ReflectionTaxonomyNode {
  return {
    id: n.id,
    category: n.category,
    label: n.label,
    description: n.description,
    // t/4214 R-1: rendered only when the POV has registry tags (D-3); `[]` shows as "none".
    pov_tags: n.pov_tags ?? [],
    ...(e ? { engagement: { injected: e.injected, citations: e.citations, claimIds: e.claimIds, attackedClaimIds: e.attackedClaimIds, strongestAttack: e.strongestAttack } } : {}),
  };
}

/**
 * Build the reflector's node list (t/3512). Only nodes THIS debate engaged — injected, cited, or
 * referenced by an argument-network claim — ranked by engagement, each carrying its debate record.
 * `fullTaxonomySweep` additionally passes the never-engaged remainder as a clearly-marked block.
 *
 * Fallback: a camp with zero engaged nodes (nothing injected or cited — e.g. a debate that failed
 * relevance selection) falls back to the full taxonomy and records a WARN, since reflecting on
 * nothing is worse than reflecting unscoped.
 */
function buildReflectionNodes(
  activeDebate: DebateSession,
  povNodes: PovNode[],
  povPrefix: string,
  fullTaxonomySweep: boolean,
  historyOf: (n: PovNode) => ReflectionNodeHistory,
): { nodes: ReflectionTaxonomyNode[]; unengaged?: ReflectionTaxonomyNode[]; engagementById: Map<string, NodeEngagement> } {
  const engagements = computeCampEngagements(activeDebate, povPrefix);
  const engagementById = new Map(engagements.map(e => [e.nodeId, e]));
  const byId = new Map(povNodes.map(n => [n.id, n]));

  // Engaged, in rank order; skip ids that no longer exist in the POV file.
  const nodes = engagements
    .map(e => { const n = byId.get(e.nodeId); return n ? { ...toPromptNode(n, e), ...historyOf(n) } : null; })
    .filter((n): n is ReflectionTaxonomyNode => n !== null);

  if (nodes.length === 0) {
    getGlobalRecorder()?.record({
      type: 'state.change', component: 'debate-store', level: 'warn',
      message: 'Reflection scope: no engaged nodes for this camp — falling back to the full taxonomy',
      data: { pov_prefix: povPrefix, debate_id: activeDebate.id, pov_node_count: povNodes.length, reason: 'no_injected_or_cited_nodes' },
    });
    return { nodes: povNodes.map(n => ({ ...toPromptNode(n), ...historyOf(n) })), engagementById };
  }

  const unengaged = fullTaxonomySweep
    ? povNodes.filter(n => !engagementById.has(n.id)).map(n => ({ ...toPromptNode(n), ...historyOf(n) }))
    : undefined;

  recordEngagedScope(povPrefix, nodes, povNodes.length, unengaged);
  return { nodes, unengaged, engagementById };
}

/** How this debate engaged each node of the camp, ranked (t/3512). */
function computeCampEngagements(activeDebate: DebateSession, povPrefix: string): NodeEngagement[] {
  return computeNodeEngagement({
    transcript: activeDebate.transcript as unknown as EngagementTranscriptEntry[],
    anNodes: activeDebate.argument_network?.nodes ?? [],
    anEdges: activeDebate.argument_network?.edges ?? [],
  }, povPrefix);
}

/** The info record of how many of the camp's nodes the reflector sees (and how many a full sweep adds). */
function recordEngagedScope(povPrefix: string, nodes: ReflectionTaxonomyNode[], total: number, unengaged: ReflectionTaxonomyNode[] | undefined): void {
  getGlobalRecorder()?.record({
    type: 'state.change', component: 'debate-store', level: 'info',
    message: `Reflection scope: ${nodes.length} engaged node(s) of ${total}${unengaged ? ` (+${unengaged.length} swept)` : ''}`,
    data: { pov_prefix: povPrefix, engaged: nodes.length, total, swept: unengaged?.length ?? 0, top_engaged: nodes.slice(0, 5).map(n => n.id) },
  });
}

function mapRawEditsToReflectionEdits(rawEdits: RawReflectionEdit[], taxState: TaxStore): ReflectionEdit[] {
  return rawEdits.filter(e => e.disposition !== 'propose_new').map(e => {
    const { currentLabel, currentDescription } = groundCurrentText(e, taxState);
    return {
      edit_type: (e.edit_type || 'revise') as ReflectionEdit['edit_type'],
      node_id: e.node_id ?? null,
      category: (e.category || 'Beliefs') as ReflectionEdit['category'],
      current_label: currentLabel,
      proposed_label: e.proposed_label || '',
      current_description: currentDescription,
      proposed_description: e.proposed_description || '',
      rationale: e.rationale || '',
      confidence: (['high', 'medium', 'low'].includes(e.confidence || '') ? e.confidence : 'medium') as ReflectionEdit['confidence'],
      evidence_entries: Array.isArray(e.evidence_entries) ? e.evidence_entries : [],
      status: 'pending' as const,
      ...e.change,
    };
  });
}

/**
 * Ground-truth: override the AI-provided current_label/current_description with the actual taxonomy values, to
 * prevent hallucinated labels. t/1564: the AI sometimes hallucinates existing node ids for `add` edits, so an add's
 * node_id is cleared (on the raw edit itself — the proposal generator reads the same objects afterwards).
 */
function groundCurrentText(e: RawReflectionEdit, taxState: TaxStore): { currentLabel: string | null; currentDescription: string | null } {
  let currentLabel = e.current_label;
  let currentDescription = e.current_description;
  if (e.edit_type === 'add') e.node_id = null;
  if (e.node_id) {
    const realLabel = taxState.getLabelForId(e.node_id);
    const realDesc = taxState.getDescriptionForId(e.node_id);
    if (realLabel && realLabel !== e.node_id) currentLabel = realLabel;
    if (realDesc) currentDescription = realDesc;
  }
  return { currentLabel, currentDescription };
}

/**
 * Attach the evidence check + engagement record to each edit (t/3512). An edit whose cited claims
 * do not reference the node it edits is FLAGGED (`evidence_supported: false`), not dropped — the
 * reflection may still be right, but `applyReflectionEdit` refuses it without an explicit override.
 */
function annotateEditEvidence(
  edits: ReflectionEdit[],
  anNodes: ArgumentNetworkNode[],
  engagementById: Map<string, NodeEngagement>,
  pover: string,
): ReflectionEdit[] {
  for (const edit of edits) {
    const check = validateEditEvidence(edit.node_id, edit.evidence_entries, anNodes);
    edit.evidence_supported = check.supported;
    edit.evidence_note = check.reason;
    const e = edit.node_id ? engagementById.get(edit.node_id) : undefined;
    edit.engagement = e
      ? { injected: e.injected, citations: e.citations, claim_count: e.claimIds.length, attacked_count: e.attackedClaimIds.length }
      : { injected: false, citations: 0, claim_count: 0, attacked_count: 0 };
    if (!check.supported) {
      getGlobalRecorder()?.record({
        type: 'state.change', component: 'debate-store', level: 'warn',
        message: `Reflection edit flagged unsupported: ${edit.node_id ?? '(new node)'} — ${check.reason}`,
        data: { pover, node_id: edit.node_id, edit_type: edit.edit_type, evidence_entries: edit.evidence_entries, unrelated_claims: check.unrelatedClaimIds, unresolved: check.unresolvedEntries, engagement: edit.engagement },
      });
    }
  }
  return edits;
}

/**
 * Generate validated propose_new node proposals (t/1773). Edges are validated against real
 * node ids; a proposal with no valid edge is dropped (anti-orphan, t/1725). NON-FATAL: this
 * must never break the edit_existing flow — on any failure it returns no proposals.
 */
function generateNewItemProposals(rawEdits: RawReflectionEdit[], povKey: Pov, debateId: string): NewPovItemProposal[] {
  try {
    return newItemSuggestionsToProposals({
      suggestions: rawEdits as unknown as RawNewItemSuggestion[],
      pov: povKey,
      debateId,
      knownNodeIds: collectKnownNodeIds(true),
      resolveRef: (id) => resolveNodeId(useTaxonomyStore.getState(), id),
    });
  } catch (genErr) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: 'propose_new proposal generation failed (non-fatal)', error: { name: (genErr as Error).name ?? 'Error', message: String(genErr), stack: (genErr as Error).stack } });
    return [];
  }
}

const MAX_DOLCE_RETRIES = 3;

/**
 * DOLCE-compliance retry loop: for each edit with an error-severity violation, ask the model
 * to fix the description up to 3 times (mutates edits in place). Returns `true` if the debate
 * guard invalidated mid-flight (caller must abort the whole run).
 */
async function runDolceComplianceRetries(
  edits: ReflectionEdit[],
  model: string,
  info: { label: string },
  activeDebate: DebateSession,
  set: ReflectionSet,
  isStillValid: () => boolean,
): Promise<boolean> {
  for (let ei = 0; ei < edits.length; ei++) {
    const edit = edits[ei];
    for (let attempt = 1; attempt <= MAX_DOLCE_RETRIES; attempt++) {
      const violations = checkDolceCompliance(edit.proposed_description, edit.node_id || '');
      if (!violations.some(v => v.severity === 'error')) break;
      if (!isStillValid()) return true;

      set({ debateActivity: `${info.label}: fixing DOLCE compliance (attempt ${attempt}/${MAX_DOLCE_RETRIES})…` });
      if (!(await tryDolceFix(edit, violations, attempt, ei, model, activeDebate))) break;
    }
  }
  return false;
}

/** One DOLCE fix attempt: ask the model for a corrected description and apply it. False when the attempt failed (recorded), which ends this edit's retries. */
async function tryDolceFix(
  edit: ReflectionEdit, violations: ReturnType<typeof checkDolceCompliance>, attempt: number, editIndex: number, model: string, activeDebate: DebateSession,
): Promise<boolean> {
  try {
    const retryPrompt = dolceComplianceRetryPrompt(storeTopic(), edit, violations, attempt);
    const { text: retryText } = await debateGenerateText('reflection retry', retryPrompt, model);
    const fixed = parseAIJson<{
      proposed_description?: string;
      proposed_label?: string;
    }>(retryText);
    if (fixed?.proposed_description) {
      edit.proposed_description = fixed.proposed_description;
      if (fixed.proposed_label) edit.proposed_label = fixed.proposed_label;
    }
    return true;
  } catch (retryErr) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: activeDebate?.id,
      component: 'debate-store',
      level: 'warn',
      message: `DOLCE compliance retry ${attempt} failed for edit ${editIndex}`,
      error: { name: (retryErr as Error).name ?? 'Error', message: String(retryErr), stack: (retryErr as Error).stack },
    });
    console.warn(`[debate] DOLCE retry ${attempt} failed for edit ${editIndex}:`, retryErr);
    return false;
  }
}

/**
 * After a successful applyReflectionEdit save, enrich the affected node (new node OR edited
 * node; deprecations are skipped since they're being retired). Returns the enriched node id,
 * or null when there is nothing to enrich.
 */
async function enrichAppliedEditNode(
  povKey: Pov, edit: ReflectionEdit, createdNodeId: string | null,
  finalLabel: string, finalDescription: string, regenerateOverride: boolean,
  set: ReflectionSet, get: ReflectionGet,
): Promise<string | null> {
  const enrichNodeId = createdNodeId ?? (edit.node_id && edit.edit_type !== 'deprecate' ? edit.node_id : null);
  if (!enrichNodeId) return null;
  // t/3014: an unchecked "Regenerate phrases & embeddings" means no model call and nothing marked pending. A new node always regenerates.
  const shouldRegeneratePhrases = edit.edit_type === 'add' || regenerateOverride;
  if (!shouldRegeneratePhrases) return null;
  await startReflectionNodeEnrichment({
    povKey,
    nodeId: enrichNodeId,
    label: finalLabel || edit.current_label || '',
    description: finalDescription,
    category: edit.category,
    editType: edit.edit_type,
    regeneratePhrases: shouldRegeneratePhrases,
  }, set, get);
  return enrichNodeId;
}

/**
 * t/1374 (PI): accepting or dismissing a reflection must never re-run requestReflections (it wipes the open
 * proposals and bills three AI calls), yet it did, 2 ms after an accept's enrichment completed. The caller is not
 * yet identified. Every legitimate caller passes a `caller` tag (menu, retry, panel-start); a call with none is
 * recorded with a stack excerpt so the next repro names it. Once DebateActionBar tags its two calls (t/1375), an
 * untagged call is refused outright (a one-line change in noteUntaggedCaller), not guessed from timing.
 */
function noteUntaggedCaller(debateId: string, options: { caller?: string } | undefined): void {
  if (options?.caller) return;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'reflection', level: 'warn', debate_id: debateId,
    message: 'WARN: requestReflections called with no caller tag (t/1374); proceeding, the stack names the caller',
    data: { caller: 'unknown', stack: (new Error().stack ?? '').split(String.fromCharCode(10)).slice(1, 9).join(' | ') },
  });
}

/** Record the call (and warn when it carries no caller tag, t/1374). */
function recordReflectionsRequested(debateId: string, options: { caller?: string } | undefined): void {
  noteUntaggedCaller(debateId, options);
  getGlobalRecorder()?.record({
    type: 'state.change', component: 'reflection', level: 'info', debate_id: debateId,
    message: 'requestReflections.called', data: { caller: options?.caller ?? 'unknown' },
  });
}

/** The dictionary's ambiguous-word rule for this run (t/3644). A reflection still runs without it, with a warning. */
async function loadWordingRule(get: ReflectionGet): Promise<string> {
  await get().ensureVocabulary();
  const vocabulary = get().vocabularyTerms;
  const rule = vocabulary ? formatAmbiguousWordsRule(vocabulary.standardized, vocabulary.colloquial) : '';
  if (!rule) console.warn('[reflection] WARN: no ambiguous-word list from the dictionary; the prompt has no wording rule');
  return rule;
}

/** The AI seats that reflect: every active pover but the user. */
function activeAiPovers(activeDebate: DebateSession): Exclude<SpeakerId, 'user'>[] {
  return (activeDebate.active_povers ?? []).filter(p => p !== 'user') as Exclude<SpeakerId, 'user'>[];
}

/** What every camp of one reflection run shares. */
interface ReflectionRun {
  activeDebate: DebateSession;
  model: string;
  fullTranscript: string;
  fullTaxonomySweep: boolean;
  instructions: ReflectionInstructions;
  /** t/3644: which sense of an ambiguous word to write; empty when the dictionary is unavailable. */
  wordingRule: string;
  historyOf: (n: PovNode) => ReflectionNodeHistory;
  isStillValid: () => boolean;
}

type SeatSoul = ReturnType<typeof seatSouls>['soul'];

/**
 * The reflection prompt for one camp, with the engagement record its edits are checked against. Pass prior
 * reflections so later camps don't duplicate earlier proposals.
 */
function buildCampReflectionPrompt(
  run: ReflectionRun, pover: Exclude<SpeakerId, 'user'>, info: SeatSoul, priorResults: ReflectionResult[],
): { prompt: string; povKey: Pov; engagementById: Map<string, NodeEngagement> } {
  const { activeDebate } = run;
  const povKey = info.pov as Pov;
  // t/3512 — the reflector sees the nodes THIS debate engaged, ranked, with their debate
  // record; the full taxonomy is an opt-in sweep. Previously it received every node in the
  // camp (207-361), so it edited nodes the debate never touched.
  const { nodes, unengaged, engagementById } = buildReflectionNodes(
    activeDebate,
    campFile(useTaxonomyStore.getState(), povKey)?.nodes ?? [],
    storeNodePrefix(povKey),
    run.fullTaxonomySweep,
    run.historyOf,
  );
  const { anBlock, commitBlock, convBlock } = buildReflectionContextBlocks(activeDebate, pover);
  const priorReflections = priorResults.map(r => ({
    pov: r.pover,
    edits: r.edits.map(e => ({ edit_type: e.edit_type, proposed_label: e.proposed_label, category: e.category })),
  }));
  const { seatTag, povTagLabels } = reflectionTagArgs(activeDebate, povKey);
  const prompt = reflectionPrompt(
    storeTopic(),
    info.label,
    info.pov,
    info.personality,
    activeDebate.topic.final,
    nodes,
    run.fullTranscript,
    anBlock || undefined,
    commitBlock || undefined,
    convBlock,
    activeDebate.audience,
    priorReflections.length > 0 ? priorReflections : undefined,
    unengaged,
    info, // t/3975: the seat's resolved soul (base soul when untagged)
    seatTag,
    povTagLabels,
    undefined, // domainPhrase: the default
    run.instructions,
    run.wordingRule,
  );
  return { prompt, povKey, engagementById };
}

/**
 * Turn the model's reflection text into this camp's result parts. Partition by disposition (t/1773): edit_existing
 * entries flow through the existing ReflectionEdit mapping unchanged (no-regression). propose_new entries were
 * silently mangled into 'revise' edits before — they are excluded here and routed to newItemSuggestionsToProposals.
 * `add` is retired at the prompt (t/1820), so edit_existing is revise/qualify/deprecate only.
 */
function parseCampReflection(
  text: string, run: ReflectionRun, povKey: Pov, pover: string, engagementById: Map<string, NodeEngagement>,
): { reflection_summary: string; edits: ReflectionEdit[]; newItemProposals: NewPovItemProposal[] } {
  const { activeDebate } = run;
  const parsed = parseAIJson<{
    reflection_summary?: string;
    edits?: RawReflectionEdit[];
  }>(text);
  // t/3567: a `scoped` reply states change_kind only; derive disposition/edit_type before anything reads them.
  const rawEdits = applyReflectionChangeFields(parsed?.edits ?? [], pover);
  // t/3813: drop edit_existing proposals whose description is unchanged from current
  // (whitespace-normalized) before they reach the UI — the QUALIFY/REVISE generator has
  // no way to decline, so it can emit a no-op proposal that renders as fully approvable.
  const filteredRawEdits = filterNoOpReflectionEdits(rawEdits, activeDebate.id);
  const edits: ReflectionEdit[] = annotateEditEvidence(
    mapRawEditsToReflectionEdits(filteredRawEdits, useTaxonomyStore.getState()),
    activeDebate.argument_network?.nodes ?? [],
    engagementById,
    pover,
  );
  // Validated new-node proposals (t/1773 front-half): wire the shared generator
  // (previously zero production callers) so propose_new suggestions actually
  // materialize. Edges are validated against real node ids; a proposal with no valid
  // edge is dropped (anti-orphan, t/1725). Accept/apply + UI land in the follow-on.
  const newItemProposals = generateNewItemProposals(rawEdits, povKey, activeDebate.id);
  return { reflection_summary: parsed?.reflection_summary || '', edits, newItemProposals };
}

/**
 * One camp's reflection: prompt, generate, parse, post-check, then add its result to `results` and publish them.
 * Returns false when the run went stale or was cancelled — the caller stops without a transcript entry.
 */
async function reflectOnCamp(
  pover: Exclude<SpeakerId, 'user'>, run: ReflectionRun, results: ReflectionResult[], set: ReflectionSet,
): Promise<boolean> {
  const { activeDebate, model, isStillValid } = run;
  const info = seatSouls(activeDebate, pover).soul; // t/3975
  set({ debateGenerating: pover as SpeakerId, debateStepStartedAt: Date.now() });
  const { prompt, povKey, engagementById } = buildCampReflectionPrompt(run, pover, info, results);

  try {
    const { text } = await generateTextWithProgress(prompt, model, `${info.label} is reflecting...`, set, 120_000);
    if (!isStillValid()) return false;
    const { reflection_summary, edits, newItemProposals } = parseCampReflection(text, run, povKey, pover, engagementById);

    // DOLCE compliance retry (up to 3 times), then the t/4214 R-2 tag check on the final text
    if (await runReflectionPostChecks(edits, povKey, model, info, activeDebate, set, isStillValid)) return false;

    results.push({ pover: povKey, label: info.label, reflection_summary, edits, new_item_proposals: newItemProposals, instructions: run.instructions });
    set({ reflections: [...results] });
  } catch (err) {
    // User cancel / model switch (t/2508) — stop the reflection loop quietly, don't push
    // a spurious "Error:" reflection entry (helper already logged the info event).
    if (isCancellationError(err)) return false;
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: activeDebate?.id,
      component: 'debate-store',
      level: 'error',
      message: `Reflection generation failed for ${info.label}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    results.push({
      pover: povKey,
      label: info.label,
      reflection_summary: `Error: ${mapErrorToUserMessage(err, { kind: 'ai' })}`,
      edits: [],
    });
    set({ reflections: [...results] });
  }
  return true;
}

/** One camp's line in the reflection transcript entry. */
function summarizeReflectionResult(r: ReflectionResult): string {
  const proposalCount = r.new_item_proposals?.length ?? 0;
  const proposalNote = proposalCount > 0
    ? `, ${proposalCount} new item${proposalCount !== 1 ? 's' : ''} proposed`
    : '';
  return `**${r.label}:** ${r.reflection_summary} (${r.edits.length} edit${r.edits.length !== 1 ? 's' : ''} proposed${proposalNote})`;
}

/** The transcript entry that records a reflection run: the summary lines, with the results as metadata. */
function buildReflectionTranscriptEntry(results: ReflectionResult[]): TranscriptEntry {
  return {
    id: generateId(),
    speaker: 'system',
    type: 'reflection',
    content: `## Reflections\n\n${results.map(summarizeReflectionResult).join('\n\n')}`,
    timestamp: nowISO(),
    taxonomy_refs: [],
    metadata: { reflection_results: results },
  };
}

/** Record the start of an apply (what was asked, and whether the reviewer overrode the text). */
/** An apply for an edit that isn't in the store: a warn record and the result the caller returns. */
/** A failed taxonomy save on an apply: the error record and the message (with per-field details) the caller returns. */
/** After an edit is applied and saved: track it, then mark it approved and save the decision. */
async function finishAppliedEdit(
  pover: string, editIndex: number, edit: ReflectionEdit,
  done: { enrichNodeId: string | null; duration: number; crossTagOverridden: boolean }, set: ReflectionSet, get: ReflectionGet,
): Promise<void> {
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'info', message: 'applyReflectionEdit.result', data: { ok: true, pover, editIndex, edit_type: edit.edit_type, node_id: edit.node_id, enrichNodeId: done.enrichNodeId, duration_ms: done.duration } });
  trackDebateExtraction(get().activeDebateId ?? undefined, edit.edit_type, edit.node_id ?? '');
  await recordEditApplied(pover, editIndex, edit, done.crossTagOverridden, set, get);
}

/**
 * Write the edit into the taxonomy store: an `add` creates a fresh node, any other edit with a node id revises that
 * node (possibly renaming it into another category). Returns the id of a created or renamed node, or the error the
 * caller re-returns verbatim.
 */
async function applyEditToNode(
  povKey: Pov, edit: ReflectionEdit,
  opts: { finalLabel: string; finalDescription: string; startTime: number; pover: string; editIndex: number; leftOut?: string[] },
  taxStore: TaxStore, get: ReflectionGet,
): Promise<{ ok: true; createdNodeId: string | null } | { ok: false; error: string }> {
  if (edit.edit_type === 'add') {
    const addResult = await createReflectionAddNode({ povKey, edit, ...opts }, taxStore, get);
    return addResult.ok ? { ok: true, createdNodeId: addResult.nodeId } : { ok: false, error: addResult.error };
  }
  if (!edit.node_id) return { ok: true, createdNodeId: null };
  return { ok: true, createdNodeId: applyReflectionEditToExistingNode(povKey, edit, opts.finalLabel, opts.finalDescription, taxStore, get, opts.leftOut) };
}

/** Record the start of a proposal apply. */
/** A refused proposal apply: the result record (`recorded` is the reason in the log) and the `{ok:false}` the caller returns. */
/** A failed taxonomy save on a proposal apply: the error record and the message (with per-field details) the caller returns. */
/** After a proposal is applied and saved: track it, mark it approved, and save the decision. */
async function finishAppliedProposal(pover: string, proposalIndex: number, newId: string, done: { edges: number; duration: number }, set: ReflectionSet, get: ReflectionGet): Promise<void> {
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-proposal', level: 'info', message: 'applyReflectionProposal.result', data: { ok: true, pover, proposalIndex, createdNodeId: newId, edges: done.edges, duration_ms: done.duration } });
  trackDebateExtraction(get().activeDebateId ?? undefined, 'propose_new', newId);
  set({ newItemProposalStatus: { ...get().newItemProposalStatus, [proposalStatusKey(pover, proposalIndex)]: 'approved' } });
  await persistReflectionDecision(pover, { kind: 'proposal', index: proposalIndex }, appliedDecision(undefined), set, get);
}

// t/3030: an edit or proposal is applied once. Approve All and a card's own Approve can both reach the same one, and applying twice writes twice.
const applying = new Set<string>();
function applyOnce<R extends unknown[], T>(
  kind: 'edit' | 'proposal', settled: (pover: string, index: number) => boolean, apply: (pover: string, index: number, ...rest: R) => Promise<T>,
): (pover: string, index: number, ...rest: R) => Promise<T | { ok: false; error: string }> {
  return async (pover, index, ...rest) => {
    const key = `${kind}:${pover}#${index}`;
    if (applying.has(key) || settled(pover, index)) {
      const error = applying.has(key) ? 'This one is already being applied.' : 'This one was already approved or dismissed.';
      getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'warn', message: 'apply.refused', data: { kind, pover, index, error } });
      return { ok: false, error };
    }
    applying.add(key);
    try { return await apply(pover, index, ...rest); } finally { applying.delete(key); }
  };
}

/**
 * Re-validate edge targets against LIVE node ids at apply time (t/1773 AC2, anti-orphan). The generator validated
 * against a snapshot; a target could have been deleted/renamed since. Keep only edges whose target still resolves to
 * a persisted node (pov/situation). t/4355: a target superseded since generation is re-pointed at its survivor.
 */
/**
 * t/2055: loadEdges() is lazy — triggered on turn generation or the Related Edges panel — so a RESUMED debate opened
 * straight to reflections never triggered it: edgesFile stayed null and the proposal's edges were silently dropped
 * AFTER the node was created. Load it here; null when it still isn't loaded.
 */
/** The proposed edges, with the freshly-minted node id substituted for the new-node endpoint (new_node_role). */
/** Add the new edges to the edges file in the store and mark it dirty, for the one atomic save. */
export const createDebateReflectionSlice: StateCreator<DebateStore, [], [], DebateReflectionSlice> = (set, get) => ({
  reflectionInstructions: 'classic',
  requestReflections: async (options) => {
    const { activeDebate, saveDebate } = get();
    if (!activeDebate) return;
    recordReflectionsRequested(activeDebate.id, options);
    const instructions = options?.instructions ?? get().reflectionInstructions;
    const wordingRule = await loadWordingRule(get);
    const run: ReflectionRun = {
      activeDebate,
      model: getConfiguredModel(),
      fullTranscript: formatRecentTranscript(activeDebate.transcript, storeTopic(), 50),
      fullTaxonomySweep: options?.fullTaxonomySweep ?? false,
      instructions,
      wordingRule,
      historyOf: nodeHistoryFor(instructions, get().sessions ?? []),
      isStillValid: createDebateGuard(get),
    };
    set({ debateError: null, debateWarnings: [], reflections: [], newItemProposalStatus: {}, reflectionInstructions: instructions });

    const results: ReflectionResult[] = [];
    for (const pover of activeAiPovers(activeDebate)) {
      if (!run.isStillValid()) return;
      if (!seatInfoFor(storeTopic())[pover]) continue;
      if (!(await reflectOnCamp(pover, run, results, set))) return;
    }

    // Cross-camp consensus clustering of new-node proposals was RETIRED here (t/1773,
    // ruling B). It merged EDGELESS `add` proposals into one shared situation node — but
    // `add` is retired (t/1820) and propose_new nodes carry their own camp-specific edges
    // (t/1725), so merging camps' proposals into a situation would destroy exactly those
    // edges. propose_new now applies per-camp, independently (applyReflectionProposal).
    // Convergence detection, if re-homed, is a separate additive/edge-based feature
    // (CONVERGES_WITH between persisted camp nodes) — DebateTool owns; not a t/1773 concern.

    // Add a transcript entry for the reflection
    const reflEntry = buildReflectionTranscriptEntry(results);
    set({
      debateGenerating: null,
      activeDebate: {
        ...get().activeDebate!,
        transcript: [...get().activeDebate!.transcript, reflEntry],
        updated_at: nowISO(),
      },
    });
    await saveDebate('requestReflections');
  },

  applyReflectionEdit: applyOnce('edit', (pover, i) => { const e = get().reflections.find(r => r.pover === pover)?.edits[i]; return !!e && e.status !== 'pending'; }, async (pover: string, editIndex: number, overrides?: { label?: string; description?: string }, options?: { regeneratePhrases?: boolean; allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean; leftOut?: string[] }) => {
    const startTime = performance.now();
    const reflection = get().reflections.find(r => r.pover === pover);
    const edit = reflection?.edits[editIndex];
    recordApplyEditCalled(pover, editIndex, edit, !!overrides);
    if (!reflection || !edit) return recordEditNotFound(pover, editIndex);

    const gates = runApplyGates(pover, editIndex, edit, overrides, options);
    if (gates.refusal) return { ok: false, error: gates.refusal, refusedBy: gates.refusedBy };
    const { finalLabel, finalDescription } = gates;
    const taxStore = useTaxonomyStore.getState();
    const povKey = pover as Pov;

    const change = await applyEditToNode(povKey, edit, { finalLabel, finalDescription, startTime, pover, editIndex, leftOut: options?.leftOut }, taxStore, get);
    if (!change.ok) return { ok: false, error: change.error };

    await taxStore.save();

    // Only mark as approved if save succeeded — include specific validation errors
    const { saveError, validationErrors } = useTaxonomyStore.getState();
    const duration = Math.round(performance.now() - startTime);
    if (saveError) return recordEditSaveFailure(saveError, validationErrors, pover, editIndex, duration);

    // t/1567: force-reload taxonomy from disk so the accepting window's store
    // is fully consistent (embeddings, situations, etc.) for subsequent debates.
    await useTaxonomyStore.getState().loadAll(true, { quiet: true });

    // Enrich with AI-generated graph attributes + synthetic embeddings.
    // Runs for new nodes AND edited nodes (skip deprecations — those are being retired).
    // Uses a dirty flag (_phrase_regen_pending) so incomplete enrichments are detectable across sessions.
    const enrichNodeId = await enrichAppliedEditNode(povKey, edit, change.createdNodeId, finalLabel, finalDescription, !!options?.regeneratePhrases, set, get);

    await finishAppliedEdit(pover, editIndex, edit, { enrichNodeId, duration, crossTagOverridden: gates.crossTagOverridden }, set, get);
    return { ok: true, enrichNodeId: enrichNodeId ?? undefined, ...(gates.tagNote ? { note: gates.tagNote } : {}) };
  }),

  applyReflectionEditAsNewItem: applyOnce('edit', (pover, i) => { const e = get().reflections.find(r => r.pover === pover)?.edits[i]; return !!e && e.status !== 'pending'; }, (pover: string, editIndex: number, text: { label: string; description: string }, options?: { allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean }) =>
    applyEditAsNewItem(pover, editIndex, text, {
      edit: () => get().reflections.find(r => r.pover === pover)?.edits[editIndex],
      gates: (edit) => runApplyGates(pover, editIndex, edit, text, options),
      createNode: (povKey, category) => createPovNodeWithRetry(useTaxonomyStore.getState(), povKey, category),
      categoryOf: parseProposedCategory,
      tags: (povKey, nodeId) => proposalNodeTags(povKey, nodeId, pover, get),
      debateId: () => get().activeDebateId ?? undefined,
      enrich: (povKey, nodeId, label, description, category) => {
        assignProvisionalWeight(povKey, nodeId, category);
        return startReflectionNodeEnrichment({ povKey, nodeId, label, description, category, editType: 'add', regeneratePhrases: true }, set, get);
      },
      settle: async (_edit, decision) => {
        trackDebateExtraction(get().activeDebateId ?? undefined, 'add', decision.newNodeId ?? '');
        markReflectionEditApproved(pover, editIndex, set, get);
        await persistReflectionDecision(pover, { kind: 'edit', index: editIndex }, decision, set, get);
      },
    })),

  // "Fix it" recovery: a prior applyReflectionEdit already mutated the node in memory but
  // its save was rejected by the taxonomy integrity check (e.g. dangling CONVERGES_WITH
  // edges left over from consensus acceptance). Auto-remove the dangling references, then
  // re-save the still-pending change — no node is re-created, so 'add' edits can't duplicate.
  retryReflectionEditAfterFix: async (pover: string, editIndex: number) => {
    const { reflections } = get();
    const reflection = reflections.find(r => r.pover === pover);
    const edit = reflection?.edits[editIndex];
    if (!reflection || !edit) return { ok: false, error: 'Edit not found' };

    const taxStore = useTaxonomyStore.getState();
    taxStore.fixIntegrityErrors();
    await useTaxonomyStore.getState().save();

    const { saveError, validationErrors } = useTaxonomyStore.getState();
    if (saveError) {
      const detailedError = formatSaveError(saveError, validationErrors);
      getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'error', message: 'retryReflectionEditAfterFix.result', data: { ok: false, error: saveError, pover, editIndex } });
      return { ok: false, error: detailedError };
    }

    getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'info', message: 'retryReflectionEditAfterFix.result', data: { ok: true, pover, editIndex, edit_type: edit.edit_type, node_id: edit.node_id } });
    // The tag gate ran on the first apply, which already changed the node; a flagged edit can only have got
    // this far through the override, so record it as one. (Re-derived from the proposed text: a reviewer
    // text override on that first apply isn't known here, which can only over-report, never hide, an override.)
    const crossTagOverridden = evaluateTagGate(edit, pover, edit.node_id ? liveNodeTags(pover, edit.node_id) : undefined, edit.proposed_label, edit.proposed_description).block !== null;
    await recordEditApplied(pover, editIndex, edit, crossTagOverridden, set, get);
    return { ok: true };
  },

  dismissReflectionEdit: (pover: string, editIndex: number) => {
    const { reflections } = get();
    const updated = reflections.map(r => {
      if (r.pover !== pover) return r;
      return {
        ...r,
        edits: r.edits.map((e, i) => i === editIndex ? { ...e, status: 'dismissed' as const } : e),
      };
    });
    set({ reflections: updated });
    persistReflectionDecisionInBackground(pover, { kind: 'edit', index: editIndex }, dismissedDecision(), set, get);
  },

  // Apply a propose_new proposal (t/1773, ruling B): create the new POV node AND persist
  // its proposed edges atomically — per-camp, independent, no consensus integration.
  applyReflectionProposal: applyOnce('proposal', (pover, i) => !!get().newItemProposalStatus[proposalStatusKey(pover, i)], async (pover: string, proposalIndex: number, options?: { povTags?: string[] }) => {
    const startTime = performance.now();
    const reflection = get().reflections.find(r => r.pover === pover);
    const proposal = reflection?.new_item_proposals?.[proposalIndex];
    recordApplyProposalStart(pover, proposalIndex, proposal);
    if (!reflection || !proposal) return recordProposalFailure('warn', 'Proposal not found', 'Proposal not found', pover, proposalIndex);

    const taxStore = useTaxonomyStore.getState();
    const povKey: Pov = proposal.pov;

    const liveEdges = liveProposalEdges(proposal);
    if (liveEdges.length < 1) return recordProposalFailure('warn', 'no live edge targets', 'All proposed edge targets no longer exist — cannot create an unconnected node.', pover, proposalIndex);

    // t/2055: the edges file MUST be loaded before we create the node, so a load failure never leaves a node
    // persisted without its edges (AC3).
    const currentEdgesFile = await ensureEdgesFileLoaded();
    if (!currentEdgesFile) return recordProposalFailure('error', 'edges file not loaded', 'Edges file not loaded — cannot persist proposed edges.', pover, proposalIndex);

    const createResult = await createProposalNode(povKey, proposal, taxStore, get, pover, proposalIndex, options?.povTags);
    if (!createResult.ok) return { ok: false, error: createResult.error };
    const newId = createResult.nodeId;

    // Persist the proposed edges together with the node in ONE save() call — both the pov file (marked dirty by
    // createPovNode/updatePovNode) and the edges file are written in the same save, so there is never an orphaned
    // node on disk (t/1725 AC2). `currentEdgesFile` was loaded + null-checked above, before node creation (t/2055).
    const newEdges = buildProposalEdges(liveEdges, newId);
    stageProposalEdges(currentEdgesFile, newEdges);

    // Atomic persist — node + edges in one save().
    await taxStore.save();
    const { saveError, validationErrors } = useTaxonomyStore.getState();
    const duration = Math.round(performance.now() - startTime);
    if (saveError) return recordProposalSaveFailure(saveError, validationErrors, pover, proposalIndex, duration);

    // t/1567: force-reload so the accepting window is fully consistent for subsequent debates.
    await useTaxonomyStore.getState().loadAll(true, { quiet: true });

    // Enrich the new node (attributes + synthetic embeddings) — same fidelity as an add edit.
    await startReflectionNodeEnrichment({
      povKey,
      nodeId: newId,
      label: proposal.label,
      description: proposal.description,
      category: proposal.category,
      editType: 'propose_new',
      regeneratePhrases: true,
    }, set, get);

    await finishAppliedProposal(pover, proposalIndex, newId, { edges: newEdges.length, duration }, set, get);
    return { ok: true, createdNodeId: newId };
  }),

  dismissReflectionProposal: (pover: string, proposalIndex: number) => {
    set({ newItemProposalStatus: { ...get().newItemProposalStatus, [proposalStatusKey(pover, proposalIndex)]: 'dismissed' } });
    persistReflectionDecisionInBackground(pover, { kind: 'proposal', index: proposalIndex }, dismissedDecision(), set, get);
  },

  retryEnrichment: async (nodeId: string, pov: Pov) => {
    const taxStore = useTaxonomyStore.getState();
    const node = campFile(taxStore, pov)?.nodes.find(n => n.id === nodeId);
    if (!node) return;

    // Ensure dirty flag is set before starting so a crash mid-retry is detectable
    useTaxonomyStore.getState().updatePovNode(pov, nodeId, {
      graph_attributes: { ...node.graph_attributes, _phrase_regen_pending: true },
    });
    await useTaxonomyStore.getState().save();

    set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'pending' } } });
    const startTime = performance.now();
    getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.retry', data: { node_id: nodeId, pov } });

    try {
      const { reflectionNodeEnrichmentPrompt } = await import('../../../prompts/analysis');
      const enrichPrompt = reflectionNodeEnrichmentPrompt({
        id: nodeId,
        label: node.label,
        description: node.description,
        category: node.category,
        pov,
      });
      const enrichModel = getConfiguredModel();
      const { text } = await debateGenerateText('reflection enrichment', enrichPrompt, enrichModel);
      const enriched = JSON.parse(stripCodeFences(text));
      const currentNode = campFile(useTaxonomyStore.getState(), pov)?.nodes.find(n => n.id === nodeId);
      if (!currentNode) return;
      // Keep dirty flag until embeddings are also done
      useTaxonomyStore.getState().updatePovNode(pov, nodeId, { graph_attributes: buildEnrichedGraphAttributes(currentNode.graph_attributes, enriched) });
      await useTaxonomyStore.getState().save();

      // Clear dirty flag only after attributes + embeddings are fully done
      await clearPhraseRegenPending(pov, nodeId);

      const duration = Math.round(performance.now() - startTime);
      getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.retry.complete', duration_ms: duration, data: { node_id: nodeId, pov, fields: Object.keys(enriched) } });
      set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'success' } } });
    } catch (err) {
      const duration = Math.round(performance.now() - startTime);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'reflection-enrichment', level: 'error', message: 'enrichment.retry.failed', duration_ms: duration, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack }, data: { node_id: nodeId, pov } });
      set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status: 'error', error: String(err) } } });
    }
  },

});
