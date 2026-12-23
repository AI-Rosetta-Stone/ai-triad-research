// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (PRE-CHECK, characterization before the split): runTurnPipeline's Stage 3.5 DRAFT QUALITY PRE-CHECK as it is on main,
// pinned before it moves out of runTurn.ts: when it runs, the check call and its diagnostic, the gate (engages default,
// topic alignment and the topic-scope repair hint), the recorded quality_gate event, the quality retry on both call paths
// (prompt and envelope: repair block, citation bank, diagnostic, the replaced draft), the post-repair re-check and its
// outcome (fixed / partial / unchanged), and the two failure paths. The readability edit is mocked as a pass-through so the
// checked statement is the drafted one.

import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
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
import { draftQualityCheckPrompt, offScopeRepairHint, classifyOffScopeDrift } from '../prompts.js';
import { buildRepairBlock } from './microFix.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import { makeBaseInput as harnessBaseInput, makeGenerate, VALID_PLAN, SPECIFIC_DRAFT } from './__tests__/testHarness.js';
import type { SourceEvidenceIndex } from '../evidenceFromSummaries.js';

type Calls = { mock: { calls: unknown[][] } };
type Diag = Record<string, unknown> & { stage: string };
type Result = Awaited<ReturnType<typeof runTurnPipeline>>;

const NODE = 'acc-beliefs-001';
const STMT = SPECIFIC_DRAFT.statement;
const RETRY_STMT = 'Risk-tiered rules cut compliance cost by 30% in the 2024 EU pilot.\n\nBlanket bans showed no such gain.';
const PASS = JSON.stringify({ grounded: true, falsifiable: true, engages: true, weaknesses: [] });
const qc = (o: Record<string, unknown>) => JSON.stringify({ weaknesses: [], ...o });

/** Pre-check on: a check model, the check not skipped, an opponent statement to engage. */
const makeInput = (overrides: Partial<TurnPipelineInput> = {}): TurnPipelineInput => harnessBaseInput({
  availablePovNodeIds: [NODE, 'acc-desires-002'], skipPreCheck: false, preCheckModel: 'qc-model',
  lastOpponentStatement: 'Safetyist: pause everything.', ...overrides,
});

/** Answers the draft with SPECIFIC_DRAFT, the quality retry with RETRY_STMT, and the two checks with `check` / `recheck`. */
function genWith(check: string | (() => string), recheck: string | (() => string) = PASS, retry = JSON.stringify({ ...SPECIFIC_DRAFT, statement: RETRY_STMT })): StageGenerateFn {
  const base = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: [NODE] })]]);
  const val = (v: string | (() => string)) => (typeof v === 'function' ? v() : v);
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft-quality-check')) return val(check);
    if (label.endsWith(' draft-quality-recheck')) return val(recheck);
    if (label.endsWith(' draft (quality retry)')) return retry;
    if (label.endsWith(' draft')) return JSON.stringify(SPECIFIC_DRAFT);
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const callsFor = (fn: unknown, suffix: string): unknown[][] => (fn as Calls).mock.calls.filter((c) => String(c[c.length === 2 ? 1 : 3]).endsWith(suffix));
const diags = (r: Result, stage: string) => r.stage_diagnostics.filter((d) => d.stage === stage) as unknown as Diag[];
const recs = (type: string) => h.records.filter((r) => r.type === type);
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const warns = (): string[] => (console.warn as unknown as Calls).mock.calls.map((c) => String(c[0]));
const checkPrompt = (statement: string) => draftQualityCheckPrompt(statement, 'Safetyist: pause everything.', 'Accelerationist', 'accelerationist', 'argumentation', 3, VALID_PLAN.planned_moves);

