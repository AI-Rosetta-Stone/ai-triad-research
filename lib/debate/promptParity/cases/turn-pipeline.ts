// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/turn-pipeline.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import {
  briefStagePrompt, briefStagePromptV2, planStagePrompt, draftStagePrompt, draftFromSelectedClaimsPrompt, assumptionsExtractionPrompt,
  _buildInterventionResponseField, extractCitePlanContext, citeStagePrompt, citeRetryPrompt, draftQualityCheckPrompt,
} from '../../prompts/turn-pipeline.js';
import { setPromptCompact } from '../../prompts/state.js';
import type { DocumentAnalysis, TopicScope } from '../../types.js';
import {
  CAMPS, LABELS, TOPIC, TAXONOMY_CONTEXT, STATEMENT, SOURCE_CONTENT, BACKGROUND, PACK_DOMAIN,
  stageInput, soulOf, opponentSoulsOf,
} from '../scenario.js';

const BRIEF = '{"situation_assessment":"Sentinel pressed licensing; Prometheus has not yet answered the proxy objection.","key_tensions":["compute proxy vs capability"]}';
const PLAN = '{"planned_moves":[{"move":"ATTACK","target":"acc-beliefs-001","detail":"Challenge the open-release claim."},{"move":"CONCEDE","detail":"Grant that compute is a rough proxy."}],"target_nodes":["acc-beliefs-001","saf-desires-001"]}';
const DRAFT = '{"statement":"Licensing frontier models would slow open research without reducing the risks regulators name.","taxonomy_refs":[]}';
const OPPONENT = 'Open release lowers risk because many eyes find flaws faster than any regulator.';

const DOC: DocumentAnalysis = {
  claims_summary: 'The bill ties a federal licence to a compute threshold and exempts open research.',
  i_nodes: [
    { id: 'D-1', text: 'Models above 10^26 operations need a licence.', type: 'normative', taxonomy_refs: ['saf-desires-001'], policy_refs: [] },
    { id: 'D-2', text: 'Compute is a usable proxy for capability.', type: 'assumption', taxonomy_refs: ['skp-beliefs-001'], policy_refs: ['pol-001'] },
  ],
  tension_points: [{ description: 'Whether compute is a good proxy.', i_node_ids: ['D-1', 'D-2'], pov_tensions: [{ pov: 'safetyist', stance: 'proxy is acceptable' }, { pov: 'skeptic', stance: 'proxy is weak' }] }],
};

const SCOPE: TopicScope = {
  core_proposition: 'Federal licensing of frontier AI models above a compute threshold.',
  relevant_disciplines: ['administrative law', 'machine learning'],
  on_scope_evidence: ['licensing regimes in other industries'],
  key_tensions: ['compute proxy vs capability'],
  off_scope_topics: ['consumer chatbots'],
  drift_signatures: ['talks about jobs'],
  example_ceiling: 'one concrete example per claim',
  risk_level: 'medium',
  domain: 'ai-governance',
  product_type: null,
  time_horizon: null,
  excluded_scenarios: [],
  explicit_qualifiers: [],
  constraint_confidence: 'explicit',
};

const INTERVENTION = { move: 'PROBE', family: 'evidence', targetDebater: 'Sentinel', isTargeted: true, round: 3 };
const PHASE_CONTEXT = { rationale: 'The debaters have repeated their positions; pressure the cruxes.', phase_progress: 0.6, approaching_transition: true };
const HINTS = ['Prefer a concrete mechanism over a slogan.'];
const FOUNDATIONS = [{ text: 'Compute thresholds are easy to audit.', marginal_delta: 0.12, base_strength: 0.7, reason: 'Anchors the proposal in something checkable.' }];
const AVOID = [{ text: 'Open release is always safer.', marginal_delta: -0.2, base_strength: 0.3, reason: 'Contradicted by the last turn.' }];
const PRESERVE = [{ text: 'Licensing may suit the very largest runs.', reason: 'A concession that keeps credibility.' }];
const TOPIC_STRUCTURE = { core_proposition: 'Frontier models above a compute threshold should need a federal licence.', structural_premises: ['The threshold is 10^26 operations.'], scope_constraints: ['United States only'] };

