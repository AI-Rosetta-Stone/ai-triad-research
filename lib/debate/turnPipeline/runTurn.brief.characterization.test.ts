// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): runTurnPipeline's setup and BRIEF stage (1) with its node-ID sanitization
// (1.5), as they are on main. Pinned: which prompt is sent (v1 / v2 / envelope) with which model and temperature, the diagnostics
// entry (including prompt_component_chars and the retry trigger), the enter/exit/repair records, the progress events and their
// step numbering, the parse-retry loop and its exhaustion (a degraded turn), the outer-retry case (no stage retries), the frozen
// brief, and how 1.5 corrects or drops grounding ids before PLAN sees them.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn, TurnPipelineInput } from '../turnPipeline.js';
import { buildStageInput } from './runTurn-stages.js';
import { briefStagePrompt, briefStagePromptV2, planStagePrompt } from '../prompts.js';
import { briefStageEnvelope } from '../envelopes.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { sanitizeNodeIds } from '../nodeIdUtils.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
/** makeGenerate, except the first BRIEF calls answer from `briefSeq` in order. */
function withBriefSeq(briefSeq: string[], overrides: [string, string][] = []): StageGenerateFn {
  const base = makeGenerate(overrides);
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' brief') && briefSeq.length) return briefSeq.shift() as string;
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const recs = (type: string) => h.records.filter((r) => r.type === type);
const briefRepairs = () => recs('turn.repair').filter((r) => (r.data as { stage?: string })?.stage === 'brief');
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const BRIEF_JSON = JSON.stringify(VALID_BRIEF);

