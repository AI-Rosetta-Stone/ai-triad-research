// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { ExtendedAIAdapter } from '../aiAdapter.js';
import type {
  SpeakerId,
  DebatePhase,
  ClaimExtractionTrace,
  ProcessRewardEntry,
  EntailmentRepairEvent,
  DebateSession,
} from '../types.js';
import { POV_KEYS } from '../types.js';
import { seatLabelFor, seatInfoFor } from '../seatInfo.js';
import type { PovKey } from '../types.js';
import { allCampNodes, speakerCampNodes } from '../campAccessors.js';

import { generateId, nowISO, parseJsonRobust, wordOverlap } from '../helpers.js';
import {
  extractClaimsPrompt,
  classifyClaimsPrompt,
  updateUnansweredLedger,
  processExtractedClaims,
  factCheckToBaseStrength,
  computeClaimTaxonomyAttribution,
  pickEntailmentSample,
} from '../argumentNetwork.js';
import type { RawExtractedClaim } from '../argumentNetwork.js';
import { computeQbafStrengths, computeQbafConvergence } from '../qbaf.js';
import { computeConvergenceSignals, boostConvergenceOnConcession, boostConvergenceFromTaxonomyEdges } from '../convergenceSignals.js';
import { detectConcessionCascade, transitionCrux, updateCruxTracker, isTerminalCruxState } from '../cruxResolution.js';
import { computeProcessReward } from '../processReward.js';
import { checkClaimExclusionBoundary, EXCLUSION_RATIO_THRESHOLD } from '../exclusionGuard.js';
import { entailmentRepairPrompt, cruxRefreshPrompt } from '../prompts.js';
import { callByUsage } from '../../ai-client/usageRegistry.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { citedItemsFor } from '../argumentNetwork/claimItems.js';
import { hashString, looksTruncated, updateExtractionSummary } from './helpers.js';
import { runNliDirectionGate, buildNliNodeProp } from './nliDirectionGate.js';
import type { ClaimExtractionContext } from './context.js';
import { selectPriorClaims } from './priorClaimsSelector.js';
import { loadProvisionalWeights } from '../phaseTransitions.js';

const ENTAILMENT_MAX_PER_ENTRY = 1;

type Speaker = Exclude<SpeakerId, 'user'>;
type ArgumentNetwork = NonNullable<DebateSession['argument_network']>;
type ConvergenceSignals = ReturnType<typeof computeConvergenceSignals>;
type QbafResult = ReturnType<typeof computeQbafStrengths>;
type ClaimsResult = Awaited<ReturnType<typeof processExtractedClaims>>;
type NewNodes = ClaimsResult['newNodes'];
type DebaterClaims = { claim: string; targets: string[]; steelman_of?: string }[];

/** The turn whose statement is being read, with the trace filled in along the way. */
interface ClaimTurn {
  ctx: ClaimExtractionContext;
  an: ArgumentNetwork;
  statement: string;
  speaker: Speaker;
  entryId: string;
  taxonomyRefIds: string[];
  turnNumber: number;
  trace: ClaimExtractionTrace;
  /** The debater named its own claims, so the model classifies them instead of finding them. */
  isClassifyPath: boolean;
}

export async function extractClaims(
  ctx: ClaimExtractionContext,
  statement: string,
  speaker: Speaker,
  entryId: string,
  taxonomyRefIds: string[],
  debaterClaims?: DebaterClaims,
): Promise<void> {
  const an = ctx.session.argument_network!;
  const isClassifyPath = !!(debaterClaims && debaterClaims.length > 0);
  const priorClaims = offerPriorClaims(ctx, an, statement, debaterClaims);
  const citedItems = citedItemsFor(taxonomyRefIds, allCampNodes(ctx.taxonomy));
  const prompt = buildExtractionPrompt(ctx, statement, speaker, { priorClaims, citedItems, debaterClaims });
  const turnNumber = ctx.session.transcript.length;
  const trace = startTrace(ctx, prompt, { entryId, speaker, turnNumber, nodeCount: an.nodes.length, isClassifyPath });
  const turn: ClaimTurn = { ctx, an, statement, speaker, entryId, taxonomyRefIds, turnNumber, trace, isClassifyPath };

  const response = await requestExtraction(turn, prompt);
  if (!response) return;
  const { text } = response;
  const claims = parseExtraction(turn, prompt, text);
  if (claims === null) return;

  trace.candidates_proposed = claims.length;
  if (claims.length === 0) {
    trace.status = trace.response_truncated ? 'truncated_response' : 'empty_response';
  }

  const claimsResult = await processClaims(turn, claims, citedItems.map(i => i.id));
  an.nodes.push(...claimsResult.newNodes);
  an.edges.push(...claimsResult.newEdges);

  const entailmentRepairs = await repairEntailment(turn, claimsResult.newNodes);
  await embedNewNodes(ctx, claimsResult.newNodes);
  attributeToTaxonomy(turn, claimsResult.newNodes);
  guardExclusionBoundary(turn, claimsResult.newNodes);
  recordClaimCounts(turn, claimsResult);
  updateQbaf(turn);
  await updateConvergence(turn);
  finalizeTrace(turn, claimsResult);

  const { accepted, rejected } = claimsResult;
  ctx.recordDiagnostic(entryId, {
    extracted_claims: { accepted, rejected },
    claim_extraction: {
      prompt,
      raw_response: text,
      response_time_ms: trace.response_time_ms,
      claims_parsed: claims.length,
      schemes_classified: claims.flatMap(c => c.responds_to ?? [])
        .filter(r => r.argumentation_scheme)
        .map(r => r.argumentation_scheme!),
    },
    extraction_trace: trace,
    entailment_repairs: entailmentRepairs.length > 0 ? entailmentRepairs : undefined,
  });

  updateExtractionSummary(ctx, trace);
  stampExtractionStatus(turn);

  // Update unanswered claims ledger
  ctx.session.unanswered_claims_ledger = updateUnansweredLedger(
    ctx.session.unanswered_claims_ledger ?? [],
    an.nodes,
    an.edges,
    turnNumber,
  );

  // Update crux resolution tracker
  ctx.session.crux_tracker = updateCruxTracker(
    ctx.session.crux_tracker,
    an.nodes,
    an.edges,
    ctx.session.commitments ?? {},
    turnNumber,
  );
}

