// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Characterization pins for executeTurnWithRetry (t/3656), written against the original before its complexity refactor.
 *
 * The turn validator is a stand-in and the pipeline is scripted per attempt. Each case pins every call in order, every
 * console line and log record, and the result. The first case is pinned whole; the others change one thing and pin only
 * what differs. A wanted change: re-run with `-u` and read the diff.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Json = Record<string, any>;

const h = await vi.hoisted(async () => import('./__tests__/callPins.js'));

vi.mock('./turnValidator.js', async importOriginal => ({ ...await importOriginal<object>(), ...h.stands('validateTurn', 'resolveTurnValidationConfig') }));

import { executeTurnWithRetry } from './orchestration.js';
import type { TurnRetryInput, TurnRetryCallbacks } from './orchestration.js';

const { pins, show, errorText, answer, difference } = h;

const DRAFT_HINT = 'The second paragraph is cut off';
const CITE_HINT = 'No new taxonomy_refs in this turn';

/** The pipeline's result for one attempt (0, 1, …), with every stage's diagnostics. */
const made = (n: number): Json => ({
  brief: `brief ${n}`, plan: `plan ${n}`, draft: `draft ${n}`, evidenceBlock: `evidence ${n}`, total_time_ms: 100 + n,
  stage_diagnostics: ['brief', 'plan', 'evidence', 'draft', 'micro-fix', 'cite'].map(stage => ({ stage, attempt: n, ...(stage === 'draft' ? { raw_response: `raw draft ${n}` } : {}) })),
});
const stage = (result: Json, name: string): Json => result.stage_diagnostics.find((s: Json) => s.stage === name);

/** One verdict of the turn validator. */
const verdict = (outcome: string, reward: number | undefined, repairHints: string[] | undefined, more: Json = {}): Json => ({
  outcome, process_reward: reward, repairHints, stageA_score: 0.1, judge_quality_score: 0.456, judge_recommend: 'revise', score_threshold: 0.6, retry_trigger: 'score',
  dimensions: { schema: { issues: [] }, grounding: { issues: [] } }, ...more,
});

/** Two attempts by default: the first is sent back with a draft hint, the second is accepted. */
function setup() {
  const pipeline: any[] = [made(0), made(1), made(2)];
  const verdicts: Json[] = [verdict('retry', 0.4, [DRAFT_HINT]), verdict('pass', 0.8, []), verdict('pass', 0.9, [])];
  const script: Json = {
    resolveTurnValidationConfig: { maxRetries: 2 },
    validateTurn: () => verdicts.shift(),
    runPipeline: () => pipeline.shift(),
    assembleResult: (result: Json) => ({ statement: `statement of ${result.draft}`, taxonomyRefs: [{ node_id: result.draft }], meta: { from: result.draft } }),
    aborted: false,
  };
  const input: Json = {
    pipelineInput: { phase: 'argumentation', topic: 'topic', repairHints: ['given'] }, validationConfig: { given: 1 }, model: 'a-model', speaker: 'safetyist', round: 4,
    priorTurns: ['prior'], recentTurns: ['recent'], knownNodeIds: new Set(['n']), policyIds: new Set(['p']), audience: 'policymakers', pendingIntervention: { move: 'PIN' },
  };
  return { script, input, pipeline, verdicts, canAbort: true };
}
type Setup = ReturnType<typeof setup>;

async function run(change: (s: Setup) => void): Promise<string[]> {
  const s = setup();
  change(s);
  pins.log.length = 0;
  pins.script = s.script;
  pins.named = new Map();
  const callbacks = {
    runPipeline: async (input: unknown) => { pins.log.push(`PIPELINE ${show(input)}`); return answer('runPipeline'); },
    assembleResult: h.stand('assembleResult'), callJudge: () => {}, callJudgeFallback: () => {},
    ...(s.canAbort ? { isAborted: h.stand('aborted') } : {}),
  };
  const result: string[] = [];
  try {
    const got = await executeTurnWithRetry(s.input as unknown as TurnRetryInput, callbacks as unknown as TurnRetryCallbacks);
    result.push(...Object.entries(got).flatMap(([k, v]) => (k === 'attempts' ? (v as Json[]).map((a, i) => `RESULT attempt-${i} ${show(a)}`) : [`RESULT ${k} ${show(v)}`])));
  } catch (e) { result.push(`THROW ${errorText(e)}`); }
  return [...pins.log, ...result];
}