beforeEach(() => {
  h.records.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('PRE-CHECK: when it runs (t/2277 pins)', () => {
  it('runs when on: progress step, the check call (prompt, check model, temperature 0.1, label) and its diagnostic', async () => {
    const gen = genWith(PASS);
    const onProgress = vi.fn();
    const r = await runTurnPipeline(makeInput(), gen, onProgress);
    expect(callsFor(gen, ' draft-quality-check')).toEqual([[checkPrompt(STMT), 'qc-model', { temperature: 0.1 }, 'Accelerationist draft-quality-check']]);
    const stepped = onProgress.mock.calls.filter((c) => c[2]);
    const i = stepped.findIndex((c) => c[0] === 'draft_quality');
    expect(stepped[i][1]).toBe('Accelerationist is quality-checking draft...');
    expect(stepped[i][2]).toEqual({ step: stepped[i - 1][2].step + 1, total: 7 });
    const [d] = diags(r, 'draft_quality');
    expect(d).toEqual({
      stage: 'draft_quality', prompt: checkPrompt(STMT), raw_response: PASS, model: 'qc-model', temperature: 0.1,
      response_time_ms: expect.any(Number), work_product: { grounded: true, falsifiable: true, engages: true, weaknesses: [] },
      prompt_component_chars: expect.any(Object),
    });
  });

  it.each([
    ['skipPreCheck', { skipPreCheck: true }],
    ['no check model', { preCheckModel: undefined }],
    ['an orchestration re-run', { repairHints: ['some hint'] }],
  ] as const)('does not run with %s', async (_n, o) => {
    const gen = genWith(PASS);
    const r = await runTurnPipeline(makeInput(o as Partial<TurnPipelineInput>), gen);
    expect(callsFor(gen, ' draft-quality-check')).toEqual([]);
    expect(diags(r, 'draft_quality')).toEqual([]);
    expect(r.qualityGateResult).toBeUndefined();
    expect(r.topicAlignmentResult).toBeUndefined();
  });

  it('a separate pre-check generator gets the check; without one, the main generator does (t/317)', async () => {
    const gen = genWith('should not be called');
    const pre = vi.fn(async () => PASS) as unknown as StageGenerateFn;
    await runTurnPipeline(makeInput(), gen, undefined, undefined, pre);
    expect(callsFor(gen, ' draft-quality-check')).toEqual([]);
    expect((pre as unknown as Calls).mock.calls).toHaveLength(1);
  });
});

describe('PRE-CHECK: the round in the check prompts (t/2575)', () => {
  const promptWithRound = (statement: string, round: number) => draftQualityCheckPrompt(statement, 'Safetyist: pause everything.', 'Accelerationist', 'accelerationist', 'argumentation', round, VALID_PLAN.planned_moves);

  it('the check prompt shows the round the caller passes', async () => {
    const gen = genWith(PASS);
    await runTurnPipeline(makeInput({ round: 5 }), gen);
    const [call] = callsFor(gen, ' draft-quality-check');
    expect(call[0]).toBe(promptWithRound(STMT, 5));
    expect(String(call[0])).toContain('Round: 5');
  });

  it('a caller that passes no round gets round 3 (UNKNOWN_ROUND_DEFAULT)', async () => {
    const gen = genWith(PASS);
    await runTurnPipeline(makeInput(), gen);
    expect(String(callsFor(gen, ' draft-quality-check')[0][0])).toContain('Round: 3');
  });

  it('the post-repair re-check shows the same round', async () => {
    const gen = genWith(qc({ grounded: false, falsifiable: true, engages: true, weaknesses: ['Vague claim'] }), PASS);
    await runTurnPipeline(makeInput({ round: 4 }), gen);
    const [call] = callsFor(gen, ' draft-quality-recheck');
    expect(String(call[0])).toContain('Round: 4');
    expect(call[0]).toBe(promptWithRound(RETRY_STMT, 4));
  });
});

describe('PRE-CHECK: the gate (t/2277 pins)', () => {
  it('all pass: no retry, the gate and topic results, and an info quality_gate event', async () => {
    const gen = genWith(PASS);
    const r = await runTurnPipeline(makeInput(), gen);
    const gate = { grounded: true, falsifiable: true, engages: true, topic_aligned: true, pass: true, weaknesses: [] };
    expect(r.qualityGateResult).toEqual({ pre_repair: gate });
    expect(r.topicAlignmentResult).toEqual({ topic_aligned: true, repaired: false, draft_attempt: 1 });
    expect(recs('turn.quality_gate')).toEqual([{
      type: 'turn.quality_gate', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: 'Draft quality gate passed', data: { ...gate, triggered_regen: false },
    }]);
    expect(callsFor(gen, ' draft (quality retry)')).toEqual([]);
  });

  it('engages and topic_aligned missing count as passing', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(qc({ grounded: true, falsifiable: true })));
    expect(r.qualityGateResult?.pre_repair).toMatchObject({ engages: true, topic_aligned: true, pass: true });
  });

  it('a failing check with no weaknesses records a WARN event but does not retry', async () => {
    const gen = genWith(qc({ grounded: false, falsifiable: true, engages: true }));
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.qualityGateResult).toEqual({ pre_repair: { grounded: false, falsifiable: true, engages: true, topic_aligned: true, pass: false, weaknesses: [] } });
    expect(r.topicAlignmentResult).toEqual({ topic_aligned: true, repaired: false, draft_attempt: 1 });
    expect(recs('turn.quality_gate')[0]).toMatchObject({ level: 'warn', message: 'Draft quality gate failed', data: { triggered_regen: false } });
    expect(callsFor(gen, ' draft (quality retry)')).toEqual([]);
  });

  it.each([['grounded', { grounded: false, falsifiable: true, engages: true }], ['falsifiable', { grounded: true, falsifiable: false, engages: true }], ['engages', { grounded: true, falsifiable: true, engages: false }]] as const)(
    'failing %s alone fails the gate', async (_n, o) => {
      const r = await runTurnPipeline(makeInput(), genWith(qc(o)));
      expect(r.qualityGateResult?.pre_repair.pass).toBe(false);
    });

  it('off-topic with a topic scope: the scope repair hint joins the weaknesses and triggers the retry', async () => {
    const scope = {
      core_proposition: 'AI will displace jobs', relevant_disciplines: ['economics'], on_scope_evidence: [], key_tensions: [], off_scope_topics: ['bioweapons'],
      drift_signatures: [], example_ceiling: 'job losses in one sector', risk_level: 'moderate', domain: 'labour markets', product_type: null,
      time_horizon: null, excluded_scenarios: [], explicit_qualifiers: [],
    } as unknown as NonNullable<TurnPipelineInput['topicScope']>;
    const weak = ['Cites catastrophic extinction risk'];
    const gen = genWith(qc({ grounded: true, falsifiable: true, engages: true, topic_aligned: false, weaknesses: weak }));
    const r = await runTurnPipeline(makeInput({ topicScope: scope }), gen);
    const hint = offScopeRepairHint(classifyOffScopeDrift(weak, scope), scope);
    expect(r.qualityGateResult?.pre_repair).toEqual({ grounded: true, falsifiable: true, engages: true, topic_aligned: false, pass: false, weaknesses: [...weak, hint] });
    expect(callsFor(gen, ' draft (quality retry)')).toHaveLength(1);
  });

  it('off-topic with no scope and no weaknesses: no hint, no retry, topic result unrepaired', async () => {
    const gen = genWith(qc({ grounded: true, falsifiable: true, engages: true, topic_aligned: false }));
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.qualityGateResult?.pre_repair.weaknesses).toEqual([]);
    expect(r.topicAlignmentResult).toEqual({ topic_aligned: false, repaired: false, draft_attempt: 1 });
    expect(callsFor(gen, ' draft (quality retry)')).toEqual([]);
  });
});

