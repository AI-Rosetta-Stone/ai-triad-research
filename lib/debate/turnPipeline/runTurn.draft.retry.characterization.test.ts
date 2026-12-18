// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (TL changes-requested on #7851, p/374#285): pins for the DRAFT retry paths that #7851 restructures, written against the
// ORIGINAL code on main, one per mutant that survived Quality's hand-mutation review (p/375#144):
// - the micro-fix progress event reports under DRAFT's own step;
// - each of the three micro-fix passes, when it ends the stage, ends it: no further pass, no repair record, no second draft;
// - an outer retry's DRAFT budget is 1 inner retry (2 attempts), even for a directive failure, which otherwise gets 2;
// - `validation_failed` goes on the attempt's DRAFT diagnostic, not on a micro-fix diagnostic pushed after it;
// - the PLAN->DRAFT move check records a divergence that is only a missing move, and one that is only an added move;
// - prose salvage needs a raw reply over 100 characters (100 is not salvaged).
// The two 'CORRECTIONS REQUIRED' checks are not pinned: every repair block reads 'MANDATORY CORRECTION', so they are equivalent
// (TL ruling p/374#266). The stage validator and the micro-fix passes are real except where a test forces a result.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  draftVal: null as null | Array<Record<string, unknown>>,
  micro: {} as Record<string, { applied: boolean; shouldBreak: boolean; pushDiag?: boolean }>,
  microCalls: [] as string[],
}));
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
vi.mock('./microFix.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./microFix.js')>();
  const forced = (name: 'trySpecificityMicroFix' | 'tryInterventionMicroFix' | 'tryDirectiveMicroFix') => async (...a: unknown[]) => {
    h.microCalls.push(name);
    const f = h.micro[name];
    if (!f) return (actual[name] as (...x: unknown[]) => unknown)(...a);
    if (f.pushDiag) (a[2] as Array<Record<string, unknown>>).push({ stage: 'micro-fix', prompt: name, raw_response: '{}', model: 'test-model', temperature: 0, response_time_ms: 0, work_product: {} });
    return { applied: f.applied, shouldBreak: f.shouldBreak };
  };
  return { ...actual, trySpecificityMicroFix: forced('trySpecificityMicroFix'), tryInterventionMicroFix: forced('tryInterventionMicroFix'), tryDirectiveMicroFix: forced('tryDirectiveMicroFix') };
});

