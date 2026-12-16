// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's two deterministic stages, EVIDENCE (2.5) and CITATION BANK (2.6), moved here unchanged from
// runTurn.ts. Explicit parameters (Debate Engine, p/396#64): what each stage reads and writes is in its signature.

import type { StageDiagnostics, PlanWorkProduct } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { inferBackend } from '../../ai-client/registry.js';
import { buildCitationBank, buildScopedCitationBank, formatCitationBank } from '../citationResolution.js';
import type { CitationBankEntry } from '../citationResolution.js';
import type { DocMetaMap } from '../evidenceFromSummaries.js';
import { DEFAULT_EVIDENCE_BUDGET, DEFAULT_CONTRADICTING_FACTS } from '../evidenceFromSummaries.js';
import type { TurnPipelineInput } from './types.js';
type EvidenceBrief = ReturnType<typeof import('../evidenceFromSummaries.js').retrieveSourceEvidence>;

/** t/2330: the node ids the opponent's last statement rests on (its taxonomy_refs), as the turn input's field; nothing when it has none or there is no such entry. */
export function opponentNodeFields(entry: { taxonomy_refs?: ReadonlyArray<{ node_id: string }> } | undefined): { opponentNodeIds?: string[] } {
  const ids = (entry?.taxonomy_refs ?? []).map((r) => r.node_id);
  return ids.length > 0 ? { opponentNodeIds: ids } : {};
}

/** The words of the plan's argument, which the retrieval ranks facts and key points against (t/2329): the sketch, the claims and each move's detail. */
export function planArgumentText(plan: PlanWorkProduct): string {
  return [plan.argument_sketch, ...(plan.target_claims ?? []), ...(plan.planned_moves ?? []).map((m) => m.detail)].filter((x) => typeof x === 'string' && x.length > 0).join(' ');
}

/** The evidence brief for the plan's target nodes: the budget's facts and key points (3 and 2 unless the run sets another), ranked by the plan's argument, the ignored docs left out. */
async function retrieveEvidenceBrief(input: TurnPipelineInput, plan: PlanWorkProduct): Promise<EvidenceBrief> {
  const { retrieveSourceEvidence } = await import('../evidenceFromSummaries.js');
  return retrieveSourceEvidence(
    plan.target_nodes as string[],
    input.pov,
    input.sourceEvidenceIndex!,
    (input.evidenceBudget ?? DEFAULT_EVIDENCE_BUDGET).facts,
    (input.evidenceBudget ?? DEFAULT_EVIDENCE_BUDGET).keyPoints,
    input.docTitles,
    {
      queryText: planArgumentText(plan),
      ...(input.opponentNodeIds?.length ? { opponentNodeIds: input.opponentNodeIds, maxContradicting: input.contradictFacts ?? DEFAULT_CONTRADICTING_FACTS } : {}),
      ...(input.ignoredEvidenceDocIds?.length ? { ignoredDocIds: new Set(input.ignoredEvidenceDocIds) } : {}),
    },
  );
}

function collectEvidenceDocIds(evidenceBrief: EvidenceBrief, evidenceDocIds: Set<string>): void {
  for (const f of evidenceBrief.facts) evidenceDocIds.add(f.doc_id);
  for (const kp of evidenceBrief.keyPoints) evidenceDocIds.add(kp.doc_id);
}

function recordEvidence(input: TurnPipelineInput, evidenceBrief: EvidenceBrief): void {
  getGlobalRecorder()?.record({
    type: 'turn.evidence', component: 'turn-pipeline', level: 'info',
    speaker: input.label,
    message: `Evidence: ${evidenceBrief.facts.length} facts, ${evidenceBrief.keyPoints.length} keyPoints`,
    data: {
      facts_count: evidenceBrief.facts.length,
      keypoints_count: evidenceBrief.keyPoints.length,
      candidate_pool: evidenceBrief.totalCandidates,
      // t/2330: rebuttal turns carrying at least one OPPOSING item (a fact whose document disputes the node, or a key point whose stance is opposed): the document's stance toward the node, not sentence-level contradiction. STIPULATED rule.
      contradicting_count: evidenceBrief.contradicting.length + evidenceBrief.contradictingKeyPoints.length,
      ...(evidenceBrief.diversity ? {
        dedup_removed: evidenceBrief.diversity.dedup_removed,
        source_diversity: evidenceBrief.diversity.source_diversity,
        has_dispute: evidenceBrief.diversity.has_dispute,
        temporal_range: evidenceBrief.diversity.temporal_range,
        ...(evidenceBrief.diversity.shared_words ? { shared_words: evidenceBrief.diversity.shared_words } : {}),
      } : {}),
    },
  });
}