describe('PRE-CHECK: the quality retry (t/2277 pins)', () => {
  const FAIL = qc({ grounded: false, falsifiable: true, engages: true, weaknesses: ['too vague', 'no numbers'] });

  it('prompt path: the retry carries the repair block, logs, replaces the draft, and records its diagnostic', async () => {
    const gen = genWith(FAIL);
    const r = await runTurnPipeline(makeInput(), gen);
    const calls = callsFor(gen, ' draft (quality retry)');
    expect(calls).toHaveLength(1);
    const [prompt, model, opts, label] = calls[0] as [string, string, unknown, string];
    const block = buildRepairBlock(['too vague', 'no numbers'], BUILTIN_AI_CONTEXT, STMT);
    expect(block.length).toBeGreaterThan(0);
    expect(prompt).toContain(`${block}\nRespond ONLY with a JSON`);
    expect([model, opts, label]).toEqual(['test-model', { temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature }, 'Accelerationist draft (quality retry)']);
    expect(logs()).toContain('[pipeline] Draft quality pre-check failed: too vague; no numbers');
    expect(logs()).toContain('[pipeline] Draft quality retry produced new draft');
    expect(r.draft.statement).toBe(RETRY_STMT);
    expect(r.draft._provenance ?? (r.draft as Record<string, unknown>).provenance).toBeDefined();
    const retryDiag = diags(r, 'draft').at(-1)!;
    expect(retryDiag).toMatchObject({ prompt, model: 'test-model', temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature, response_time_ms: expect.any(Number), parse_error: undefined, input_tokens: undefined, output_tokens: undefined });
    expect((retryDiag.work_product as Record<string, unknown>).statement).toBe(RETRY_STMT);
    expect(String(callsFor(gen, ' cite')[0][0])).toContain(RETRY_STMT.split('\n')[0]);
  });

  it('the retry prompt carries the citation bank when there is one', async () => {
    const index = { [NODE]: { facts: [{ claim: 'Training compute doubled every six months', label: 'F', doc_id: 'alpha-report-2024', specificity: 'precise' }], keyPoints: [] } } as unknown as SourceEvidenceIndex;
    const gen = genWith(FAIL);
    await runTurnPipeline(makeInput({ sourceEvidenceIndex: index, docTitles: { 'alpha-report-2024': 'Alpha Report' } as TurnPipelineInput['docTitles'] }), gen);
    const prompt = String(callsFor(gen, ' draft (quality retry)')[0][0]);
    const draftPrompt = String(callsFor(gen, ' draft')[0][0]);
    const bankStart = draftPrompt.indexOf('CITATION RULES:');
    expect(bankStart).toBeGreaterThan(-1);
    expect(prompt).toMatch(/CITATION RULES:[\s\S]*\n\nRespond ONLY with a JSON/);
  });

  it('an unusable retry reply keeps the first draft and logs no new draft', async () => {
    const gen = genWith(FAIL, PASS, 'not json at all');
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.draft.statement).toBe(STMT);
    expect(logs()).not.toContain('[pipeline] Draft quality retry produced new draft');
    expect(diags(r, 'draft').at(-1)!.parse_error).toBeTruthy();
  });

  it('envelope path: the envelope carries the repair block, the diagnostic its token usage', async () => {
    const gen = genWith(FAIL);
    const envCalls: Array<{ req: { envelope: { layer4_variable: string }; model: string; options: unknown }; label: string }> = [];
    const envGen = vi.fn(async (req: { envelope: { layer4_variable: string }; model: string; options: unknown }, label: string) => {
      envCalls.push({ req: JSON.parse(JSON.stringify(req)), label });
      const text = await (gen as unknown as (...a: unknown[]) => Promise<string>)('', req.model, req.options, label);
      return { text, usage: { inputTokens: 111, outputTokens: 22 } };
    }) as unknown as EnvelopeGenerateFn;
    const r = await runTurnPipeline(makeInput(), gen, undefined, envGen);
    const q = envCalls.filter((c) => c.label === 'Accelerationist draft (quality retry)');
    expect(q).toHaveLength(1);
    expect(q[0].req.model).toBe('test-model');
    expect(q[0].req.options).toEqual({ temperature: DEFAULT_STAGE_TEMPERATURES.draft_temperature });
    expect(q[0].req.envelope.layer4_variable).toContain(`${buildRepairBlock(['too vague', 'no numbers'], BUILTIN_AI_CONTEXT, STMT)}\nRespond ONLY with a JSON`);
    const retryDiag = diags(r, 'draft').at(-1)!;
    expect(retryDiag).toMatchObject({ input_tokens: 111, output_tokens: 22 });
    expect(r.draft.statement).toBe(RETRY_STMT);
  });
});