export const cases: CaseMap = {
  'turn-pipeline.assumptionsExtractionPrompt': () => assumptionsExtractionPrompt(STATEMENT),
  'turn-pipeline._buildInterventionResponseField@none': () => _buildInterventionResponseField(undefined),
  'turn-pipeline._buildInterventionResponseField@untargeted': () => _buildInterventionResponseField({ ...INTERVENTION, isTargeted: false }),
  'turn-pipeline._buildInterventionResponseField@unknown-move': () => _buildInterventionResponseField({ ...INTERVENTION, move: 'NOSUCH' }),
  'turn-pipeline.extractCitePlanContext@plan': () => extractCitePlanContext(PLAN),
  'turn-pipeline.extractCitePlanContext@moves-without-targets': () => extractCitePlanContext('{"planned_moves":[{"move":"CONCEDE"}]}'),
  'turn-pipeline.extractCitePlanContext@empty': () => extractCitePlanContext('{}'),
  'turn-pipeline.extractCitePlanContext@invalid-json': () => extractCitePlanContext('not json'),
  'turn-pipeline.citeRetryPrompt': () => citeRetryPrompt([{ node_id: 'saf-beliefs-001', relevance: 'Relevant to the topic.' }, { node_id: 'acc-desires-001', relevance: 'Supports the claim.' }], DRAFT, TAXONOMY_CONTEXT),
  'turn-pipeline.draftQualityCheckPrompt@no-opponent': () => draftQualityCheckPrompt(STATEMENT, undefined, 'Prometheus', 'accelerationist', 'confrontation', 1),
  'turn-pipeline.draftQualityCheckPrompt@moves-beliefs-argumentation': () => draftQualityCheckPrompt(STATEMENT, OPPONENT, 'Sentinel', 'safetyist', 'argumentation', 4,
    [{ move: 'ATTACK', target: 'acc-beliefs-001', detail: 'Challenge open release.' }, { move: 'CONCEDE', detail: 'Compute is a rough proxy.' }],
    [{ nodeId: 'saf-beliefs-001', label: 'Structural risk is underestimated', confidence: 0.8 }]),
  'turn-pipeline.draftQualityCheckPrompt@concluding': () => draftQualityCheckPrompt(STATEMENT, OPPONENT, 'Cassandra', 'skeptic', 'concluding', 8),
};

for (const camp of CAMPS) {
  const base = () => stageInput(camp, { opponentSouls: opponentSoulsOf(camp) });
  cases[`turn-pipeline.briefStagePrompt@${camp}`] = () => briefStagePrompt(base());
  cases[`turn-pipeline.briefStagePromptV2@${camp}`] = () => briefStagePromptV2(base());
  cases[`turn-pipeline.planStagePrompt@${camp}`] = () => planStagePrompt(base(), BRIEF);
  cases[`turn-pipeline.draftStagePrompt@${camp}`] = () => draftStagePrompt(base(), BRIEF, PLAN);
  cases[`turn-pipeline.citeStagePrompt@${camp}`] = () => citeStagePrompt(base(), PLAN, DRAFT);
  cases[`turn-pipeline.draftFromSelectedClaimsPrompt@${camp}`] = () => draftFromSelectedClaimsPrompt({
    label: LABELS[camp], pov: camp, topic: TOPIC, recentTranscript: base().recentTranscript, soul: soulOf(camp), opponentSouls: opponentSoulsOf(camp), camps: BUILTIN_AI_CONTEXT,
    selectedClaims: [{ text: 'Compute thresholds are easy to audit.', classification: 'STRONG', dominant_component: 'base_strength', reason: 'Checkable.' }, { text: 'Licensing may suit the largest runs.', classification: 'PRESERVE', dominant_component: 'concession', reason: 'Keeps credibility.' }],
    avoidClaims: [{ text: 'Open release is always safer.', reason: 'Contradicted by the last turn.' }],
  });
}

