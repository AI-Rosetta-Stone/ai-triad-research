// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (CITE, characterization before the split): runTurnPipeline's Stage 4 CITE as it is on main, pinned before it moves out
// of runTurn.ts: the attempt loop (progress step captured once, the enter event, both call paths with the repair-hint suffix,
// the diagnostic and its retry trigger, validation and its retry budget, the repair event and log), the outer-retry hint filter,
// the weak-ref retry (which refs count as weak, the call, its diagnostic, replace / keep / drop), and the cite_quality event.
// The readability edit is mocked as a pass-through.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));
vi.mock('./readabilityEditPass.js', () => ({
  runReadabilityEditPass: vi.fn(async (statement: string) => ({ statement, editing_meta: { edited: false } })),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { TurnPipelineInput, StageGenerateFn, EnvelopeGenerateFn } from '../turnPipeline.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import { makeBaseInput as harnessBaseInput, makeGenerate, VALID_PLAN, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

type Calls = { mock: { calls: unknown[][] } };
type Diag = Record<string, unknown> & { stage: string };
type Result = Awaited<ReturnType<typeof runTurnPipeline>>;

const NODE = 'acc-beliefs-001';
const NODE2 = 'acc-desires-002';
const STRONG = 'Directly grounds the argument that proportionate regulation accelerates responsible deployment timelines';
const STRONG2 = 'Establishes the measurable compliance outcomes that differentiate risk-tiered frameworks from blanket prohibitions';
const ref = (node_id: string, relevance: string) => ({ node_id, relevance });
const cite = (refs: Array<{ node_id: string; relevance: string }>, extra: Record<string, unknown> = {}) => JSON.stringify({ taxonomy_refs: refs, policy_refs: [], ...extra });
const GOOD = cite([ref(NODE, STRONG)]);
const UNKNOWN = cite([ref('zz-unknown-9', STRONG)]);
const HINT = 'Unknown taxonomy node_id: zz-unknown-9. Use only nodes from your taxonomy context.';
const SUFFIX = (hints: string[]) => `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${hints.map((x) => '- ' + x).join('\n')}\nAddress these issues in your taxonomy references.`;

const makeInput = (overrides: Partial<TurnPipelineInput> = {}): TurnPipelineInput => harnessBaseInput({ availablePovNodeIds: [NODE, NODE2], ...overrides });

/** Answers the draft with SPECIFIC_DRAFT, each cite attempt with the next of `cites` (the last repeats), and the weak-ref retry with `retry`. */
function genWith(cites: string[], retry = cite([ref(NODE2, STRONG2)])): StageGenerateFn {
  const base = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: [NODE] })]]);
  let i = 0;
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' cite-retry')) return retry;
    if (label.endsWith(' cite')) return cites[Math.min(i++, cites.length - 1)];
    if (label.endsWith(' draft')) return JSON.stringify(SPECIFIC_DRAFT);
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const callsFor = (fn: unknown, suffix: string): unknown[][] => (fn as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
const diags = (r: Result, stage: string) => r.stage_diagnostics.filter((d) => d.stage === stage) as unknown as Diag[];
const recs = (type: string) => h.records.filter((r) => r.type === type);
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  h.records.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('CITE: one passing attempt (t/2277 pins)', () => {
  it('the call (label, cite model, cite temperature), the enter event, the progress step and the diagnostic', async () => {
    const gen = genWith([GOOD]);
    const onProgress = vi.fn();
    const r = await runTurnPipeline(makeInput(), gen, onProgress);
    const calls = callsFor(gen, ' cite');
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(1)).toEqual(['test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.cite_temperature }, 'Accelerationist cite']);
    expect(String(calls[0][0])).not.toContain('CITATION REPAIR HINTS');
    expect(recs('turn.stage').filter((x) => (x.data as Record<string, unknown>).stage === 'cite')).toEqual([{
      type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: 'Accelerationist entering CITE stage (attempt 0)', data: { stage: 'cite', action: 'enter', attempt: 0 },
    }]);
    const stepped = onProgress.mock.calls.filter((c) => c[2]);
    const i = stepped.findIndex((c) => c[0] === 'cite');
    expect(stepped[i][1]).toBe('Accelerationist is citing...');
    expect(stepped[i][2]).toEqual({ step: stepped[i - 1][2].step + 1, total: stepped[i - 1][2].total });
    const [d] = diags(r, 'cite');
    expect(d).toMatchObject({
      prompt: calls[0][0], raw_response: GOOD, model: 'test-model', temperature: DEFAULT_STAGE_TEMPERATURES.cite_temperature,
      parse_error: undefined, retry_trigger: 'initial', repair_hints_in: undefined, input_tokens: undefined, output_tokens: undefined,
      stage_validation: { pass: true, hints: [] },
    });
    expect(d.response_time_ms as number).toBeLessThan(60_000);
    expect(d).not.toHaveProperty('validation_failed');
    expect(r.cite).toMatchObject({ taxonomy_refs: [ref(NODE, STRONG)] });
  });

  it('a turn cite model is used for the call and the diagnostic', async () => {
    const gen = genWith([GOOD]);
    const r = await runTurnPipeline(makeInput({ citeModel: 'cite-m' } as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' cite')[0][1]).toBe('cite-m');
    expect(diags(r, 'cite')[0].model).toBe('cite-m');
  });
});

describe('CITE: validation and retries (t/2277 pins)', () => {
  it('an unknown node is an error: the attempt is marked, a repair event and log, and the retry carries the hint', async () => {
    const gen = genWith([UNKNOWN, GOOD]);
    const onProgress = vi.fn();
    const r = await runTurnPipeline(makeInput(), gen, onProgress);
    const calls = callsFor(gen, ' cite');
    expect(calls).toHaveLength(2);
    expect(String(calls[1][0]).endsWith(SUFFIX([HINT]))).toBe(true);
    const ds = diags(r, 'cite');
    expect(ds[0]).toMatchObject({ retry_trigger: 'initial', validation_failed: true, validation_errors: [HINT], stage_validation: { pass: false } });
    expect(ds[1]).toMatchObject({ retry_trigger: 'stage-retry', repair_hints_in: [HINT], stage_validation: { pass: true, hints: [] } });
    expect(ds[1]).not.toHaveProperty('validation_failed');
    expect(recs('turn.repair').filter((x) => (x.data as Record<string, unknown>).stage === 'cite')).toEqual([{
      type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: 'Accelerationist',
      message: 'CITE repair attempt 0: 1 error(s)', data: { stage: 'cite', attempt: 0, hints: [HINT] },
    }]);
    expect(logs()).toContain(`[pipeline] Cite validation errors (attempt 0), retrying: ${HINT}`);
    expect(recs('turn.stage').filter((x) => (x.data as Record<string, unknown>).stage === 'cite').map((x) => x.message)).toEqual([
      'Accelerationist entering CITE stage (attempt 0)', 'Accelerationist entering CITE stage (attempt 1)',
    ]);
    const citeProgress = onProgress.mock.calls.filter((c) => c[0] === 'cite');
    expect(citeProgress.map((c) => c[1])).toEqual(['Accelerationist is citing...', 'Accelerationist is citing (retry 1)...']);
    expect(citeProgress[1][2]).toEqual(citeProgress[0][2]);
    expect(r.cite).toMatchObject({ taxonomy_refs: [ref(NODE, STRONG)] });
  });

  it('errors on every attempt: four attempts (the budget), the last unmarked, and its cite is kept', async () => {
    const gen = genWith([UNKNOWN]);
    const r = await runTurnPipeline(makeInput(), gen);
    expect(callsFor(gen, ' cite')).toHaveLength(4);
    const ds = diags(r, 'cite');
    expect(ds.slice(0, 3).every((d) => d.validation_failed === true)).toBe(true);
    expect(ds[3]).not.toHaveProperty('validation_failed');
    expect(r.cite).toMatchObject({ taxonomy_refs: [ref('zz-unknown-9', STRONG)] });
  });

  it('an outer retry: one attempt only, triggered as a re-run, starting from the cite-shaped repair hints only', async () => {
    const hints = ['Unknown taxonomy node acc-x', 'Statement too abstract', 'taxonomy_refs relevance is filler'];
    const gen = genWith([UNKNOWN]);
    const r = await runTurnPipeline(makeInput({ repairHints: hints }), gen);
    const calls = callsFor(gen, ' cite');
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0]).endsWith(SUFFIX(['Unknown taxonomy node acc-x', 'taxonomy_refs relevance is filler']))).toBe(true);
    expect(diags(r, 'cite')[0]).toMatchObject({ retry_trigger: 'orchestration-rerun', repair_hints_in: ['Unknown taxonomy node acc-x', 'taxonomy_refs relevance is filler'] });
    expect(diags(r, 'cite')[0]).not.toHaveProperty('validation_failed');
  });

  it('envelope path: the hints go into the envelope, and the diagnostic carries the token usage', async () => {
    const gen = genWith([UNKNOWN, GOOD]);
    const seen: Array<{ v: string; model: string; options: unknown }> = [];
    const envGen = vi.fn(async (req: { envelope: { layer4_variable: string }; model: string; options: unknown }, label: string) => {
      if (label.endsWith(' cite')) seen.push({ v: req.envelope.layer4_variable, model: req.model, options: req.options });
      const text = await (gen as unknown as (...a: unknown[]) => Promise<string>)('', req.model, req.options, label);
      return { text, usage: { inputTokens: 7, outputTokens: 3 } };
    }) as unknown as EnvelopeGenerateFn;
    const r = await runTurnPipeline(makeInput(), gen, undefined, envGen);
    expect(seen).toHaveLength(2);
    expect(seen[0].v.endsWith('CITATION REPAIR HINTS')).toBe(false);
    expect(seen[1].v.endsWith(SUFFIX([HINT]))).toBe(true);
    expect(seen[1]).toMatchObject({ model: 'test-model', options: { temperature: DEFAULT_STAGE_TEMPERATURES.cite_temperature } });
    expect(diags(r, 'cite')[1]).toMatchObject({ input_tokens: 7, output_tokens: 3 });
  });
});

