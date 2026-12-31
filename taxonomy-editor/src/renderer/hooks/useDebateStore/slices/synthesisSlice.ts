// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { isDraftDebate } from '../../../bridge/draftConfinement';
import { SEARCH_OFF_FOR_DRAFT } from '../shared/factCheckUnsearched';
import { factCheckSearchPrompt } from '@lib/debate/factCheckSearchPrompt';
import { storeSeatLabel } from '../shared/storeSeatLabel';
import type { StateCreator } from 'zustand';
import type { DebateStore } from '../types';
import { buildProbingQuestionsPrompt, buildFactCheckPrompt, buildContextCompressionPrompt } from '../shared/prompts';
import type {
  DebateSession,
  SpeakerId,
  TranscriptEntry,
} from '../../../types/debate';
import { POV_KEYS } from '../../../types/debate';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { trackDebateComplete } from '../../../lib/analyticsEmitter';
import { generateId, nowISO, stripCodeFences, parseAIJson, extractArraysFromPartialJson, formatRecentTranscript } from '@lib/debate/helpers';
import { buildSynthesisEvidenceBase } from '@lib/debate/synthesisEvidenceBase';
import { formatFactCheckContent } from '../shared/factCheckFormat';
import { runLeadImagePick } from '../shared/leadImageRun';
import { runFactCheckWithKeyFallback } from '../shared/factCheckModel';
import { runRoundTitles } from '../shared/roundTitlesRun';
import { campKeysOf } from '../../useTaxonomyStore/campFiles';
import { runSynthesisPhases } from '@lib/debate/synthesisPhases';
import { unreadableListLines } from '@lib/debate/synthesisOrder';
import type { SynthesisInput } from '@lib/debate/synthesisPhases';
import { finalizeUndecidedCruxes } from '@lib/debate/cruxResolution';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';
import { formatCommitments, formatEstablishedPoints, formatConcessionCandidatesHint } from '../../../prompts/argumentNetwork';
import { formatVocabularyContext } from '@lib/debate/vocabularyContext';
import { concludingPrompt, missingArgumentsPrompt, taxonomyRefinementPrompt, crossCuttingNodePrompt } from '../../../prompts/debate';
import { computeQbafStrengths } from '@lib/debate/qbaf';
import type { QbafNode, QbafEdge } from '@lib/debate/qbaf';
import type { ArgumentNetworkNode } from '@lib/debate/types';
import { factCheckToBaseStrength } from '@lib/debate/argumentNetwork';
import { validateFactCheckResult } from '@lib/debate/factCheckValidator';
import { updateConvergenceTracker } from '../../../utils/convergenceScoring';
import { computeConvergenceSignals } from '@lib/debate/convergenceSignals';
import { computeProcessReward } from '@lib/debate/processReward';
import type { ProcessRewardEntry, TaxonomyRef, CrossCuttingProposal, MissingArgument, TaxonomySuggestion } from '@lib/debate/types';
import { computeTaxonomyGapAnalysis } from '@lib/debate/taxonomyGapAnalysis';
import { computeNodeEngagement, type EngagementTranscriptEntry } from '@lib/debate/reflectionScope';
import { computeBeliefConfidence } from '@lib/debate/beliefConfidence';
import { computeTreePriority } from '@lib/debate/desirePriority';
import { computeOperationality } from '@lib/debate/intentionOperationality';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { stopLineOr } from '../shared/structuredStop';
import { getConfiguredModel, getModelRegistry } from '../shared/modelConfig';
import { synthesisModelLabel } from '../../../utils/synthesisModelLabel';
import { generateTextWithProgress, phaseGuardedSet } from '../shared/generation';
import { createDebateGuard, createStoppableDebateGuard, newAbortController, _abortController, isPauseError, isFreePoolSpent, pauseMessageFor, isCancellationError } from '../shared/guards';
import { pushWarning, recordDiagnostic } from '../shared/diagnostics';
import { SYNTHESIS_OUTPUT_TOKENS } from '@lib/debate/synthesisBudget';
import { runNeutralCheckpoint } from '../shared/neutralCheckpoint';
import { getRelevantTaxonomyContext, formatDebaterEdgeContext, enrichPolicyRefs, serializeNodeSourceMap, getNodeLabelForFactCheck, getTaxonomyContext } from '../shared/taxonomyContext';
import { commitAnNodes } from '../shared/argumentNetwork';
import { runInteractiveGlossaryPass } from '../shared/glossaryRun';
import { refreshAnStrengths } from '../shared/anStrengths';
import { debateGenerateText, debateGenerateTextWithSearch } from '../shared/rateLimitRetry'; // t/916: short-429 retry
import { isPublishedCommunityCopy } from '../shared/compressionTrigger';
import { storeTopic } from '../shared/storeTopic'; // t/2778: the gap analysis's camps, read at call time
import {
  selectEntriesToCompress, formatEntriesForCompression, fallbackCompressionSummary, isContextOverflowError, normalizeProbingQuestions, unreferencedNodeLines,
  taxonomySummaryLines, cappedList, collectReferencedNodeIds, resolveReferencedNodes, rankByEngagement, argumentNetworkSummary, threeWayAgreements,
  gapTaxonomyNodes, withEvidenceStrength, tallyLineage, lineageSummaryData, resolutionPath, rankFactCheckTargets, verdictFallbackPoint,
  type ProbingQuestion,
} from './synthesisHelpers';

/** t/3745: the last synthesis that failed, so the banner can offer another model. Store only, never saved with the debate. */
export interface SynthesisFailure {
  debateId: string;
  model: string;
  /** The person picked this model for the run, so Retry runs it again. */
  chosen: boolean;
  /** The reply was cut off at the model's output limit. */
  cutOff: boolean;
  /** The banner text this belongs to: another action's error never gets the model choice. */
  message: string;
}

export interface SynthesisSlice {
  synthesisFailure: SynthesisFailure | null;
  /** `model` runs this synthesis, and only this one, on a model other than the debate's (t/3745). */
  requestSynthesis: (opts?: { model?: string }) => Promise<void>;
  requestProbingQuestions: () => Promise<void>;
  factCheckSelection: (selectedText: string, entryId: string) => Promise<void>;
  compressOldTranscript: () => Promise<void>;
}

// ── requestSynthesis sub-steps (t/1848 batch 4) ──────────────────────
// Behavior-preserving decomposition: each post-synthesis pass is escape-free
// (its own try/catch, no method-exiting return). Bodies moved verbatim.
// ── buildSynthesisContent section builders (t/1848) ──────────────────
// buildSynthesisContent was a single 64-complexity pure function. Each markdown
// section is extracted as a pure string[]-returning helper (bodies moved verbatim;
// see ADR-007 split pattern) so buildSynthesisContent is a flat composition.

/** Strip inline node IDs from prose — they belong in taxonomy_refs, not the text. */
function stripNodeIds(text: unknown): string {
  const s = typeof text === 'string' ? text : String(text ?? '');
  return s.replace(/\b(?:acc|saf|skp|sit|cc)-(?:beliefs|desires|intentions)-\d+\b/g, '')
          .replace(/\s{2,}/g, ' ').trim();
}