import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn, TurnPipelineInput } from '../turnPipeline.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
function withDraftSeq(seq: string[]): StageGenerateFn {
  const base = makeGenerate();
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft') && seq.length) return seq.length > 1 ? seq.shift() as string : seq[0];
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const frozenInput = (o: Partial<TurnPipelineInput> = {}) => makeBaseInput({ frozenBrief: VALID_BRIEF, frozenPlan: VALID_PLAN, ...o } as unknown as Partial<TurnPipelineInput>);
const fail = (hint: string, failedDimension?: string) => ({ pass: false, repairHints: [hint], errorHints: [hint], details: [], directive_compliance: undefined, ...(failedDimension ? { failedDimension } : {}) });
const pass = () => ({ pass: true, repairHints: [], errorHints: [], details: [], directive_compliance: undefined });
const drafts = (r: Awaited<ReturnType<typeof runTurnPipeline>>) => r.stage_diagnostics.filter((d) => d.stage === 'draft') as Array<Record<string, unknown>>;
const repairRecords = () => h.records.filter((r) => r.type === 'turn.repair' && String(r.message).startsWith('DRAFT repair attempt'));
const DRAFT = JSON.stringify(SPECIFIC_DRAFT);

beforeEach(() => {
  h.records.length = 0; h.draftVal = null; h.micro = {}; h.microCalls.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runTurnPipeline DRAFT retry paths (pins before #7851)', () => {
  it('the micro-fix progress event reports under DRAFT\'s own step, without advancing it', async () => {
    h.draftVal = [fail('be more specific'), pass()];
    const onProgress = vi.fn();
    await runTurnPipeline(frozenInput(), withDraftSeq([DRAFT, DRAFT]), onProgress);
    const draftStep = (onProgress.mock.calls.find((c) => c[0] === 'draft') as unknown[])[2] as { step: number; total: number };
    expect(onProgress).toHaveBeenCalledWith('micro-fix', 'Accelerationist refining...', { step: draftStep.step, total: draftStep.total });
    const postDraft = (onProgress.mock.calls.find((c) => c[0] === 'postDraft') as unknown[])[2] as { step: number };
    expect(postDraft.step).toBe(draftStep.step + 1);
  });

  for (const [name, later] of [
    ['trySpecificityMicroFix', ['tryInterventionMicroFix', 'tryDirectiveMicroFix']],
    ['tryInterventionMicroFix', ['tryDirectiveMicroFix']],
    ['tryDirectiveMicroFix', []],
  ] as const) {
    it(`${name} ending the stage ends it: no later pass, no repair record, no second draft`, async () => {
      h.draftVal = [fail('be more specific'), pass()];
      h.micro[name] = { applied: true, shouldBreak: true };
      const gen = withDraftSeq([DRAFT, DRAFT]);
      const result = await runTurnPipeline(frozenInput(), gen);
      expect(callsFor(gen, ' draft')).toHaveLength(1);
      for (const l of later) expect(h.microCalls).not.toContain(l);
      expect(repairRecords()).toEqual([]);
      expect(drafts(result)[0].validation_failed).toBeUndefined();
    });
  }

  it('an outer retry gets 1 inner DRAFT retry (2 attempts) even for a directive failure', async () => {
    h.draftVal = [fail('answer the directive', 'directive'), fail('answer the directive', 'directive'), fail('answer the directive', 'directive')];
    const gen = withDraftSeq([DRAFT, DRAFT, DRAFT]);
    const result = await runTurnPipeline(frozenInput({ repairHints: ['the statement is too abstract'] } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' draft')).toHaveLength(2);
    expect(drafts(result).map((d) => d.retry_trigger)).toEqual(['orchestration-rerun', 'stage-retry']);
  });

  it('validation_failed goes on the attempt\'s DRAFT diagnostic, not on a micro-fix diagnostic pushed after it', async () => {
    h.draftVal = [fail('be more specific'), pass()];
    h.micro.trySpecificityMicroFix = { applied: true, shouldBreak: false, pushDiag: true };
    const result = await runTurnPipeline(frozenInput(), withDraftSeq([DRAFT, DRAFT]));
    const diags = result.stage_diagnostics as Array<Record<string, unknown>>;
    const firstDraft = diags.findIndex((d) => d.stage === 'draft');
    const microAfter = diags.findIndex((d, i) => i > firstDraft && d.stage === 'micro-fix');
    expect(microAfter).toBeGreaterThan(firstDraft);
    expect(diags[firstDraft].validation_failed).toBe(true);
    expect(diags[firstDraft].validation_errors).toEqual(['be more specific']);
    expect(diags[microAfter].validation_failed).toBeUndefined();
  });

  it('the move check records a divergence that is only a missing move, and one that is only an added move', async () => {
    const plan2 = { ...VALID_PLAN, planned_moves: [{ move: 'ASSERT', target: 'safetyist', detail: 'a' }, { move: 'CONCEDE', target: 'safetyist', detail: 'c' }] };
    h.draftVal = [pass()];
    const missingOnly = await runTurnPipeline(frozenInput({ frozenPlan: plan2 } as unknown as Partial<TurnPipelineInput>), withDraftSeq([DRAFT]));
    // Move names are normalised by resolveMoveName (ASSERT reads as EXTEND), so the pin is on which list is empty.
    const mc1 = drafts(missingOnly).at(-1)?.move_consistency as { missing: string[]; added: string[] };
    expect(mc1.missing).toHaveLength(1);
    expect(mc1.added).toEqual([]);
    h.draftVal = [pass()];
    const extra = { ...SPECIFIC_DRAFT, move_types: [{ move: 'ASSERT', target: 'safetyist', detail: 'a' }, { move: 'CONCEDE', target: 'safetyist', detail: 'c' }] };
    const addedOnly = await runTurnPipeline(frozenInput(), withDraftSeq([JSON.stringify(extra)]));
    const mc2 = drafts(addedOnly).at(-1)?.move_consistency as { missing: string[]; added: string[] };
    expect(mc2.missing).toEqual([]);
    expect(mc2.added).toHaveLength(1);
  });

  it('prose salvage needs a raw reply over 100 characters: exactly 100 is not salvaged, 101 is', async () => {
    const prose100 = 'P'.repeat(100);
    h.draftVal = [pass(), pass()];
    const at100 = await runTurnPipeline(frozenInput(), withDraftSeq([prose100, DRAFT]));
    expect((drafts(at100)[0].work_product as { statement?: string }).statement).toBeUndefined();
    expect(logs().some((l) => l.includes('salvaged'))).toBe(false);
    h.draftVal = [pass(), pass()];
    const at101 = await runTurnPipeline(frozenInput(), withDraftSeq([`${prose100}P`, DRAFT]));
    expect((drafts(at101)[0].work_product as { statement?: string }).statement).toBe(`${prose100}P`);
  });
});