function pushEvidenceDiag(stageDiags: StageDiagnostics[], plan: PlanWorkProduct, evidenceBrief: EvidenceBrief): void {
  stageDiags.push({
    stage: 'evidence',
    prompt: `target_nodes: ${(plan.target_nodes as string[]).join(', ')}`,
    raw_response: evidenceBrief.formattedBlock,
    model: 'deterministic',
    temperature: 0,
    response_time_ms: 0,
    work_product: {
      facts: evidenceBrief.facts as unknown as Record<string, unknown>[],
      keyPoints: evidenceBrief.keyPoints as unknown as Record<string, unknown>[],
      nodesCovered: evidenceBrief.nodesCovered,
      totalCandidates: evidenceBrief.totalCandidates,
      ...(evidenceBrief.diversity ? {
        raw_count: evidenceBrief.diversity.raw_count,
        candidate_count: evidenceBrief.diversity.candidate_count,
        dedup_removed: evidenceBrief.diversity.dedup_removed,
        source_diversity: evidenceBrief.diversity.source_diversity,
        has_dispute: evidenceBrief.diversity.has_dispute,
        temporal_range: evidenceBrief.diversity.temporal_range,
      } : {}),
    } as unknown as Record<string, unknown>,
  });
}

/** Stage 2.5: the evidence block for the plan's target nodes ('' when there is none); records its diagnostic and adds the cited docs to `evidenceDocIds`. */
export async function evidenceStage(input: TurnPipelineInput, plan: PlanWorkProduct, evidenceDocIds: Set<string>, stageDiags: StageDiagnostics[]): Promise<string> {
  let evidenceBlock = '';
  // Produces a compact evidence brief injected into the DRAFT prompt.
  if (input.frozenEvidenceBlock != null) {
    evidenceBlock = input.frozenEvidenceBlock;
    console.log(`[pipeline] Evidence stage FROZEN — reusing prior output (${evidenceBlock.length} chars)`);
  } else if (input.sourceEvidenceIndex && plan.target_nodes && plan.target_nodes.length > 0) {
    try {
      const evidenceBrief = await retrieveEvidenceBrief(input, plan);
      // Collect doc IDs for scoped citation bank
      collectEvidenceDocIds(evidenceBrief, evidenceDocIds);
      console.log(`[pipeline] EVIDENCE retrieved: ${evidenceBrief.facts.length} facts, ${evidenceBrief.keyPoints.length} keyPoints, block=${evidenceBrief.formattedBlock.length} chars`);
      recordEvidence(input, evidenceBrief);
      if (evidenceBrief.formattedBlock) {
        evidenceBlock = '\n\n' + evidenceBrief.formattedBlock;
        pushEvidenceDiag(stageDiags, plan, evidenceBrief);
      }
    } catch (err) {
      // Evidence retrieval failure is non-fatal — proceed without evidence
      getGlobalRecorder()?.record({ type: 'system.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Evidence retrieval failed — proceeding without evidence', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      console.warn(`[pipeline] Evidence retrieval failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    }
  }
  return evidenceBlock;
}

/** The doc titles as the bank wants them: a plain title string becomes `{ title }`. */
function docMetaFrom(input: TurnPipelineInput): DocMetaMap {
  const docMeta: DocMetaMap = {};
  if (input.docTitles) {
    for (const [id, entry] of Object.entries(input.docTitles)) {
      docMeta[id] = typeof entry === 'string' ? { title: entry } : entry;
    }
  }
  return docMeta;
}

/** The docs behind the nodes the speaker cited before (their facts' and key points'). */
function priorCitedDocIdsFrom(input: TurnPipelineInput): Set<string> {
  const priorCitedDocIds = new Set<string>();
  if (input.priorRefs && input.sourceEvidenceIndex) {
    for (const nodeId of input.priorRefs) {
      const nodeEntry = input.sourceEvidenceIndex[nodeId];
      if (!nodeEntry) continue;
      for (const f of nodeEntry.facts ?? []) priorCitedDocIds.add(f.doc_id);
      for (const kp of nodeEntry.keyPoints ?? []) priorCitedDocIds.add(kp.doc_id);
    }
  }
  return priorCitedDocIds;
}

/** The citation path the backend would use if tool calling were wired: B for gemini and claude, A otherwise. */
function citationPathIntendedFor(model: string): 'A' | 'B' {
  // A diagnostic label only (the path used is fixed below), so an unknown id must not throw (t/4101).
  const citationBackend = inferBackend(model);
  return (citationBackend === 'gemini' || citationBackend === 'claude') ? 'B' : 'A';
}

/** Stage 2.6: the full citation bank, and the scoped bank block injected into the DRAFT prompt. */
export function buildCitationBankStage(input: TurnPipelineInput, plan: PlanWorkProduct, evidenceDocIds: Set<string>): { citationBank: CitationBankEntry[]; citationBankBlock: string; citationBankBuildTime: number; citationPathUsed: 'tool-calling' | 'bank-scrub' } {
  // ── Stage 2.6: CITATION BANK (deterministic — no LLM call) ──
  // Build citation bank from evidence index for citation validation.
  // Path A (all backends for now): inject bank into prompt + post-draft scrub.
  // Path B (gemini/claude tool-calling) requires multi-turn provider support — future enhancement.
  let citationBank: CitationBankEntry[] = [];
  let citationBankBlock = '';
  const citationPathIntended = citationPathIntendedFor(input.model);
  const citationPathUsed: 'tool-calling' | 'bank-scrub' = 'bank-scrub'; // Path B requires multi-turn provider support (future)
  let citationBankBuildTime = 0;

  if (input.sourceEvidenceIndex) {
    try {
      const bankT0 = Date.now();
      const docMeta = docMetaFrom(input);
      citationBank = buildCitationBank(input.sourceEvidenceIndex, docMeta, input.policyRegistry);
      // Scope the prompt-injected bank to turn-relevant sources (saves ~8-9K tokens)
      // Full bank is kept for scrub/validation (catches fabrications from any corpus source)
      const priorCitedDocIds = priorCitedDocIdsFrom(input);
      const scopedBank = buildScopedCitationBank(citationBank, {
        evidenceDocIds,
        priorCitedDocIds: priorCitedDocIds.size > 0 ? priorCitedDocIds : undefined,
        targetNodeIds: plan.target_nodes as string[] | undefined,
        evidenceIndex: input.sourceEvidenceIndex,
      });
      citationBankBuildTime = Date.now() - bankT0;
      if (scopedBank.length > 0) {
        citationBankBlock = '\n\n' + formatCitationBank(scopedBank);
        console.log(`[pipeline] Citation bank built: ${scopedBank.length} scoped / ${citationBank.length} full entries, path=${citationPathUsed} (intended=${citationPathIntended}), ${citationBankBuildTime}ms`);
        getGlobalRecorder()?.record({
          type: 'turn.citation_bank', component: 'turn-pipeline', level: 'info',
          speaker: input.label,
          message: `Citation bank: ${scopedBank.length} scoped / ${citationBank.length} full`,
          data: { scoped_entries: scopedBank.length, full_entries: citationBank.length, tokens_saved_est: Math.round((citationBank.length - scopedBank.length) * 25) },
        });
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Citation bank build failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      console.warn(`[pipeline] Citation bank build failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    }
  }
  return { citationBank, citationBankBlock, citationBankBuildTime, citationPathUsed };
}
