// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/turn.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import {
  clarificationPrompt, concludingPrompt, userSeedClaimsPrompt, openingStatementPrompt, debateResponsePrompt,
  formatCriticalQuestions, selectReframingMetaphor, crossRespondSelectionPrompt, crossRespondPrompt,
} from '../../prompts/turn.js';
import { setPromptCompact } from '../../prompts/state.js';
import { resolvePackPersonas } from '../../personaResolverNode.js';
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { DocumentAnalysis } from '../../types.js';
import {
  CAMPS, LABELS, PERSONALITIES, ADDRESSED, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, SOURCE_CONTENT, ACTIVE_POVERS, PACK_DOMAIN,
  soulOf, opponentSoulsOf,
} from '../scenario.js';

const QA = 'Q: Which scope matters most?\nA: Federal licensing of frontier models.\nQ: Which timeframe?\nA: The next five years.';
const LINEAGE = '1. Precautionary principle (relevance 0.82)\n2. Permissionless innovation (relevance 0.74)';
const CRITIQUE = 'Perspectives are imbalanced: the skeptic has no clear entry point.\nBDI coverage is narrow: no Intentions framing.';
const SEED_CLAIMS = [
  { id: 'u-1', text: 'Licensing should depend on demonstrated capability, not compute alone.', bdi_category: 'intention' },
  { id: 'u-2', text: 'Open research must stay exempt.' },
];
const EDGE_CONTEXT = 'Sentinel attacked Prometheus on the claim that open release lowers risk.';
const METAPHOR = { source: 'aviation', prompt: 'What if frontier AI were treated like commercial aviation?', reveals: 'Certification regimes can coexist with fast growth.', challenges: 'The assumption that licensing always slows deployment.' };
const DOC: DocumentAnalysis = {
  claims_summary: 'The bill ties a federal licence to a compute threshold and exempts open research.',
  i_nodes: [
    { id: 'D-1', text: 'Models above 10^26 operations need a licence.', type: 'normative', taxonomy_refs: ['saf-desires-001'], policy_refs: [] },
    { id: 'D-2', text: 'Compute is a usable proxy for capability.', type: 'assumption', taxonomy_refs: ['skp-beliefs-001'], policy_refs: ['pol-001'] },
  ],
  tension_points: [{ description: 'Whether compute is a good proxy.', i_node_ids: ['D-1', 'D-2'], pov_tensions: [{ pov: 'safetyist', stance: 'proxy is acceptable' }, { pov: 'skeptic', stance: 'proxy is weak' }] }],
};

export const cases: CaseMap = {
  'turn.clarificationPrompt': () => clarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC),
  'turn.clarificationPrompt@source-audience-lineage': () => clarificationPrompt(BUILTIN_AI_CONTEXT, TOPIC, SOURCE_CONTENT, 'policymakers', LINEAGE),
  'turn.concludingPrompt': () => concludingPrompt(TOPIC, QA),
  'turn.concludingPrompt@critique-lineage-audience': () => concludingPrompt(TOPIC, QA, 'policymakers', CRITIQUE, LINEAGE),
  'turn.userSeedClaimsPrompt': () => userSeedClaimsPrompt(TOPIC, QA),
  'turn.userSeedClaimsPrompt@audience': () => userSeedClaimsPrompt(TOPIC, QA, 'policymakers'),
  'turn.formatCriticalQuestions@known-scheme': () => formatCriticalQuestions('argument from expert opinion'),
  'turn.formatCriticalQuestions@unknown-scheme': () => formatCriticalQuestions('no such scheme'),
  'turn.selectReframingMetaphor@round0-none-used': () => selectReframingMetaphor([], 0),
  'turn.selectReframingMetaphor@round3-none-used': () => selectReframingMetaphor([], 3),
  'turn.selectReframingMetaphor@one-used': () => selectReframingMetaphor(['aviation'], 1),
  'turn.crossRespondSelectionPrompt': () => crossRespondSelectionPrompt(TRANSCRIPT, ACTIVE_POVERS),
  'turn.crossRespondSelectionPrompt@scheme-metaphor-phase-audience': () => crossRespondSelectionPrompt(TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, 'argument from expert opinion', METAPHOR, 'argumentation', 'policymakers'),
  'turn.crossRespondSelectionPrompt@concluding': () => crossRespondSelectionPrompt(TRANSCRIPT, ACTIVE_POVERS, '', undefined, null, 'concluding'),
};

