// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2746: parity cases for researchPlans.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { buildOpenQuestionPlan, buildNextMovePlan } from '../../researchPlans.js';
import type { SynthesisView, DisputeCardView, NextMoveView, OpenQuestionView } from '../../synthesisView.js';

const dispute = (n: string, key: 'empirical' | 'values' | 'definitional', point: string): DisputeCardView => ({
  n, point, type: { label: key, raw: key, known: true, key },
  about: null, verdict: {} as never, why: null, rationale: null, whatWouldChange: null, resolvability: null, positions: [], unmatched: false,
});
const VIEW = {
  disputes: [
    dispute('D1', 'empirical', 'Does mandatory auditing slow frontier model releases?'),
    dispute('D2', 'values', 'Should safety outrank speed of deployment?'),
    dispute('D3', 'definitional', 'What counts as a frontier model?'),
  ],
  openQuestionGroups: [{ theme: 'Audit costs', questions: [{ id: 'Q1', text: 'How large are audit costs for small labs?', disputeN: 'D1' }] }],
} as unknown as SynthesisView;
const QUESTION: OpenQuestionView = { id: 'Q1', text: 'How large are audit costs for small labs?', disputeN: 'D1' };
const move = (kind: NextMoveView['kind']): NextMoveView => ({
  kind, title: 'Next step', chip: 'Bears on a disagreement', body: 'A pilot audit across five labs would show the real cost.', context: 'What would settle this disagreement?',
});

export const cases: CaseMap = {
  'researchPlans.buildOpenQuestionPlan': () => buildOpenQuestionPlan(VIEW, QUESTION),
  'researchPlans.buildOpenQuestionPlan@unlinked-note': () => buildOpenQuestionPlan(VIEW, { ...QUESTION, disputeN: undefined }),
  'researchPlans.buildNextMovePlan@empirical': () => buildNextMovePlan(VIEW, move('empirical')),
  'researchPlans.buildNextMovePlan@definitional': () => buildNextMovePlan(VIEW, move('definitional')),
  'researchPlans.buildNextMovePlan@values': () => buildNextMovePlan(VIEW, move('values')),
};

export const excluded: Record<string, string> = {};