type PriorClaims = { id: string; text: string; speaker: string }[];

function offerPriorClaims(ctx: ClaimExtractionContext, an: ArgumentNetwork, statement: string, debaterClaims: DebaterClaims | undefined): PriorClaims {
  // Offer the debater's declared targets plus the most recent claims (shared selector, t/2844).
  // Earlier claims are still in the network but won't be offered as relationship targets.
  const allPriorClaims = an.nodes.map(n => ({
    id: n.id,
    text: n.text,
    speaker: seatLabelFor(ctx.camps, n.speaker),
  }));
  return selectPriorClaims(allPriorClaims, (debaterClaims ?? []).flatMap(c => c.targets), { statement, olderTopK: loadProvisionalWeights().network.prior_claims_older_top_k }).claims;
}

function buildExtractionPrompt(
  ctx: ClaimExtractionContext, statement: string, speaker: Speaker,
  { priorClaims, citedItems, debaterClaims }: { priorClaims: PriorClaims; citedItems: ReturnType<typeof citedItemsFor>; debaterClaims: DebaterClaims | undefined },
): string {
  if (debaterClaims && debaterClaims.length > 0) {
    return classifyClaimsPrompt(statement, seatLabelFor(ctx.camps, speaker), debaterClaims, priorClaims, ctx.session.audience, ctx.session.phase === 'opening', ctx.camps, citedItems);
  }
  return extractClaimsPrompt(statement, seatLabelFor(ctx.camps, speaker), priorClaims, ctx.session.audience, ctx.session.topic.final, ctx.session.phase === 'opening', ctx.camps, citedItems);
}

function startTrace(
  ctx: ClaimExtractionContext, prompt: string,
  { entryId, speaker, turnNumber, nodeCount, isClassifyPath }: { entryId: string; speaker: Speaker; turnNumber: number; nodeCount: number; isClassifyPath: boolean },
): ClaimExtractionTrace {
  // Build the lifecycle trace as we go.
  return {
    entry_id: entryId,
    round: turnNumber,
    speaker,
    status: 'ok',
    attempt_count: 1,
    prompt_chars: prompt.length,
    prompt_token_estimate: Math.round(prompt.length / 4),
    response_chars: 0,
    response_truncated: false,
    model: ctx.resolveStageModel('evaluator'),
    response_time_ms: 0,
    candidates_proposed: 0,
    candidates_accepted: 0,
    candidates_rejected: 0,
    rejection_reasons: {},
    rejected_overlap_pcts: [],
    max_overlap_vs_existing: 0,
    an_node_count_before: nodeCount,
    an_node_count_after: nodeCount,
    an_nodes_added_ids: [],
    prompt_hash: hashString(prompt),
    extraction_prompt_version: isClassifyPath ? 'classify-v2-nli' : 'extract-v2-nli',
  };
}