function synthRawTextLines(synthesis: any): string[] {
  if (!synthesis._raw_text) return [];
  // Break raw text into readable paragraphs at sentence boundaries and bullet markers
  const formatted = synthesis._raw_text
    .replace(/([.!?])\s+(?=[A-Z"*-])/g, '$1\n\n')  // paragraph break at sentence ends before capitals
    .replace(/\s*[-–—•]\s+/g, '\n- ')               // normalize bullet-like markers
    .replace(/\s*\d+\.\s+/g, (m: string) => '\n' + m.trim() + ' '); // numbered lists
  return ['*Synthesis could not be parsed as structured data. Raw output:*', '', formatted];
}

function synthAgreementLines(synthesis: any): string[] {
  if (!(synthesis.areas_of_agreement?.length > 0)) return unreadableListLines(synthesis, 'areas_of_agreement', '## Areas of Agreement');
  const lines: string[] = ['## Areas of Agreement', ''];
  for (const a of synthesis.areas_of_agreement) {
    const who = Array.isArray(a.povers) ? a.povers.map((p: string) => storeSeatLabel(p)).join(', ') : '';
    lines.push(`- ${stripNodeIds(a.point)}${who ? ` (${who})` : ''}`);
  }
  return lines;
}

function disagreementItemLines(d: any): string[] {
  const typeTag = d.type ? ` [${d.type}]` : '';
  const bdiTag = d.bdi_layer ? ` {${d.bdi_layer}}` : '';
  const lines: string[] = [`- **${stripNodeIds(d.point)}**${typeTag}${bdiTag}`];
  const resolv = resolutionPath(d);
  if (resolv) {
    lines.push(`  - *Resolution path: ${resolv.replace(/_/g, ' ')}*`);
  }
  if (Array.isArray(d.positions)) {
    for (const pos of d.positions) {
      const label = storeSeatLabel(pos.pover);
      lines.push(`  - ${label}: ${stripNodeIds(pos.stance)}`);
    }
  }
  return lines;
}

function synthDisagreementLines(synthesis: any): string[] {
  if (!(synthesis.areas_of_disagreement?.length > 0)) {
    const unreadable = unreadableListLines(synthesis, 'areas_of_disagreement', '## Areas of Disagreement');
    return unreadable.length ? ['', ...unreadable] : [];
  }
  const lines: string[] = ['', '## Areas of Disagreement', ''];
  for (const d of synthesis.areas_of_disagreement) lines.push(...disagreementItemLines(d));
  return lines;
}

function synthCruxesLines(synthesis: any): string[] {
  if (!(synthesis.cruxes?.length > 0)) {
    const unreadable = unreadableListLines(synthesis, 'cruxes', '## Cruxes');
    return unreadable.length ? ['', ...unreadable] : [];
  }
  const lines: string[] = ['', '## Cruxes', ''];
  for (const c of synthesis.cruxes) {
    const typeTag = c.type ? ` [${c.type}]` : '';
    lines.push(`- ${stripNodeIds(c.question)}${typeTag}`);
    if (c.if_yes) lines.push(`  - If yes: ${stripNodeIds(c.if_yes)}`);
    if (c.if_no) lines.push(`  - If no: ${stripNodeIds(c.if_no)}`);
  }
  return lines;
}

function synthDocumentClaimsLines(synthesis: any): string[] {
  if (!(synthesis.document_claims?.length > 0)) return [];
  const lines: string[] = ['', '## Document Claims', ''];
  for (const dc of synthesis.document_claims) {
    const accepted = Array.isArray(dc.accepted_by)
      ? dc.accepted_by.map((p: string) => storeSeatLabel(p)).join(', ')
      : '';
    const challenged = Array.isArray(dc.challenged_by)
      ? dc.challenged_by.map((p: string) => storeSeatLabel(p)).join(', ')
      : '';
    lines.push(`- ${stripNodeIds(dc.claim)}`);
    if (accepted) lines.push(`  - Accepted by: ${accepted}`);
    if (challenged) lines.push(`  - Challenged by: ${challenged}${dc.challenge_basis ? ` — ${stripNodeIds(dc.challenge_basis)}` : ''}`);
  }
  return lines;
}

function synthPreferencesLines(synthesis: any): string[] {
  if (!(synthesis.preferences?.length > 0)) return [];
  const lines: string[] = ['', '## Resolution Analysis', ''];
  for (const p of synthesis.preferences) {
    if (p.prevails === 'undecidable') {
      lines.push(`- **${stripNodeIds(p.conflict)}** — Undecidable`);
      lines.push(`  - *${stripNodeIds(p.rationale)}*`);
    } else {
      let prevailsText = p.prevails;
      if (/^C\d+$/.test(p.prevails) && synthesis.argument_map) {
        const claim = synthesis.argument_map.find((c: { claim_id: string; claim: string; claimant: string }) => c.claim_id === p.prevails);
        if (claim) prevailsText = `${claim.claimant}: "${stripNodeIds(claim.claim)}"`;
      }
      lines.push(`- **${stripNodeIds(p.conflict)}** — Stronger: ${prevailsText} (${p.criterion?.replace(/_/g, ' ')})`);
      lines.push(`  - *${stripNodeIds(p.rationale)}*`);
    }
    if (p.what_would_change_this) {
      lines.push(`  - Would change if: ${stripNodeIds(p.what_would_change_this)}`);
    }
  }
  return lines;
}

function synthUnresolvedLines(synthesis: any): string[] {
  if (!(synthesis.unresolved_questions?.length > 0)) return [];
  const lines: string[] = ['', '## Unresolved Questions', ''];
  for (const q of synthesis.unresolved_questions) {
    lines.push(`- ${stripNodeIds(q)}`);
  }
  return lines;
}

function argMapSupportLines(claim: any): string[] {
  if (!(claim.supported_by?.length > 0)) return [];
  const lines: string[] = [];
  for (const sup of claim.supported_by) {
    if (typeof sup === 'string') {
      lines.push(`  - Supported by: ${sup}`);
    } else {
      const schemeTag = sup.scheme ? ` (${sup.scheme.replace(/_/g, ' ')})` : '';
      lines.push(`  - Supported by ${sup.claim_id}${schemeTag}${sup.warrant ? `: ${stripNodeIds(sup.warrant)}` : ''}`);
    }
  }
  return lines;
}

function argMapAttackLines(claim: any): string[] {
  if (!(claim.attacked_by?.length > 0)) return [];
  const lines: string[] = [];
  for (const attack of claim.attacked_by) {
    const attackerLabel = storeSeatLabel(attack.claimant);
    const schemeTag = attack.scheme ? ` via ${attack.scheme}` : '';
    lines.push(`  - ← **${attack.claim_id}** ${attack.attack_type}${schemeTag} (${attackerLabel}): ${stripNodeIds(attack.claim)}`);
  }
  return lines;
}

function synthArgumentMapLines(synthesis: any): string[] {
  if (!(synthesis.argument_map?.length > 0)) return [];
  const lines: string[] = ['', '## Argument Map', ''];
  for (const claim of synthesis.argument_map) {
    const claimantLabel = storeSeatLabel(claim.claimant);
    const typeTag = claim.type ? ` [${claim.type}]` : '';
    lines.push(`- **${claim.claim_id}** (${claimantLabel})${typeTag}: ${stripNodeIds(claim.claim)}`);
    lines.push(...argMapSupportLines(claim));
    lines.push(...argMapAttackLines(claim));
  }
  return lines;
}

function buildSynthesisContent(synthesis: any): { lines: string[]; taxonomyCoverage: TaxonomyRef[] } {
  // Build readable content — one section builder per synthesis section, in order.
  const lines: string[] = [
    ...synthRawTextLines(synthesis),
    ...synthAgreementLines(synthesis),
    ...synthDisagreementLines(synthesis),
    ...synthCruxesLines(synthesis),
    ...synthDocumentClaimsLines(synthesis),
    ...synthPreferencesLines(synthesis),
    ...synthUnresolvedLines(synthesis),
    ...synthArgumentMapLines(synthesis),
  ];

  const taxonomyCoverage: TaxonomyRef[] = (synthesis.taxonomy_coverage || [])
    .filter((t: Record<string, unknown>) => t.node_id)
    .map((t: Record<string, unknown>) => ({ node_id: t.node_id as string, relevance: (t.how_used as string) || '' }));
  return { lines, taxonomyCoverage };
}

async function runMissingArgumentsPass(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, lines: string[]): Promise<void> {
      // Missing arguments pass — fire after synthesis, non-blocking
      try {
        const synthText = lines.join('\n').slice(0, 4000);
        const summaryLines = taxonomySummaryLines();
        const maPrompt = missingArgumentsPrompt(
          storeTopic(),
          activeDebate.topic.final,
          summaryLines.slice(0, 80).join('\n'),
          synthText,
          activeDebate.audience,
        );
        const { text: maText } = await debateGenerateText('synthesis (multi-agent)', maPrompt, model);
        const maParsed = parseAIJson<{ missing_arguments?: unknown[] }>(maText);
        const missing = cappedList(maParsed, 'missing_arguments', 5);
        if (missing) {
          const currentDebate = get().activeDebate;
          if (currentDebate) {
            set({ activeDebate: { ...currentDebate, missing_arguments: missing as MissingArgument[] } });
          }
        }
      } catch (maErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Missing arguments detection failed',
          error: { name: (maErr as Error).name ?? 'Error', message: String(maErr), stack: (maErr as Error).stack },
        });
        console.warn('[Missing Args] Pass failed (non-blocking):', maErr);
        pushWarning(get, set, 'Missing argument detection skipped');
      }
}

/** Review the cited taxonomy nodes against the debate and store up to 10 suggestions (the try body of the refinement pass). */
async function reviewReferencedTaxonomyNodes(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, lines: string[]): Promise<void> {
  const currentD = get().activeDebate;
  if (!currentD) return;
  const synthText = lines.join('\n').slice(0, 4000);

  // Collect all referenced node IDs from transcript
  const refIds = collectReferencedNodeIds(currentD.transcript);
  if (refIds.size === 0) return;

  // Resolve to full node data, ranked by engagement before the 25-node cap
  const referencedNodes = resolveReferencedNodes(refIds);
  rankByEngagement(referencedNodes, currentD);
  if (referencedNodes.length === 0) return;

  const trPrompt = taxonomyRefinementPrompt(
    storeTopic(),
    currentD.topic.final,
    synthText,
    referencedNodes.slice(0, 25),
    argumentNetworkSummary(currentD.argument_network),
    activeDebate.audience,
  );
  const { text: trText } = await debateGenerateText('synthesis (turn review)', trPrompt, model);
  const trParsed = parseAIJson<{ taxonomy_suggestions?: unknown[] }>(trText);
  const suggestions = cappedList(trParsed, 'taxonomy_suggestions', 10);
  if (suggestions) {
    const latestD = get().activeDebate;
    if (latestD) {
      set({ activeDebate: { ...latestD, taxonomy_suggestions: suggestions as TaxonomySuggestion[] } });
    }
  }
}

async function runTaxonomyRefinementPass(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, lines: string[]): Promise<void> {
      // Taxonomy refinement pass — suggest node revisions based on debate evidence
      try {
        await reviewReferencedTaxonomyNodes(get, set, activeDebate, model, lines);
      } catch (trErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Taxonomy refinement pass failed',
          error: { name: (trErr as Error).name ?? 'Error', message: String(trErr), stack: (trErr as Error).stack },
        });
        console.warn('[Taxonomy Refinement] Pass failed (non-blocking):', trErr);
        pushWarning(get, set, 'Taxonomy refinement suggestions skipped');
      }
}