describe('PRE-CHECK: the post-repair re-check (t/2277 pins)', () => {
  const FAIL1 = qc({ grounded: false, falsifiable: false, engages: false, topic_aligned: true, weaknesses: ['w1'] }); // 1 of 4 passes

  it('fixed: the re-check call and diagnostic, both gates, the topic result, and an info repair event', async () => {
    const gen = genWith(FAIL1, PASS);
    const r = await runTurnPipeline(makeInput(), gen);
    expect(callsFor(gen, ' draft-quality-recheck')).toEqual([[checkPrompt(RETRY_STMT), 'qc-model', { temperature: 0.1 }, 'Accelerationist draft-quality-recheck']]);
    const ds = diags(r, 'draft_quality');
    expect(ds).toHaveLength(2);
    expect(ds[1]).toMatchObject({ prompt: checkPrompt(RETRY_STMT), raw_response: PASS, model: 'qc-model', temperature: 0.1, response_time_ms: expect.any(Number) });
    const pre = { grounded: false, falsifiable: false, engages: false, topic_aligned: true, pass: false, weaknesses: ['w1'] };
    const post = { grounded: true, falsifiable: true, engages: true, topic_aligned: true, pass: true, weaknesses: [] };
    expect(r.qualityGateResult).toEqual({ pre_repair: pre, post_repair: post, repair_outcome: 'fixed' });
    expect(r.topicAlignmentResult).toEqual({ topic_aligned: true, repaired: true, draft_attempt: 2 });
    expect(recs('turn.quality_gate_repair')).toEqual([{
      type: 'turn.quality_gate_repair', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: 'Post-repair quality gate: fixed', data: { repair_outcome: 'fixed', pre, post },
    }]);
  });

  it('partial: more checks pass than before, but not all; a WARN event', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL1, qc({ grounded: true, falsifiable: false, engages: false, topic_aligned: true })));
    expect(r.qualityGateResult?.repair_outcome).toBe('partial');
    expect(recs('turn.quality_gate_repair')[0]).toMatchObject({ level: 'warn', message: 'Post-repair quality gate: partial' });
  });

  it('unchanged: the same number pass', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL1, qc({ grounded: true, falsifiable: false, engages: false, topic_aligned: false })));
    expect(r.qualityGateResult?.repair_outcome).toBe('unchanged');
    expect(r.qualityGateResult?.post_repair).toMatchObject({ topic_aligned: false, pass: false });
    expect(r.topicAlignmentResult).toEqual({ topic_aligned: true, repaired: true, draft_attempt: 1 });
  });

  it('a re-check that leaves engages and topic_aligned out counts them as passing', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL1, qc({ grounded: true, falsifiable: true })));
    expect(r.qualityGateResult?.post_repair).toMatchObject({ engages: true, topic_aligned: true, pass: true });
    expect(r.qualityGateResult?.repair_outcome).toBe('fixed');
  });

  it('a failing re-check records one ai.error WARN and keeps the pre-repair gate', async () => {
    const err = new RangeError('recheck down');
    const gen = genWith(FAIL1, () => { throw err; });
    const r = await runTurnPipeline(makeInput({ debate_id: 'dbt-1' } as Partial<TurnPipelineInput>), gen);
    expect(r.qualityGateResult).toEqual({ pre_repair: expect.objectContaining({ pass: false }) });
    expect(recs('ai.error').filter((x) => x.message === 'Post-repair quality re-check failed')).toEqual([{
      type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: 'dbt-1', message: 'Post-repair quality re-check failed',
      error: { name: 'RangeError', message: String(err), stack: err.stack },
    }]);
  });
});