/** The model's answer, or null when the request failed (already reported). */
async function requestExtraction(turn: ClaimTurn, prompt: string): Promise<{ text: string } | null> {
  const { ctx, speaker, entryId, trace } = turn;
  let text: string;
  const extractStart = Date.now();
  try {
    text = await ctx.generateWithEvaluator(prompt, 'Claim extraction', 180_000);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'debate-engine', level: 'error', debate_id: ctx.session?.id, message: `Claim extraction adapter error for ${seatLabelFor(ctx.camps, speaker)}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    trace.status = 'adapter_error';
    trace.error_message = err instanceof Error ? err.message : String(err);
    trace.response_time_ms = Date.now() - extractStart;
    ctx.recordDiagnostic(entryId, { extraction_trace: trace });
    updateExtractionSummary(ctx, trace);
    stampExtractionFailure(ctx, entryId);
    ctx.warn(`Claim extraction for ${seatLabelFor(ctx.camps, speaker)}`, err, 'Skipping — argument network will be incomplete for this turn');
    return null;
  }
  const extractElapsed = Date.now() - extractStart;
  trace.response_time_ms = extractElapsed;
  trace.response_chars = text.length;
  trace.response_truncated = looksTruncated(text);
  return { text };
}

function stampExtractionFailure(ctx: ClaimExtractionContext, entryId: string): void {
  // Stamp failure onto entry so adaptive-staging confidence gate gets a real signal.
  const entryOnErr = ctx.session.transcript.find(e => e.id === entryId);
  if (entryOnErr) {
    if (!entryOnErr.metadata) entryOnErr.metadata = {};
    (entryOnErr.metadata as Record<string, unknown>).claim_extraction_status = 'parse_error';
    (entryOnErr.metadata as Record<string, unknown>).extracted_claims_accepted = 0;
  }
}

/** The claims in the model's answer, or null when it can't be read (already reported). */
function parseExtraction(turn: ClaimTurn, prompt: string, text: string): RawExtractedClaim[] | null {
  const { ctx, speaker, entryId, trace } = turn;
  try {
    const parsed = parseJsonRobust(text) as { claims?: RawExtractedClaim[] };
    return parsed.claims ?? [];
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'error', debate_id: ctx.session?.id, message: `Claim extraction parse error for ${seatLabelFor(ctx.camps, speaker)}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    trace.status = 'parse_error';
    trace.error_message = err instanceof Error ? err.message : String(err);
    ctx.recordDiagnostic(entryId, {
      extraction_trace: trace,
      claim_extraction: {
        prompt, raw_response: text, response_time_ms: trace.response_time_ms,
        claims_parsed: 0, schemes_classified: [],
      },
    });
    updateExtractionSummary(ctx, trace);
    ctx.warn(`Parsing claim extraction response for ${seatLabelFor(ctx.camps, speaker)}`, err, 'Skipping — argument network will be incomplete for this turn');
    return null;
  }
}

function processClaims(turn: ClaimTurn, claims: RawExtractedClaim[], citedItemIds: string[]): Promise<ClaimsResult> {
  const { ctx, an, statement, speaker, entryId, taxonomyRefIds, turnNumber, isClassifyPath } = turn;
  const overlapThreshold = isClassifyPath ? 0.1 : 0.15;
  return processExtractedClaims(
    {
      claims,
      statement,
      speaker,
      entryId,
      taxonomyRefIds,
      citedItemIds,
      turnNumber,
      existingNodes: an.nodes,
      existingEdgeCount: an.edges.length,
      startNodeId: an.nodes.length + 1,
      taxonomyEdges: ctx.taxonomy.edges?.edges,
      knownNodeIds: ctx.getKnownNodeIds(),
      resolveRef: ctx.resolveRef,
      activatedSituations: ctx.getActivatedSituations().length > 0 ? ctx.getActivatedSituations() : undefined,
      audience: ctx.session.audience,
      camps: ctx.camps,
    },
    {
      groundingOverlapThreshold: overlapThreshold,
      isClassifyPath,
      colloquialTerms: ctx.config.vocabulary?.colloquialTerms,
      adapter: ctx.adapter,
    },
  );
}

// Entailment post-pass: BDI-category-aware sampling, detect-and-repair
async function repairEntailment(turn: ClaimTurn, newNodes: NewNodes): Promise<EntailmentRepairEvent[]> {
  const { ctx, statement } = turn;
  const entailmentRepairs: EntailmentRepairEvent[] = [];
  if (newNodes.length > 0) {
    // t/1106: at most ENTAILMENT_MAX_PER_ENTRY checks per entry. The BDI rates sample ~30% of claims, so a
    // 5-8 claim entry cost 1-3 calls; a Quick Take (12 entries) spent 12-36 of its ~180 calls here.
    const sampled = pickEntailmentSample(newNodes, ctx.entailmentRng, ENTAILMENT_MAX_PER_ENTRY);
    for (const node of sampled) {
      try {
        entailmentRepairs.push(await checkEntailment(ctx, statement, node));
      } catch (eErr) {
        getGlobalRecorder()?.record({ type: 'ai.error', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id, message: `Entailment check failed for ${node.id}`, error: { name: (eErr as Error).name ?? 'Error', message: String(eErr), stack: (eErr as Error).stack } });
        ctx.warn(`Entailment check for ${node.id}`, eErr, 'Skipping — claim text unchanged');
      }
    }
  }
  return entailmentRepairs;
}

