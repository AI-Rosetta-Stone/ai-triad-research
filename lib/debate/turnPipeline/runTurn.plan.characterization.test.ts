// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): runTurnPipeline's PLAN stage (2) and its target_nodes sanitization (2.1), as
// they are on main. Pinned: the prompt (plain and envelope) with model and temperature, the diagnostics entry, the enter/exit/repair
// records and progress events, the parse-retry loop and its exhaustion, the validation-retry loop (repair hints appended to the next
// prompt, the diagnostic's validation fields, the WARN), the last attempt accepting a plan that still fails validation, the frozen
// plan, isFirstRound, and 2.1's corrections and removals before EVIDENCE/DRAFT.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn, TurnPipelineInput } from '../turnPipeline.js';
import { buildStageInput, toPromptJson } from './runTurn-stages.js';
import { planStagePrompt } from '../prompts.js';
import { planStageEnvelope } from '../envelopes.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { sanitizeNodeIds } from '../nodeIdUtils.js';
import { validatePlanStage } from '../turnValidator/stageValidation.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
function withPlanSeq(planSeq: string[], overrides: [string, string][] = []): StageGenerateFn {
  const base = makeGenerate(overrides);
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' plan') && planSeq.length) return planSeq.shift() as string;
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const recs = (type: string) => h.records.filter((r) => r.type === type);
const planRecs = (type: string) => recs(type).filter((r) => (r.data as { stage?: string })?.stage === 'plan');
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const PLAN_JSON = JSON.stringify(VALID_PLAN);
const BAD_PLAN = JSON.stringify({ ...VALID_PLAN, strategic_goal: 'too short' });
// A frozen brief is serialized without provenance (no timestamp), so the PLAN prompt it produces can be compared exactly.
const FROZEN_BRIEF = { ...VALID_BRIEF, situation_assessment: 'Frozen assessment for an exact PLAN prompt comparison.' };