for (const camp of CAMPS) {
  const soul = soulOf(camp);
  const opp = opponentSoulsOf(camp);
  const label = LABELS[camp];
  const personality = PERSONALITIES[camp];
  cases[`turn.openingStatementPrompt@${camp}`] = () => openingStatementPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, '', true, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases[`turn.debateResponsePrompt@${camp}`] = () => debateResponsePrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, 'Does licensing reduce risk?', ADDRESSED[camp], undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases[`turn.crossRespondPrompt@${camp}`] = () => crossRespondPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, ADDRESSED[camp], undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
}

// One camp is enough to pin the optional branches.
{
  const camp = 'safetyist' as const;
  const soul = soulOf(camp);
  const opp = opponentSoulsOf(camp);
  const label = LABELS[camp];
  const personality = PERSONALITIES[camp];
  cases['turn.openingStatementPrompt@safetyist-document-seeds-lineage'] = () => openingStatementPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, 'Prometheus: Open release lowers risk.', false, undefined, undefined, DOC, 'policymakers', SEED_CLAIMS, LINEAGE, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.openingStatementPrompt@safetyist-source-content'] = () => openingStatementPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, '', true, SOURCE_CONTENT, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.openingStatementPrompt@safetyist-compact'] = () => { setPromptCompact(true); return openingStatementPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, '', true, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp }); };
  cases['turn.debateResponsePrompt@safetyist-document-audience-lineage'] = () => debateResponsePrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, 'Does licensing reduce risk?', ADDRESSED[camp], undefined, undefined, DOC, 'policymakers', LINEAGE, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.debateResponsePrompt@safetyist-source-content'] = () => debateResponsePrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, 'Does licensing reduce risk?', ADDRESSED[camp], SOURCE_CONTENT, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.crossRespondPrompt@safetyist-argumentation-moves'] = () => crossRespondPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, ADDRESSED[camp], undefined, undefined, undefined, ['ATTACK', 'CONCEDE', 'ATTACK'], 'argumentation', ['saf-beliefs-001', 'acc-beliefs-002'], ['saf-beliefs-001', 'saf-desires-002'], ['Prefer a concrete mechanism over a slogan.'], ['skp-beliefs-003'], 'policymakers', 'Avoid the terms: guardrail, moat.', soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.crossRespondPrompt@safetyist-concluding'] = () => crossRespondPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, ADDRESSED[camp], undefined, undefined, undefined, undefined, 'concluding', undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
  cases['turn.crossRespondPrompt@safetyist-document-source'] = () => crossRespondPrompt(label, camp, personality, TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, ADDRESSED[camp], undefined, SOURCE_CONTENT, DOC, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp });
}

{
  const camp = 'safetyist' as const;
  const soul = soulOf(camp);
  const opp = opponentSoulsOf(camp);
  cases['turn.openingStatementPrompt@pack-domain'] = () => openingStatementPrompt(LABELS[camp], camp, PERSONALITIES[camp], TOPIC, TAXONOMY_CONTEXT, '', true, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp }, PACK_DOMAIN);
  cases['turn.debateResponsePrompt@pack-domain'] = () => debateResponsePrompt(LABELS[camp], camp, PERSONALITIES[camp], TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, 'Does licensing reduce risk?', ADDRESSED[camp], undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp }, PACK_DOMAIN);
  cases['turn.crossRespondPrompt@pack-domain'] = () => crossRespondPrompt(LABELS[camp], camp, PERSONALITIES[camp], TOPIC, TAXONOMY_CONTEXT, TRANSCRIPT, FOCUS_POINT, ADDRESSED[camp], undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, soul, { camps: BUILTIN_AI_CONTEXT, souls: opp }, PACK_DOMAIN);
  cases['turn.openingStatementPrompt@builtin-skeptic-variant'] = () => {
    const resolved = resolvePackPersonas(BUILTIN_AI_CONTEXT, () => undefined);
    const variant = resolved.variants.skeptic.critical;
    return openingStatementPrompt(variant.label, 'skeptic', variant.personality, TOPIC, TAXONOMY_CONTEXT, '', true, undefined, undefined, undefined, undefined, undefined, undefined, variant, {
      camps: BUILTIN_AI_CONTEXT, souls: { accelerationist: resolved.defaults.accelerationist, safetyist: resolved.defaults.safetyist },
    });
  };
}

export const excluded: Record<string, string> = {};