/** Ask whether the statement supports the claim; a claim that goes too far takes the model's rewrite. */
async function checkEntailment(ctx: ClaimExtractionContext, statement: string, node: NewNodes[number]): Promise<EntailmentRepairEvent> {
  const eprompt = entailmentRepairPrompt(statement, node.text);
  const eText = await ctx.generateWithEvaluator(eprompt, 'Entailment check');
  const eResult = parseJsonRobust(eText) as {
    verdict?: string;
    explanation?: string;
    repaired_claim?: string | null;
  };
  const verdict = eResult.verdict as EntailmentRepairEvent['verdict'] ?? 'entailed';
  const overlap = wordOverlap(node.text, statement);
  const event: EntailmentRepairEvent = {
    node_id: node.id,
    bdi_category: node.bdi_category ?? 'unknown',
    verdict,
    explanation: eResult.explanation ?? '',
    original_text: node.text,
    repaired_text: eResult.repaired_claim ?? null,
    overlap_pct: Math.round(overlap * 100),
  };

  if ((verdict === 'partial' || verdict === 'not_entailed') && eResult.repaired_claim) {
    node.text = eResult.repaired_claim;
  }
  return event;
}

// Embed new AN nodes for AN-based taxonomy relevance scoring (non-blocking)
async function embedNewNodes(ctx: ClaimExtractionContext, newNodes: NewNodes): Promise<void> {
  const adapter = ctx.adapter as ExtendedAIAdapter;
  if (adapter.computeQueryEmbedding && newNodes.length > 0) {
    for (const node of newNodes) {
      try {
        const { vector } = await adapter.computeQueryEmbedding(node.text.slice(0, 300));
        if (vector && vector.length > 0) node.embedding = vector;
      } catch { /* telemetry — silent by design: per-node AN embedding is best-effort */ }
      await embedAttributionText(adapter, node);
    }
  }
}

async function embedAttributionText(adapter: ExtendedAIAdapter, node: NewNodes[number]): Promise<void> {
  if (node.attribution_text_genus) {
    try {
      const { vector } = await adapter.computeQueryEmbedding!(node.attribution_text_genus.slice(0, 300));
      if (vector && vector.length > 0) node.attribution_embedding = vector;
    } catch { /* best-effort: falls back to node.embedding for attribution */ }
  }
}

// Per-claim taxonomy attribution (t/110): compare AN embeddings against same-POV Belief nodes
function attributeToTaxonomy(turn: ClaimTurn, newNodes: NewNodes): void {
  const { ctx, speaker, entryId, taxonomyRefIds, trace } = turn;
  if (newNodes.length === 0) return;
  const speakerPov = seatInfoFor(ctx.camps)[speaker]?.pov;
  if (!speakerPov) return;
  const povNodes = speakerCampNodes(ctx.taxonomy, speakerPov);
  // Include all-POV node IDs so steelman nodes can be attributed to the steelmanned camp.
  const allCandidateNodeIds = new Set<string>();
  for (const n of allCampNodes(ctx.taxonomy)) allCandidateNodeIds.add(n.id);
  const attrResult = computeClaimTaxonomyAttribution(
    newNodes, speakerPov, ctx.taxonomy.embeddings, allCandidateNodeIds,
    3, ctx.taxonomy.syntheticStatements ?? {},
  );
  trace.attribution_attributed = attrResult.attributed;
  trace.attribution_unattributed = attrResult.unattributed;
  trace.attribution_missing_embedding = attrResult.missing_embedding;
  trace.attribution_novel_argument = attrResult.novel_argument;
  trace.attribution_decisions = attrResult.decisions;

  // V4 NLI direction gate (t/2746): demote 'opposes' claims to direction_mismatch
  const nodeTextById = new Map(povNodes.map(n => [n.id, buildNliNodeProp(n.label, n.description)]));
  const nliResult = runNliDirectionGate(newNodes, nodeTextById, speakerPov);
  const { opposingIds, counts: nliCounts } = nliResult;
  getGlobalRecorder()?.record({
    type: 'an.nli_direction_gate', component: 'debate-engine', level: 'info',
    speaker, debate_id: ctx.session?.id,
    message: `NLI gate: ${opposingIds.size} demoted`,
    data: { ...nliCounts },
  });
  if (opposingIds.size > 0) demoteOpposingClaims(trace, newNodes, opposingIds);

  // Log warning if zero statement-level taxonomy_refs (injection may have failed upstream)
  if (taxonomyRefIds.length === 0) {
    console.warn(`[attribution.no-statement-refs] speaker=${speaker} entry=${entryId} — no taxonomy_refs on parent statement`);
  }
}

function demoteOpposingClaims(trace: ClaimExtractionTrace, newNodes: NewNodes, opposingIds: Set<string>): void {
  for (const node of newNodes) {
    if (!opposingIds.has(node.id)) continue;
    node.claim_taxonomy_attribution = {
      primary_ref: '',
      attribution_confidence: node.claim_taxonomy_attribution?.attribution_confidence ?? 0,
      unattributed_reason: 'direction_mismatch',
    };
    const dec = trace.attribution_decisions?.find(d => d.claim_id === node.id);
    if (dec) {
      dec.primary_ref = null;
      dec.unattributed_reason = 'direction_mismatch';
      dec.secondary_refs_count = 0;
    }
  }
  const nliDemoted = opposingIds.size;
  trace.attribution_attributed = (trace.attribution_attributed ?? 0) - nliDemoted;
  trace.attribution_unattributed = (trace.attribution_unattributed ?? 0) + nliDemoted;
  trace.attribution_novel_argument = (trace.attribution_novel_argument ?? 0) + nliDemoted;
}

