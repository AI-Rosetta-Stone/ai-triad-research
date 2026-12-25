// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3176: run one setup step (or one part of it): at most one paid call and one retry. It writes nothing into a pack.

import { ActionableError } from '../errors.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { parseAIJson } from '../helpers.js';
import { checkCamps, checkCampSeeds, checkContrast, checkIssue, checkPersona, checkSituations, checkSubtopics, type Checked } from './checks.js';
import { campsPrompt, contrastPrompt, issuePrompt, personaPrompt, PROMPT_VERSION, seedsPrompt, situationsPrompt, subtopicsPrompt } from './prompts.js';
import { INPUTS, type CampRef, type ErrorCode, type ModelCall, type PlannedCall, type StepError, type StepInput, type StepName, type StepReply } from './types.js';

export interface PartPlan {
  prompt: string;
  expectedOutputTokens: number;
  maxOutputTokens: number;
  check: (answer: unknown) => Checked<unknown>;
  /** Items are checked one by one and the good ones returned (step 4). */
  partial?: boolean;
  shapeResult: (checked: unknown) => unknown;
}

class InputError extends Error {}

const size = (expected: number) => ({ expectedOutputTokens: expected, maxOutputTokens: expected * 4 });
const same = (x: unknown) => x;

function campOf(camps: CampRef[], part: string): CampRef {
  const camp = camps.find(c => c.key === part);
  if (!camp) throw new InputError(`--part must be one of the camp keys (${camps.map(c => c.key).join(', ')}), got "${part}"`);
  return camp;
}

function campsPart(input: StepInput<'camps'>, part: string): PartPlan {
  if (part === 'camps') return { prompt: campsPrompt(input), ...size(2000), check: a => checkCamps(a, input), shapeResult: same };
  if (part !== 'contrast') throw new InputError(`--part must be "camps" or "contrast", got "${part}"`);
  const wanted = input.contrastSubtopics ?? input.subtopics.slice(0, 2).map(s => s.id);
  const chosen = input.subtopics.filter(s => wanted.includes(s.id));
  if (chosen.length !== 2 || input.accepted.length < 2) throw new InputError('the contrast part needs the accepted camps and two known sub-topic ids');
  return { prompt: contrastPrompt(input, chosen), ...size(1500), check: a => checkContrast(a, input.accepted, wanted, input.namesToAvoid, JSON.stringify(chosen.map(({ id: _id, ...words }) => words))), shapeResult: same };
}

function seedsPart(input: StepInput<'seeds'>, part: string): PartPlan {
  if (part === 'situations') {
    return { prompt: situationsPrompt(input), ...size(4000), partial: true, check: a => checkSituations(a, input), shapeResult: list => ({
      proposals: (list as object[]).map(p => ({ action: 'NEW', pov: 'situations', ...p, origin: 'seed', target_node_id: null, evidence_doc_ids: [], evidence_count: 0 })),
    }) };
  }
  const camp = campOf(input.camps, part);
  return { prompt: seedsPrompt(input, camp), ...size(4000), partial: true, check: a => checkCampSeeds(a, input, camp), shapeResult: list => ({
    proposals: (list as object[]).map(p => ({ action: 'NEW', pov: camp.key, ...p, origin: 'seed', target_node_id: null, evidence_doc_ids: [], evidence_count: 0 })),
  }) };
}

/** The parts of a step, in the order a caller runs them. A step with one call has the part named after itself. */
export function partsOf<S extends StepName>(step: S, input: StepInput<S>): string[] {
  if (step === 'camps') return ['camps', 'contrast'];
  if (step === 'seeds') return [...(input as StepInput<'seeds'>).camps.map(c => c.key), 'situations'];
  if (step === 'personas') return (input as StepInput<'personas'>).camps.map(c => c.key);
  return [step];
}

export function partPlan(step: StepName, input: unknown, part: string): PartPlan {
  switch (step) {
    case 'issue': { const i = input as StepInput<'issue'>; return { prompt: issuePrompt(i), ...size(900), check: a => checkIssue(a, i), shapeResult: same }; }
    case 'subtopics': return { prompt: subtopicsPrompt(input as StepInput<'subtopics'>), ...size(2500), check: checkSubtopics, shapeResult: same };
    case 'camps': return campsPart(input as StepInput<'camps'>, part);
    case 'seeds': return seedsPart(input as StepInput<'seeds'>, part);
    case 'personas': {
      const i = input as StepInput<'personas'>;
      const camp = campOf(i.camps, part);
      return { prompt: personaPrompt(i, camp), ...size(1500), check: a => checkPersona(a, i, camp), shapeResult: same };
    }
  }
}

function errorOf(code: ErrorCode, step: StepName, problem: string, nextSteps: string[]): StepError {
  return { code, goal: `Run the "${step}" setup step`, problem, location: 'lib/debate/newTopic/run.ts', nextSteps };
}

/** Why a call did not come back, in the closed list of codes. */
export function classifyCallError(err: unknown): ErrorCode {
  const message = err instanceof Error ? `${err.message} ${(err.cause as Error | undefined)?.message ?? ''}` : String(err);
  if (/no api key/i.test(message)) return 'no_key';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|network/i.test(message)) return 'offline';
  return 'provider_refused';
}

