// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { interpretationText } from '@lib/debate/taxonomyTypes';
import { parseAIJson } from '@lib/debate/helpers';
import { formatSituationDebateContext, situationTopicSynthesisPrompt } from '../../../prompts/debate';
import { storeTopic } from './storeTopic';
import type { SituationTopicSynthesisResult } from '../../../prompts/debate';
import { resolveNode } from '../../useTaxonomyStore/superseded'; // t/4355
import type { DebateAudience } from '@lib/debate/types';
import type { DebateStore } from '../types';
import type { useTaxonomyStore } from '../../useTaxonomyStore';
import type { RawInterpretation } from '@lib/debate/taxonomyTypes';
import { storeSeatKeys } from './storeSeats';
import { debateGenerateText } from './rateLimitRetry'; // t/916: short-429 retry

// t/1590 step 5: what createSituationDebate (sessionSlice.ts) does before it creates the debate, split out so the function is
// under the complexity budget: the linked-node and conflict text, the arguments for the situation context, the best-effort topic
// synthesis, and the options handed to createDebate. A leaf: the slice imports it, never the reverse. Behaviour is the original
// inline code, moved. The synthesis keeps its recorder calls in its own catch (ADR-003).

type TaxState = ReturnType<typeof useTaxonomyStore.getState>;
/** A situation node of the loaded taxonomy. */
export type SituationNode = NonNullable<TaxState['situations']>['nodes'][number];
type Attrs = Record<string, unknown> | undefined;
type SituationContextInput = Parameters<typeof formatSituationDebateContext>[1];
/** The caller's config for createSituationDebate. */
export type SituationConfig = Parameters<DebateStore['createSituationDebate']>[1];

const WARN_MESSAGE = 'Situation topic synthesis failed — falling back to situation label';
const attrsOf = (ccNode: SituationNode): Attrs => ccNode.graph_attributes as Attrs;

/** "[id] label: description" for each linked node, in order: a superseded link is given as its survivor (t/4355), once; an unknown id is skipped. */
export function describeLinkedNodes(ccNode: SituationNode, taxState: TaxState): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const linkedId of ccNode.linked_nodes) {
    const node = resolveNode(taxState, linkedId);
    if (node && !seen.has(node.id)) {
      seen.add(node.id);
      lines.push(`[${node.id}] ${node.label}: ${node.description}`);
    }
  }
  return lines;
}

/** "[claim_id] label — description (doc: stance; ...)" for each of the situation's conflicts, in its order; an unknown conflict id is skipped. */
export function summarizeConflicts(ccNode: SituationNode, conflicts: TaxState['conflicts']): string[] {
  const summaries: string[] = [];
  for (const conflictId of ccNode.conflict_ids) {
    const conflict = conflicts.find(c => c.claim_id === conflictId);
    if (conflict) {
      const stances = conflict.instances.map(i => `${i.doc_id}: ${i.stance}`).join('; ');
      summaries.push(`[${conflict.claim_id}] ${conflict.claim_label} — ${conflict.description} (${stances})`);
    }
  }
  return summaries;
}

/** The situation context text the debate is created from. */
export function situationSourceContent(ccNode: SituationNode, linkedNodeDescriptions: string[], conflictSummaries: string[]): string {
  const attrs = attrsOf(ccNode);
  const input: SituationContextInput = {
    id: ccNode.id,
    label: ccNode.label,
    description: ccNode.description,
    // one interpretation per seat of the topic, in debate order (the formatter reads them by the topic's camp keys)
    interpretations: Object.fromEntries(storeSeatKeys().map((key) => [key, interpretationText((ccNode.interpretations as Record<string, RawInterpretation | undefined>)[key])])) as SituationContextInput['interpretations'],
    assumes: attrs?.assumes as string[] | undefined,
    steelmanVulnerability: attrs?.steelman_vulnerability as string | undefined,
    possibleFallacies: attrs?.possible_fallacies as { fallacy: string; confidence: string; explanation: string }[] | undefined,
    linkedNodeDescriptions,
    conflictSummaries,
  };
  return formatSituationDebateContext(storeTopic(), input);
}

/**
 * Best-effort: synthesize a contestable proposition as the topic. Any failure (a thrown error, an unparseable response, or an
 * empty or missing proposition) returns undefined with a WARN (Fallback-Path Logging, root AGENTS.md); synthesis never blocks
 * debate creation.
 */
export async function synthesizeSituationTopic(
  ccNode: SituationNode, conflictSummaries: string[], audience: DebateAudience | undefined, model: string,
): Promise<string | undefined> {
  try {
    const prompt = situationTopicSynthesisPrompt(storeTopic(), {
      label: ccNode.label,
      description: ccNode.description,
      interpretations: ccNode.interpretations,
      disagreementType: ccNode.disagreement_type,
      assumes: attrsOf(ccNode)?.assumes as string[] | undefined,
      conflictSummaries,
    }, audience);
    const { text } = await debateGenerateText('situation topic synthesis', prompt, model);
    const parsed = parseAIJson<SituationTopicSynthesisResult>(text);
    if (parsed?.proposition && parsed.proposition.trim().length > 0) return parsed.proposition.trim();
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-store',
      level: 'warn',
      message: WARN_MESSAGE,
      error: { name: 'SituationTopicSynthesisFallback', message: 'empty or malformed synthesis response', stack: undefined },
    });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-store',
      level: 'warn',
      message: WARN_MESSAGE,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  return undefined;
}

/** The optional createDebate arguments (model, protocol, temperature, audience) and its options object, from the caller's config. */
export function situationCreateArgs(ccNode: SituationNode, config: SituationConfig) {
  return {
    effectiveModel: config?.effectiveModel,
    protocolId: config?.protocolId,
    temperature: config?.temperature,
    audience: config?.audience,
    options: { title: ccNode.label, useAdaptiveStaging: config?.useAdaptiveStaging, pacing: config?.pacing, phaseBoundsOverride: config?.phaseBoundsOverride },
  };
}