// Exclusion boundary guard (t/450): flag claims in a node's excluded scope
function guardExclusionBoundary(turn: ClaimTurn, newNodes: NewNodes): void {
  const { ctx, speaker, trace } = turn;
  const nodesWithEmbeddingAndRef = newNodes.filter(
    n => n.embedding && n.claim_taxonomy_attribution?.primary_ref,
  );
  const refsWithExclusionVec = new Set(
    nodesWithEmbeddingAndRef
      .map(n => n.claim_taxonomy_attribution!.primary_ref!)
      .filter(ref => (ctx.taxonomy.embeddings[ref] as { exclusion_vector?: number[] })?.exclusion_vector),
  ).size;
  const exclusionViolations = checkClaimExclusionBoundary(
    newNodes, ctx.taxonomy.embeddings,
  );
  trace.exclusion_guard = {
    checked: nodesWithEmbeddingAndRef.length,
    refs_with_exclusion_vector: refsWithExclusionVec,
    violations: exclusionViolations,
    threshold: EXCLUSION_RATIO_THRESHOLD,
  };
  if (exclusionViolations.length > 0) {
    trace.exclusion_violations = exclusionViolations;
    getGlobalRecorder()?.record({
      type: 'an.exclusion_violation', component: 'debate-engine', level: 'warn',
      speaker, debate_id: ctx.session?.id,
      message: `${exclusionViolations.length} claim(s) flagged in exclusion zone`,
      data: { violations: exclusionViolations },
    });
  }
}

function recordClaimCounts(turn: ClaimTurn, claimsResult: ClaimsResult): void {
  const { ctx, speaker, trace } = turn;
  const commits = ctx.session.commitments![speaker];
  commits.asserted.push(...claimsResult.commitments.asserted);
  commits.conceded.push(...claimsResult.commitments.conceded);
  commits.challenged.push(...claimsResult.commitments.challenged);

  trace.candidates_accepted = claimsResult.accepted.length;
  trace.candidates_rejected = claimsResult.rejected.length;
  trace.rejection_reasons = claimsResult.rejectionReasons;
  trace.rejected_overlap_pcts = claimsResult.rejectedOverlapPcts;
  trace.max_overlap_vs_existing = claimsResult.maxOverlapVsExisting;

  const accepted = claimsResult.accepted;
  const rejected = claimsResult.rejected;

  ctx.session.diagnostics!.overview.claims_accepted += accepted.length;
  ctx.session.diagnostics!.overview.claims_rejected += rejected.length;
}

// QBAF: recompute strengths after each extraction
function updateQbaf(turn: ClaimTurn): void {
  const { ctx, an } = turn;
  if (!an.nodes.some(n => n.base_strength != null)) return;
  const qbafNodes = an.nodes
    .filter(n => n.base_strength != null)
    .map(n => ({ id: n.id, base_strength: n.base_strength! }));
  const qbafEdges = an.edges.map(e => ({
    source: e.source,
    target: e.target,
    type: e.type,
    weight: e.weight ?? 0.5,
    attack_type: e.attack_type,
  }));
  const result = computeQbafStrengths(qbafNodes, qbafEdges);
  countQbafRun(ctx, result);
  if (!result.converged) {
    console.warn(`[qbaf-non-convergence] iterations=${result.iterations} oscillation=${result.oscillationDetected} damping=${result.dampingLevel} nodes=${qbafNodes.length} edges=${qbafEdges.length}`);
    getGlobalRecorder()?.record({
      type: 'qbaf.non_convergence', component: 'debate-engine', level: 'warn',
      debate_id: ctx.session?.id,
      message: `QBAF non-convergence: ${result.iterations} iterations, damping level ${result.dampingLevel}`,
      data: { iterations: result.iterations, oscillationDetected: result.oscillationDetected, dampingLevel: result.dampingLevel, nodes: qbafNodes.length, edges: qbafEdges.length },
    });
  }
  for (const node of an.nodes) {
    const strength = result.strengths.get(node.id);
    if (strength !== undefined && Number.isFinite(strength)) node.computed_strength = strength;
  }

  updateIssueConvergence(turn, result);
  const strengths = snapshotStrengths(turn);
  stampNetDelta(turn, strengths);
}

function countQbafRun(ctx: ClaimExtractionContext, result: QbafResult): void {
  ctx.session.last_qbaf_result = { iterations: result.iterations, converged: result.converged, oscillationDetected: result.oscillationDetected, dampingLevel: result.dampingLevel };
  ctx.session.max_qbaf_damping_level = Math.max(ctx.session.max_qbaf_damping_level ?? 0, result.dampingLevel ?? 0);
  ctx.session.qbaf_runs_total = (ctx.session.qbaf_runs_total ?? 0) + 1;
  if ((result.dampingLevel ?? 0) > 0) ctx.session.qbaf_runs_oscillated = (ctx.session.qbaf_runs_oscillated ?? 0) + 1;
}

