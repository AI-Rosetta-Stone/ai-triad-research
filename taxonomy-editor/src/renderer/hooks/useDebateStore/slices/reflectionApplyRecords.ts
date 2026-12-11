// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1882 (t/1576): the recorder/result and edge-building helpers behind the reflection apply paths, split out of
// debateReflectionSlice.ts so each function stays at complexity <= 10. Behaviour is unchanged; the catch-free
// record calls keep their original messages, levels and payloads.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { nowISO } from '@lib/debate/helpers';
import type { Edge } from '../../../types/taxonomy';
import type { ReflectionEdit } from '../types';
import type { NewPovItemProposal } from '@lib/debate/types/session';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { allPovNodeIds, resolveNodeId } from '../../useTaxonomyStore/superseded'; // t/4355

type TaxStore = ReturnType<typeof useTaxonomyStore.getState>;
type EdgesFile = NonNullable<TaxStore['edgesFile']>;

export function formatSaveError(saveError: string, validationErrors: Record<string, string> | null | undefined): string {
  const errorDetails = Object.entries(validationErrors ?? {});
  return errorDetails.length > 0
    ? `${saveError}\n${errorDetails.map(([field, msg]) => `• ${field}: ${msg}`).join('\n')}`
    : saveError;
}

export function collectKnownNodeIds(includeSituations = true): Set<string> {
  // Full set, superseded included (t/4355): a cited superseded id is known, then resolved to its survivor.
  const ids = allPovNodeIds(useTaxonomyStore.getState());
  if (includeSituations) {
    const situations = useTaxonomyStore.getState().situations;
    if (situations) for (const n of situations.nodes) ids.add(n.id);
  }
  return ids;
}

export function recordApplyEditCalled(pover: string, editIndex: number, edit: ReflectionEdit | undefined, hasOverrides: boolean): void {
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'info', message: 'applyReflectionEdit.called', data: { pover, editIndex, edit_type: edit?.edit_type, node_id: edit?.node_id, hasOverrides } });
}

export function recordEditNotFound(pover: string, editIndex: number): { ok: false; error: string } {
  getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEdit.result', data: { ok: false, error: 'Edit not found', pover, editIndex } });
  return { ok: false, error: 'Edit not found' };
}

export function recordEditSaveFailure(saveError: string, validationErrors: Record<string, string> | null | undefined, pover: string, editIndex: number, duration: number): { ok: false; error: string } {
  getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'error', message: 'applyReflectionEdit.result', data: { ok: false, error: saveError, validationErrors, pover, editIndex, duration_ms: duration } });
  return { ok: false, error: formatSaveError(saveError, validationErrors) };
}

export function recordApplyProposalStart(pover: string, proposalIndex: number, proposal: NewPovItemProposal | undefined): void {
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-proposal', level: 'info', message: 'applyReflectionProposal.start', data: { pover, proposalIndex, category: proposal?.category, edgeCount: proposal?.proposed_edges.length, edgesFileLoaded: !!useTaxonomyStore.getState().edgesFile } });
}

export function recordProposalFailure(level: 'warn' | 'error', recorded: string, error: string, pover: string, proposalIndex: number): { ok: false; error: string } {
  getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-proposal', level, message: 'applyReflectionProposal.result', data: { ok: false, error: recorded, pover, proposalIndex } });
  return { ok: false, error };
}

export function recordProposalSaveFailure(saveError: string, validationErrors: Record<string, string> | null | undefined, pover: string, proposalIndex: number, duration: number): { ok: false; error: string } {
  getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-proposal', level: 'error', message: 'applyReflectionProposal.result', data: { ok: false, error: saveError, validationErrors, pover, proposalIndex, duration_ms: duration } });
  return { ok: false, error: formatSaveError(saveError, validationErrors) };
}

export async function ensureEdgesFileLoaded(): Promise<EdgesFile | null> {
  let edgesFile = useTaxonomyStore.getState().edgesFile;
  if (!edgesFile) {
    await useTaxonomyStore.getState().loadEdges();
    edgesFile = useTaxonomyStore.getState().edgesFile;
  }
  return edgesFile ?? null;
}

export function liveProposalEdges(proposal: NewPovItemProposal): NewPovItemProposal['proposed_edges'] {
  const knownNodeIds = collectKnownNodeIds(true);
  return proposal.proposed_edges.filter(e => knownNodeIds.has(e.target_node_id))
    .map(e => ({ ...e, target_node_id: resolveNodeId(useTaxonomyStore.getState(), e.target_node_id) }));
}

export function buildProposalEdges(liveEdges: NewPovItemProposal['proposed_edges'], newId: string): Edge[] {
  return liveEdges.map(pe => {
    const confidence = typeof pe.confidence === 'number' ? pe.confidence : 0.7;
    return {
      source: pe.new_node_role === 'source' ? newId : pe.target_node_id,
      target: pe.new_node_role === 'target' ? newId : pe.target_node_id,
      type: pe.edge_type,
      bidirectional: false,
      confidence,
      weight: confidence,
      rationale: pe.rationale,
      // Write-together invariant (t/2975, marker spec): this is the debate-reflection edge
      // writer, so stamp `rationale_source = 'reflection'` in the SAME write that sets a
      // non-empty `rationale`. An absent/empty rationale leaves the field absent — never
      // coerced to null/empty (absent≠null contract, t/2943).
      ...(pe.rationale ? { rationale_source: 'reflection' as const } : {}),
      status: 'proposed',
      discovered_at: nowISO(),
      model: 'debate-reflection',
    };
  });
}

export function stageProposalEdges(currentEdgesFile: EdgesFile, newEdges: Edge[]): void {
  const updatedEdgesFile = {
    ...currentEdgesFile,
    last_modified: nowISO(),
    edges: [...currentEdgesFile.edges, ...newEdges],
  };
  const dirty = new Set(useTaxonomyStore.getState().dirty);
  dirty.add('edges');
  useTaxonomyStore.setState({ edgesFile: updatedEdgesFile, dirty });
}