beforeEach(() => { h.records.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline PLAN: the call and its diagnostics', () => {
  it('sends planStagePrompt(stageInput, briefJson) with the model and plan temperature, and records the entry with its validation', async () => {
    const input = makeBaseInput({ frozenBrief: FROZEN_BRIEF } as Partial<TurnPipelineInput>);
    const gen = makeGenerate();
    const result = await runTurnPipeline(input, gen);
    const [call] = callsFor(gen, ' plan');
    expect(call).toEqual([planStagePrompt(buildStageInput(input), toPromptJson(FROZEN_BRIEF, true)), 'test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.plan_temperature }, 'Accelerationist plan']);
    const v = validatePlanStage({ plan: VALID_PLAN as never, isFirstRound: false });
    const diag = result.stage_diagnostics.find((d) => d.stage === 'plan') as Record<string, unknown>;
    expect(diag).toMatchObject({
      stage: 'plan', prompt: call[0], raw_response: PLAN_JSON, model: 'test-model', temperature: DEFAULT_STAGE_TEMPERATURES.plan_temperature,
      work_product: VALID_PLAN, parse_error: undefined, retry_trigger: 'initial', repair_hints_in: undefined,
      stage_validation: { pass: v.pass, hints: v.repairHints, details: v.details },
    });
    expect(diag.validation_failed).toBeUndefined();
  });

  it('uses planModel and the plan temperature override', async () => {
    const gen = makeGenerate();
    await runTurnPipeline(makeBaseInput({ planModel: 'plan-model', stageTemperatures: { plan_temperature: 0.8 } } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' plan')[0].slice(1)).toEqual(['plan-model', { temperature: 0.8 }, 'Accelerationist plan']);
  });

  it('with envelopeGenerate, sends the plan envelope built from the brief JSON', async () => {
    const input = makeBaseInput({ frozenBrief: FROZEN_BRIEF } as Partial<TurnPipelineInput>);
    const env = vi.fn(async (_req: unknown, label: string) => ({ text: label.endsWith(' brief') ? JSON.stringify(VALID_BRIEF) : label.endsWith(' plan') ? PLAN_JSON : '{}', usage: { inputTokens: 3, outputTokens: 4 } }));
    const result = await runTurnPipeline(input, makeGenerate(), undefined, env as never);
    const planCall = env.mock.calls.find((c) => c[1] === 'Accelerationist plan') as unknown as [{ envelope: unknown; model: string; options: unknown }, string];
    expect(planCall[0]).toEqual({ envelope: planStageEnvelope(buildStageInput(input), toPromptJson(FROZEN_BRIEF, true)), model: 'test-model', options: { temperature: DEFAULT_STAGE_TEMPERATURES.plan_temperature } });
    expect(result.stage_diagnostics.find((d) => d.stage === 'plan')).toMatchObject({ prompt: flattenEnvelope(planCall[0].envelope as never), input_tokens: 3, output_tokens: 4 });
  });

  it('records entering and leaving PLAN, and reports progress as step 2', async () => {
    const onProgress = vi.fn();
    await runTurnPipeline(makeBaseInput(), makeGenerate(), onProgress);
    expect(onProgress.mock.calls[1]).toEqual(['plan', 'Accelerationist is planning...', { step: 2, total: 6 }]);
    const stage = planRecs('turn.stage');
    expect(stage[0]).toMatchObject({ component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist', message: 'Accelerationist entering PLAN stage (attempt 0)', data: { stage: 'plan', action: 'enter', attempt: 0 } });
    expect(stage[1]).toMatchObject({ component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist', message: 'Accelerationist completed PLAN stage (attempt 0)', data: { stage: 'plan', action: 'exit', attempt: 0 } });
  });
});

describe('runTurnPipeline PLAN: retries', () => {
  it('a parse failure retries with a WARN, a log line and a "(retry 1)" progress', async () => {
    const onProgress = vi.fn();
    const result = await runTurnPipeline(makeBaseInput(), withPlanSeq(['nope', PLAN_JSON]), onProgress);
    const plans = result.stage_diagnostics.filter((d) => d.stage === 'plan');
    expect(plans.map((d) => d.retry_trigger)).toEqual(['initial', 'stage-retry']);
    expect(onProgress.mock.calls.filter((c) => c[0] === 'plan')).toEqual([['plan', 'Accelerationist is planning...', { step: 2, total: 6 }], ['plan', 'Accelerationist is planning (retry 1)...', undefined]]);
    expect(planRecs('turn.repair')).toEqual([{ type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist', message: 'PLAN parse failed (attempt 0), retrying', data: { stage: 'plan', attempt: 0, error: expect.any(String) } }]);
    expect(logs().some((l) => l.startsWith('[pipeline] Plan parse failed (attempt 0), retrying: '))).toBe(true);
  });

  it('four parse failures degrade the turn, mark the last diagnostic, and DRAFT gets an empty plan', async () => {
    const result = await runTurnPipeline(makeBaseInput(), withPlanSeq(['a', 'b', 'c', 'd']));
    const plans = result.stage_diagnostics.filter((d) => d.stage === 'plan');
    expect(plans).toHaveLength(4);
    expect((plans[3] as Record<string, unknown>).degraded).toBe(true);
    expect(result.degraded_turn).toBe(true);
    expect(planRecs('turn.repair').at(-1)).toMatchObject({ message: 'PLAN exhausted after 4 attempt(s) — degrading turn', data: { stage: 'plan', attempt: 3 } });
    expect(logs()).toContain('[pipeline] Plan stage exhausted after 4 attempt(s) — degrading turn');
  });

  it('a plan that fails validation retries with its error hints appended to the next prompt, and the diagnostic says why', async () => {
    const gen = withPlanSeq([BAD_PLAN, PLAN_JSON]);
    const result = await runTurnPipeline(makeBaseInput(), gen);
    const v = validatePlanStage({ plan: JSON.parse(BAD_PLAN), isFirstRound: false });
    expect(v.errorHints).toContain('strategic_goal is missing or too short (≥30 chars). Provide a clear one-liner that guides the entire turn.');
    const plans = result.stage_diagnostics.filter((d) => d.stage === 'plan') as Array<Record<string, unknown>>;
    expect(plans[0]).toMatchObject({ validation_failed: true, validation_errors: v.errorHints, repair_hints_in: undefined });
    expect(plans[1]).toMatchObject({ repair_hints_in: v.errorHints, retry_trigger: 'stage-retry' });
    expect(plans[1].validation_failed).toBeUndefined();
    const second = String(callsFor(gen, ' plan')[1][0]);
    expect(second.endsWith(`\n\n=== REPAIR HINTS (from prior failed attempt) ===\n${v.errorHints.map((x) => '- ' + x).join('\n')}\nAddress these issues in your revised plan.`)).toBe(true);
    expect(planRecs('turn.repair')).toEqual([{ type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist', message: `PLAN repair attempt 0: ${v.errorHints.length} error(s)`, data: { stage: 'plan', attempt: 0, hints: v.errorHints } }]);
    expect(logs()).toContain(`[pipeline] Plan validation errors (attempt 0), retrying: ${v.errorHints.join('; ')}`);
  });

  it('the last attempt keeps a plan that still fails validation, and the turn is not degraded', async () => {
    const result = await runTurnPipeline(makeBaseInput(), withPlanSeq([BAD_PLAN, BAD_PLAN, BAD_PLAN, BAD_PLAN]));
    const plans = result.stage_diagnostics.filter((d) => d.stage === 'plan') as Array<Record<string, unknown>>;
    expect(plans).toHaveLength(4);
    expect(plans.slice(0, 3).every((d) => d.validation_failed === true)).toBe(true);
    expect(plans[3].validation_failed).toBeUndefined();
    expect(result.degraded_turn).toBeUndefined();
    expect(planRecs('turn.stage').at(-1)).toMatchObject({ message: 'Accelerationist completed PLAN stage (attempt 3)' });
  });

  it('on an outer retry a failing plan gets one attempt and is kept', async () => {
    const result = await runTurnPipeline(makeBaseInput({ repairHints: ['x'] } as Partial<TurnPipelineInput>), withPlanSeq([BAD_PLAN]));
    const plans = result.stage_diagnostics.filter((d) => d.stage === 'plan') as Array<Record<string, unknown>>;
    expect(plans.map((d) => d.retry_trigger)).toEqual(['orchestration-rerun']);
    expect(plans[0].validation_failed).toBeUndefined();
  });

  it('isFirstRound (no prior moves) is passed to the validator', async () => {
    for (const priorMoves of [[], ['REBUT']]) {
      const result = await runTurnPipeline(makeBaseInput({ priorMoves }), makeGenerate());
      const v = validatePlanStage({ plan: VALID_PLAN as never, isFirstRound: priorMoves.length === 0 });
      expect((result.stage_diagnostics.find((d) => d.stage === 'plan') as Record<string, unknown>).stage_validation).toEqual({ pass: v.pass, hints: v.repairHints, details: v.details });
    }
  });

  it('a frozen plan is reused: no PLAN call, no plan diagnostic', async () => {
    const gen = makeGenerate();
    const result = await runTurnPipeline(makeBaseInput({ frozenPlan: { ...VALID_PLAN, strategic_goal: 'FROZEN GOAL that is long enough to pass validation' } } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' plan')).toEqual([]);
    expect(result.stage_diagnostics.some((d) => d.stage === 'plan')).toBe(false);
    expect(logs()).toContain('[pipeline] Plan stage FROZEN — reusing prior output');
    expect(String(callsFor(gen, ' draft')[0][0])).toContain('FROZEN GOAL');
  });
});

describe('runTurnPipeline 2.1: PLAN target_nodes sanitization', () => {
  const KNOWN = ['acc-beliefs-001', 'saf-desires-002'];
  it('corrects and drops target nodes, logs each, and DRAFT sees the sanitized plan', async () => {
    const targets = ['acc-belief-001', 'saf-desires-002', 'zzz-nope-999'];
    const expected = sanitizeNodeIds(targets, new Set(KNOWN));
    expect(expected.corrections.length + expected.removed.length).toBeGreaterThan(0);
    const gen = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: targets })]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: KNOWN }), gen);
    for (const c of expected.corrections) expect(logs()).toContain(`[pipeline] Plan target_nodes correction: ${c.from} → ${c.to}`);
    for (const r of expected.removed) expect(logs()).toContain(`[pipeline] Plan target_nodes removed (unknown): ${r}`);
    const draft = String(callsFor(gen, ' draft')[0][0]);
    for (const r of expected.removed) expect(draft).not.toContain(r);
    for (const id of expected.sanitized) expect(draft).toContain(id);
  });

  it('without known ids every target is dropped (fail closed: nothing can check them), with a log line', async () => {
    const gen = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: ['zzz-nope-999'] })]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: [] }), gen);
    expect(String(callsFor(gen, ' draft')[0][0])).not.toContain('zzz-nope-999');
    expect(logs()).toContain('[pipeline] Plan target_nodes removed (unknown): zzz-nope-999');
  });
});