describe('CITE: the weak-ref retry (t/2277 pins)', () => {
  it('a short relevance is weak: logged, progress at CITE\'s step, the retry call and diagnostic; weak refs are replaced, strong kept', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, 'relevant here')])], cite([ref(NODE2, STRONG2)]));
    const onProgress = vi.fn();
    const r = await runTurnPipeline(makeInput(), gen, onProgress);
    expect(logs()).toContain(`[pipeline] 1 weak taxonomy_refs detected, running cite retry for: ${NODE2}`);
    const citeProgress = onProgress.mock.calls.filter((c) => c[0] === 'cite');
    expect(citeProgress[1][1]).toBe('Accelerationist is strengthening refs...');
    expect(citeProgress[1][2]).toEqual(citeProgress[0][2]);
    const rc = callsFor(gen, ' cite-retry');
    expect(rc).toHaveLength(1);
    expect(rc[0].slice(1)).toEqual(['test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.cite_temperature }, 'Accelerationist cite-retry']);
    expect(String(rc[0][0])).toContain(NODE2);
    expect(String(rc[0][0])).toContain('relevant here');
    const last = diags(r, 'cite').at(-1)!;
    expect(last).toMatchObject({ prompt: rc[0][0], model: 'test-model', parse_error: undefined });
    expect(last.response_time_ms as number).toBeLessThan(60_000);
    expect(r.cite.taxonomy_refs).toEqual([ref(NODE, STRONG), ref(NODE2, STRONG2)]);
  });

  it('a weak ref the retry does not return is dropped', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, 'x')])], cite([]));
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.cite.taxonomy_refs).toEqual([ref(NODE, STRONG)]);
  });

  it('a long but filler relevance is weak too', async () => {
    const filler = 'This is relevant to the argument and it is related to the point being made here';
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, filler)])]);
    await runTurnPipeline(makeInput(), gen);
    expect(callsFor(gen, ' cite-retry')).toHaveLength(1);
  });

  it('no weak refs: no retry', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, STRONG2)])]);
    await runTurnPipeline(makeInput(), gen);
    expect(callsFor(gen, ' cite-retry')).toEqual([]);
  });

  it('an unparseable retry reply keeps the cite as it was', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, 'short')])], 'not json');
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.cite.taxonomy_refs).toEqual([ref(NODE, STRONG), ref(NODE2, 'short')]);
    expect(String(diags(r, 'cite').at(-1)!.parse_error)).toMatch(/^cite stage parse error: /);
  });

  it('a retry reply with no taxonomy_refs keeps the cite as it was', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, 'short')])], JSON.stringify({ policy_refs: [] }));
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.cite.taxonomy_refs).toEqual([ref(NODE, STRONG), ref(NODE2, 'short')]);
  });
});