// Update convergence tracker with QBAF strengths (t/284: also update
// the heuristic `convergence` field so it doesn't stay at default 0.5)
function updateIssueConvergence({ ctx, turnNumber }: ClaimTurn, result: QbafResult): void {
  if (ctx.session.convergence_tracker) {
    for (const issue of ctx.session.convergence_tracker.issues) {
      const qbafConv = computeQbafConvergence(issue.claim_ids, result.strengths);
      if (qbafConv !== undefined) {
        issue.qbaf_strength = qbafConv;
        issue.convergence = qbafConv;
        issue.history.push({ turn: turnNumber, value: qbafConv });
      }
    }
    ctx.session.convergence_tracker.last_updated_turn = turnNumber;
  }
}

// Snapshot timeline: capture all computed_strengths at this turn
function snapshotStrengths({ ctx, an, turnNumber }: ClaimTurn): Record<string, number> {
  if (!ctx.session.qbaf_timeline) ctx.session.qbaf_timeline = [];
  const strengths: Record<string, number> = {};
  const bdiBd: Record<string, import('../types.js').BdiSubScores> = {};
  for (const node of an.nodes) {
    if (node.computed_strength != null) strengths[node.id] = node.computed_strength;
    if (node.bdi_sub_scores) bdiBd[node.id] = node.bdi_sub_scores;
  }
  ctx.session.qbaf_timeline.push({
    turn: turnNumber,
    strengths,
    bdi_breakdown: Object.keys(bdiBd).length > 0 ? bdiBd : undefined,
  });
  return strengths;
}

// Compute per-entry net delta: sum of strength changes caused by this turn's claims
function stampNetDelta({ ctx, entryId }: ClaimTurn, strengths: Record<string, number>): void {
  const timeline = ctx.session.qbaf_timeline!;
  const prevSnapshot = timeline.length >= 2
    ? timeline[timeline.length - 2].strengths
    : {};
  let netDelta = 0;
  for (const [id, strength] of Object.entries(strengths)) {
    netDelta += strength - (prevSnapshot[id] ?? 0);
  }
  // Store on the transcript entry metadata
  const entry = ctx.session.transcript.find(e => e.id === entryId);
  if (entry) {
    if (!entry.metadata) entry.metadata = {};
    entry.metadata.qbaf_net_delta = netDelta;
  }
}

// Convergence signals + process rewards (t/282, t/283)
async function updateConvergence(turn: ClaimTurn): Promise<void> {
  const { ctx } = turn;
  try {
    const turnEmbeddings = await refreshTurnEmbeddings(turn);
    const sig = recordConvergenceSignals(turn, turnEmbeddings);
    boostOnConcession(turn, sig);
    boostFromTaxonomyEdges(turn);
    await refreshCruxesAfterCascade(turn);
    recordProcessReward(turn, sig);
  } catch (convErr) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id, message: 'Convergence signal/process-reward computation failed', error: { name: (convErr as Error).name ?? 'Error', message: String(convErr), stack: (convErr as Error).stack } });
    console.warn('[Convergence] Signal/process-reward computation failed (non-blocking):', convErr);
  }
}

// Build turn embeddings map from cached session data + current turn
async function refreshTurnEmbeddings({ ctx, entryId }: ClaimTurn): Promise<Map<string, number[]> | undefined> {
  const cached = ctx.session.turn_embeddings ?? {};
  const adapter = ctx.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding) return undefined;
  const currentEntry = ctx.session.transcript.find(e => e.id === entryId);
  if (currentEntry && !cached[entryId]) {
    try {
      const { vector } = await adapter.computeQueryEmbedding(currentEntry.content.slice(0, 1000));
      if (vector && vector.length > 0) cached[entryId] = vector;
    } catch { /* telemetry — silent by design: turn embedding is best-effort */ }
  }
  pruneTurnEmbeddings(ctx, cached);
  ctx.session.turn_embeddings = cached;
  return Object.keys(cached).length > 0 ? new Map(Object.entries(cached)) : undefined;
}

function pruneTurnEmbeddings(ctx: ClaimExtractionContext, cached: Record<string, number[]>): void {
  // Prune stale entries — keep most recent 30
  const recentIds = new Set(ctx.session.transcript.slice(-30).map(e => e.id));
  for (const key of Object.keys(cached)) {
    if (!recentIds.has(key)) delete cached[key];
  }
}

function recordConvergenceSignals({ ctx, an, speaker, entryId }: ClaimTurn, turnEmbeddings: Map<string, number[]> | undefined): ConvergenceSignals {
  // Precomputed QBAF strengths map (available from the QBAF block above)
  const precomputedStrengths = new Map<string, number>();
  for (const node of an.nodes) {
    if (node.computed_strength != null) precomputedStrengths.set(node.id, node.computed_strength);
  }

  const sig = computeConvergenceSignals(
    entryId,
    speaker,
    ctx.session.transcript,
    an.nodes,
    an.edges,
    ctx.session.convergence_signals ?? [],
    turnEmbeddings,
    precomputedStrengths,
    ctx.session.topic?.embedding,
    ctx.session.topic?.clause_embeddings,
    ctx.session.crux_tracker,
  );
  if (!ctx.session.convergence_signals) ctx.session.convergence_signals = [];
  ctx.session.convergence_signals.push(sig);
  return sig;
}