/** The second pass is judged on these hints, and its text is `after`; pins how each hint is classed and settled. */
const hinted = (hints: string[], reward: number, after = 'nothing in common', issues: Json = {}) => (s: Setup) => {
  s.verdicts[0] = verdict('retry', 0.4, hints, { dimensions: { schema: { issues: issues.schema ?? [] }, grounding: { issues: issues.grounding ?? [] } } });
  s.verdicts[1] = verdict('pass', reward, []);
  stage(s.pipeline[1], 'draft').raw_response = after;
};
const microFixed = (hints: string[]) => (s: Setup) => { s.verdicts[0].repairHints = hints; stage(s.pipeline[0], 'micro-fix').work_product = { success: true }; };
const EVERY_CLASS = [DRAFT_HINT, 'Fix "the quoted words" now', 'Who pays for it?', 'It is weak', '[DRAFT] weak', 'QUALITY: weak', 'STRUCTURAL weak', 'Too much hedge', 'The node is weak', 'Unclear: The Agency said this and that; more', "Short 'four' quote", 'The judge failed to parse'];

const cases: Record<string, (s: Setup) => void> = {
  'accepted at once': s => { s.verdicts.shift(); },
  'accepted at once, bare verdict': s => { s.verdicts[0] = { outcome: 'pass', dimensions: {} }; },

  // The first pipeline run
  'pipeline: fails once': s => { s.pipeline.unshift(new RangeError('bad json')); },
  'pipeline: fails once without an Error, long text': s => { let n = 0; s.script.runPipeline = () => { if (n++ === 0) throw 'z'.repeat(120); return s.pipeline.shift(); }; },
  'pipeline: fails every time': s => { s.script.runPipeline = new RangeError('bad json'); },
  'pipeline: daily limit': s => { s.script.runPipeline = Object.assign(new Error('limit'), { limitType: 'tokens_per_day' }); },
  'pipeline: another limit': s => { s.pipeline.unshift(Object.assign(new Error('limit'), { limitType: 'tokens_per_minute' })); },
  'pipeline: fails with null': s => { s.script.runPipeline = () => { throw null; }; },
  'pipeline: gives nothing': s => { s.script.runPipeline = undefined; },
  'pipeline: no retries allowed': s => { s.script.resolveTurnValidationConfig = { maxRetries: 0 }; },
  'pipeline: no attempts allowed': s => { s.script.resolveTurnValidationConfig = { maxRetries: -1 }; },
  'stopped by the user: after the first run': s => { s.script.aborted = true; },
  'stopped by the user: after the retry': s => { let asked = 0; s.script.aborted = () => ++asked === 2; },
  'stopping is not offered': s => { s.canAbort = false; },

  // What the validator is told
  'judge context: citations checked': s => { stage(s.pipeline[0], 'draft').citation_resolution = { bank_size: 3, warnings: [] }; stage(s.pipeline[1], 'draft').citation_resolution = { bank_size: 1 }; },
  'judge context: citations with warnings, empty bank': s => { stage(s.pipeline[0], 'draft').citation_resolution = { bank_size: 3, warnings: ['w'] }; stage(s.pipeline[1], 'draft').citation_resolution = { bank_size: 0 }; },
  'judge context: no bank size': s => { stage(s.pipeline[0], 'draft').citation_resolution = {}; },
  'judge context: evidence': s => { stage(s.pipeline[0], 'evidence').work_product = { facts: [{ claim: 'c'.repeat(101), doc_id: 'd1' }, {}], keyPoints: [{ point: 'k'.repeat(101), doc_id: 'd2' }, {}] }; stage(s.pipeline[1], 'evidence').work_product = { keyPoints: [{ point: 'only', doc_id: 'd3' }] }; },
  'judge context: evidence stage found nothing': s => { stage(s.pipeline[0], 'evidence').work_product = {}; },
  'judge context: evidence is not a list': s => { stage(s.pipeline[0], 'evidence').work_product = { facts: {}, keyPoints: 7 }; },
  'no stage diagnostics': s => { s.pipeline[0].stage_diagnostics = []; s.pipeline[1].stage_diagnostics = []; },

  // Whether to retry
  'retry: until the limit, the best is the first': s => { s.verdicts.splice(0, 3, verdict('retry', 0.5, [DRAFT_HINT]), verdict('retry', 0.3, [DRAFT_HINT]), verdict('retry', 0.4, [DRAFT_HINT])); },
  'retry: the second scores the same': s => { s.verdicts[1].process_reward = 0.4; },
  'retry: the second scores nothing': s => { delete s.verdicts[1].process_reward; },
  'retry: neither scores': s => { delete s.verdicts[0].process_reward; delete s.verdicts[1].process_reward; },
  'retry: hints but the outcome is a pass': s => { s.verdicts[0].outcome = 'pass'; },
  'retry: no hints': s => { s.verdicts[0].repairHints = []; },
  'retry: no hint list or judge score': s => { delete s.verdicts[0].repairHints; delete s.verdicts[0].judge_quality_score; },
  'retry: only hints nobody can act on': s => {
    s.verdicts[0].repairHints = [
      CITE_HINT, 'It lacks empirical evidence', 'no data on this', 'no analysis of whether it was achieved', 'false-positive rates', 'cost-benefit analysis', 'scale economics', 'technically vague without degrading', 'unclear how to do it without degrading',
      'precedent validity unsubstantiated', 'not found in the verified sources', 'ArXiv ID not in citation bank', 'URL not in citation bank', 'likely fabricated', 'unverifiable reference', 'missing citation', 'taxonomy_refs are filler', 'Unknown taxonomy node x', 'Unknown policy_refs y', 'grounding_confidence low',
    ];
  },
  'retry: more than three hints, some dropped': s => { s.verdicts[0].repairHints = ['One is weak', CITE_HINT, 'Two is weak', 'Three is weak', 'Four is weak']; },
  'retry: the retry fails': s => { s.pipeline[1] = new RangeError('b'.repeat(120)); },
  'retry: the retry fails without an Error': s => { let n = 0; s.script.runPipeline = () => { if (n++ === 1) throw 'plain text'; return s.pipeline.shift(); }; },
  'retry: the retry comes back without diagnostics': s => { delete s.pipeline[1].stage_diagnostics; },
  'retry: the retry comes back with nothing': s => { s.pipeline[1] = undefined; },
  'retry: a micro-fixed draft with a draft hint is redone': microFixed([DRAFT_HINT]),
  'retry: a micro-fixed draft with only a judge hint is kept': microFixed(['The judge failed to parse', 'The process_reward is odd']),
  'retry: a micro-fix that failed': s => { s.verdicts[0].repairHints = ['The judge failed to parse']; stage(s.pipeline[0], 'micro-fix').work_product = { success: false }; },

  // How well the hints worked
  'hints: every class, score up': hinted(EVERY_CLASS, 0.8),
  'hints: every class, score up, quoted text still there': hinted(EVERY_CLASS, 0.8, 'has THE QUOTED WORDS and the agency said this and that'),
  'hints: every class, score a little down': hinted(EVERY_CLASS, 0.39),
  'hints: every class, score down': hinted(EVERY_CLASS, 0.36, 'the quoted words'),
  'hints: every class, score far down': hinted(EVERY_CLASS, 0.1, 'the quoted words'),
  'hints: named as errors': hinted(EVERY_CLASS, 0.4, '', { schema: [DRAFT_HINT], grounding: ['It is weak'] }),
  'hints: other wordings': hinted(['It is truncated', 'It is malformed', 'It is empty', 'It is missing', 'say how much', 'say where to', 'say what for', 'It is undefined', 'It is unspecified', 'It lacks depth', 'A duplication', 'Bad taxonomy', 'Bad grounding'], 0.45),
};

describe('executeTurnWithRetry characterization (t/3656)', () => {
  let stop: () => void;
  beforeEach(() => { stop = h.watchOutput(); });
  afterEach(() => stop());

  it('sent back once, then accepted', async () => { expect((await run(() => {})).join('\n')).toMatchSnapshot(); });

  it.each(Object.keys(cases))('%s', async name => {
    const base = await run(() => {});
    expect(difference(base, await run(cases[name]))).toMatchSnapshot();
  });
});