describe('CITE: second-round pins from the gate (t/2277)', () => {
  it('envelope path: a first attempt with no hints gets no repair-hints block at all', async () => {
    const gen = genWith([GOOD]);
    const seen: string[] = [];
    const envGen = vi.fn(async (req: { envelope: { layer4_variable: string }; model: string; options: unknown }, label: string) => {
      if (label.endsWith(' cite')) seen.push(req.envelope.layer4_variable);
      const text = await (gen as unknown as (...a: unknown[]) => Promise<string>)('', req.model, req.options, label);
      return { text, usage: undefined };
    }) as unknown as EnvelopeGenerateFn;
    await runTurnPipeline(makeInput(), gen, undefined, envGen);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain('CITATION REPAIR HINTS');
  });

  it('an unparseable cite reply is a cite-stage parse error on its diagnostic', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(['not json']));
    expect(String(diags(r, 'cite')[0].parse_error)).toMatch(/^cite stage parse error: /);
  });

  it('a relevance of exactly 40 characters that is not filler is not weak; 39 is', async () => {
    const forty = 'Proportionate regulation accelerates AIs';
    expect(forty.length).toBe(40);
    const g40 = genWith([cite([ref(NODE, STRONG), ref(NODE2, forty)])]);
    await runTurnPipeline(makeInput(), g40);
    expect(callsFor(g40, ' cite-retry')).toEqual([]);
    const g39 = genWith([cite([ref(NODE, STRONG), ref(NODE2, forty.slice(0, 39))])]);
    await runTurnPipeline(makeInput(), g39);
    expect(callsFor(g39, ' cite-retry')).toHaveLength(1);
  });
});

