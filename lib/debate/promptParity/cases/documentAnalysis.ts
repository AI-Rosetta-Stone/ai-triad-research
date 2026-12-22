// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for documentAnalysis.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { buildTaxonomySample, documentAnalysisPrompt, documentAnalysisContext } from '../../documentAnalysis.js';
import type { DocumentAnalysis } from '../../types.js';
import { CAMPS, TOPIC, SOURCE_CONTENT } from '../scenario.js';

const TAXONOMY = {
  accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Open capability growth' }] },
  safetyist: { nodes: [{ id: 'saf-beliefs-001', label: 'Independent evaluation' }] },
  skeptic: { nodes: [{ id: 'skp-beliefs-001', label: 'Proxy limits' }] },
  situations: { nodes: [{ id: 'sit-001', label: 'Federal licensing' }] },
  policyRegistry: [{ id: 'pol-001', action: 'Require an independent model evaluation.' }],
} as never;
const SAMPLE = buildTaxonomySample(TAXONOMY);
const ANALYSIS: DocumentAnalysis = {
  claims_summary: 'The bill links a federal licence to a compute threshold.',
  i_nodes: [{ id: 'D-1', text: 'Models above the threshold need a licence.', type: 'empirical', taxonomy_refs: ['saf-beliefs-001'], policy_refs: ['pol-001'] }],
  tension_points: [{ description: 'Whether compute proxies capability.', i_node_ids: ['D-1'], pov_tensions: [{ pov: 'accelerationist', stance: 'The proxy is too broad.' }, { pov: 'safetyist', stance: 'The proxy is administrable.' }] }],
};

export const cases: CaseMap = {
  'documentAnalysis.buildTaxonomySample': () => SAMPLE,
  'documentAnalysis.buildTaxonomySample@scored': () => buildTaxonomySample(TAXONOMY, new Map([['acc-beliefs-001', 0.4], ['saf-beliefs-001', 0.9]])),
  'documentAnalysis.documentAnalysisContext': () => documentAnalysisContext(ANALYSIS),
};
for (const camp of CAMPS) {
  cases[`documentAnalysis.documentAnalysisPrompt@${camp}`] = () => documentAnalysisPrompt(SOURCE_CONTENT, TOPIC, [camp], SAMPLE);
}

export const excluded: Record<string, string> = {};
