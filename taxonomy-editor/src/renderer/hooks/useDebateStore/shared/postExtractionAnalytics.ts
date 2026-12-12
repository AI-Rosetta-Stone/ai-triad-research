// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Post-extraction analytics for the argument network (QBAF, convergence, process reward, GC, cruxes).
// Moved verbatim out of argumentNetwork.ts by t/1582 so that file stays under the max-lines limit.

import type { ArgumentNetworkNode, ArgumentNetworkEdge, SpeakerId, DebateSession } from '../../../types/debate';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { updateUnansweredLedger } from '../../../prompts/argumentNetwork';
import { updateConvergenceTracker } from '../../../utils/convergenceScoring';
import type { computeQbafStrengths } from '@lib/debate/qbaf';
import { needsGc, pruneArgumentNetwork, GC_TRIGGER, GC_TARGET } from '@lib/debate/networkGc';
import { computeConvergenceSignals } from '@lib/debate/convergenceSignals';
import { computeProcessReward } from '@lib/debate/processReward';
import type { ProcessRewardEntry, DebatePhase } from '@lib/debate/types';
import { updateCruxTracker } from '@lib/debate/cruxResolution';
import type { MoveAnnotation } from '@lib/debate/helpers';
import { api } from '@bridge';
import { pushWarning } from './diagnostics';
import { recomputeAnStrengths } from './anStrengths';

/** Maximum number of turn embeddings to retain (enough for recycling detection). */
const TURN_EMBEDDING_WINDOW = 30;

// ── Post-extraction analytics helpers ────────────────────────────────────────

/** Cached turn embeddings plus (when the call works) this turn's. A failed embedding is a WARN; the cache still serves. */
async function loadTurnEmbeddings(
  baseDebate: any,
  entryId: string,
): Promise<{ turnEmbeddings: Map<string, number[]> | undefined; cachedEmbeddings: Record<string, number[]> }> {
  let turnEmbeddings: Map<string, number[]> | undefined;
  const cachedEmbeddings = { ...(baseDebate.turn_embeddings ?? {}) };
  try {
    const currentEntry = baseDebate.transcript.find((e: { id: string }) => e.id === entryId);
    if (currentEntry) {
      const { vector } = await api.computeQueryEmbedding(currentEntry.content.slice(0, 1000));
      cachedEmbeddings[entryId] = vector;
    }
    turnEmbeddings = new Map(Object.entries(cachedEmbeddings));
  } catch (e) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: baseDebate.id, component: 'debate-store', level: 'warn', message: 'Convergence turn embedding failed', error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack } });
    if (Object.keys(cachedEmbeddings).length > 0) {
      turnEmbeddings = new Map(Object.entries(cachedEmbeddings));
    }
  }
  return { turnEmbeddings, cachedEmbeddings };
}

/** Prune stale turn embeddings — keep only the most recent N entries. */
function pruneStaleTurnEmbeddings(baseDebate: any, cachedEmbeddings: Record<string, number[]>): void {
  const recentEntryIds = new Set(
    baseDebate.transcript.slice(-TURN_EMBEDDING_WINDOW).map((e: { id: string }) => e.id),
  );
  for (const key of Object.keys(cachedEmbeddings)) {
    if (!recentEntryIds.has(key)) delete cachedEmbeddings[key];
  }
}

/** Count prior turn's distinct moves for diversity comparison (second-to-last statement by this speaker). */
function priorSpeakerMoveCount(baseDebate: any, speaker: SpeakerId): number {
  const priorSpeakerEntry = baseDebate.transcript
    .filter((e: { speaker: string; type: string }) => e.speaker === speaker && e.type === 'statement')
    .slice(-2)[0]; // second-to-last statement by this speaker
  return entryMoveTypes(priorSpeakerEntry).length;
}

function entryPhase(entry: { metadata?: unknown } | undefined): DebatePhase {
  const meta = entry?.metadata as Record<string, unknown> | undefined;
  return ((meta?.debate_phase as string) ?? 'argumentation') as DebatePhase;
}

function entryMoveTypes(entry: { metadata?: unknown } | undefined): (string | MoveAnnotation)[] {
  const meta = entry?.metadata as Record<string, unknown> | undefined;
  return (meta?.move_types as (string | MoveAnnotation)[]) ?? [];
}