function boostOnConcession({ ctx, an, speaker, entryId, turnNumber }: ClaimTurn, sig: ConvergenceSignals): void {
  if (sig.concession_opportunity.outcome === 'taken' && ctx.session.convergence_tracker) {
    const cruxIds = ctx.session.crux_tracker
      ? new Set(ctx.session.crux_tracker.flatMap(c => c.attacking_claim_ids))
      : undefined;
    const boostedIds = boostConvergenceOnConcession(
      ctx.session.convergence_tracker,
      sig,
      entryId,
      speaker,
      an.nodes,
      an.edges,
      turnNumber,
      cruxIds,
    );
    if (boostedIds.length > 0) {
      getGlobalRecorder()?.record({
        type: 'debate.signal', component: 'debate-engine', level: 'info',
        debate_id: ctx.session?.id,
        message: `Concession convergence boost: ${boostedIds.length} issue(s) boosted for ${speaker}`,
        data: { boosted_issue_ids: boostedIds, speaker },
      });
    }
  }
}

// Taxonomy CONVERGES_WITH edge boost
function boostFromTaxonomyEdges({ ctx, an, turnNumber }: ClaimTurn): void {
  if (ctx.session.convergence_tracker && ctx.taxonomy.edges?.edges) {
    const taxBoostedIds = boostConvergenceFromTaxonomyEdges(
      ctx.session.convergence_tracker,
      ctx.taxonomy.edges.edges,
      an.nodes,
      turnNumber,
    );
    if (taxBoostedIds.length > 0) {
      getGlobalRecorder()?.record({
        type: 'debate.signal', component: 'debate-engine', level: 'info',
        debate_id: ctx.session?.id,
        message: `Taxonomy CONVERGES_WITH boost: ${taxBoostedIds.length} issue(s) boosted`,
        data: { boosted_issue_ids: taxBoostedIds },
      });
    }
  }
}

