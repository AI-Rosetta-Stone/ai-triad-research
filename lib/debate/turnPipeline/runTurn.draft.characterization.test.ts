// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): runTurnPipeline's DRAFT stage (3) as it is on main. Brief and plan are frozen
// so the draft prompt can be compared exactly. Pinned: the prompt (plain and envelope), model and temperature; the outer-retry hint
// filter and retry budget; the retry trigger; prose salvage of a non-JSON reply; the draft-fields record; the validation-retry loop
// (micro-fix progress, repair record, validation fields on the right diagnostic, hints carried into the next prompt); the
// PLAN→DRAFT move-divergence check; and the backfill of empty claim targets from the prior draft.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn, TurnPipelineInput } from '../turnPipeline.js';
import { buildStageInput, toPromptJson } from './runTurn-stages.js';
import { draftStagePrompt } from '../prompts.js';
import { draftStageEnvelope } from '../envelopes.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN, ABSTRACT_DRAFT, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
function withDraftSeq(seq: string[], overrides: [string, string][] = []): StageGenerateFn {
  const base = makeGenerate(overrides);
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft') && seq.length) return seq.shift() as string;
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const recs = (type: string) => h.records.filter((r) => r.type === type);
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const FROZEN = { frozenBrief: VALID_BRIEF, frozenPlan: VALID_PLAN } as unknown as Partial<TurnPipelineInput>;
const frozenInput = (o: Partial<TurnPipelineInput> = {}) => makeBaseInput({ ...FROZEN, ...o });
const drafts = (r: Awaited<ReturnType<typeof runTurnPipeline>>) => r.stage_diagnostics.filter((d) => d.stage === 'draft') as Array<Record<string, unknown>>;

beforeEach(() => { h.records.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline DRAFT: the first call', () => {
  it('sends draftStagePrompt(stageInput, briefJson, planJson) with the model and draft temperature', async () => {
    const input = frozenInput();
    const gen = withDraftSeq([JSON.stringify(SPECIFIC_DRAFT)]);
    const result = await runTurnPipeline(input, gen);
    const [call] = callsFor(gen, ' draft');
    expect(call).toEqual([draftStagePrompt(buildStageInput(input), toPromptJson(VALID_BRIEF, true), toPromptJson(VALID_PLAN)), 'test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature }, 'Accelerationist draft']);
    expect(drafts(result)[0]).toMatchObject({ stage: 'draft', prompt: call[0], raw_response: JSON.stringify(SPECIFIC_DRAFT), model: 'test-model', temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature, retry_trigger: 'initial', repair_hints_in: undefined });
  });

  it('uses draftModel and the draft temperature override', async () => {
    const gen = withDraftSeq([JSON.stringify(SPECIFIC_DRAFT)]);
    await runTurnPipeline(frozenInput({ draftModel: 'draft-model', stageTemperatures: { draft_temperature: 0.33 } } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' draft')[0].slice(1)).toEqual(['draft-model', { temperature: 0.33 }, 'Accelerationist draft']);
  });

  it('with envelopeGenerate, sends the draft envelope built from the brief and plan JSON', async () => {
    const input = frozenInput();
    const env = vi.fn(async (_req: unknown, label: string) => ({ text: label.endsWith(' draft') ? JSON.stringify(SPECIFIC_DRAFT) : '{}', usage: { inputTokens: 5, outputTokens: 6 } }));
    const result = await runTurnPipeline(input, makeGenerate(), undefined, env as never);
    const call = env.mock.calls.find((c) => c[1] === 'Accelerationist draft') as unknown as [{ envelope: unknown; model: string; options: unknown }, string];
    expect(call[0]).toEqual({ envelope: draftStageEnvelope(buildStageInput(input), toPromptJson(VALID_BRIEF, true), toPromptJson(VALID_PLAN)), model: 'test-model', options: { temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature } });
    expect(drafts(result)[0]).toMatchObject({ input_tokens: 5, output_tokens: 6 });
  });

  it('records entering DRAFT, the draft-fields record, and progress step 4 (after brief, plan, evidence)', async () => {
    const onProgress = vi.fn();
    await runTurnPipeline(makeBaseInput(), withDraftSeq([JSON.stringify(SPECIFIC_DRAFT)]), onProgress);
    expect(onProgress.mock.calls.find((c) => c[0] === 'draft')).toEqual(['draft', 'Accelerationist is drafting...', { step: 4, total: 6 }]);
    expect(recs('turn.stage').find((r) => (r.data as { stage?: string }).stage === 'draft')).toMatchObject({ message: 'Accelerationist entering DRAFT stage (attempt 0)', data: { stage: 'draft', action: 'enter', attempt: 0 } });
    expect(recs('debate.stage_draft_fields')[0]).toEqual({
      type: 'debate.stage_draft_fields', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist', phase: 'argumentation',
      data: { stage: 'draft', claim_sketches: 2, prior_steelmans: 0, turn_symbols: 0, statement_chars: SPECIFIC_DRAFT.statement.length, position_update: false, commitment: false, _covered: true },
    });
  });
});

describe('runTurnPipeline DRAFT: retries', () => {
  it('a draft that fails validation runs the micro-fix step, records why, and retries with the hints in the prompt', async () => {
    const onProgress = vi.fn();
    const gen = withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]);
    const result = await runTurnPipeline(frozenInput(), gen, onProgress);
    const d = drafts(result);
    expect(d.length).toBeGreaterThanOrEqual(2);
    expect(d[0]).toMatchObject({ validation_failed: true, retry_trigger: 'initial' });
    const hints = d[0].validation_errors as string[];
    expect(hints.length).toBeGreaterThan(0);
    expect(d[1]).toMatchObject({ retry_trigger: 'stage-retry', repair_hints_in: hints });
    expect(onProgress).toHaveBeenCalledWith('micro-fix', 'Accelerationist refining...', expect.objectContaining({ total: 6 }));
    expect(onProgress).toHaveBeenCalledWith('draft', 'Accelerationist is drafting (retry 1)...', undefined);
    const rep = recs('turn.repair').filter((r) => (r.data as { stage?: string }).stage === 'draft');
    expect(rep[0]).toMatchObject({ component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist', message: `DRAFT repair attempt 0: ${hints.length} hint(s)`, data: { stage: 'draft', attempt: 0, hints } });
    expect(logs()).toContain(`[pipeline] Draft validation feedback (attempt 0), retrying: ${hints.join('; ')}`);
    const [first, second] = callsFor(gen, ' draft').map((c) => String(c[0]));
    expect(second).not.toBe(first);
    // The retry prompt carries a repair block that quotes the failed statement (the first prompt does not).
    expect(first).not.toContain(ABSTRACT_DRAFT.statement.slice(0, 40));
    expect(second).toContain(ABSTRACT_DRAFT.statement.slice(0, 40));
  });

  it('on an outer retry, repair hints about taxonomy refs and grounding are dropped before DRAFT, and only one inner retry is allowed', async () => {
    const keep = 'Be more specific about the EU AI Act';
    const repairHints = [keep, 'taxonomy_refs too-short relevance', 'No new taxonomy_refs this turn', 'Unknown taxonomy node acc-x', 'Unknown policy_refs pol-9', 'grounding_confidence low'];
    const gen = withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(ABSTRACT_DRAFT)]);
    const result = await runTurnPipeline(frozenInput({ repairHints } as Partial<TurnPipelineInput>), gen);
    const d = drafts(result);
    expect(d[0]).toMatchObject({ retry_trigger: 'orchestration-rerun', repair_hints_in: [keep] });
    expect(d.length).toBeLessThanOrEqual(2);
  });

  it('a non-JSON prose reply longer than 100 characters is salvaged as the statement', async () => {
    const prose = 'The EU AI Act shows that proportionate rules work. ' .repeat(4).trim();
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([`\`\`\`\n${prose}\n\`\`\``, JSON.stringify(SPECIFIC_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    const d = drafts(result);
    expect(d[0].parse_error).toEqual(expect.any(String));
    expect((d[0].work_product as { statement?: string }).statement).toBe(prose);
    expect(logs()).toContain(`[pipeline] Draft JSON parse failed — salvaged ${prose.length} chars of prose as statement`);
  });

  it('salvage needs more than 50 characters of prose once the fences are stripped', async () => {
    const prose50 = 'P'.repeat(50);
    const raw = `\`\`\`${' '.repeat(60)}${prose50}\n\`\`\``;
    expect(raw.length).toBeGreaterThan(100);
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([raw, JSON.stringify(SPECIFIC_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    expect((drafts(result)[0].work_product as { statement?: string }).statement).toBeUndefined();
    const raw51 = `\`\`\`${' '.repeat(60)}${'P'.repeat(51)}\n\`\`\``;
    const result51 = await runTurnPipeline(frozenInput(), withDraftSeq([raw51, JSON.stringify(SPECIFIC_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    expect((drafts(result51)[0].work_product as { statement?: string }).statement).toBe('P'.repeat(51));
  });

  it('when the retry hints target only some fields, the other fields are frozen from the prior draft and merged back', async () => {
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    const merge = logs().find((l) => l.startsWith('[pipeline] Draft field-level merge: '));
    expect(merge).toBe('[pipeline] Draft field-level merge: froze statement, turn_symbols, commitment, position_update, regenerated claim_sketches');
    expect(result.draft.statement).toBe(ABSTRACT_DRAFT.statement);
    expect(result.draft.claim_sketches?.map((c) => c.claim)).toEqual(SPECIFIC_DRAFT.claim_sketches.map((c) => c.claim));
    const rep = recs('turn.repair').find((r) => (r.data as { stage?: string }).stage === 'draft');
    expect((rep?.data as { frozen_fields?: string[] }).frozen_fields).toEqual([]);
  });

  it('a retry whose claims all kept their targets logs no backfill', async () => {
    const first = { ...ABSTRACT_DRAFT, claim_sketches: [{ claim: ABSTRACT_DRAFT.claim_sketches[0].claim, targets: ['AN-1'] }] };
    const second = { ...SPECIFIC_DRAFT, claim_sketches: [{ claim: ABSTRACT_DRAFT.claim_sketches[0].claim, targets: ['AN-2'] }] };
    await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(first), JSON.stringify(second), JSON.stringify(second)]));
    expect(logs().some((l) => l.startsWith('[pipeline] Backfilled'))).toBe(false);
  });

  it('a short non-JSON reply, or JSON-looking text, is not salvaged', async () => {
    const result = await runTurnPipeline(frozenInput(), withDraftSeq(['too short to salvage', JSON.stringify(SPECIFIC_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    expect((drafts(result)[0].work_product as { statement?: string }).statement).toBeUndefined();
    expect(logs().some((l) => l.includes('salvaged'))).toBe(false);
  });

  // Debate Engine p/396#92: salvage runs only after a parse failure.
  it('a reply over 100 characters that parses as JSON but has no statement is not salvaged, even with prose before the JSON', async () => {
    const { statement: _s, ...noStatement } = SPECIFIC_DRAFT as Record<string, unknown>;
    for (const raw of [JSON.stringify(noStatement), `Here is the draft you asked for, written to the schema in the instructions:\n${JSON.stringify(noStatement)}`]) {
      (console.log as unknown as { mockClear: () => void }).mockClear();
      expect(raw.length).toBeGreaterThan(100);
      const result = await runTurnPipeline(frozenInput(), withDraftSeq([raw, JSON.stringify(SPECIFIC_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
      const d = drafts(result)[0];
      expect(d.parse_error).toBeUndefined();
      expect((d.work_product as { statement?: string }).statement).toBeUndefined();
      expect(logs().some((l) => l.includes('salvaged'))).toBe(false);
    }
  });
});

describe('runTurnPipeline DRAFT: move consistency and target backfill', () => {
  it('records and logs when the draft\'s moves diverge from the plan\'s', async () => {
    const off = { ...SPECIFIC_DRAFT, move_types: [{ move: 'CONCEDE', target: 'safetyist', detail: 'x' }] };
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(off), JSON.stringify(off), JSON.stringify(off)]));
    const last = drafts(result).at(-1) as Record<string, unknown>;
    expect(last.move_consistency).toMatchObject({ missing: expect.arrayContaining([expect.any(String)]), added: expect.arrayContaining([expect.any(String)]) });
    const mc = last.move_consistency as { planned: string[]; actual: string[]; missing: string[]; added: string[] };
    expect(logs()).toContain(`[pipeline] PLAN→DRAFT move divergence: planned=[${mc.planned.join(',')}] actual=[${mc.actual.join(',')}] missing=[${mc.missing.join(',')}] added=[${mc.added.join(',')}]`);
  });

  it('matching moves record no divergence', async () => {
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(SPECIFIC_DRAFT)]));
    expect(drafts(result).at(-1)?.move_consistency).toBeUndefined();
  });

  it('a retried draft whose claims lost their targets gets them back from the prior draft\'s matching claim', async () => {
    const first = { ...ABSTRACT_DRAFT, claim_sketches: [{ claim: ABSTRACT_DRAFT.claim_sketches[0].claim, targets: ['AN-1'] }, { claim: ABSTRACT_DRAFT.claim_sketches[1].claim, targets: [] }] };
    const second = { ...SPECIFIC_DRAFT, claim_sketches: [{ claim: ABSTRACT_DRAFT.claim_sketches[0].claim, targets: [] }, { claim: 'Something unrelated entirely here', targets: [] }] };
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(first), JSON.stringify(second), JSON.stringify(second)]));
    const d = drafts(result);
    expect(d.length).toBeGreaterThanOrEqual(2);
    expect(logs()).toContain('[pipeline] Backfilled 1 claim target(s) from prior draft');
    expect(result.draft.claim_sketches?.[0].targets).toEqual(['AN-1']);
    expect(result.draft.claim_sketches?.[1].targets).toEqual([]);
  });

  it('the backfill takes the prior claim with the most word overlap, and counts every claim it fills', async () => {
    const a = 'Compute growth doubled training budgets across major labs';
    const b = 'Open weights lowered inference prices for small firms';
    const first = { ...ABSTRACT_DRAFT, claim_sketches: [{ claim: 'Compute growth doubled budgets', targets: ['AN-weak'] }, { claim: a, targets: ['AN-a'] }, { claim: b, targets: ['AN-b'] }] };
    const second = { ...SPECIFIC_DRAFT, claim_sketches: [{ claim: a, targets: [] }, { claim: b, targets: [] }] };
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(first), JSON.stringify(second), JSON.stringify(second)]));
    expect(logs()).toContain('[pipeline] Backfilled 2 claim target(s) from prior draft');
    expect(result.draft.claim_sketches?.map((c) => c.targets)).toEqual([['AN-a'], ['AN-b']]);
  });

  it('the repair block is added to the retry prompt once, not twice', async () => {
    const gen = withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]);
    await runTurnPipeline(frozenInput(), gen);
    const second = String(callsFor(gen, ' draft')[1][0]);
    const marker = ABSTRACT_DRAFT.statement.slice(0, 40);
    expect(second.split(marker).length - 1).toBe(1);
  });
});