beforeEach(() => { h.records.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline BRIEF: the call and its diagnostics', () => {
  it('sends briefStagePrompt(stageInput) with the model and brief temperature, and records the diagnostics entry', async () => {
    const input = makeBaseInput({ concessionHint: 'concede a little', strategicHints: ['h1', 'hint2'], priorFlaggedHints: ['abc'], edgeContext: 'EDGES', commitmentContext: 'COMMIT', establishedPoints: 'AN', taxonomyContext: 'TAXO' });
    const gen = makeGenerate();
    const result = await runTurnPipeline(input, gen);
    const [call] = callsFor(gen, ' brief');
    expect(call).toEqual([briefStagePrompt(buildStageInput(input)), 'test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.brief_temperature }, 'Accelerationist brief']);
    const diag = result.stage_diagnostics.find((d) => d.stage === 'brief');
    expect(diag).toMatchObject({
      stage: 'brief', prompt: call[0], raw_response: BRIEF_JSON, model: 'test-model', temperature: DEFAULT_STAGE_TEMPERATURES.brief_temperature,
      work_product: VALID_BRIEF, parse_error: undefined, retry_trigger: 'initial',
      prompt_component_chars: { taxonomy_chars: 4, transcript_chars: input.recentTranscript.length, hints_chars: 'concede a little'.length + 2 + 5 + 3, edge_chars: 5, commitment_chars: 6, an_summary_chars: 2 },
      input_tokens: undefined, output_tokens: undefined,
    });
    expect(diag?.response_time_ms).toEqual(expect.any(Number));
  });

  it('uses briefModel and the stage temperature override, and the v2 prompt when useBackgroundPrompt is set', async () => {
    const input = makeBaseInput({ briefModel: 'brief-model', stageTemperatures: { brief_temperature: 0.9 }, useBackgroundPrompt: true } as Partial<TurnPipelineInput>);
    const gen = makeGenerate();
    await runTurnPipeline(input, gen);
    const [call] = callsFor(gen, ' brief');
    expect(call.slice(1)).toEqual(['brief-model', { temperature: 0.9 }, 'Accelerationist brief']);
    expect(call[0]).toBe(briefStagePromptV2(buildStageInput(input)));
    expect(call[0]).not.toBe(briefStagePrompt(buildStageInput(input)));
  });

  it('with envelopeGenerate, sends the brief envelope and records its token usage', async () => {
    const input = makeBaseInput();
    const env = vi.fn(async (req: { envelope: unknown; model: string; options: unknown }, label: string) => ({ text: label.endsWith(' brief') ? BRIEF_JSON : '{}', usage: { inputTokens: 11, outputTokens: 7 } }));
    const result = await runTurnPipeline(input, makeGenerate(), undefined, env as never);
    const briefCall = env.mock.calls.find((c) => c[1] === 'Accelerationist brief');
    expect(briefCall?.[0]).toEqual({ envelope: briefStageEnvelope(buildStageInput(input)), model: 'test-model', options: { temperature: DEFAULT_STAGE_TEMPERATURES.brief_temperature } });
    expect(result.stage_diagnostics.find((d) => d.stage === 'brief')).toMatchObject({ prompt: flattenEnvelope(briefStageEnvelope(buildStageInput(input))), input_tokens: 11, output_tokens: 7 });
  });

  it('records entering and leaving the stage, and reports progress as step 1 of 6 (7 with a pre-check model)', async () => {
    const onProgress = vi.fn();
    await runTurnPipeline(makeBaseInput(), makeGenerate(), onProgress);
    expect(onProgress.mock.calls[0]).toEqual(['brief', 'Accelerationist is briefing...', { step: 1, total: 6 }]);
    const stage = recs('turn.stage').filter((r) => (r.data as { stage?: string })?.stage === 'brief');
    expect(stage[0]).toMatchObject({ component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist', message: 'Accelerationist entering BRIEF stage (attempt 0)', data: { stage: 'brief', action: 'enter', attempt: 0 } });
    expect(stage[1]).toMatchObject({ component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist', message: 'Accelerationist completed BRIEF stage (attempt 0)', data: { stage: 'brief', action: 'exit', attempt: 0 } });
    const onProgress7 = vi.fn();
    await runTurnPipeline(makeBaseInput({ skipPreCheck: false, preCheckModel: 'pc-model' } as Partial<TurnPipelineInput>), makeGenerate(), onProgress7);
    expect(onProgress7.mock.calls[0][2]).toEqual({ step: 1, total: 7 });
  });
});

describe('runTurnPipeline BRIEF: parse retries, exhaustion and the frozen brief', () => {
  it('a parse failure retries: a WARN record, a log line, a "(retry 1)" progress without a step, and a stage-retry diagnostic', async () => {
    const onProgress = vi.fn();
    const result = await runTurnPipeline(makeBaseInput(), withBriefSeq(['not json', BRIEF_JSON]), onProgress);
    const briefs = result.stage_diagnostics.filter((d) => d.stage === 'brief');
    expect(briefs.map((d) => d.retry_trigger)).toEqual(['initial', 'stage-retry']);
    expect(briefs[0].parse_error).toEqual(expect.any(String));
    expect(onProgress.mock.calls.slice(0, 2)).toEqual([['brief', 'Accelerationist is briefing...', { step: 1, total: 6 }], ['brief', 'Accelerationist is briefing (retry 1)...', undefined]]);
    expect(briefRepairs()).toEqual([{ type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist', message: 'BRIEF parse failed (attempt 0), retrying', data: { stage: 'brief', attempt: 0, error: expect.any(String) } }]);
    expect(logs()).toContain(`[pipeline] Brief parse failed (attempt 0), retrying: ${briefs[0].parse_error}`);
    expect(result.degraded_turn).toBeUndefined();
  });

  it('four failures exhaust the retries: the turn is degraded, the last diagnostic is marked, PLAN gets an empty brief', async () => {
    const gen = withBriefSeq(['x1', 'x2', 'x3', 'x4']);
    const result = await runTurnPipeline(makeBaseInput(), gen);
    const briefs = result.stage_diagnostics.filter((d) => d.stage === 'brief');
    expect(briefs).toHaveLength(4);
    expect((briefs[3] as Record<string, unknown>).degraded).toBe(true);
    expect((briefs[2] as Record<string, unknown>).degraded).toBeUndefined();
    expect(result.degraded_turn).toBe(true);
    expect(briefRepairs().at(-1)).toEqual({ type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist', message: 'BRIEF exhausted after 4 attempt(s) — degrading turn', data: { stage: 'brief', attempt: 3, error: expect.stringContaining('x4') } });
    expect(logs()).toContain('[pipeline] Brief stage exhausted after 4 attempt(s) — degrading turn');
    const [planCall] = callsFor(gen, ' plan');
    expect(planCall[0]).toBe(planStagePrompt(buildStageInput(makeBaseInput()), '{}'));
  });

  it('on an outer retry (repair hints) there are no stage retries: one attempt, tagged orchestration-rerun', async () => {
    const result = await runTurnPipeline(makeBaseInput({ repairHints: ['be specific'] } as Partial<TurnPipelineInput>), withBriefSeq(['bad']));
    const briefs = result.stage_diagnostics.filter((d) => d.stage === 'brief');
    expect(briefs.map((d) => d.retry_trigger)).toEqual(['orchestration-rerun']);
    expect(briefRepairs().map((r) => r.message)).toContain('BRIEF exhausted after 1 attempt(s) — degrading turn');
  });

  it('a frozen brief is reused: no BRIEF call, no brief diagnostic, and PLAN gets its JSON', async () => {
    const frozen = { ...VALID_BRIEF, situation_assessment: 'FROZEN ASSESSMENT' };
    const gen = makeGenerate();
    const result = await runTurnPipeline(makeBaseInput({ frozenBrief: frozen } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' brief')).toEqual([]);
    expect(result.stage_diagnostics.some((d) => d.stage === 'brief')).toBe(false);
    expect(logs()).toContain('[pipeline] Brief stage FROZEN — reusing prior output');
    expect(String(callsFor(gen, ' plan')[0][0])).toContain('FROZEN ASSESSMENT');
  });
});

describe('runTurnPipeline 1.5: BRIEF grounding id sanitization', () => {
  const KNOWN = ['acc-beliefs-001', 'saf-desires-002'];
  const briefWith = (ids: string[]) => JSON.stringify({ ...VALID_BRIEF, key_claims_to_address: [{ claim: 'c1', grounding: ids.map((node_id) => ({ node_id, why: 'w' })) }, { claim: 'c2' }] });

  it('corrects near-miss ids and drops unknown ones, logs each, and PLAN sees the corrected brief', async () => {
    const ids = ['acc-belief-001', 'saf-desires-002', 'zzz-nope-999'];
    const expected = sanitizeNodeIds(ids, new Set(KNOWN));
    expect(expected.corrections.length + expected.removed.length).toBeGreaterThan(0);
    const gen = makeGenerate([['brief', briefWith(ids)]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: KNOWN }), gen);
    for (const c of expected.corrections) expect(logs()).toContain(`[pipeline] Brief ID correction: ${c.from} → ${c.to}`);
    for (const r of expected.removed) expect(logs()).toContain(`[pipeline] Brief ID removed (unknown): ${r}`);
    const planPrompt = String(callsFor(gen, ' plan')[0][0]);
    for (const r of expected.removed) expect(planPrompt).not.toContain(r);
    for (const c of expected.corrections) { expect(planPrompt).toContain(c.to); expect(planPrompt).not.toContain(`"${c.from}"`); }
    expect(planPrompt).toContain('saf-desires-002');
  });

  it('no known ids, or nothing to correct, leaves the brief as the model returned it', async () => {
    const ids = ['acc-belief-001', 'zzz-nope-999'];
    const gen = makeGenerate([['brief', briefWith(ids)]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: [] }), gen);
    expect(String(callsFor(gen, ' plan')[0][0])).toContain('zzz-nope-999');
    expect(logs().some((l) => l.startsWith('[pipeline] Brief ID'))).toBe(false);
  });
});