// Crux refresh after concession cascade
async function refreshCruxesAfterCascade(turn: ClaimTurn): Promise<void> {
  const { ctx } = turn;
  if (!ctx.session.convergence_signals || !ctx.session.crux_tracker) return;
  const activeCruxes = ctx.session.crux_tracker.filter(c => !isTerminalCruxState(c.state));
  if (activeCruxes.length === 0) return;
  const cascade = detectConcessionCascade(ctx.session.convergence_signals);
  if (!cascade.detected) return;
  const refreshPrompt = buildCruxRefreshPrompt(ctx, activeCruxes, cascade.concessions);
  try {
    const refreshData = await askForCruxVerdicts(ctx, refreshPrompt);
    const transitioned = closeSettledCruxes(turn, refreshData?.crux_verdicts);
    reportCruxRefresh(ctx, refreshData, cascade.concessions.length, transitioned);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-engine', level: 'warn',
      debate_id: ctx.session?.id,
      message: `Crux refresh failed: ${String(err)}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

interface CruxRefresh {
  crux_verdicts?: { id: string; verdict: string; reason: string }[];
  emerging_cruxes?: { description: string; speakers_involved: string[]; disagreement_type: string; reason: string }[];
}

async function askForCruxVerdicts(ctx: ClaimExtractionContext, refreshPrompt: string): Promise<CruxRefresh | null> {
  const cruxModel = ctx.resolveStageModel('crux');
  const refreshRaw = ctx.config.usageDeps
    ? (await callByUsage('debate.crux-refresh', { prompt: refreshPrompt }, ctx.config.usageDeps, { model: cruxModel })).text
    : await ctx.adapter.generateText(refreshPrompt, cruxModel, { timeoutMs: 15_000 });
  return parseJsonRobust(refreshRaw) as CruxRefresh;
}

function reportCruxRefresh(ctx: ClaimExtractionContext, refreshData: CruxRefresh | null, concessionCount: number, transitioned: number): void {
  getGlobalRecorder()?.record({
    type: 'debate.crux_refresh', component: 'debate-engine', level: 'info',
    debate_id: ctx.session?.id,
    message: `Crux refresh after cascade: ${transitioned} transitioned, ${refreshData?.emerging_cruxes?.length ?? 0} emerging`,
    data: {
      cascade_concessions: concessionCount,
      verdicts: refreshData?.crux_verdicts ?? [],
      emerging: refreshData?.emerging_cruxes ?? [],
      transitioned,
    },
  });
}

function buildCruxRefreshPrompt(
  ctx: ClaimExtractionContext,
  activeCruxes: NonNullable<DebateSession['crux_tracker']>,
  concessions: ReturnType<typeof detectConcessionCascade>['concessions'],
): string {
  const recentConcessions = concessions.map(c => {
    const entry = ctx.session.transcript.find(e => e.id === c.entry_id);
    return { speaker: c.speaker, conceded_text: entry?.content?.slice(0, 300) ?? '' };
  });
  const recentTranscript = ctx.session.transcript
    .slice(-6)
    .map(e => `[${e.speaker}]: ${e.content?.slice(0, 200) ?? ''}`)
    .join('\n');
  return cruxRefreshPrompt(
    activeCruxes.map(c => ({ id: c.id, description: c.description, polarity: c.support_polarity, disagreement_type: c.disagreement_type })),
    recentConcessions,
    recentTranscript,
    (ctx.session.topic as { text?: string })?.text ?? '',
  );
}

/** Close the cruxes the model calls resolved or superseded; returns how many. */
function closeSettledCruxes({ ctx, turnNumber }: ClaimTurn, verdicts: CruxRefresh['crux_verdicts']): number {
  if (!verdicts) return 0;
  let transitioned = 0;
  for (const v of verdicts) {
    if (v.verdict === 'resolved' || v.verdict === 'superseded') {
      const idx = ctx.session.crux_tracker!.findIndex(c => c.id === v.id);
      if (idx >= 0) {
        ctx.session.crux_tracker![idx] = transitionCrux(
          ctx.session.crux_tracker![idx], 'resolved', turnNumber,
          `${v.verdict} by concession cascade: ${v.reason}`,
        );
        transitioned++;
      }
    }
  }
  return transitioned;
}

// Process reward — requires turn validation from this entry
function recordProcessReward(turn: ClaimTurn, sig: ConvergenceSignals): void {
  const { ctx, speaker, entryId } = turn;
  const turnTrail = ctx.session.turn_validations?.[entryId];
  const turnValidation = turnTrail?.final;
  if (!turnValidation) return;
  const currentEntry = ctx.session.transcript.find(e => e.id === entryId);
  const entryMeta = currentEntry?.metadata as Record<string, unknown> | undefined;
  const phase = readPhase(entryMeta);
  const priorMoveCount = countPriorMoves(ctx, speaker);

  const pr = computeProcessReward({
    convergenceSignals: sig,
    turnValidation,
    phase,
    moveCount: countMoves(entryMeta),
    priorMoveCount: priorMoveCount > 0 ? priorMoveCount : undefined,
    taxonomyRefCount: currentEntry?.taxonomy_refs?.length ?? 0,
    activeCruxCount: countActiveCruxes(ctx),
  });

  const prEntry: ProcessRewardEntry = {
    entry_id: entryId,
    round: sig.round,
    speaker,
    phase,
    score: pr.score,
    components: pr.components,
  };
  if (!ctx.session.process_rewards) ctx.session.process_rewards = [];
  ctx.session.process_rewards.push(prEntry);
}

function readPhase(meta: Record<string, unknown> | undefined): DebatePhase {
  return ((meta?.debate_phase as string) ?? 'argumentation') as DebatePhase;
}

function countActiveCruxes(ctx: ClaimExtractionContext): number {
  return ctx.session.crux_tracker
    // `undecided` is terminal (t/1676) — exclude so a finalized crux does not inflate the process-reward signal.
    ? ctx.session.crux_tracker.filter(c => !isTerminalCruxState(c.state)).length
    : 0;
}

function countMoves(meta: Record<string, unknown> | undefined): number {
  const moveTypes = (meta?.move_types as (string | import('../helpers.js').MoveAnnotation)[]) ?? [];
  return moveTypes.length;
}

function countPriorMoves(ctx: ClaimExtractionContext, speaker: Speaker): number {
  const priorSpeakerEntry = ctx.session.transcript
    .filter(e => e.speaker === speaker && e.type === 'statement')
    .slice(-2)[0];
  const priorMeta = priorSpeakerEntry?.metadata as Record<string, unknown> | undefined;
  return countMoves(priorMeta);
}

// Finalize trace
function finalizeTrace({ an, trace }: ClaimTurn, { accepted, rejected }: ClaimsResult): void {
  trace.candidates_accepted = accepted.length;
  trace.candidates_rejected = rejected.length;
  trace.an_node_count_after = an.nodes.length;
  trace.an_nodes_added_ids = accepted.map(a => a.id);
  if (accepted.length === 0 && trace.status === 'ok') {
    trace.status = 'no_new_nodes';
  }
}

// Stamp extraction results onto the entry so the adaptive-staging confidence
// gate reads actual extraction quality each round (t/2208).
function stampExtractionStatus({ ctx, entryId, trace }: ClaimTurn): void {
  const entryOnSuccess = ctx.session.transcript.find(e => e.id === entryId);
  if (entryOnSuccess) {
    if (!entryOnSuccess.metadata) entryOnSuccess.metadata = {};
    const confStatus: 'ok' | 'truncated' | 'parse_error' =
      (trace.status === 'ok' || trace.status === 'no_new_nodes') ? 'ok'
      : trace.status === 'truncated_response' ? 'truncated'
      : 'parse_error';
    (entryOnSuccess.metadata as Record<string, unknown>).claim_extraction_status = confStatus;
    (entryOnSuccess.metadata as Record<string, unknown>).extracted_claims_accepted = trace.candidates_accepted;
  }
}