/** Store the cross-cutting proposals on the freshest debate and the store. */
function storeCrossCuttingProposals(get: () => DebateStore, set: (partial: any) => void, proposals: CrossCuttingProposal[]): void {
  const freshCcDebate = get().activeDebate;
  if (freshCcDebate) {
    set({
      activeDebate: {
        ...freshCcDebate,
        cross_cutting_proposals: proposals,
      },
      crossCuttingProposals: proposals,
    });
  }
}

/** Propose situation nodes from the 3-way agreements (the try body of the cross-cutting pass). */
async function proposeCrossCuttingNodes(get: () => DebateStore, set: (partial: any) => void, model: string): Promise<void> {
  const ccDebate = get().activeDebate;
  const agreements = threeWayAgreements(ccDebate);
  if (!(agreements.length > 0 && ccDebate)) return;

  const ccTaxState = useTaxonomyStore.getState();
  const sitLabels = (ccTaxState.situations?.nodes || []).map(n => n.label);
  const ccPrompt = crossCuttingNodePrompt(
    storeTopic(),
    agreements.map(a => ({ point: a.point, povers: a.povers ?? [] })),
    sitLabels,
    ccDebate.topic.final,
    storeTopic().domainPhrase,
  );
  const { text: ccText } = await debateGenerateText('synthesis (cross-cutting)', ccPrompt, model);
  const ccParsed = parseAIJson<{ proposals: CrossCuttingProposal[] }>(ccText);
  if (ccParsed?.proposals?.length) storeCrossCuttingProposals(get, set, ccParsed.proposals);
}

async function runCrossCuttingPromotion(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string): Promise<void> {
      // Cross-cutting node promotion — propose situation nodes from 3-way agreements
      try {
        await proposeCrossCuttingNodes(get, set, model);
      } catch (ccErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Cross-cutting proposals detection failed',
          error: { name: (ccErr as Error).name ?? 'Error', message: String(ccErr), stack: (ccErr as Error).stack },
        });
        console.warn('[Cross-Cutting Proposals] Pass failed (non-blocking):', ccErr);
        pushWarning(get, set, 'Cross-cutting proposal detection skipped');
      }
}

function runTaxonomyGapAnalysis(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession): void {
      // Taxonomy gap analysis (deterministic — no LLM calls)
      try {
        const gapDebate = get().activeDebate;
        if (gapDebate) {
          const taxonomyNodes = gapTaxonomyNodes(useTaxonomyStore.getState());

          const gapAnalysis = computeTaxonomyGapAnalysis(
            gapDebate.transcript,
            gapDebate.argument_network?.nodes || [],
            taxonomyNodes,
            [],  // Context manifests — TODO: collect during turns
            storeTopic(), // t/2778: the camps of this document's topic (PA t/2778#33)
          );

          const freshGapDebate = get().activeDebate;
          if (freshGapDebate) {
            set({
              activeDebate: {
                ...freshGapDebate,
                taxonomy_gap_analysis: gapAnalysis,
              },
              taxonomyGapAnalysis: gapAnalysis,
            });
          }
        }
      } catch (tgaErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Taxonomy gap analysis failed',
          error: { name: (tgaErr as Error).name ?? 'Error', message: String(tgaErr), stack: (tgaErr as Error).stack },
        });
        console.warn('[Taxonomy Gap Analysis] Pass failed (non-blocking):', tgaErr);
        pushWarning(get, set, 'Taxonomy gap analysis skipped');
      }
}

/** Score one belief node against the source corpus; returns true (and rewrites updatedNodes in place) when it carried evidence. */
async function scoreBeliefNodeWithEvidence(node: { id: string; text: string }, updatedNodes: ArgumentNetworkNode[], model: string, debateId: string | undefined): Promise<boolean> {
  try {
    const result = await api.runEvidenceQbaf(node.text, node.id, model);
    if (result && result.evidence_items.length > 0) {
      const idx = updatedNodes.findIndex(n => n.id === node.id);
      if (idx >= 0) {
        updatedNodes[idx] = withEvidenceStrength(updatedNodes[idx], result);
        return true;
      }
    }
  } catch (nodeErr) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: debateId,
      component: 'debate-store',
      level: 'debug',
      message: `Evidence QBAF failed for node ${node.id}`,
      error: { name: (nodeErr as Error).name ?? 'Error', message: String(nodeErr), stack: (nodeErr as Error).stack },
    });
  }
  return false;
}

/** Write the rescored nodes onto the freshest debate's argument network. */
function commitRescoredNodes(get: () => DebateStore, set: (partial: any) => void, updatedNodes: ArgumentNetworkNode[]): void {
  const freshEqDebate = get().activeDebate;
  if (freshEqDebate) {
    set({
      activeDebate: {
        ...freshEqDebate,
        argument_network: { ...freshEqDebate.argument_network!, nodes: updatedNodes, edges: freshEqDebate.argument_network!.edges },
      },
    });
  }
}