describe('CITE: seam pins from the #7893 review (Quality p/375#159)', () => {
  // The plan JSON reaches the cite prompt as its planned-moves block (extractCitePlanContext): VALID_PLAN's move and the plan target.
  const PLANNED = `Planned moves: ASSERT → safetyist\nTarget nodes: ${NODE}`;

  it('the cite prompt carries the plan JSON (prompt path)', async () => {
    const gen = genWith([GOOD]);
    await runTurnPipeline(makeInput(), gen);
    expect(String(callsFor(gen, ' cite')[0][0])).toContain(PLANNED);
  });

  it('the cite envelope carries the plan JSON (envelope path)', async () => {
    const gen = genWith([GOOD]);
    const seen: string[] = [];
    const envGen = vi.fn(async (req: { envelope: Record<string, unknown>; model: string; options: unknown }, label: string) => {
      if (label.endsWith(' cite')) seen.push(Object.values(req.envelope).filter((v) => typeof v === 'string').join('\n'));
      const text = await (gen as unknown as (...a: unknown[]) => Promise<string>)('', req.model, req.options, label);
      return { text, usage: undefined };
    }) as unknown as EnvelopeGenerateFn;
    await runTurnPipeline(makeInput(), gen, undefined, envGen);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(PLANNED);
  });

  it('a cite that omits a plan target gets the target-nodes warning on its diagnostic, which alone does not retry', async () => {
    const gen = genWith([cite([ref(NODE2, STRONG2)])]); // the plan targets NODE; this cite names only NODE2
    const r = await runTurnPipeline(makeInput(), gen);
    const warning = `Planned target_nodes missing from taxonomy_refs: ${NODE}. The plan committed to engaging these nodes.`;
    expect(diags(r, 'cite')[0].stage_validation).toEqual({ pass: true, hints: [warning] });
    expect(callsFor(gen, ' cite')).toHaveLength(1);
  });

  it('with an error as well, the retry carries only the error, not the target-nodes warning', async () => {
    const gen = genWith([cite([ref('zz-unknown-9', STRONG)]), GOOD]);
    await runTurnPipeline(makeInput(), gen);
    const retryPrompt = String(callsFor(gen, ' cite')[1][0]);
    expect(retryPrompt.endsWith(SUFFIX([HINT]))).toBe(true);
    expect(retryPrompt).not.toContain('Planned target_nodes missing');
  });
});

describe('CITE: the cite_quality event (t/2277 pins)', () => {
  it('counts refs, novel refs (not in priorRefs), filler refs, and the weak refs strengthened', async () => {
    const gen = genWith([cite([ref(NODE, STRONG), ref(NODE2, 'short')])], cite([ref(NODE2, 'relevant')]));
    await runTurnPipeline(makeInput({ priorRefs: [NODE] }), gen);
    expect(recs('turn.cite_quality')).toEqual([{
      type: 'turn.cite_quality', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: 'Cite quality: 2 refs, 1 novel, 1 filler',
      data: { refs_count: 2, novel_refs: 1, filler_strengthened: 1, filler_dropped: 1 },
    }]);
  });

  it('a cite with no taxonomy_refs records no quality event', async () => {
    const gen = genWith([JSON.stringify({ policy_refs: [] })]);
    await runTurnPipeline(makeInput(), gen);
    expect(recs('turn.cite_quality')).toEqual([]);
  });
});
