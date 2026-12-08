// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1628: an opening entry carries its plan under the keys a statement's Plan tab reads (focus_point,
// anticipated_responses; key_assumptions already came from the draft). Before this, an opening persisted only
// my_claims, so How > Plan was empty (t/1627, debate-b4ff1462).

import { describe, it, expect } from 'vitest';
import { assembleOpeningPipelineResult } from './opening.js';
import type { OpeningPipelineResult } from '../types.js';

function result(over: { plan?: Record<string, unknown>; draft?: Record<string, unknown> } = {}): OpeningPipelineResult {
  return {
    brief: { situation_assessment: '', strongest_angles: [], key_tensions: [] },
    plan: {
      strategic_goal: 'Establish that audits must precede deployment',
      core_thesis: 'Pre-deployment audits are necessary',
      argument_structure: [{ point: 'p', evidence: 'e', taxonomy_anchor: 'saf-beliefs-001' }],
      framing_choices: [{ frame: 'f', why: 'w' }],
      anticipated_challenges: ['Labs will say audits slow progress.', 'Auditors can be captured.'],
      ...over.plan,
    },
    draft: {
      statement: 'Pre-deployment audits are necessary because verification is cheaper than recovery.',
      claim_sketches: [{ claim: 'Pre-deployment audits are necessary', targets: [] }],
      key_assumptions: [{ assumption: 'Audits can be staffed', if_wrong: 'Then pledges are unverifiable' }],
      ...over.draft,
    },
    cite: { taxonomy_refs: [], policy_refs: [], grounding_confidence: 0.5 },
    stage_diagnostics: [],
    total_time_ms: 0,
  } as unknown as OpeningPipelineResult;
}

describe('assembleOpeningPipelineResult: the opening carries its plan (t/1628)', () => {
  it('records focus_point, anticipated_responses and key_assumptions next to my_claims', () => {
    const { meta } = assembleOpeningPipelineResult(result());
    expect(meta.focus_point).toBe('Establish that audits must precede deployment');
    expect(meta.anticipated_responses).toEqual(['Labs will say audits slow progress.', 'Auditors can be captured.']);
    expect(meta.key_assumptions).toEqual([{ assumption: 'Audits can be staffed', if_wrong: 'Then pledges are unverifiable' }]);
    expect(meta.my_claims).toHaveLength(1);
  });
  it('falls back to core_thesis when strategic_goal is blank', () => {
    expect(assembleOpeningPipelineResult(result({ plan: { strategic_goal: '  ' } })).meta.focus_point).toBe('Pre-deployment audits are necessary');
  });
  it('leaves the keys absent, not empty, when the plan has nothing, and never invents moves', () => {
    const { meta } = assembleOpeningPipelineResult(result({ plan: { strategic_goal: '', core_thesis: undefined, anticipated_challenges: [' ', 3] } }));
    expect(meta.focus_point).toBeUndefined();
    expect(meta.anticipated_responses).toBeUndefined();
    expect(meta.move_types).toBeUndefined();
  });
  it('survives a missing plan', () => {
    const r = result();
    (r as unknown as { plan?: unknown }).plan = undefined;
    expect(() => assembleOpeningPipelineResult(r)).not.toThrow();
    expect(assembleOpeningPipelineResult(r).meta.focus_point).toBeUndefined();
  });
});