/** Score up to five precise Belief nodes and commit the rescored network when still valid (the try body of the evidence QBAF pass). */
async function scoreBeliefNodesAndCommit(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, isStillValid: () => boolean): Promise<void> {
  const eqAN = get().activeDebate?.argument_network;
  if (!(eqAN && eqAN.nodes.length > 0)) return;
  const beliefNodes = eqAN.nodes.filter(
    n => n.bdi_category === 'belief' && n.specificity === 'precise',
  );
  if (beliefNodes.length === 0) return;

  const updatedNodes = [...eqAN.nodes];
  let scored = 0;
  for (const node of beliefNodes.slice(0, 5)) {
    if (await scoreBeliefNodeWithEvidence(node, updatedNodes, model, activeDebate?.id)) scored++;
  }
  if (scored > 0 && isStillValid()) commitRescoredNodes(get, set, updatedNodes);
}

async function runEvidenceQbafPass(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, isStillValid: () => boolean): Promise<void> {
      // Evidence QBAF — score Belief nodes against source corpus (t/241)
      if (isDraftDebate(activeDebate)) return; // t/3938: the draft rule refuses every call of this pass
      try {
        await scoreBeliefNodesAndCommit(get, set, activeDebate, model, isStillValid);
      } catch (eqErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Evidence QBAF pass failed (non-fatal)',
          error: { name: (eqErr as Error).name ?? 'Error', message: String(eqErr), stack: (eqErr as Error).stack },
        });
        pushWarning(get, set, 'Evidence QBAF scoring skipped');
      }
}

function runLineageDebateSummary(get: () => DebateStore, activeDebate: DebateSession): void {
      // Emit lineage.debate-summary — aggregates per-turn lineage boost data for quick impact assessment
      try {
        const closedDebate = get().activeDebate;
        if (closedDebate) {
          const tallies = tallyLineage(closedDebate.transcript);
          if (tallies.allBoosted.size > 0) {
            getGlobalRecorder()?.record({
              type: 'lineage.debate-summary',
              component: 'debate-store',
              level: 'info',
              debate_id: closedDebate.id,
              message: 'Lineage boost debate summary',
              data: lineageSummaryData(tallies, closedDebate),
            });
          }
        }
      } catch (summaryErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          debate_id: activeDebate?.id,
          component: 'debate-store',
          level: 'warn',
          message: 'Lineage debate summary emission failed',
          error: { name: (summaryErr as Error).name ?? 'Error', message: String(summaryErr), stack: (summaryErr as Error).stack },
        });
      }
}

// ── factCheckSelection phase helpers (t/1848) ────────────────────────
// factCheckSelection was a single 73-complexity async action. Its cohesive phases
// are extracted here as helpers (bodies moved verbatim; see ADR-007 split pattern).
// ADR-003 record() stays inline in each catch that needs it. The transcript entry
// is appended BEFORE applyFactCheckToArgumentNetwork re-reads get().activeDebate, so
// AN edges attach to the newly-added fact-check entry id (order-load-bearing).

/** Gather taxonomy-node context lines for a fact-check (statement refs + top POV nodes). */
function gatherFactCheckNodes(sourceEntry: { taxonomy_refs?: TaxonomyRef[] } | undefined): string[] {
  const allNodes: string[] = [];
  if (sourceEntry?.taxonomy_refs) {
    for (const ref of sourceEntry.taxonomy_refs) {
      const label = getNodeLabelForFactCheck(ref.node_id);
      allNodes.push(`[${ref.node_id}] ${label} — ${ref.relevance}`);
    }
  }
  // Also include some general taxonomy context
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    const ctx = getTaxonomyContext(pov);
    for (const n of ctx.povNodes.slice(0, 5)) {
      if (!allNodes.some((l) => l.includes(n.id))) {
        allNodes.push(`[${n.id}] ${n.label}: ${n.description}`);
      }
    }
  }
  return allNodes;
}

/** Word-overlap count between the checked claim and a conflict label (text-similarity fallback). */
function factCheckClaimOverlap(selectedText: string, claimLabel: string): number {
  const claimWords = new Set(selectedText.toLowerCase().split(/\s+/).filter(w => w.length > 4));
  const labelWords = claimLabel.toLowerCase().split(/\s+/);
  return labelWords.filter(w => claimWords.has(w)).length;
}

type FactCheckConflict = { claim_id?: string; claim_label?: string; description?: string; status?: string; linked_taxonomy_nodes?: string[] };

/** Format a conflict line for the fact-check prompt. */
function formatFactCheckConflict(c: FactCheckConflict, includeDescription: boolean): string {
  const id = c.claim_id || 'unknown';
  const status = c.status || 'open';
  return includeDescription
    ? `[${id}] ${c.claim_label}: ${c.description || ''} (${status})`
    : `[${id}] ${c.claim_label} (${status})`;
}

/** Gather conflict lines relevant to the checked statement (shared taxonomy nodes first, then text-overlap fallback). */
function gatherFactCheckConflicts(sourceEntry: { taxonomy_refs?: TaxonomyRef[] } | undefined, selectedText: string): string[] {
  const conflicts = useTaxonomyStore.getState().conflicts || [];
  const refNodeIds = new Set((sourceEntry?.taxonomy_refs || []).map(r => r.node_id));
  const conflictLines: string[] = [];
  for (const c of conflicts as FactCheckConflict[]) {
    if (!c.claim_label) continue;
    // Prioritize conflicts that share taxonomy nodes with the statement
    const linked = Array.isArray(c.linked_taxonomy_nodes) ? c.linked_taxonomy_nodes : [];
    if (linked.some(n => refNodeIds.has(n))) {
      conflictLines.unshift(formatFactCheckConflict(c, true));
    } else if (conflictLines.length < 10 && factCheckClaimOverlap(selectedText, c.claim_label) >= 2) {
      // Text similarity fallback — conflict label overlaps with claim
      conflictLines.push(formatFactCheckConflict(c, false));
    }
  }
  return conflictLines;
}

/**
 * Run grounded web search for external fact-check verification. Gemini uses native
 * google_search grounding; non-Gemini backends use Tavily + LLM when configured.
 * Degrades gracefully to internal-only data on failure.
 */
async function runFactCheckWebSearch(
  selectedText: string,
  statementContext: string,
  model: string,
  debateId: string | undefined,
  get: () => DebateStore,
  set: (partial: any) => void,
): Promise<{ webContext: string; searchQueries: string[]; webCitations: import('../../../bridge/types').GroundingCitation[]; webGrounding?: import('../../../bridge/types').SearchGrounding }> {
  let webContext = '';
  let searchQueries: string[] = [];
  let webCitations: import('../../../bridge/types').GroundingCitation[] = [];
  let webGrounding: import('../../../bridge/types').SearchGrounding | undefined;
  // t/3938: a draft debate never searches, so there is no failure to warn about; the card gets the reason.
  if (isDraftDebate(get().activeDebate)) return { webContext: '(Web search unavailable)', searchQueries, webCitations };
  try {
    const searchResult = await debateGenerateTextWithSearch('fact check (web search)', 
      `${factCheckSearchPrompt(selectedText, storeTopic().domainPhrase)}\n\nContext: ${statementContext.slice(0, 500)}`,
      model,
      selectedText,
    );
    webContext = searchResult.text;
    searchQueries = searchResult.searchQueries || [];
    webCitations = searchResult.citations || [];
    webGrounding = searchResult.grounding;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: debateId,
      component: 'debate-store',
      level: 'warn',
      message: 'Fact-check web search failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    console.warn('[factCheck] Web search failed, proceeding with internal data only:', err);
    pushWarning(get, set, 'Web search unavailable for fact-check');
    webContext = '(Web search unavailable)';
  }
  return { webContext, searchQueries, webCitations, webGrounding };
}