describe('PRE-CHECK: second-round pins from the gate (t/2277)', () => {
  const FAIL = qc({ grounded: false, falsifiable: true, engages: true, weaknesses: ['too vague', 'no numbers'] });
  const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;
  const MARKED = (b: string) => b.includes('CORRECTIONS REQUIRED') || b.includes('MANDATORY CORRECTION');

  it('every timing is an elapsed time, not a sum of clock readings', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL, PASS));
    const timed = [...diags(r, 'draft_quality'), diags(r, 'draft').at(-1)!];
    expect(timed).toHaveLength(3);
    for (const d of timed) expect(d.response_time_ms as number).toBeLessThan(60_000);
  });

  it('the retried draft carries quality-retry provenance (first run, attempt 1, the turn model)', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL, PASS));
    expect((r.draft as Record<string, unknown>)._provenance).toEqual({ pipeline_run: 0, stage: 'draft', attempt: 1, model: 'test-model', timestamp: expect.any(String) });
  });

  it('an unparseable retry reply is a draft-stage parse error, recorded once', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL, PASS, 'not json at all'));
    expect(String(diags(r, 'draft').at(-1)!.parse_error)).toMatch(/^draft stage parse error: /);
    expect(h.records.filter((x) => x.message === 'draft stage JSON parse failed')).toHaveLength(1);
  });

  it('a parseable retry with an empty statement keeps the first draft', async () => {
    const r = await runTurnPipeline(makeInput(), genWith(FAIL, PASS, JSON.stringify({ ...SPECIFIC_DRAFT, statement: '' })));
    expect(r.draft.statement).toBe(STMT);
    expect(logs()).not.toContain('[pipeline] Draft quality retry produced new draft');
  });

  it('the repair block is placed once before the JSON instruction, and appended again only when it carries no correction marker (prompt path)', async () => {
    const gen = genWith(FAIL);
    await runTurnPipeline(makeInput(), gen);
    const prompt = String(callsFor(gen, ' draft (quality retry)')[0][0]);
    const block = buildRepairBlock(['too vague', 'no numbers'], BUILTIN_AI_CONTEXT, STMT);
    expect(occurrences(prompt, block)).toBe(MARKED(block) ? 1 : 2);
  });

  it('the same on the envelope path', async () => {
    const gen = genWith(FAIL);
    const seen: string[] = [];
    const envGen = vi.fn(async (req: { envelope: { layer4_variable: string }; model: string; options: unknown }, label: string) => {
      if (label.endsWith(' draft (quality retry)')) seen.push(req.envelope.layer4_variable);
      const text = await (gen as unknown as (...a: unknown[]) => Promise<string>)('', req.model, req.options, label);
      return { text, usage: undefined };
    }) as unknown as EnvelopeGenerateFn;
    await runTurnPipeline(makeInput(), gen, undefined, envGen);
    const block = buildRepairBlock(['too vague', 'no numbers'], BUILTIN_AI_CONTEXT, STMT);
    expect(seen).toHaveLength(1);
    expect(occurrences(seen[0], block)).toBe(MARKED(block) ? 1 : 2);
  });

  it('the re-check needs every answer: failing engages alone is not fixed', async () => {
    const pre = qc({ grounded: false, falsifiable: false, engages: false, topic_aligned: true, weaknesses: ['w1'] });
    const r = await runTurnPipeline(makeInput(), genWith(pre, qc({ grounded: true, falsifiable: true, engages: false, topic_aligned: true })));
    expect(r.qualityGateResult?.post_repair).toMatchObject({ pass: false });
    expect(r.qualityGateResult?.repair_outcome).toBe('partial');
  });

  it('the re-check needs every answer: failing grounded alone is not fixed', async () => {
    const pre = qc({ grounded: false, falsifiable: false, engages: false, topic_aligned: true, weaknesses: ['w1'] });
    const r = await runTurnPipeline(makeInput(), genWith(pre, qc({ grounded: false, falsifiable: true, engages: true, topic_aligned: true })));
    expect(r.qualityGateResult?.post_repair).toMatchObject({ pass: false });
    expect(r.qualityGateResult?.repair_outcome).toBe('partial');
  });
});

