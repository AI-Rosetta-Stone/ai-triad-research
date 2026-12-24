// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for argumentNetwork/prompts.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import {
  extractClaimsPrompt, classifyClaimsPrompt, formatArgumentNetworkContext, appendGroundingLine,
  formatEstablishedPoints, formatCommitments,
} from '../../argumentNetwork/prompts.js';
import { CAMPS, TOPIC, STATEMENT } from '../scenario.js';

const PRIOR = [
  { id: 'AN-1', text: 'Open research accelerates capability gains.', speaker: 'accelerationist' },
  { id: 'AN-2', text: 'Deployment needs independent evaluation.', speaker: 'safetyist' },
];
const NODES = [
  { id: 'AN-1', text: PRIOR[0].text, speaker: 'accelerationist', verification_status: 'true' },
  { id: 'AN-2', text: PRIOR[1].text, speaker: 'safetyist', verification_status: 'disputed', verification_evidence: 'Audits disagree.', claim_taxonomy_attribution: { primary_ref: 'saf-beliefs-001', grounding_statement: 'Independent audits can reveal unsafe capability.' } },
  { id: 'AN-3', text: 'Compute thresholds are an imperfect proxy.', speaker: 'skeptic' },
];
const EDGES = [{ source: 'AN-2', target: 'AN-1', type: 'attacks', attack_type: 'rebut', scheme: 'DISTINGUISH', argumentation_scheme: 'ARGUMENT_FROM_CONSEQUENCES', warrant: 'Capability gains can also increase deployment risk.' }];

export const cases: CaseMap = {
  'argumentNetworkPrompts.formatArgumentNetworkContext': () => formatArgumentNetworkContext(NODES, EDGES),
  'argumentNetworkPrompts.appendGroundingLine': () => {
    const lines: string[] = [];
    appendGroundingLine(lines, NODES[1].claim_taxonomy_attribution);
    return lines.join('\n');
  },
  'argumentNetworkPrompts.formatEstablishedPoints': () => formatEstablishedPoints(NODES, 'skeptic', BUILTIN_AI_CONTEXT, 10, EDGES as { source: string; target: string; type: 'attacks' }[]),
  'argumentNetworkPrompts.formatCommitments': () => formatCommitments(
    { asserted: ['Licensing should preserve open research.'], conceded: ['Evaluation can reduce deployment risk.'], challenged: ['Compute is not a complete capability proxy.'] },
    [{ text: 'A licensing rule needs a measurable capability threshold.' }],
  ),
};

for (const camp of CAMPS) {
  cases[`argumentNetworkPrompts.extractClaimsPrompt@${camp}`] = () => extractClaimsPrompt(STATEMENT, camp, PRIOR, 'policymakers', TOPIC, true);
  cases[`argumentNetworkPrompts.classifyClaimsPrompt@${camp}`] = () => classifyClaimsPrompt(
    STATEMENT, camp,
    [{ claim: 'Licensing should depend on demonstrated capability.', targets: ['AN-1'], steelman_of: camp === 'safetyist' ? 'accelerationist' : undefined }],
    PRIOR, 'policymakers', true,
  );
}

// t/3101 (t/3057#34): the extraction prompts a non-opening turn renders, with and without prior claims. Recorded before the camp values moved to the topic.
for (const camp of CAMPS) {
  const claims = [{ claim: 'Licensing should depend on demonstrated capability.', targets: ['AN-1'], steelman_of: camp === 'safetyist' ? 'accelerationist' : undefined }];
  cases[`argumentNetworkPrompts.extractClaimsPrompt@${camp}-turn`] = () => extractClaimsPrompt(STATEMENT, camp, PRIOR, 'policymakers', TOPIC, false);
  cases[`argumentNetworkPrompts.extractClaimsPrompt@${camp}-turn-no-prior`] = () => extractClaimsPrompt(STATEMENT, camp, [], 'policymakers', TOPIC, false);
  cases[`argumentNetworkPrompts.classifyClaimsPrompt@${camp}-turn`] = () => classifyClaimsPrompt(STATEMENT, camp, claims, PRIOR, 'policymakers', false);
  cases[`argumentNetworkPrompts.classifyClaimsPrompt@${camp}-turn-no-prior`] = () => classifyClaimsPrompt(STATEMENT, camp, claims, [], 'policymakers', false);
}

export const excluded: Record<string, string> = {};