/** Build and append the fact-check transcript entry (verdict label, source refs, web-search note). */
function addFactCheckTranscriptEntry(
  addTranscriptEntry: (entry: Parameters<DebateStore['addTranscriptEntry']>[0]) => string,
  params: {
    selectedText: string;
    validated: ReturnType<typeof validateFactCheckResult>;
    result: { sources?: unknown[] };
    webContext: string;
    searchQueries: string[];
    webCitations: import('../../../bridge/types').GroundingCitation[];
    webGrounding?: import('../../../bridge/types').SearchGrounding;
    draft?: boolean;
  },
): void {
  const { selectedText, validated, result, webContext, searchQueries, webCitations, webGrounding } = params;
  const sources = (Array.isArray(result.sources) ? result.sources : []) as Record<string, unknown>[];
  const explanation = params.draft ? `${validated.explanation} ${SEARCH_OFF_FOR_DRAFT}` : validated.explanation;
  const sourceRefs = sources
    .filter((s) => s.node_id || s.conflict_id)
    .map((s) => ({
      node_id: (s.node_id as string) || (s.conflict_id as string) || '',
      relevance: s.conflict_id ? `Conflict: ${s.conflict_id}` : '',
    }));

  addTranscriptEntry({
    type: 'fact-check',
    speaker: 'system',
    content: formatFactCheckContent(selectedText, explanation),
    taxonomy_refs: sourceRefs,
    metadata: {
      fact_check: {
        verdict: validated.verdict,
        explanation,
        ...(params.draft ? { search_off: SEARCH_OFF_FOR_DRAFT } : {}), // t/3938: the card shows this without 'Show details'
        ...(validated.discrepancy ? { discrepancy: validated.discrepancy } : {}),
        // t/766: the card's finding; absent when it failed validation (the card falls back to the explanation).
        ...(validated.finding
          ? {
              finding: validated.finding,
              finding_points: validated.finding_points,
              ...(validated.limit ? { limit: validated.limit } : {}),
            }
          : {}),
        sources: result.sources,
        checked_text: selectedText,
        web_search_used: !!webContext && webContext !== '(Web search unavailable)',
        web_search_queries: searchQueries,
        web_search_evidence: webContext && webContext !== '(Web search unavailable)' ? webContext : undefined,
        web_search_citations: webCitations.length ? webCitations : undefined,
        // t/1170: absent stays absent; never defaulted to 'none'.
        ...(webGrounding ? { web_search_grounding: webGrounding } : {}),
      },
    },
  });
}

/** Build AN nodes+edges for each fact-check point, each attached to the target node. */
function buildFactCheckPointNodes(
  pointsToAdd: { text: string; type?: 'supports' | 'attacks'; evidence_basis?: string }[],
  bestTargetId: string,
  factCheckEntryId: string,
  baseTurnNumber: number,
  startNodeIdx: number,
  startEdgeIdx: number,
): { newNodes: any[]; newEdges: any[] } {
  const newNodes: any[] = [];
  const newEdges: any[] = [];
  let nextNodeIdx = startNodeIdx;
  let nextEdgeIdx = startEdgeIdx;
  for (const pt of pointsToAdd.slice(0, 4)) {
    if (!pt.text) continue;
    const attackType = pt.type === 'attacks' ? 'attacks' : 'supports';
    const nodeId = `AN-${nextNodeIdx++}`;
    newNodes.push({
      id: nodeId,
      text: pt.text,
      speaker: 'system',
      source_entry_id: factCheckEntryId,
      taxonomy_refs: [],
      turn_number: baseTurnNumber,
      base_strength: attackType === 'attacks' ? 0.7 : 0.6,
      scoring_method: 'bdi_criteria',
      bdi_category: 'belief',
      specificity: 'precise',
    });
    const edgeId = `AE-${nextEdgeIdx++}`;
    newEdges.push({
      id: edgeId,
      source: nodeId,
      target: bestTargetId,
      type: attackType,
      attack_type: attackType === 'attacks' ? 'rebut' : undefined,
      scheme: attackType === 'attacks' ? 'EMPIRICAL CHALLENGE' : 'EXTEND',
      warrant: `Fact-check evidence (${pt.evidence_basis || 'mixed'}): ${pt.text.slice(0, 100)}`,
      argumentation_scheme: 'ARGUMENT_FROM_EVIDENCE',
    });
  }
  return { newNodes, newEdges };
}

type FactCheckPoint = { text: string; type?: 'supports' | 'attacks'; evidence_basis?: string };

/** The model's fact-check points that carry text. */
function usableFactCheckPoints(result: { points?: unknown[] }): FactCheckPoint[] {
  const rawPoints = Array.isArray(result.points) ? result.points as FactCheckPoint[] : [];
  return rawPoints.filter(p => p && p.text && p.text.length > 0);
}

/** The AN node synthesised from the selected text when the checked entry has none. */
function syntheticFactCheckTarget(id: string, selectedText: string, entryId: string, turnNumber: number) {
  return {
    id,
    text: selectedText.length > 300 ? selectedText.slice(0, 297) + '...' : selectedText,
    speaker: 'system' as const,
    source_entry_id: entryId,
    taxonomy_refs: [],
    turn_number: turnNumber,
    base_strength: 0.5,
    scoring_method: 'unscored' as const,
    bdi_category: 'belief' as const,
    specificity: 'precise' as const,
  };
}

/**
 * Generate AN nodes+edges from fact-check points and commit them. Falls back gracefully:
 * synthesizes a target node from selectedText when none matches entryId, and synthesizes
 * a single point from verdict+explanation when the LLM returned no usable points.
 */
function applyFactCheckToArgumentNetwork(
  get: () => DebateStore,
  set: (partial: any) => void,
  entryId: string,
  selectedText: string,
  result: { points?: unknown[] },
  validated: ReturnType<typeof validateFactCheckResult>,
): void {
  const points = usableFactCheckPoints(result);
  const debate = get().activeDebate;
  if (!debate) return;
  const an = debate.argument_network || { nodes: [], edges: [] };
  const factCheckEntryId = debate.transcript[debate.transcript.length - 1]?.id || generateId();
  const baseTurnNumber = an.nodes.length > 0 ? Math.max(...an.nodes.map(n => n.turn_number)) + 1 : 1;

  // Find AN nodes belonging to the checked statement
  const targetNodes = an.nodes.filter(n => n.source_entry_id === entryId);
  const rankedTargets = rankFactCheckTargets(targetNodes, selectedText);

  let nextNodeIdx = an.nodes.length;
  const newNodes: typeof an.nodes = [];
  const newEdges: typeof an.edges = [];

  // If no existing target AN node for this entry, synthesize one from the
  // selected text so fact-check findings have something to attach to.
  let bestTarget = rankedTargets[0]?.node;
  if (!bestTarget) {
    const syntheticNode = syntheticFactCheckTarget(`AN-${nextNodeIdx++}`, selectedText, entryId, baseTurnNumber);
    newNodes.push(syntheticNode);
    bestTarget = syntheticNode;
  }

  // If the LLM returned no usable points, synthesize one from the verdict + explanation
  // so the fact-check still appears in the argument network.
  const pointsToAdd = points.length > 0 ? points : [verdictFallbackPoint(validated)];

  const built = buildFactCheckPointNodes(pointsToAdd, bestTarget.id, factCheckEntryId, baseTurnNumber, nextNodeIdx, an.edges.length);
  newNodes.push(...built.newNodes);
  newEdges.push(...built.newEdges);

  if (newNodes.length > 0) {
    commitAnNodes(get, set, `factcheck(manual,entry=${entryId.slice(-6)})`, newNodes, newEdges);
  }
}

/** Assemble the main fact-check prompt (taxonomy nodes + conflicts + optional web-search results). */
function buildFactCheckMainPrompt(
  selectedText: string,
  statementContext: string,
  allNodes: string[],
  conflictLines: string[],
  webContext: string,
  audience: DebateSession['audience'],
): string {
  // t/766: a failed search leaves the '(Web search unavailable)' sentinel; it is neither appended as a
  // results block nor reported as a search that ran (Design ruling 3, no false provenance).
  const webSearchRan = !!webContext && webContext !== '(Web search unavailable)';
  return buildFactCheckPrompt(
    selectedText,
    statementContext,
    allNodes.join('\n'),
    conflictLines.slice(0, 15).join('\n') + (webSearchRan ? `\n\n=== WEB SEARCH RESULTS ===\n${webContext}` : ''),
    audience,
    webSearchRan,
  );
}