const NEXT: Record<ErrorCode, string[]> = {
  input_invalid: ['Correct the input file and run again'],
  no_key: ['Set the API key of the model\'s backend and run again'],
  offline: ['Check the network connection and run again'],
  provider_refused: ['Try again later, or choose another model'],
  bad_answer: ['Run the step again', 'If it keeps failing, choose another model'],
};

function parseInput(step: StepName, raw: unknown): unknown {
  const parsed = INPUTS[step].safeParse(raw);
  if (!parsed.success) throw new InputError(parsed.error.issues.slice(0, 10).map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return parsed.data;
}

/** The calls a step would make, without making any. */
export function planStep(step: StepName, raw: unknown, model: string, part?: string): PlannedCall[] {
  const input = parseInput(step, raw) as StepInput<StepName>;
  const parts = part ? [part] : partsOf(step, input).filter(p => p !== 'contrast' || (input as StepInput<'camps'>).accepted.length >= 2);
  return parts.map(p => {
    const plan = partPlan(step, input, p);
    return { part: p, model, inputTokens: Math.ceil(plan.prompt.length / 4), expectedOutputTokens: plan.expectedOutputTokens, maxOutputTokens: plan.maxOutputTokens };
  });
}

function retryPrompt(prompt: string, failures: string[]): string {
  return `${prompt}\n\nYour previous answer was refused. Fix these and answer again in full:\n${failures.slice(0, 20).map(f => `- ${f}`).join('\n')}`;
}

/** The chosen part and its plan, or the reply's `input_invalid` error. */
function prepare(reply: StepReply, raw: unknown, part: string | undefined): PartPlan | undefined {
  const { step } = reply;
  try {
    const input = parseInput(step, raw);
    const chosen = part ?? (step === 'issue' || step === 'subtopics' ? step : undefined);
    if (!chosen) throw new InputError(`this step runs one part at a time: --part ${partsOf(step, input as StepInput<StepName>).join(' | ')}`);
    const plan = partPlan(step, input, chosen);
    reply.part = chosen;
    return plan;
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    reply.error = errorOf('input_invalid', step, err.message, NEXT.input_invalid);
    return undefined;
  }
}

function judge(plan: PartPlan, text: string): Checked<unknown> {
  const json = parseAIJson(text);
  return json === null ? { failures: ['the answer is not readable JSON'], warnings: [] } : plan.check(json);
}

/** One call and, if the answer is refused, one retry with the failures listed. The retry is judged by the same checks. */
async function attempts(reply: StepReply & { rawAnswer?: string }, plan: PartPlan, call: ModelCall): Promise<Checked<unknown>> {
  let prompt = plan.prompt;
  let checked: Checked<unknown> = { failures: [], warnings: [] };
  let kept: Checked<unknown> | undefined;   // step 4: the attempt with the most good items
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer;
    try {
      answer = await call(prompt, plan.maxOutputTokens);
    } catch (err) {
      const code = classifyCallError(err);
      reply.error = errorOf(code, reply.step, err instanceof ActionableError ? err.problem : String((err as Error).message ?? err), NEXT[code]);
      break;
    }
    reply.calls.push({ part: reply.part!, model: answer.model, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens });
    reply.rawAnswer = answer.text;
    checked = judge(plan, answer.text);
    if (checked.repairs) reply.repairs = (reply.repairs ?? 0) + checked.repairs;
    if (plan.partial && goodCount(checked) >= goodCount(kept)) kept = checked;
    // Step 4: a clean retry that returns fewer items than the first answer kept does not replace it.
    if (checked.failures.length === 0 && goodCount(kept) <= goodCount(checked)) return checked;
    prompt = retryPrompt(plan.prompt, checked.failures);
  }
  return kept ?? checked;
}

export async function runStep(step: StepName, raw: unknown, call: ModelCall, part?: string): Promise<StepReply & { rawAnswer?: string }> {
  const reply: StepReply & { rawAnswer?: string } = { step, ...(part ? { part } : {}), ok: false, warnings: [], promptVersion: PROMPT_VERSION, calls: [] };
  const plan = prepare(reply, raw, part);
  if (!plan) return reply;
  return finish(reply, plan, await attempts(reply, plan, call), step);
}

const goodCount = (c: Checked<unknown> | undefined) => (Array.isArray(c?.result) ? c.result.length : 0);

/** Step 4 keeps the first answer's good items when the retry call fails; the reply says so and a WARN is logged. */
function retryFailure(reply: StepReply): string[] {
  if (!reply.error) return [];
  const message = `the retry failed (${reply.error.code}: ${reply.error.problem}); these are the items of the first answer`;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'new-topic', level: 'warn', message: `${reply.step}/${reply.part}: ${message}` });
  console.warn(`[new-topic] WARN ${reply.step}/${reply.part}: ${message}`);
  return [message];
}

/** A whole answer must pass; step 4 returns what passed and lists the rest. */
function finish(reply: StepReply, plan: PartPlan, checked: Checked<unknown>, step: StepName): StepReply {
  const good = plan.partial ? goodCount(checked) > 0 : checked.failures.length === 0 && checked.result !== undefined;
  if (good) {
    reply.ok = true;
    reply.result = plan.shapeResult(checked.result);
    reply.warnings = [...checked.warnings, ...retryFailure(reply)];
    delete reply.error;
    if (checked.dropped?.length) reply.dropped = checked.dropped;
    return reply;
  }
  reply.error ??= errorOf('bad_answer', step, checked.failures.slice(0, 10).join('; ') || 'no usable answer', NEXT.bad_answer);
  return reply;
}