/** Process reward — continuous turn quality score (PRM-adjacent signal); appends to patches.process_rewards. */
function recordProcessReward(
  baseDebate: any,
  entryId: string,
  speaker: SpeakerId,
  sig: ReturnType<typeof computeConvergenceSignals>,
  turnValidation: NonNullable<NonNullable<DebateSession['turn_validations']>[string]['final']>,
  patches: Record<string, any>,
  get: () => any,
): void {
  const currentEntry = baseDebate.transcript.find((e: { id: string }) => e.id === entryId);
  const phase = entryPhase(currentEntry);
  const priorMoveCount = priorSpeakerMoveCount(baseDebate, speaker);

  const pr = computeProcessReward({
    convergenceSignals: sig,
    turnValidation,
    phase,
    moveCount: entryMoveTypes(currentEntry).length,
    priorMoveCount: priorMoveCount > 0 ? priorMoveCount : undefined,
    taxonomyRefCount: currentEntry?.taxonomy_refs?.length ?? 0,
  });

  const prEntry: ProcessRewardEntry = {
    entry_id: entryId,
    round: sig.round,
    speaker,
    phase,
    score: pr.score,
    components: pr.components,
  };
  patches.process_rewards = [...(get().activeDebate?.process_rewards ?? []), prEntry];
  getGlobalRecorder()?.record({ type: 'debate.signal', component: 'process-reward', level: 'info', debate_id: baseDebate.id, turn_id: entryId, speaker, message: `Process reward: ${pr.score.toFixed(3)}`, data: { score: pr.score, ...pr.components } });
}

function computeSignalsForTurn(
  baseDebate: any,
  entryId: string,
  speaker: SpeakerId,
  currentNodes: ArgumentNetworkNode[],
  currentEdges: ArgumentNetworkEdge[],
  turnEmbeddings: Map<string, number[]> | undefined,
  qbafResult: ReturnType<typeof computeQbafStrengths>,
): ReturnType<typeof computeConvergenceSignals> {
  return computeConvergenceSignals(
    entryId,
    speaker,
    baseDebate.transcript,
    currentNodes,
    currentEdges,
    baseDebate.convergence_signals ?? [],
    turnEmbeddings,
    qbafResult.strengths,
    baseDebate.topic?.embedding,
    baseDebate.topic?.clause_embeddings,
  );
}

function recordConvergenceSignalEvent(debateId: string, entryId: string, speaker: SpeakerId, sig: ReturnType<typeof computeConvergenceSignals>): void {
  getGlobalRecorder()?.record({ type: 'debate.signal', component: 'convergence-signals', level: 'info', debate_id: debateId, turn_id: entryId, speaker, message: 'Convergence signals computed', data: { round: sig.round, move_polarity: sig.move_polarity?.ratio, dialectical_engagement: sig.dialectical_engagement?.ratio, argument_redundancy: sig.argument_redundancy?.avg_self_overlap, crux_engagement_rate: sig.crux_engagement_rate?.cumulative_count } });
}

async function computeConvergenceAndReward(
  baseDebate: any,
  entryId: string,
  speaker: SpeakerId,
  patches: Record<string, any>,
  currentNodes: ArgumentNetworkNode[],
  currentEdges: ArgumentNetworkEdge[],
  qbafResult: ReturnType<typeof computeQbafStrengths>,
  get: () => any,
  set: (partial: any) => void,
): Promise<void> {
  try {
    const { turnEmbeddings, cachedEmbeddings } = await loadTurnEmbeddings(baseDebate, entryId);
    pruneStaleTurnEmbeddings(baseDebate, cachedEmbeddings);
    patches.turn_embeddings = cachedEmbeddings;

    const sig = computeSignalsForTurn(baseDebate, entryId, speaker, currentNodes, currentEdges, turnEmbeddings, qbafResult);
    patches.convergence_signals = [...(get().activeDebate?.convergence_signals ?? []), sig];
    recordConvergenceSignalEvent(baseDebate.id, entryId, speaker, sig);

    // 4b. Process reward — continuous turn quality score (PRM-adjacent signal)
    const turnTrail = get().activeDebate?.turn_validations?.[entryId];
    const turnValidation = turnTrail?.final;
    if (turnValidation) {
      recordProcessReward(baseDebate, entryId, speaker, sig, turnValidation, patches, get);
    }
  } catch (convErr) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: baseDebate.id,
      component: 'debate-store',
      level: 'warn',
      message: 'Convergence signal computation failed',
      error: { name: (convErr as Error).name ?? 'Error', message: String(convErr), stack: (convErr as Error).stack },
    });
    console.warn('[Convergence] Signal computation failed (non-blocking):', convErr);
    pushWarning(get, set, 'Convergence analysis skipped this turn');
  }
}

