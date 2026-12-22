// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for envelopes.ts (the cache-layered stage prompts; see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { briefStageEnvelope, planStageEnvelope, draftStageEnvelope, citeStageEnvelope } from '../../envelopes.js';
import { setPromptCompact } from '../../prompts/state.js';
import type { DocumentAnalysis } from '../../types.js';
import { CAMPS, SOURCE_CONTENT, BACKGROUND, PACK_DOMAIN, stageInput, opponentSoulsOf } from '../scenario.js';

const BRIEF = '{"situation_assessment":"Sentinel pressed licensing; Prometheus has not yet answered the proxy objection.","key_tensions":["compute proxy vs capability"]}';
const PLAN = '{"planned_moves":[{"move":"ATTACK","target":"acc-beliefs-001","detail":"Challenge the open-release claim."}],"target_nodes":["acc-beliefs-001"]}';
const DRAFT = '{"statement":"Licensing frontier models would slow open research without reducing the risks regulators name.","taxonomy_refs":[]}';
const DOC: DocumentAnalysis = {
  claims_summary: 'The bill ties a federal licence to a compute threshold and exempts open research.',
  i_nodes: [{ id: 'D-1', text: 'Models above 10^26 operations need a licence.', type: 'normative', taxonomy_refs: ['saf-desires-001'], policy_refs: [] }],
  tension_points: [{ description: 'Whether compute is a good proxy.', i_node_ids: ['D-1'], pov_tensions: [{ pov: 'skeptic', stance: 'proxy is weak' }] }],
};
const INTERVENTION = { move: 'PROBE', family: 'evidence', targetDebater: 'Sentinel', isTargeted: true, round: 3 };

export const cases: CaseMap = {};

for (const camp of CAMPS) {
  const base = () => stageInput(camp, { opponentSouls: opponentSoulsOf(camp) });
  cases[`envelopes.briefStageEnvelope@${camp}`] = () => briefStageEnvelope(base());
  cases[`envelopes.planStageEnvelope@${camp}`] = () => planStageEnvelope(base(), BRIEF);
  cases[`envelopes.draftStageEnvelope@${camp}`] = () => draftStageEnvelope(base(), BRIEF, PLAN);
  cases[`envelopes.citeStageEnvelope@${camp}`] = () => citeStageEnvelope(base(), PLAN, DRAFT);
}

{
  const camp = 'safetyist' as const;
  const rich = () => stageInput(camp, {
    opponentSouls: opponentSoulsOf(camp), background: BACKGROUND, phase: 'argumentation', audience: 'policymakers', sourceContent: SOURCE_CONTENT,
    priorMoves: ['ATTACK', 'CONCEDE', 'ATTACK'], turnsSinceLastConcession: 1, priorRefs: ['saf-beliefs-001', 'acc-beliefs-002'],
    availablePovNodeIds: ['saf-beliefs-001'], crossPovNodeIds: ['acc-beliefs-001', 'skp-beliefs-002'], priorFlaggedHints: ['Prefer a concrete mechanism over a slogan.'],
    pendingIntervention: INTERVENTION, edgeContext: 'Prometheus attacked the proxy claim.', vocabularyExclusion: 'Avoid the terms: guardrail, moat.',
  });
  cases['envelopes.briefStageEnvelope@safetyist-rich'] = () => briefStageEnvelope(rich());
  cases['envelopes.briefStageEnvelope@safetyist-document'] = () => briefStageEnvelope(stageInput(camp, { opponentSouls: opponentSoulsOf(camp), documentAnalysis: DOC }));
  cases['envelopes.planStageEnvelope@safetyist-rich'] = () => planStageEnvelope(rich(), BRIEF);
  cases['envelopes.planStageEnvelope@safetyist-plan-target-nodes'] = () => planStageEnvelope(stageInput(camp, { opponentSouls: opponentSoulsOf(camp), planTargetNodes: true }), BRIEF);
  cases['envelopes.draftStageEnvelope@safetyist-rich'] = () => draftStageEnvelope(rich(), BRIEF, PLAN);
  cases['envelopes.draftStageEnvelope@safetyist-concluding'] = () => draftStageEnvelope(stageInput(camp, { opponentSouls: opponentSoulsOf(camp), phase: 'concluding' }), BRIEF, PLAN);
  cases['envelopes.draftStageEnvelope@safetyist-compact'] = () => { setPromptCompact(true); return draftStageEnvelope(stageInput(camp, { opponentSouls: opponentSoulsOf(camp) }), BRIEF, PLAN); };
  cases['envelopes.citeStageEnvelope@safetyist-rich'] = () => citeStageEnvelope(rich(), PLAN, DRAFT);
  const pack = () => stageInput(camp, { opponentSouls: opponentSoulsOf(camp), domainPhrase: PACK_DOMAIN });
  cases['envelopes.briefStageEnvelope@pack-domain'] = () => briefStageEnvelope(pack());
  cases['envelopes.draftStageEnvelope@pack-domain'] = () => draftStageEnvelope(pack(), BRIEF, PLAN);
}

export const excluded: Record<string, string> = {};