/** Append a context summary (to the summaries the debate had when compression began) onto the freshest debate. */
function storeContextSummary(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, upToEntryId: string, summary: string): void {
  set({
    activeDebate: {
      ...get().activeDebate!,
      context_summaries: [
        ...(activeDebate.context_summaries ?? []),
        { up_to_entry_id: upToEntryId, summary },
      ],
      updated_at: nowISO(),
    },
  });
}

/** Ask the model for the summary; null when the debate changed while it ran. */
async function summarizeForCompression(set: (partial: any) => void, prompt: string, model: string, isStillValid: () => boolean): Promise<string | null> {
  const { text } = await generateTextWithProgress(prompt, model, `Compressing debate history (${model})`, set);
  if (!isStillValid()) return null;

  const compParsed = parseAIJson<{ summary?: string }>(text);
  return compParsed?.summary || text.trim();
}

/** The recorder level and message for a failed compression. */
function compressionFailureNotice(isContextOverflow: boolean): { level: 'warn' | 'error'; message: string } {
  return isContextOverflow
    ? { level: 'warn', message: 'Context compression hit token limit — using non-LLM fallback' }
    : { level: 'error', message: 'Context compression failed' };
}

/** After a failed compression: on a context overflow store the non-LLM summary, otherwise warn that compression was skipped. */
async function recoverFromCompressionFailure(
  get: () => DebateStore,
  set: (partial: any) => void,
  ctx: { err: unknown; isContextOverflow: boolean; activeDebate: DebateSession; toCompress: TranscriptEntry[]; isStillValid: () => boolean },
): Promise<void> {
  const { err, isContextOverflow, activeDebate, toCompress, isStillValid } = ctx;
  if (isContextOverflow && isStillValid()) {
    storeContextSummary(get, set, activeDebate, toCompress[toCompress.length - 1].id, fallbackCompressionSummary(toCompress));
    await get().saveDebate('compressOldTranscript');
    pushWarning(get, set, 'Context was too long for AI compression — used a shortened summary instead.');
  } else {
    pushWarning(get, set, `Context compression skipped: ${mapErrorToUserMessage(err, { kind: 'ai' })}`);
  }
}

/** The pause-or-retry branch every action's catch ends with: a daily limit or billing failure pauses (t/1554), anything else offers a retry. */
function setAiFailure(set: (partial: any) => void, err: unknown, stopSubject: string, userMessage: string, retryAction: 'synthesis' | 'probing' | 'factCheck'): void {
  if (isPauseError(err)) { // the daily limit or a billing failure (t/1554)
    set({ debateError: pauseMessageFor(err), dailyLimitPaused: true, ...(isFreePoolSpent(err) ? { debateRetryAction: retryAction } : {}) }); // t/3730: a spent pool's Retry redoes this step
  } else {
    set({ debateError: stopLineOr(err, stopSubject, userMessage), debateRetryAction: retryAction });
  }
}

/** Run the three-phase synthesis pipeline against the model with the debate guard, progress and warning hooks. Exported for its test (t/3727). */
export function runSynthesisPipeline(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, synthInput: SynthesisInput, isStillValid: () => boolean) {
  return runSynthesisPhases(
    synthInput,
    async (prompt, label, maxTokens) => {
      // t/1895: the phase budget (24,576 tokens, thinking included) is sent, and the stop reason comes back so a cut-off reply is asked again once
      // and then fails the phase. The retry (twice the budget) gets a longer timeout.
      const timeoutMs = maxTokens && maxTokens > SYNTHESIS_OUTPUT_TOKENS ? 600_000 : 300_000;
      const { text, stopReason } = await generateTextWithProgress(prompt, model, `${label} (${model})`, set, timeoutMs, maxTokens);
      if (!isStillValid()) throw new Error('Debate changed during synthesis');
      return { text, stopReason };
    },
    (_phase, label) => set({ debateActivity: label }),
    (context, problem, nextStep) => {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-store',
        level: 'warn',
        debate_id: activeDebate.id,
        message: `Synthesis warning: ${context} — ${problem}`,
        data: { nextStep },
      });
      pushWarning(get, set, `${context}: ${problem}`);
    },
    () => { if (!isStillValid()) throw new Error('Debate changed during synthesis'); },
  );
}

/** Record the shape of the parsed synthesis (key -> null / array(n) / typeof). */
function recordSynthesisParsed(debateId: string, model: string, synthesis: Record<string, unknown>): void {
  getGlobalRecorder()?.record({
    type: 'ai.response',
    component: 'debate-store',
    level: 'info',
    debate_id: debateId,
    message: 'Synthesis parsed (3-phase pipeline)',
    data: {
      model,
      parse_method: '3-phase',
      schema: Object.fromEntries(
        Object.entries(synthesis).map(([k, v]) => [k,
          v === null ? 'null' : Array.isArray(v) ? `array(${(v as unknown[]).length})` : typeof v]),
      ),
    },
  });
}

/**
 * Per-run AI-call counter, logged at debate end (t/3054) — surfaces burst patterns
 * (e.g. 20+ calls during opening statements) without post-hoc log aggregation.
 * Read from the freshest store state: post-synthesis passes above run more AI calls
 * after `activeDebate` was captured at the top of the function.
 */
function recordDebateEnd(get: () => DebateStore, activeDebate: DebateSession, turnCount: number, durationMs: number): void {
  const aiCallsTotal = get().activeDebate?.diagnostics?.overview.total_ai_calls ?? 0;
  getGlobalRecorder()?.record({
    type: 'debate.phase',
    component: 'debate-store',
    level: 'info',
    debate_id: activeDebate?.id,
    message: 'debate.end',
    data: { phase: 'closed', ai_calls_total: aiCallsTotal, turn_count: turnCount, duration_ms: durationMs },
  });
}

/** The post-synthesis tail: close the phase, save at once, emit the completion analytics and the debate.end record. */
async function closeDebateAfterSynthesis(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession): Promise<void> {
  const { saveDebate } = get();
  // Transition phase to closed now that synthesis and all post-synthesis passes are done
  get().updatePhase('closed');
  // Immediate save bypassing auto-save debounce — a hard crash within the debounce
  // window after synthesis would lose the entire synthesis result (t/1140 AC3).
  await saveDebate('synthesis-complete');
  // t/2284: once per debate, after its first synthesis is saved; fire and forget, never blocks or fails the synthesis.
  if (activeDebate?.id) void runLeadImagePick(get, set, activeDebate.id);
  // t/2294: once per debate, after its first synthesis is saved; fire and forget, never blocks or fails the synthesis.
  if (activeDebate?.id) void runRoundTitles(get, set, activeDebate.id);
  const turnCount = activeDebate?.transcript.filter(e => e.type === 'statement').length ?? 0;
  const durationMs = activeDebate?.created_at ? Date.now() - new Date(activeDebate.created_at).getTime() : 0;
  api.trackEvent('debate_complete', 'debate', { debateId: activeDebate?.id, rounds: turnCount });
  trackDebateComplete(activeDebate?.id, turnCount, durationMs);

  recordDebateEnd(get, activeDebate, turnCount, durationMs);

  runLineageDebateSummary(get, activeDebate);
}