function runNetworkGc(
  debateId: string,
  currentNodes: ArgumentNetworkNode[],
  currentEdges: ArgumentNetworkEdge[],
): { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] } {
  if (!needsGc(currentNodes.length, GC_TRIGGER)) return { nodes: currentNodes, edges: currentEdges };
  const gcResult = pruneArgumentNetwork(currentNodes, currentEdges, GC_TARGET);
  if (gcResult.prunedNodes.length === 0) return { nodes: currentNodes, edges: currentEdges };
  console.info(`[AN-GC] Pruned ${gcResult.before} → ${gcResult.after} nodes`);
  getGlobalRecorder()?.record({ type: 'an.gc', component: 'argument-network-extraction', level: 'info', debate_id: debateId, message: `Network GC: ${gcResult.before} → ${gcResult.after} nodes`, data: { nodes_before: gcResult.before, nodes_after: gcResult.after, edges_removed: gcResult.prunedNodes.length } });
  return { nodes: gcResult.nodes, edges: gcResult.edges };
}

function trackCruxResolution(
  baseDebate: any,
  currentNodes: ArgumentNetworkNode[],
  currentEdges: ArgumentNetworkEdge[],
  turnNumber: number,
  patches: Record<string, any>,
  get: () => any,
  set: (partial: any) => void,
): void {
  try {
    patches.crux_tracker = updateCruxTracker(
      baseDebate.crux_tracker,
      currentNodes,
      currentEdges,
      baseDebate.commitments ?? {},
      turnNumber,
    );
  } catch (cruxErr) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: baseDebate.id,
      component: 'debate-store',
      level: 'warn',
      message: 'Crux resolution tracker update failed',
      error: { name: (cruxErr as Error).name ?? 'Error', message: String(cruxErr), stack: (cruxErr as Error).stack },
    });
    console.warn('[CruxResolution] Tracker update failed (non-blocking):', cruxErr);
    pushWarning(get, set, 'Crux resolution tracking skipped');
  }
}

export async function runPostExtractionAnalytics(get: () => any, set: (partial: any) => void, entryId: string, speaker: SpeakerId): Promise<void> {
    // ── Post-extraction analytics (batched into a single set() to avoid re-render storm) ──
    const baseDebate = get().activeDebate;
    if (baseDebate?.argument_network) {
      const an = baseDebate.argument_network;
      const patches: Partial<typeof baseDebate> = {};

      // 1. QBAF strength propagation — computed ONCE, reused by convergence signals and GC
      const { nodes: recomputedNodes, qbaf: qbafResult } = recomputeAnStrengths(baseDebate)!;
      getGlobalRecorder()?.record({ type: 'an.qbaf', component: 'qbaf', level: 'info', debate_id: baseDebate.id, turn_id: entryId, message: `QBAF propagation: ${qbafResult.iterations} iterations`, data: { iterations: qbafResult.iterations, converged: qbafResult.converged, node_count: recomputedNodes.length } });
      let currentNodes = recomputedNodes;
      let currentEdges = an.edges;

      // 2. Convergence tracker
      const getLabelForId = useTaxonomyStore.getState().getLabelForId;
      const turnNumber = an.nodes.length;
      patches.convergence_tracker = updateConvergenceTracker(
        baseDebate.convergence_tracker,
        { ...an, nodes: currentNodes },
        baseDebate.commitments || {},
        turnNumber,
        getLabelForId,
      );

      // 3. Unanswered claims ledger
      patches.unanswered_claims_ledger = updateUnansweredLedger(
        baseDebate.unanswered_claims_ledger ?? [],
        currentNodes,
        currentEdges,
        baseDebate.transcript.length,
      );

      // 4. Convergence signals + process reward
      if (entryId) {
        await computeConvergenceAndReward(baseDebate, entryId, speaker, patches, currentNodes, currentEdges, qbafResult, get, set);
      }

      // 5. Network GC (uses QBAF-updated computed_strength already on nodes)
      ({ nodes: currentNodes, edges: currentEdges } = runNetworkGc(baseDebate.id, currentNodes, currentEdges));

      // 6. Crux resolution tracking
      trackCruxResolution(baseDebate, currentNodes, currentEdges, turnNumber, patches, get, set);

      // Single batched state update — re-read fresh state to avoid clobbering
      // concurrent writes (turn_validations, position_drift, adaptive_staging)
      // from the main crossRespond flow which runs in parallel.
      const freshForBatch = get().activeDebate;
      if (freshForBatch) {
        set({
          activeDebate: {
            ...freshForBatch,
            ...patches,
            argument_network: { ...an, nodes: currentNodes, edges: currentEdges },
          },
        });
      }
    }
}