// One camp pins the optional branches of each stage.
{
  const camp = 'safetyist' as const;
  const rich = () => stageInput(camp, {
    opponentSouls: opponentSoulsOf(camp), background: BACKGROUND, phase: 'argumentation', audience: 'policymakers', sourceContent: SOURCE_CONTENT,
    priorMoves: ['ATTACK', 'CONCEDE', 'ATTACK'], turnsSinceLastConcession: 1, priorRefs: ['saf-beliefs-001', 'acc-beliefs-002'],
    availablePovNodeIds: ['saf-beliefs-001', 'saf-desires-001'], crossPovNodeIds: ['acc-beliefs-001', 'skp-beliefs-002'], priorFlaggedHints: HINTS,
    pendingIntervention: INTERVENTION, phaseContext: PHASE_CONTEXT, edgeContext: 'Prometheus attacked the proxy claim.', strategicHints: HINTS,
    strongFoundations: FOUNDATIONS, avoidClaims: AVOID, preserveConcessions: PRESERVE, vocabularyExclusion: 'Avoid the terms: guardrail, moat.',
    priorCruxContext: 'Earlier debates split on whether compute is a proxy.', currentCruxContext: 'Open crux: is compute a usable proxy?',
    topicScope: SCOPE, salienceBeacon: true, explorationPriming: 'Sketch: both sides accept some licensing for the largest runs.',
    topicStructure: TOPIC_STRUCTURE,
  });
  cases['turn-pipeline.briefStagePrompt@safetyist-rich'] = () => briefStagePrompt(rich());
  cases['turn-pipeline.briefStagePrompt@safetyist-document'] = () => briefStagePrompt(stageInput(camp, { opponentSouls: opponentSoulsOf(camp), documentAnalysis: DOC }));
  cases['turn-pipeline.briefStagePrompt@safetyist-compact'] = () => { setPromptCompact(true); return briefStagePrompt(stageInput(camp, { opponentSouls: opponentSoulsOf(camp) })); };
  cases['turn-pipeline.briefStagePromptV2@safetyist-rich'] = () => briefStagePromptV2(rich());
  cases['turn-pipeline.planStagePrompt@safetyist-rich'] = () => planStagePrompt(rich(), BRIEF);
  cases['turn-pipeline.draftStagePrompt@safetyist-rich'] = () => draftStagePrompt(rich(), BRIEF, PLAN);
  cases['turn-pipeline.draftStagePrompt@safetyist-concluding'] = () => draftStagePrompt(stageInput(camp, { opponentSouls: opponentSoulsOf(camp), phase: 'concluding' }), BRIEF, PLAN);
  cases['turn-pipeline.draftStagePrompt@safetyist-compact'] = () => { setPromptCompact(true); return draftStagePrompt(stageInput(camp, { opponentSouls: opponentSoulsOf(camp) }), BRIEF, PLAN); };
  cases['turn-pipeline.citeStagePrompt@safetyist-rich'] = () => citeStagePrompt(rich(), PLAN, DRAFT);
  cases['turn-pipeline.draftFromSelectedClaimsPrompt@safetyist-rich'] = () => draftFromSelectedClaimsPrompt({
    label: LABELS[camp], pov: camp, topic: TOPIC, recentTranscript: rich().recentTranscript, soul: soulOf(camp), opponentSouls: opponentSoulsOf(camp), camps: BUILTIN_AI_CONTEXT,
    selectedClaims: [{ text: 'Compute thresholds are easy to audit.', classification: 'STRONG', dominant_component: 'base_strength', reason: 'Checkable.' }],
    avoidClaims: [], audience: 'policymakers', currentCruxContext: 'Open crux: is compute a usable proxy?', topicScope: SCOPE,
  });
  const pack = () => stageInput(camp, { opponentSouls: opponentSoulsOf(camp), domainPhrase: PACK_DOMAIN });
  cases['turn-pipeline.briefStagePrompt@pack-domain'] = () => briefStagePrompt(pack());
  cases['turn-pipeline.briefStagePromptV2@pack-domain'] = () => briefStagePromptV2(pack());
  cases['turn-pipeline.draftStagePrompt@pack-domain'] = () => draftStagePrompt(pack(), BRIEF, PLAN);
  cases['turn-pipeline.draftFromSelectedClaimsPrompt@pack-domain'] = () => draftFromSelectedClaimsPrompt({
    label: LABELS[camp], pov: camp, topic: TOPIC, domainPhrase: PACK_DOMAIN, recentTranscript: pack().recentTranscript, soul: soulOf(camp), opponentSouls: opponentSoulsOf(camp), camps: BUILTIN_AI_CONTEXT,
    selectedClaims: [{ text: 'Compute thresholds are easy to audit.', classification: 'STRONG', dominant_component: 'base_strength', reason: 'Checkable.' }], avoidClaims: [],
  });
}

export const excluded: Record<string, string> = {};
