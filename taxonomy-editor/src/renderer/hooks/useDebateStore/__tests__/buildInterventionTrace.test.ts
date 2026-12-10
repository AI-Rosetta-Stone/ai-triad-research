// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterization of buildInterventionTrace (t/1574): pins every field and every
// fallback of the trace recorded after a moderator selection, before its complexity is reduced.

import { describe, it, expect } from 'vitest';
import type { SelectionResult, EngineValidationResult } from '@lib/debate/types';
import { buildInterventionTrace } from '../slices/debatePhaseSlice.helpers';

const evidence = { signal_name: 'sig', observed_behavior: 'obs' };

const full: SelectionResult = {
  responder: 'prometheus',
  addressing: 'general',
  focus_point: 'f',
  agreement_detected: false,
  intervene: true,
  suggested_move: 'PROBE' as SelectionResult['suggested_move'],
  target_debater: 'sentinel',
  trigger_reasoning: 'why',
  trigger_evidence: evidence,
  trigger_source: 'engine',
};

const validated = {
  proceed: true,
  suppressed_reason: 'cooldown_active',
  suppression_explanation: 'too soon',
} as EngineValidationResult;

describe('buildInterventionTrace', () => {
  it('copies every field of a validated, engine-sourced intervention', () => {
    expect(buildInterventionTrace(full, validated)).toEqual({
      intervention_recommended: true,
      intervention_source: 'engine',
      intervention_move: 'PROBE',
      intervention_validated: true,
      intervention_suppressed_reason: 'cooldown_active',
      intervention_suppression_explanation: 'too soon',
      intervention_target: 'sentinel',
      trigger_reasoning: 'why',
      trigger_evidence: evidence,
    });
  });

  it('keeps the key order of the exported trace', () => {
    expect(Object.keys(buildInterventionTrace(full, validated))).toEqual([
      'intervention_recommended', 'intervention_source', 'intervention_move', 'intervention_validated',
      'intervention_suppressed_reason', 'intervention_suppression_explanation', 'intervention_target', 'trigger_reasoning', 'trigger_evidence',
    ]);
  });

  it('names the moderator as the source when trigger_source is absent', () => {
    const r = buildInterventionTrace({ ...full, trigger_source: undefined }, validated);
    expect(r.intervention_source).toBe('moderator');
  });

  it('has no source when the selection does not intervene, even if trigger_source is set', () => {
    const r = buildInterventionTrace({ ...full, intervene: false }, validated);
    expect(r.intervention_recommended).toBe(false);
    expect(r.intervention_source).toBeNull();
  });

  it('with no selection result: not recommended, no source, null move, target, reasoning and evidence', () => {
    expect(buildInterventionTrace(null, { proceed: false } as EngineValidationResult)).toEqual({
      intervention_recommended: false,
      intervention_source: null,
      intervention_move: null,
      intervention_validated: false,
      intervention_suppressed_reason: null,
      intervention_suppression_explanation: null,
      intervention_target: null,
      trigger_reasoning: null,
      trigger_evidence: null,
    });
  });

  it('turns each missing optional selection field into null, one at a time', () => {
    const base = { ...full };
    expect(buildInterventionTrace({ ...base, suggested_move: undefined }, validated).intervention_move).toBeNull();
    expect(buildInterventionTrace({ ...base, target_debater: undefined }, validated).intervention_target).toBeNull();
    expect(buildInterventionTrace({ ...base, trigger_reasoning: undefined }, validated).trigger_reasoning).toBeNull();
    expect(buildInterventionTrace({ ...base, trigger_evidence: undefined }, validated).trigger_evidence).toBeNull();
  });

  it('turns each missing validation field into false or null, one at a time', () => {
    expect(buildInterventionTrace(full, { ...validated, proceed: false }).intervention_validated).toBe(false);
    expect(buildInterventionTrace(full, { proceed: true } as EngineValidationResult)).toMatchObject({
      intervention_validated: true,
      intervention_suppressed_reason: null,
      intervention_suppression_explanation: null,
    });
  });

  it('tolerates an undefined validation result', () => {
    const r = buildInterventionTrace(full, undefined as unknown as EngineValidationResult);
    expect(r.intervention_validated).toBe(false);
    expect(r.intervention_suppressed_reason).toBeNull();
  });
});
