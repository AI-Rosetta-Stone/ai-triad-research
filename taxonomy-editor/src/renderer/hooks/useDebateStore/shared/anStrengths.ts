// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { computeQbafStrengths } from '@lib/debate/qbaf';
import type { QbafNode, QbafEdge } from '@lib/debate/qbaf';
import type { DebateSession } from '@lib/debate/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from '../../../types/debate';
import { phaseGuardedSet } from './generation';

/** t/1634 (t/1633): QBAF strength propagation over a debate's argument network, no model call. Returns the nodes with a fresh
 *  computed_strength (everything else on each node untouched) plus the propagation result, or null when there is no network.
 *  Shared by the per-turn analytics and both fact-check paths so a fact check changes strengths at once. Convergence and crux
 *  tracking are NOT recomputed here (they stay per-turn). */
export function recomputeAnStrengths(debate: DebateSession | null | undefined): { nodes: ArgumentNetworkNode[]; qbaf: ReturnType<typeof computeQbafStrengths> } | null {
  const an = debate?.argument_network;
  if (!an) return null;
  const qNodes: QbafNode[] = an.nodes.map((n: ArgumentNetworkNode) => ({ id: n.id, base_strength: n.base_strength ?? 0.5 }));
  const qEdges: QbafEdge[] = an.edges.map((e: ArgumentNetworkEdge) => ({
    source: e.source, target: e.target,
    type: e.type as 'attacks' | 'supports',
    weight: e.weight ?? 0.5,
    attack_type: e.attack_type,
  }));
  const qbaf = computeQbafStrengths(qNodes, qEdges);
  const nodes = an.nodes.map((n: ArgumentNetworkNode) => ({ ...n, computed_strength: qbaf.strengths.get(n.id) ?? n.computed_strength }));
  return { nodes, qbaf };
}

/** t/1634: write fresh strengths into the active debate after a fact check (no model call). Skipped for a published community copy
 *  (read-only: nothing to edit or save). Phase is re-read, never clobbered (t/301). Returns whether strengths were written. */
export function refreshAnStrengths(get: () => any, set: (partial: any) => void, label: string): boolean {
  if (get().communityReadOnly) return false;
  const debate = get().activeDebate as DebateSession | null;
  const fresh = recomputeAnStrengths(debate);
  if (!debate || !fresh) return false;
  getGlobalRecorder()?.record({ type: 'an.qbaf', component: 'qbaf', level: 'info', debate_id: debate.id, message: `QBAF recompute after fact check (${label}): ${fresh.qbaf.iterations} iterations`, data: { iterations: fresh.qbaf.iterations, converged: fresh.qbaf.converged, node_count: fresh.nodes.length } });
  phaseGuardedSet(get, set, { argument_network: { ...debate.argument_network!, nodes: fresh.nodes } });
  return true;
}
