// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for synthesis (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import type { DebateAudience } from '../../types.js';
import {
  synthExtractPrompt, synthMapPrompt, synthEvaluatePrompt, debateSynthesisPrompt, probingQuestionsPrompt, factCheckPrompt,
  contextCompressionPrompt, situationTopicSynthesisPrompt, formatSituationDebateContext, documentClarificationPrompt,
  situationClarificationPrompt, entrySummarizationPrompt, missingArgumentsPrompt, taxonomyRefinementPrompt,
} from '../../prompts/synthesis.js';
import { formatSynthesisEvidenceBlock } from '../../synthesisEvidenceBase.js';
import { CAMPS, LABELS, TOPIC, TRANSCRIPT, TAXONOMY_CONTEXT, STATEMENT, SOURCE_CONTENT, situationInput, situationSynthesisInput } from '../scenario.js';

const AUDIENCES: DebateAudience[] = ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'];
const LABELLED = '[S1] Prometheus: AI will drive growth.\n[S2] Sentinel: Safety must come first.\n[S3] Cassandra: Both sides oversimplify.';
const CRUX = 'Active crux: does licensing slow open research? (empirical, identified)\nResolved crux: compute thresholds track capability (accepted by Sentinel).';
const DISAGREEMENTS = '{"areas_of_disagreement":[{"id":"d1","point":"Licensing frontier models","positions":[{"pover":"safetyist","stance":"Required"},{"pover":"accelerationist","stance":"Harmful"}]}]}';
const ARG_MAP = '[{"claim_id":"C1","claimant":"safetyist","claim":"Licensing reduces risk","attacks":[]},{"claim_id":"C2","claimant":"accelerationist","claim":"Licensing slows research","attacks":["C1"]}]';
const POLICY = 'pol-001: Compute threshold licensing\npol-002: Mandatory incident reporting';
const NODES_SUMMARY = 'acc-beliefs-001 Rapid Innovation\nsaf-beliefs-001 Catastrophic Risk Is Real\nskp-intentions-001 Wait For Evidence';
const CONCLUDING = 'The debaters agreed on incident reporting and disagreed on licensing thresholds.';
const FACT_CONTEXT = 'Prometheus: Ten states passed the measure last year.';
const REFINE_NODES = [
  { id: 'acc-beliefs-001', label: 'Rapid Innovation', pov: 'accelerationist', category: 'Beliefs', description: 'Progress compounds when builders move fast.' },
  { id: 'saf-beliefs-001', label: 'Catastrophic Risk Is Real', pov: 'safetyist', category: 'Beliefs', description: 'Advanced systems can cause irreversible harm.' },
];

