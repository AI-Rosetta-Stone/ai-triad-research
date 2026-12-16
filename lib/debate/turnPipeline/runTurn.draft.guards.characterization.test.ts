// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): two DRAFT-stage guards that runTurn.draft.characterization.test.ts could not
// reach (pointers from Debate Engine, p/396#85):
// - the field-merge guard: a retry whose repair hints match no draft field freezes nothing, so the retry's own draft stands and no
//   merge is logged; and the first attempt never merges, since there is no prior draft;
// - the directive-failure retry budget: a pending moderator directive the draft does not answer gets 2 retries, not 3.
// The stage validator is real, except where a test sets `h.draftVal` to force a result.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>>, draftVal: null as null | Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));
vi.mock('../turnValidator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../turnValidator.js')>();
  return {
    ...actual,
    validateDraftStage: (...a: Parameters<typeof actual.validateDraftStage>) => (h.draftVal?.length ? h.draftVal.shift() : actual.validateDraftStage(...a)) as ReturnType<typeof actual.validateDraftStage>,
  };
});

import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn, TurnPipelineInput } from '../turnPipeline.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN, ABSTRACT_DRAFT, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
function withDraftSeq(seq: string[]): StageGenerateFn {
  const base = makeGenerate();
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft') && seq.length) return seq.shift() as string;
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const frozenInput = (o: Partial<TurnPipelineInput> = {}) => makeBaseInput({ frozenBrief: VALID_BRIEF, frozenPlan: VALID_PLAN, ...o } as unknown as Partial<TurnPipelineInput>);
const fail = (hint: string) => ({ pass: false, repairHints: [hint], errorHints: [hint], details: [], directive_compliance: undefined });
const pass = () => ({ pass: true, repairHints: [], errorHints: [], details: [], directive_compliance: undefined });

beforeEach(() => { h.records.length = 0; h.draftVal = null; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline DRAFT: the field-merge guard', () => {
  it('a retry whose hint matches no draft field freezes nothing: the retry\'s own draft stands and no merge is logged', async () => {
    h.draftVal = [fail('zzz something unrecognised'), pass()];
    const gen = withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]);
    const result = await runTurnPipeline(frozenInput(), gen);
    expect(callsFor(gen, ' draft')).toHaveLength(2);
    expect(result.draft.statement).toBe(SPECIFIC_DRAFT.statement);
    expect(logs().some((l) => l.startsWith('[pipeline] Draft field-level merge'))).toBe(false);
  });

  it('a hint that targets one field does merge on the retry (the contrast case)', async () => {
    h.draftVal = [fail('my_claims are all abstract — be specific'), pass()];
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(ABSTRACT_DRAFT), JSON.stringify(SPECIFIC_DRAFT)]));
    expect(result.draft.statement).toBe(ABSTRACT_DRAFT.statement);
    expect(logs()).toContain('[pipeline] Draft field-level merge: froze statement, turn_symbols, commitment, position_update, regenerated claim_sketches');
  });

  it('the first attempt never merges, even when the outer retry brings field-targeting hints', async () => {
    h.draftVal = [pass()];
    const result = await runTurnPipeline(frozenInput({ repairHints: ['my_claims are all abstract — be specific'] } as Partial<TurnPipelineInput>), withDraftSeq([JSON.stringify(SPECIFIC_DRAFT)]));
    expect(result.draft.statement).toBe(SPECIFIC_DRAFT.statement);
    expect(logs().some((l) => l.startsWith('[pipeline] Draft field-level merge'))).toBe(false);
  });
});

describe('runTurnPipeline DRAFT: the directive-failure retry budget', () => {
  const PIN = { move: 'PIN', family: 'elicitation', targetDebater: 'accelerationist', responseField: 'pin_response', isTargeted: true };

  it('an unanswered PIN directive fails as a directive and gets 2 retries: 3 drafts, 2 repair records, the last kept', async () => {
    const d = JSON.stringify(SPECIFIC_DRAFT);
    const result = await runTurnPipeline(frozenInput({ pendingIntervention: PIN } as Partial<TurnPipelineInput>), withDraftSeq([d, d, d, d]));
    const drafts = result.stage_diagnostics.filter((x) => x.stage === 'draft') as Array<Record<string, unknown>>;
    expect(drafts).toHaveLength(3);
    expect(drafts.slice(0, 2).every((x) => x.validation_failed === true)).toBe(true);
    expect(drafts[2].validation_failed).toBeUndefined();
    const reps = h.records.filter((r) => r.type === 'turn.repair' && (r.data as { stage?: string }).stage === 'draft');
    expect(reps.map((r) => (r.data as { attempt: number }).attempt)).toEqual([0, 1]);
  });
});
