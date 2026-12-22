// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for topicCritique.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import {
  critiqueTopicPrompt, formatCritiqueForRefinement, formatStructuralContext, formatLineageContext,
  type StructuralScore, type TopicCritique, type LineageFrameEntry,
} from '../../topicCritique.js';
import { CAMPS, TOPIC } from '../scenario.js';

const STRUCTURAL: StructuralScore = {
  crux_density: 1, evidence_coverage: 2, bdi_heterogeneity: 1, abstraction_level: 0, situation_activation: 1, total: 5,
  activated_nodes: [{ id: 'acc-beliefs-001', similarity: 0.71, pov: 'accelerationist', category: 'Beliefs' }],
  pov_distribution: { accelerationist: 4, safetyist: 3, skeptic: 2 }, bdi_distribution: { Beliefs: 5, Desires: 3, Intentions: 1 },
};
const LINEAGE: LineageFrameEntry[] = [{ cluster_id: 'precaution', label: 'Precautionary principle', percentage: 0.6, traditions: ['Precautionary principle'] }];
const CRITIQUE: TopicCritique = {
  structural_score: STRUCTURAL,
  frame_score: { conditionality: 1, mechanism: 1, stakeholder: 1, tension: 1, scope: 1, total: 5 },
  composite_score: 10, rating: 'fair',
  issues: [{ dimension: 'scope', severity: 'high', description: 'The topic is unbounded.', suggestion: 'Name a decision and time horizon.' }],
  reframe_suggestions: [{ dimension: 'scope', original_weakness: 'No boundary.', reframed_fragment: 'Over the next five years' }],
  rewritten_topic: 'Under what conditions should federal licensing apply over the next five years?', computed_at: '2026-01-01T00:00:00Z', lineage_frame: LINEAGE,
};

export const cases: CaseMap = {
  'topicCritique.critiqueTopicPrompt@structural-policymakers': () => critiqueTopicPrompt(TOPIC, formatStructuralContext(STRUCTURAL), 'policymakers'),
  'topicCritique.formatCritiqueForRefinement': () => formatCritiqueForRefinement(CRITIQUE),
  'topicCritique.formatStructuralContext': () => formatStructuralContext(STRUCTURAL),
  'topicCritique.formatLineageContext': () => formatLineageContext(LINEAGE),
};
for (const camp of CAMPS) {
  cases[`topicCritique.critiqueTopicPrompt@${camp}`] = () => critiqueTopicPrompt(`${TOPIC} (${camp} framing)`);
}

export const excluded: Record<string, string> = {
  computeStructuralScore: 'deterministic structural scoring, not prompt text; topicCritique.test.ts covers it',
  parseTopicCritique: 'model-response parser, not prompt text; topicCritique.test.ts covers it',
  computeLineageDistribution: 'deterministic lineage scoring, not prompt text; topicCritique.test.ts covers it',
};