export const cases: CaseMap = {
  ...Object.fromEntries(AUDIENCES.map(a => [`synthesis.synthExtractPrompt@${a}`, () => synthExtractPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, a)])),
  'synthesis.synthExtractPrompt@default-audience': () => synthExtractPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT),
  'synthesis.synthExtractPrompt@crux-context': () => synthExtractPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, 'policymakers', CRUX),
  'synthesis.synthExtractPrompt@evidence-block': () => synthExtractPrompt(BUILTIN_AI_CONTEXT, TOPIC, LABELLED, 'policymakers', undefined, true, formatSynthesisEvidenceBlock({
    sources: [
      { doc_id: 'alpha-report-2024', title: 'Alpha Report', year: '2024', camps: ['accelerationist', 'safetyist'], statements: 3 },
      { doc_id: 'beta-study', title: 'Beta Study', camps: ['skeptic'], statements: 1 },
    ],
    verdicts: [{ verdict: 'disputed', finding: 'Disputed: authoritative sources conflict on the central figure.' }],
    total: { sources: 2, verdicts: 1 },
  })),
  'synthesis.synthExtractPrompt@statement-ids': () => synthExtractPrompt(BUILTIN_AI_CONTEXT, TOPIC, LABELLED, 'policymakers', undefined, true),
  'synthesis.synthMapPrompt@no-source-doc': () => synthMapPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, DISAGREEMENTS),
  'synthesis.synthMapPrompt@source-doc': () => synthMapPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, DISAGREEMENTS, true, 'general_public'),
  'synthesis.synthEvaluatePrompt@no-policy': () => synthEvaluatePrompt(BUILTIN_AI_CONTEXT, TOPIC, DISAGREEMENTS, ARG_MAP),
  'synthesis.synthEvaluatePrompt@policy': () => synthEvaluatePrompt(BUILTIN_AI_CONTEXT, TOPIC, DISAGREEMENTS, ARG_MAP, POLICY, 'technical_researchers'),
  'synthesis.debateSynthesisPrompt@plain': () => debateSynthesisPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT),
  'synthesis.debateSynthesisPrompt@source-doc-policy': () => debateSynthesisPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, true, POLICY, 'industry_leaders'),
  'synthesis.probingQuestionsPrompt@plain': () => probingQuestionsPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, ['acc-beliefs-001', 'saf-beliefs-001']),
  'synthesis.probingQuestionsPrompt@source-doc-uncovered': () => probingQuestionsPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, ['skp-intentions-001'], true, ['Nobody addressed enforcement cost.'], 'academic_community'),
  'synthesis.factCheckPrompt@no-search': () => factCheckPrompt(BUILTIN_AI_CONTEXT, STATEMENT, FACT_CONTEXT, TAXONOMY_CONTEXT, 'No conflicts recorded.'),
  'synthesis.factCheckPrompt@search-ran': () => factCheckPrompt(BUILTIN_AI_CONTEXT, STATEMENT, FACT_CONTEXT, TAXONOMY_CONTEXT, 'No conflicts recorded.', 'policymakers', true),
  'synthesis.factCheckPrompt@search-block-detected': () => factCheckPrompt(BUILTIN_AI_CONTEXT, STATEMENT, FACT_CONTEXT, TAXONOMY_CONTEXT, 'No conflicts recorded.\n\nWEB SEARCH RESULTS:\n1. Example (https://example.org): ten states enacted it.'),
  'synthesis.contextCompressionPrompt@default': () => contextCompressionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT),
  'synthesis.contextCompressionPrompt@general_public': () => contextCompressionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, 'general_public'),
  'synthesis.situationTopicSynthesisPrompt@minimal': () => situationTopicSynthesisPrompt(BUILTIN_AI_CONTEXT, situationSynthesisInput()),
  'synthesis.situationTopicSynthesisPrompt@full': () => situationTopicSynthesisPrompt(BUILTIN_AI_CONTEXT, {
    ...situationSynthesisInput(), disagreementType: 'structural', assumes: ['Compute is measurable'], conflictSummaries: ['Safetyist and skeptic disagree on the evidence bar.'],
  }, 'policymakers'),
  'synthesis.formatSituationDebateContext@minimal': () => formatSituationDebateContext(BUILTIN_AI_CONTEXT, situationInput()),
  'synthesis.formatSituationDebateContext@full': () => formatSituationDebateContext(BUILTIN_AI_CONTEXT, {
    ...situationInput(),
    disagreementType: 'interpretive',
    interpretationDivergence: 0.62,
    assumes: ['Displacement is measurable'],
    steelmanVulnerability: 'The accelerationist case rests on fast re-employment.',
    possibleFallacies: [{ fallacy: 'Appeal to novelty', confidence: 'medium', explanation: 'Newness is treated as merit.' }],
    linkedNodeDescriptions: ['acc-beliefs-001: Rapid Innovation'],
    conflictSummaries: ['Workers vs. adoption speed.'],
  }),
  'synthesis.documentClarificationPrompt@plain': () => documentClarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, SOURCE_CONTENT),
  'synthesis.documentClarificationPrompt@lineage': () => documentClarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, SOURCE_CONTENT, 'policymakers', 'Earlier debates on compute thresholds: 3 (see lineage).'),
  'synthesis.documentClarificationPrompt@truncated-source': () => documentClarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, `${SOURCE_CONTENT} `.repeat(4000)),
  'synthesis.situationClarificationPrompt@plain': () => situationClarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, formatSituationDebateContext(BUILTIN_AI_CONTEXT, situationInput())),
  'synthesis.situationClarificationPrompt@lineage': () => situationClarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, formatSituationDebateContext(BUILTIN_AI_CONTEXT, situationInput()), 'general_public', 'Earlier debates on displacement: 2.'),
  ...Object.fromEntries(CAMPS.map(c => [`synthesis.entrySummarizationPrompt@${c}`, () => entrySummarizationPrompt(STATEMENT, LABELS[c])])),
  'synthesis.missingArgumentsPrompt@default': () => missingArgumentsPrompt(BUILTIN_AI_CONTEXT, TOPIC, NODES_SUMMARY, CONCLUDING),
  'synthesis.missingArgumentsPrompt@technical_researchers': () => missingArgumentsPrompt(BUILTIN_AI_CONTEXT, TOPIC, NODES_SUMMARY, CONCLUDING, 'technical_researchers'),
  'synthesis.taxonomyRefinementPrompt@default': () => taxonomyRefinementPrompt(BUILTIN_AI_CONTEXT, TOPIC, CONCLUDING, REFINE_NODES, ARG_MAP),
  'synthesis.taxonomyRefinementPrompt@general_public': () => taxonomyRefinementPrompt(BUILTIN_AI_CONTEXT, TOPIC, CONCLUDING, REFINE_NODES, ARG_MAP, 'general_public'),
};
export const excluded: Record<string, string> = {};
