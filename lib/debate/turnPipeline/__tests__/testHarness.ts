// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: the scripted-generate harness for runTurnPipeline tests, moved here from lib/debate/turnPipeline.test.ts so the
// per-stage characterization tests share it (Debate Engine p/396#67). makeGenerate answers each stage by the first label
// substring that matches (overrides first, then these defaults); an unmatched label gets '{}'. Test support only.

import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import { vi } from 'vitest';
import type { TurnPipelineInput, StageGenerateFn } from '../../turnPipeline.js';
import { POVER_INFO } from '../../types.js';

// ── Shared helpers ──────────────────────────────────────

export function makeBaseInput(overrides?: Partial<TurnPipelineInput>): TurnPipelineInput {
  return {
    label: 'Accelerationist',
    pov: 'accelerationist',
    personality: 'Bold, technology-optimistic',
    soul: POVER_INFO.accelerationist, camps: BUILTIN_AI_CONTEXT,
    topic: 'AI governance frameworks',
    taxonomyContext: '',
    commitmentContext: '',
    establishedPoints: '',
    edgeContext: '',
    concessionHint: '',
    recentTranscript: 'Safetyist: We need strict regulation of AI systems.',
    focusPoint: 'regulation approach',
    addressing: 'Safetyist',
    phase: 'argumentation',
    priorMoves: ['REBUT'],
    turnsSinceLastConcession: 3,
    priorRefs: [],
    availablePovNodeIds: [],
    model: 'test-model',
    skipPreCheck: true,
    ...overrides,
  };
}

export const VALID_BRIEF = {
  situation_assessment: 'The debate centers on whether AI governance should prioritize innovation or caution.',
  key_claims_to_address: [],
  opponent_commitments: [],
};

export const VALID_PLAN = {
  strategic_goal: 'Present evidence for proportionate AI regulation rather than blanket restrictions on development',
  planned_moves: [{ move: 'ASSERT', target: 'safetyist', detail: 'challenge blanket restrictions' }],
  argument_sketch: 'Use specific examples from EU AI Act implementation data to demonstrate that proportionate regulation works better than blanket bans for driving responsible innovation.',
  target_nodes: [],
};

export const ABSTRACT_DRAFT = {
  statement: 'AI governance is important for society. We need better frameworks to address concerns. This topic requires careful consideration from all stakeholders. More work is needed to address this going forward. However, the stakes are high for everyone involved in the process.',
  claim_sketches: [
    { claim: 'governance matters a lot for everyone', targets: [] },
    { claim: 'we need better approaches going forward', targets: [] },
  ],
  move_types: [{ move: 'ASSERT', target: 'safetyist', detail: 'test' }],
  disagreement_type: 'VALUES',
};

export const SPECIFIC_DRAFT = {
  statement: 'The EU AI Act requires 85% of companies to comply by 2026. This proportionate framework outperforms blanket bans.\n\nInnovation hubs report 40% faster deployment under risk-based frameworks.',
  claim_sketches: [
    { claim: 'EU AI Act requires 85% compliance by 2026', targets: [] },
    { claim: 'Innovation hubs report 40% faster deployment', targets: [] },
  ],
  move_types: [{ move: 'ASSERT', target: 'safetyist', detail: 'test' }],
  disagreement_type: 'EMPIRICAL',
};

export const VALID_CITE = {
  taxonomy_refs: [],
  policy_refs: [],
};

export type ResponseEntry = [string, string];

export function makeGenerate(overrides: ResponseEntry[] = []): StageGenerateFn {
  const defaultResponses: ResponseEntry[] = [
    ['micro-fix', '{}'],
    ['assumptions', '{}'],
    ['cite-retry', JSON.stringify(VALID_CITE)],
    ['draft-quality', '{}'],
    ['brief', JSON.stringify(VALID_BRIEF)],
    ['plan', JSON.stringify(VALID_PLAN)],
    ['draft', JSON.stringify(ABSTRACT_DRAFT)],
    ['cite', JSON.stringify(VALID_CITE)],
  ];
  const merged = [...overrides, ...defaultResponses];
  return vi.fn(async (_prompt: string, _model: string, _options: unknown, label: string) => {
    for (const [key, value] of merged) {
      if (label.includes(key)) return value;
    }
    return '{}';
  }) as unknown as StageGenerateFn;
}