/** requestSynthesis: the pipeline, the concluding entry and every post-synthesis pass (the try body). */
async function synthesizeAndClose(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, model: string, synthInput: SynthesisInput, isStillValid: () => boolean): Promise<void> {
  const { addTranscriptEntry } = get();
  const result = await runSynthesisPipeline(get, set, activeDebate, model, synthInput, isStillValid);

  const synthesis: any = result.data;
  const synthElapsedMs = result.elapsed_ms;

  recordSynthesisParsed(activeDebate.id, model, synthesis);

  const { lines, taxonomyCoverage } = buildSynthesisContent(synthesis);

  const synthEntryId = addTranscriptEntry({
    type: 'concluding',
    speaker: 'system',
    content: lines.join('\n'),
    taxonomy_refs: taxonomyCoverage,
    // t/3745: recorded only when another model than the debate's wrote it.
    metadata: { synthesis, ...(model !== getConfiguredModel() ? { synthesis_model: model } : {}) },
  });

  recordDiagnostic(get, set, synthEntryId, {
    prompt: '(3-phase synthesis pipeline — see raw_response for per-phase output)',
    raw_response: JSON.stringify({ ...result.rawResponses, stop_reasons: result.stopReasons }), // t/1895: why each phase stopped
    model,
    response_time_ms: synthElapsedMs,
  });

  await runMissingArgumentsPass(get, set, activeDebate, model, lines);

  await runTaxonomyRefinementPass(get, set, activeDebate, model, lines);

  await runCrossCuttingPromotion(get, set, activeDebate, model);

  runTaxonomyGapAnalysis(get, set, activeDebate);

  await runEvidenceQbafPass(get, set, activeDebate, model, isStillValid);

  // t/1637: the glossary pass (coined terms), awaited like the passes above, before the closed transition; it never fails the synthesis.
  await runInteractiveGlossaryPass(get, set, model);

  // Neutral evaluation: final checkpoint (after synthesis) — awaited to prevent
  // phase regression race (t/301): void-ing this allowed updatePhase('closed')
  // to run before the checkpoint's set() call, which then clobbered 'closed' back to 'debate'.
  await runNeutralCheckpoint('final', get, set as any, addTranscriptEntry as any, model);

  await closeDebateAfterSynthesis(get, set, activeDebate);
}

/** requestSynthesis, before the try: start a run, announce the phase and finalise the cruxes. */
async function beginSynthesis(get: () => DebateStore, set: (partial: any) => void, activeDebate: DebateSession, chosenModel: string | undefined): Promise<{ isStillValid: () => boolean; finalCruxTracker: DebateSession['crux_tracker']; model: ReturnType<typeof getConfiguredModel> }> {
  const { saveDebate } = get();
  newAbortController();
  const isStillValid = createDebateGuard(get);
  set({ debateError: null, debateWarnings: [], debateGenerating: 'system' as SpeakerId });
  getGlobalRecorder()?.record({ type: 'debate.phase', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'Phase: concluding', data: { phase: 'concluding' } });
  // Read before the save await, as before the extraction: the store may change during the save.
  const model = chosenModel ?? getConfiguredModel();

  // t/3226: debate-end finalization sweep — transition unadjudicated `identified` cruxes to the
  // terminal `undecided` state (t/1676) BEFORE synthesis reads crux_tracker, so calibration
  // extract() sees `undecided` and crux_undecided_rate stops being trivially 0. App-run debates
  // never instantiate DebateEngine (the CLI path that runs this at Phase 3b), so without this the
  // whole corpus ends with unresolved cruxes stuck in `identified` (t/3226#1). Idempotent, so a
  // resume()→re-synthesis double-fire is a no-op. saveDebate persists it before the read below.
  const finalCruxTracker = finalizeUndecidedCruxes(
    activeDebate.crux_tracker,
    activeDebate.transcript.length,
    activeDebate.argument_network?.nodes ?? [],
    activeDebate.argument_network?.edges ?? [],
    activeDebate.transcript,
  );
  set({ activeDebate: { ...activeDebate, crux_tracker: finalCruxTracker } });
  await saveDebate('finalizeUndecidedCruxes');

  return { isStillValid, finalCruxTracker, model };
}

/** The synthesis input: transcript and crux tracker finalised at debate end (t/3226). Exported for its pin test (t/2084). */
export function buildSynthesisInput(activeDebate: DebateSession, finalCruxTracker: DebateSession['crux_tracker'], model: string): SynthesisInput {
  const fullTranscript = formatRecentTranscript(activeDebate.transcript, storeTopic(), 50);
  const hasSourceDoc = activeDebate.source_type === 'document' || activeDebate.source_type === 'url';

  return {
    debateId: activeDebate.id, // t/3728: finished steps are kept per debate; without it none are kept
    camps: storeTopic(), // t/2879: reader text names camps by this topic's labels
    topic: activeDebate.topic.final,
    transcript: fullTranscript,
    audience: activeDebate.audience,
    cruxTracker: finalCruxTracker,
    hasSourceDoc,
    // t/851 (t/847): the entries let Phase 1 show statement labels and each dispute side record the
    // statement it came from (entry_id); the CLI path already passes them (synthesisPipeline.ts).
    transcriptEntries: activeDebate.transcript,
    evidenceBase: buildSynthesisEvidenceBase(activeDebate.transcript, activeDebate.diagnostics), // t/2366 (t/2332): the cited sources and fact-check verdicts, as the CLI path passes them (the titles ride in the diagnostics)
    model, // t/1895: the output budget is looked up from the model
    registry: getModelRegistry(), // t/1902: ... in the registry's maxOutputTokens
  };
}

/** Everything the fact-check's analysis step needs, gathered before it starts. */
interface PreparedFactCheck {
  prompt: string;
  webContext: string;
  searchQueries: string[];
  webCitations: import('../../../bridge/types').GroundingCitation[];
  webGrounding?: import('../../../bridge/types').SearchGrounding;
}

/** Fact-check step 1: gather the statement's nodes and conflicts, run the grounded web search and build the prompt; null when the debate changed meanwhile. */
async function prepareFactCheck(
  get: () => DebateStore,
  set: (partial: any) => void,
  activeDebate: DebateSession,
  selectedText: string,
  entryId: string,
  model: string,
  isStillValid: () => boolean,
): Promise<PreparedFactCheck | null> {
  // Find the statement that contains this text
  const sourceEntry = activeDebate.transcript.find((e) => e.id === entryId);
  const statementContext = sourceEntry?.content || selectedText;

  // Gather taxonomy nodes (statement refs + general context) and relevant conflicts.
  const allNodes = gatherFactCheckNodes(sourceEntry);
  const conflictLines = gatherFactCheckConflicts(sourceEntry, selectedText);

  // Step 1: Run grounded web search for external verification
  // Gemini uses native google_search grounding; non-Gemini backends use
  // Tavily search + LLM when TAVILY_API_KEY is configured (see embeddings.ts).
  set({ debateActivity: isDraftDebate(activeDebate) ? `Checking the claim (${model})` : `Searching the web for evidence (${model})` });
  const { webContext, searchQueries, webCitations, webGrounding } = await runFactCheckWebSearch(selectedText, statementContext, model, activeDebate?.id, get, set);
  if (!isStillValid()) return null;

  // Step 2: Run main fact-check with all evidence
  const prompt = buildFactCheckMainPrompt(selectedText, statementContext, allNodes, conflictLines, webContext, activeDebate.audience);
  return { prompt, webContext, searchQueries, webCitations, webGrounding };
}

/** Fact-check step 2 (the try body): ask the model, validate, append the entry, feed the argument network. */
async function analyzeFactCheck(
  get: () => DebateStore,
  set: (partial: any) => void,
  selectedText: string,
  entryId: string,
  model: string,
  prepared: PreparedFactCheck,
  isStillValid: () => boolean,
): Promise<void> {
  const { addTranscriptEntry } = get();
  const { prompt, webContext, searchQueries, webCitations, webGrounding } = prepared;
  set({ debateActivity: `Analyzing evidence (${model})` });
  const { text } = await generateTextWithProgress(prompt, model, `Fact-checking claim (${model})`, set);
  if (!isStillValid()) return;

  const result = parseAIJson<{ verdict?: string; explanation?: string; sources?: unknown[]; points?: unknown[]; discrepancy?: unknown }>(text)
    ?? { verdict: 'unverifiable', explanation: text.trim(), sources: [], points: [] };

  // Structural anti-escape-hatch gate + verdict normalization (t/1701 AC#3, t/1828):
  // an unsourced `partially_accurate` is downgraded to `unverifiable`, legacy `verified`
  // → `supported`, and a complete `discrepancy` is surfaced for display. Raw `result`
  // (esp. `points`) is still used below for the argument-network synthesis.
  const validated = validateFactCheckResult(result, storeTopic(), get().activeDebate?.id); // t/2778: the topic's node ids stay out of a finding

  addFactCheckTranscriptEntry(addTranscriptEntry, { selectedText, validated, result, webContext, searchQueries, webCitations, webGrounding, draft: isDraftDebate(get().activeDebate) });

  // Generate AN nodes and edges from the fact-check points and commit them.
  applyFactCheckToArgumentNetwork(get, set, entryId, selectedText, result, validated);
  refreshAnStrengths(get, set, 'manual'); // t/1634: strengths follow the fact check at once, no model call
}

