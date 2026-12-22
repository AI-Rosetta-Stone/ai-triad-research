// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/opening.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import {
  briefOpeningStagePrompt, planOpeningStagePrompt, draftOpeningStagePrompt, citeOpeningStagePrompt, _buildMoveHistoryBlock,
} from '../../prompts/opening.js';
import { setPromptCompact } from '../../prompts/state.js';
import type { DocumentAnalysis } from '../../types.js';
import { CAMPS, LABELS, SOURCE_CONTENT, BACKGROUND, PACK_DOMAIN, openingInput, opponentSoulsOf } from '../scenario.js';

const BRIEF = '{"situation_assessment":"First speaker; no prior statements.","key_tensions":["compute proxy vs capability"]}';
const PLAN = '{"planned_moves":[{"move":"ASSERT","detail":"State the position on licensing."}],"target_nodes":["acc-beliefs-001"]}';
const DRAFT = '{"statement":"Licensing frontier models would slow open research without reducing the risks regulators name.","taxonomy_refs":[]}';
const DOC: DocumentAnalysis = {
  claims_summary: 'The bill ties a federal licence to a compute threshold and exempts open research.',
  i_nodes: [{ id: 'D-1', text: 'Models above 10^26 operations need a licence.', type: 'normative', taxonomy_refs: ['saf-desires-001'], policy_refs: [] }],
  tension_points: [{ description: 'Whether compute is a good proxy.', i_node_ids: ['D-1'], pov_tensions: [{ pov: 'skeptic', stance: 'proxy is weak' }] }],
};

export const cases: CaseMap = {
  'opening._buildMoveHistoryBlock@none': () => _buildMoveHistoryBlock(undefined),
  'opening._buildMoveHistoryBlock@empty': () => _buildMoveHistoryBlock([]),
  'opening._buildMoveHistoryBlock@frequent-concessions': () => _buildMoveHistoryBlock(['CONCEDE', 'ATTACK', 'CONCEDE'], 1),
  'opening._buildMoveHistoryBlock@conceded-long-ago': () => _buildMoveHistoryBlock(['ATTACK', 'ASSERT', 'ATTACK'], 4),
  'opening._buildMoveHistoryBlock@conceded-last-turn': () => _buildMoveHistoryBlock(['ATTACK', 'CONCEDE'], 0),
  'opening._buildMoveHistoryBlock@vary': () => _buildMoveHistoryBlock(['ATTACK', 'ASSERT'], 1),
};

for (const camp of CAMPS) {
  const base = () => openingInput(camp, { opponentSouls: opponentSoulsOf(camp) });
  cases[`opening.briefOpeningStagePrompt@${camp}`] = () => briefOpeningStagePrompt(base());
  cases[`opening.planOpeningStagePrompt@${camp}`] = () => planOpeningStagePrompt(base(), BRIEF);
  cases[`opening.draftOpeningStagePrompt@${camp}`] = () => draftOpeningStagePrompt(base(), BRIEF, PLAN);
  cases[`opening.citeOpeningStagePrompt@${camp}`] = () => citeOpeningStagePrompt(base(), BRIEF, PLAN, DRAFT);
}

{
  const camp = 'skeptic' as const;
  const rich = () => openingInput(camp, {
    opponentSouls: opponentSoulsOf(camp), isFirst: false, background: BACKGROUND, audience: 'policymakers', sourceContent: SOURCE_CONTENT,
    priorStatements: 'Prometheus: Open release lowers risk.\nSentinel: Licensing is the minimum.', priorSpeakerLabels: [LABELS.accelerationist, LABELS.safetyist],
    userSeedClaims: [{ id: 'u-1', text: 'Licensing should depend on demonstrated capability.', bdi_category: 'intention' }, { id: 'u-2', text: 'Open research must stay exempt.' }],
    edgeContext: 'Sentinel attacked Prometheus on the open-release claim.', narrativeVoicing: '=== MODERATOR VOICING ===\nThe accelerationist trusts markets; the safetyist trusts rules.',
    anchorQuestion: 'Should the federal government license frontier AI models?',
    steelmanRefsOffered: [{ id: 'sm-1', steelman_of: 'safetyist', text: 'Licensing creates an audit trail that voluntary schemes lack.' }],
    attackAnchors: true,
  });
  cases['opening.briefOpeningStagePrompt@skeptic-rich'] = () => briefOpeningStagePrompt(rich());
  cases['opening.briefOpeningStagePrompt@skeptic-document'] = () => briefOpeningStagePrompt(openingInput(camp, { opponentSouls: opponentSoulsOf(camp), documentAnalysis: DOC }));
  cases['opening.briefOpeningStagePrompt@skeptic-compact'] = () => { setPromptCompact(true); return briefOpeningStagePrompt(openingInput(camp, { opponentSouls: opponentSoulsOf(camp) })); };
  cases['opening.planOpeningStagePrompt@skeptic-rich'] = () => planOpeningStagePrompt(rich(), BRIEF);
  cases['opening.draftOpeningStagePrompt@skeptic-rich'] = () => draftOpeningStagePrompt(rich(), BRIEF, PLAN);
  cases['opening.draftOpeningStagePrompt@skeptic-compact'] = () => { setPromptCompact(true); return draftOpeningStagePrompt(openingInput(camp, { opponentSouls: opponentSoulsOf(camp) }), BRIEF, PLAN); };
  cases['opening.citeOpeningStagePrompt@skeptic-rich'] = () => citeOpeningStagePrompt(rich(), BRIEF, PLAN, DRAFT);
  const pack = () => openingInput(camp, { opponentSouls: opponentSoulsOf(camp), domainPhrase: PACK_DOMAIN });
  cases['opening.briefOpeningStagePrompt@pack-domain'] = () => briefOpeningStagePrompt(pack());
  cases['opening.draftOpeningStagePrompt@pack-domain'] = () => draftOpeningStagePrompt(pack(), BRIEF, PLAN);
}

export const excluded: Record<string, string> = {};