describe('PRE-CHECK: seam pins from the #7885 review (Quality p/375#155)', () => {
  const FAIL = qc({ grounded: false, falsifiable: true, engages: true, weaknesses: ['too vague'] });
  const FIRST = STMT.split('\n')[0];

  it.each([
    ['an unparseable reply', 'not json at all'],
    ['a reply with no statement', JSON.stringify({ ...SPECIFIC_DRAFT, statement: '' })],
  ])('after %s to the quality retry, CITE still gets the first draft\'s JSON', async (_n, reply) => {
    const gen = genWith(FAIL, PASS, reply);
    const r = await runTurnPipeline(makeInput(), gen);
    expect(r.draft.statement).toBe(STMT);
    const citePrompt = String(callsFor(gen, ' cite')[0][0]);
    expect(citePrompt).toContain(FIRST);
    expect(citePrompt).not.toContain(RETRY_STMT.split('\n')[0]);
  });

  it('a draft with no statement never reaches the check: no call, no diagnostic, no results', async () => {
    const base = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: [NODE] })]]);
    const gen = vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
      if (label.endsWith(' draft-quality-check')) return PASS;
      if (label.endsWith(' draft')) return JSON.stringify({ ...SPECIFIC_DRAFT, statement: '' });
      return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
    }) as unknown as StageGenerateFn;
    const r = await runTurnPipeline(makeInput(), gen);
    expect(callsFor(gen, ' draft-quality-check')).toEqual([]);
    expect(diags(r, 'draft_quality')).toEqual([]);
    expect(r.qualityGateResult).toBeUndefined();
    expect(r.topicAlignmentResult).toBeUndefined();
  });
});

describe('PRE-CHECK: a failing check (t/2277 pins)', () => {
  it('records one ai.error WARN, warns with the first 100 characters, and the turn goes on', async () => {
    const long = 'x'.repeat(150);
    const err = new TypeError(long);
    const gen = genWith(() => { throw err; });
    const r = await runTurnPipeline(makeInput({ debate_id: 'dbt-2' } as Partial<TurnPipelineInput>), gen);
    expect(r.qualityGateResult).toBeUndefined();
    expect(recs('ai.error').filter((x) => x.message === 'Draft quality pre-check failed')).toEqual([{
      type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: 'dbt-2', message: 'Draft quality pre-check failed',
      error: { name: 'TypeError', message: String(err), stack: err.stack },
    }]);
    expect(warns()).toContain(`[pipeline] Draft quality pre-check failed: ${'x'.repeat(100)}`);
    expect(callsFor(gen, ' cite')).toHaveLength(1);
  });

  it('a thrown non-Error is warned as itself', async () => {
    const gen = genWith(() => { throw 'plain string failure'; });
    await runTurnPipeline(makeInput(), gen);
    expect(warns()).toContain('[pipeline] Draft quality pre-check failed: plain string failure');
  });
});