/** After requestSynthesis's catch has recorded the failure: show it, and keep what the banner needs to offer another model (t/3745). */
function showSynthesisFailure(get: () => DebateStore, set: (partial: any) => void, err: unknown, debateId: string, model: string, chosen: boolean): void {
  const lead = chosen ? `Synthesis failed with ${synthesisModelLabel(model)}` : 'Synthesis failed';
  setAiFailure(set, err, 'synthesis', `${lead}: ${mapErrorToUserMessage(err, { kind: 'ai' })}`, 'synthesis');
  const cutOff = (err as { location?: unknown }).location === 'synthesisBudget.callWithTruncationRetry';
  set({ synthesisFailure: { debateId, model, chosen, cutOff, message: get().debateError ?? '' } });
}

export const createSynthesisSlice: StateCreator<DebateStore, [], [], SynthesisSlice> = (set, get) => ({
  synthesisFailure: null,

  requestSynthesis: async (opts) => {
    const { activeDebate, saveDebate } = get();
    if (!activeDebate) return;

    const { isStillValid, finalCruxTracker, model } = await beginSynthesis(get, set, activeDebate, opts?.model);
    try {
      // t/3300: the save above takes a while; a debate switched away from must not start a paid call.
      if (!isStillValid()) return;
      const synthInput = buildSynthesisInput(activeDebate, finalCruxTracker, model);
      await synthesizeAndClose(get, set, activeDebate, model, synthInput, isStillValid);
      set({ synthesisFailure: null });
    } catch (err) {
      // User cancel / model switch (t/2508) — bail quietly, no error toast (helper logged info).
      if (isCancellationError(err)) { set({ debateGenerating: null, debateActivity: null }); return; }
      getGlobalRecorder()?.record({
        type: 'system.error',
        debate_id: activeDebate?.id,
        component: 'debate-store',
        level: 'error',
        message: 'Synthesis failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        data: { model, chosen: opts?.model !== undefined },
      });
      showSynthesisFailure(get, set, err, activeDebate.id, model, opts?.model !== undefined);
    } finally {
      set({ debateGenerating: null });
      await saveDebate('requestSynthesis');
    }
  },

  requestProbingQuestions: async () => {
    const { activeDebate, addTranscriptEntry, saveDebate } = get();
    if (!activeDebate) return;

    const isStillValid = createStoppableDebateGuard(get);
    set({ debateError: null, debateWarnings: [], debateGenerating: 'system' as SpeakerId });

    const model = getConfiguredModel();
    const fullTranscript = formatRecentTranscript(activeDebate.transcript, storeTopic(), 50);

    // Find taxonomy nodes not yet referenced
    const unreferenced = unreferencedNodeLines(activeDebate.transcript);

    const hasSourceDoc = activeDebate.source_type === 'document' || activeDebate.source_type === 'url';
    const prompt = buildProbingQuestionsPrompt(activeDebate.topic.final, fullTranscript, unreferenced, hasSourceDoc, activeDebate.audience);

    try {
      const { text } = await generateTextWithProgress(prompt, model, `Generating probing questions (${model})`, set);
      if (!isStillValid()) return;

      const questions = normalizeProbingQuestions(parseAIJson<{ questions?: ProbingQuestion[] } | ProbingQuestion[]>(text), text);

      const probingRound = activeDebate.transcript.filter(e => e.type === 'statement').length;
      addTranscriptEntry({
        type: 'probing',
        speaker: 'system',
        content: questions.map((q, i) => `${i + 1}. ${q.text}`).join('\n'),
        taxonomy_refs: [],
        metadata: { probing_questions: questions, round: probingRound },
      });
    } catch (err) {
      // User cancel / model switch (t/2508) — bail quietly, no error toast (helper logged info).
      if (isCancellationError(err)) { set({ debateGenerating: null, debateActivity: null }); return; }
      getGlobalRecorder()?.record({
        type: 'system.error',
        debate_id: activeDebate?.id,
        component: 'debate-store',
        level: 'error',
        message: 'Probing questions generation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setAiFailure(set, err, 'set of probing questions', `Probing questions failed: ${mapErrorToUserMessage(err, { kind: 'ai' })}`, 'probing');
    } finally {
      set({ debateGenerating: null });
      await saveDebate('requestProbingQuestions');
    }
  },

  // ── Phase 7: Fact Check ──────────────────────────────────

  factCheckSelection: async (selectedText: string, entryId: string) => {
    const { activeDebate, addTranscriptEntry, saveDebate } = get();
    if (!activeDebate) return;

    if (selectedText.length < 10) {
      set({ debateError: 'Select a complete claim to fact-check (at least 10 characters)' });
      return;
    }

    const isStillValid = createStoppableDebateGuard(get);
    set({ debateError: null, debateWarnings: [], debateGenerating: 'system' as SpeakerId });

    try {
      // t/2447: the model comes from the fact check's registry usage (a Gemini model), falling back to the selected model with a WARN when the key for the first is missing.
      await runFactCheckWithKeyFallback(getConfiguredModel(), async (model) => {
        const prepared = await prepareFactCheck(get, set, activeDebate, selectedText, entryId, model, isStillValid);
        if (!prepared) return;
        await analyzeFactCheck(get, set, selectedText, entryId, model, prepared, isStillValid);
      });
    } catch (err) {
      // User cancel / model switch (t/2508) — bail quietly (finally clears state); no toast.
      if (isCancellationError(err)) return;
      getGlobalRecorder()?.record({
        type: 'system.error',
        debate_id: activeDebate?.id,
        component: 'debate-store',
        level: 'error',
        message: 'Fact check failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setAiFailure(set, err, 'fact check', `Fact check failed: ${mapErrorToUserMessage(err, { kind: 'ai' })}`, 'factCheck');
    } finally {
      set({ debateGenerating: null });
      await saveDebate('factCheckSelection');
    }
  },

  // ── Phase 8: Context Window Management ───────────────────

  compressOldTranscript: async () => {
    const { activeDebate, saveDebate } = get();
    if (!activeDebate) return;
    // t/925: belt and braces beside the communityReadOnly guard in store.ts. A phone open path loaded a
    // community blob as a personal session (flag false), so refuse a published community copy here too.
    if (isPublishedCommunityCopy(activeDebate) || activeDebate.use === 'test_draft') return; // t/3818: see isCompressionDue

    const toCompress = selectEntriesToCompress(activeDebate);
    if (!toCompress) return;

    const isStillValid = createStoppableDebateGuard(get);
    set({ debateError: null, debateWarnings: [], debateGenerating: 'system' as SpeakerId });

    const model = getConfiguredModel();
    const prompt = buildContextCompressionPrompt(formatEntriesForCompression(toCompress), activeDebate.audience);
    const lastCompressedEntry = toCompress[toCompress.length - 1];

    try {
      const summary = await summarizeForCompression(set, prompt, model, isStillValid);
      if (summary === null) return;
      storeContextSummary(get, set, activeDebate, lastCompressedEntry.id, summary);

      await saveDebate('compressOldTranscript');
    } catch (err) {
      const isContextOverflow = isContextOverflowError(err);
      const notice = compressionFailureNotice(isContextOverflow);

      getGlobalRecorder()?.record({
        type: 'system.error',
        debate_id: activeDebate?.id,
        component: 'debate-store',
        level: notice.level,
        message: notice.message,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });

      await recoverFromCompressionFailure(get, set, { err, isContextOverflow, activeDebate, toCompress, isStillValid });
    } finally {
      set({ debateGenerating: null });
    }
  },

});
