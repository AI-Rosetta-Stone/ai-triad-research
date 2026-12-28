// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3563: the past-edit review run. Reads the camp files, asks the model about one idea at a time under a cost cap, and saves the
 * review file after each. It NEVER writes a camp file, and never writes the decisions file.
 */

import fs from 'fs';
import path from 'path';
import { ActionableError, errorMessage } from '../errors.js';
import { atomicWriteSync } from '../persistence.js';
import { TESTING_FIGURES_FORMULA_VERSION } from '../testingFigures.js';
import type { EmbedTexts } from '../editWeighing.js';
import type { PovNode } from '../taxonomyTypes.js';
import { reflectionReviewPrompt, REFLECTION_REVIEW_PROMPT_VERSION } from '../prompts/reflectionReview.js';
import { reviewItemBlock, reviewSteps, wasRewrittenByReflection, type DebateTitleOf } from './history.js';
import { checkReply, parseReviewReply, warnUnused, type ParsedReply } from './reply.js';
import {
  canRedo, decisionsFileName, REFLECTION_REVIEW_DIR, REFLECTION_REVIEW_FORMAT_VERSION, reviewFileName, reviewTextHash,
  type ReviewDecisionsFile, type ReviewItem, type ReviewRunFile, type ReviewStep,
} from './types.js';

/** The reply limit, which is also what a call is assumed able to cost before it is made. */
export const MAX_OUTPUT_TOKENS = 16_000;
/** For the dry run's estimate only. */
const EXPECTED_OUTPUT_TOKENS = 4_000;
/** Low on purpose: fewer characters per token means a higher cost estimate. */
const CHARS_PER_TOKEN = 3;

export interface TokenCount {
  inputTokens: number;
  outputTokens: number;
}

export type Refusal = 'run' | 'idea';

export interface ReviewDeps {
  /** Calls the model. `usage` is what the provider reported, if it did. */
  generate(prompt: string, model: string): Promise<{ text: string; usage?: TokenCount }>;
  /** Cost in US dollars, or undefined when the model has no price. */
  cost(model: string, usage: TokenCount): number | undefined;
  embed: EmbedTexts;
  /**
   * How a failed call was turned away before it could cost anything: 'run' when the next call would be refused too (key, limit, unknown
   * model), 'idea' when only this prompt was. Null when it may have been billed.
   */
  refused(err: unknown): Refusal | null;
  now(): Date;
  log(line: string): void;
}

export interface ReviewCamp {
  pov: string;
  nodes: readonly PovNode[];
}

export interface ReviewRequest {
  dataRoot: string;
  camps: readonly ReviewCamp[];
  debateTitle: DebateTitleOf;
  runId: string;
  model: string;
  costCapUsd: number;
  /** Null = every idea reflections have rewritten. */
  ids: readonly string[] | null;
  redo: readonly string[];
  dryRun: boolean;
  /** `formatAmbiguousWordsRule` of the dictionary (t/3644). */
  wordingRule?: string;
}

export interface ReviewResult {
  file: string;
  /** Ideas this run had to do, in order. */
  planned: string[];
  done: string[];
  failed: string[];
  /** Left because the next call could have passed the cap. */
  notRun: string[];
  calls: number;
  costUsd: number;
  estimatedUsd: number;
}

interface Target {
  pov: string;
  node: PovNode;
}

const fail = (problem: string, nextSteps: string[]): ActionableError =>
  new ActionableError({ goal: 'Review past reflection edits', problem, location: 'reflectionReview.runReview', nextSteps });

/** An idea another has replaced is left alone. */
const current = (targets: readonly Target[], log: ReviewDeps['log']): Target[] => targets.filter(t => {
  if (t.node.superseded_by) log(`  WARN ${t.node.id}: replaced by ${t.node.superseded_by}, so not reviewed`);
  return !t.node.superseded_by;
});

function selectTargets(request: ReviewRequest): Target[] {
  const all = request.camps.flatMap(c => c.nodes.map(node => ({ pov: c.pov, node })));
  if (request.ids === null) return all.filter(t => wasRewrittenByReflection(t.node));
  const byId = new Map(all.map(t => [t.node.id, t]));
  return [...new Set([...request.ids, ...request.redo])].map(id => {
    const found = byId.get(id);
    if (!found) throw fail(`no idea with id '${id}' in the camp files`, ['Check the id, or leave --ids out to review every rewritten idea.']);
    return found;
  });
}

function readJson<T>(file: string): T | null {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) as T : null;
}

/** The run being resumed, or a new one. A run keeps one model and one prompt, so its proposals can be compared. */
function openRun(request: ReviewRequest, file: string, now: Date): ReviewRunFile {
  const saved = readJson<ReviewRunFile>(file);
  if (saved) {
    if (saved.model !== request.model || saved.prompt_version !== REFLECTION_REVIEW_PROMPT_VERSION) {
      throw fail(`run '${request.runId}' was made with model '${saved.model}' and prompt ${saved.prompt_version}`, ['Use the same model and code, or give a new --run-id.']);
    }
    return { ...saved, cost_cap_usd: request.costCapUsd };
  }
  return {
    format_version: REFLECTION_REVIEW_FORMAT_VERSION, run_id: request.runId, created_at: now.toISOString(), updated_at: now.toISOString(),
    model: request.model, prompt_version: REFLECTION_REVIEW_PROMPT_VERSION, formula_version: TESTING_FIGURES_FORMULA_VERSION,
    cost_cap_usd: request.costCapUsd, calls: 0, cost_usd: 0, items: [],
  };
}

/** Refuses a redo that would throw away a decision. */
function assertRedoable(request: ReviewRequest, dir: string): void {
  if (request.redo.length === 0) return;
  const decisions = readJson<ReviewDecisionsFile>(path.join(dir, decisionsFileName(request.runId)))?.decisions ?? {};
  for (const id of request.redo) {
    if (!canRedo(decisions[id])) throw fail(`'${id}' already has a decision (${decisions[id].state})`, ['Redo only ideas with no decision, or one that is skipped or undone.']);
  }
}

/** Done ideas are skipped; a failed one is tried again. */
function stillToDo(targets: readonly Target[], run: ReviewRunFile, redo: readonly string[]): Target[] {
  const done = new Set(run.items.filter(i => i.status === 'done').map(i => i.node_id));
  return targets.filter(t => redo.includes(t.node.id) || !done.has(t.node.id));
}

const promptTokens = (prompt: string): number => Math.ceil(prompt.length / CHARS_PER_TOKEN);

function priced(deps: ReviewDeps, model: string, usage: TokenCount): number {
  const cost = deps.cost(model, usage);
  if (cost === undefined) throw fail(`model '${model}' has no price in ai-models.json, so a cost cap cannot be kept`, ['Add its pricing, or use a model that has one.']);
  return cost;
}

/** What the dry run prints: no model call and no embedding. */
async function estimate(todo: readonly Target[], request: ReviewRequest, deps: ReviewDeps): Promise<number> {
  const none: EmbedTexts = async texts => texts.map(() => [0]);
  let total = 0;
  for (const { node, pov } of todo) {
    const prompt = reflectionReviewPrompt(reviewItemBlock(node, pov, await reviewSteps(node, request.debateTitle, none)), request.wordingRule);
    const cost = priced(deps, request.model, { inputTokens: promptTokens(prompt), outputTokens: EXPECTED_OUTPUT_TOKENS });
    total += cost;
    deps.log(`  ${node.id}: about $${cost.toFixed(3)}`);
  }
  return total;
}

class CapReached extends Error {}

/** The provider will refuse the next call too, so the run stops with its message. */
const CALL_REFUSED = 'call-refused';

const refusal = (err: unknown): ActionableError => new ActionableError({
  goal: 'Review past reflection edits', problem: `the call was refused, so the run stopped: ${err instanceof ActionableError ? err.problem : errorMessage(err)}`,
  innerError: err,
  location: 'reflectionReview.runReview', nextSteps: ['Fix the key or the limit, then run again with the same --run-id.'], code: CALL_REFUSED,
});

/** Errors that end the whole run, not just one idea. */
const endsRun = (err: unknown): boolean => err instanceof CapReached || (err as Partial<ActionableError>).code === CALL_REFUSED;

/** One call, counted and written to the review file at once, so what was paid survives whatever fails next. Refuses before a call that could pass the cap. */
async function ask(prompt: string, run: ReviewRunFile, deps: ReviewDeps, persist: () => void): Promise<string> {
  const worst = { inputTokens: promptTokens(prompt), outputTokens: MAX_OUTPUT_TOKENS };
  if (run.cost_usd + priced(deps, run.model, worst) > run.cost_cap_usd) throw new CapReached();
  run.calls++;
  try {
    const reply = await deps.generate(prompt, run.model);
    if (!reply.usage) deps.log(`  WARN no usage reported; counting the most this call could cost`);
    run.cost_usd += priced(deps, run.model, reply.usage ?? worst);
    return reply.text;
  } catch (err) {
    const refused = deps.refused(err);
    if (refused === 'run') throw refusal(err);
    // A failed call may still have been billed: count the worst case rather than nothing.
    if (!refused) run.cost_usd += priced(deps, run.model, worst);
    throw err;
  } finally {
    persist();
  }
}

/** The parsed answer, asking twice at most; a string says why there is none. */
async function answerFor(prompt: string, id: string, run: ReviewRunFile, deps: ReviewDeps, persist: () => void): Promise<ParsedReply | string> {
  let problem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const reply = await ask(prompt, run, deps, persist);
      const parsed = parseReviewReply(reply);
      if (parsed) return parsed;
      warnUnused(`${id}: the reply could not be read`, reply);
      problem = 'The reply could not be read as the required JSON, twice.';
    } catch (err) {
      if (endsRun(err)) throw err;
      problem = `The model call failed: ${(err as Error).message}`;
    }
    deps.log(`  WARN ${id}: attempt ${attempt} failed`);
  }
  warnUnused(`${id}: recorded as failed`, problem);
  return problem;
}

const judged = (steps: readonly ReviewStep[], parsed: ParsedReply): ReviewStep[] =>
  steps.map(s => (s.wording === 1 ? s : { ...s, ...(parsed.judgements.get(s.wording) ?? {}) }));

async function reviewOne(target: Target, run: ReviewRunFile, request: ReviewRequest, deps: ReviewDeps, persist: () => void): Promise<ReviewItem> {
  const { node, pov } = target;
  const base = { node_id: node.id, pov, category: node.category as string, current_hash: reviewTextHash(node.label, node.description) };
  const steps = await reviewSteps(node, request.debateTitle, deps.embed);
  const answer = await answerFor(reflectionReviewPrompt(reviewItemBlock(node, pov, steps), request.wordingRule), node.id, run, deps, persist);
  if (typeof answer === 'string') return { ...base, status: 'failed', error: answer };
  const { judgements: _judgements, ...fields } = answer;
  const existing = (request.camps.find(c => c.pov === pov)?.nodes ?? []).filter(n => n.id !== node.id).map(n => ({ id: n.id, text: `${n.label}\n${n.description}` }));
  return { ...base, status: 'done', ...fields, steps: judged(steps, answer), checks: await checkReply(answer, steps, node.description, existing, deps.embed) };
}

/** A redo that failed leaves the earlier proposal in place. */
function put(run: ReviewRunFile, item: ReviewItem): void {
  const at = run.items.findIndex(i => i.node_id === item.node_id);
  if (at < 0) run.items.push(item);
  else if (item.status === 'done' || run.items[at].status === 'failed') run.items[at] = item;
  else warnUnused(`${item.node_id}: the redo failed, so the earlier proposal is kept`, item.error);
}

function save(run: ReviewRunFile, item: ReviewItem | null, file: string, now: Date): void {
  if (item) put(run, item);
  run.updated_at = now.toISOString();
  atomicWriteSync(file, JSON.stringify(run, null, 2) + '\n');
}

/** Reviews one idea at a time, saving after each; stops, and says what is left, when the next call could pass the cap. */
async function reviewAll(todo: readonly Target[], run: ReviewRunFile, request: ReviewRequest, deps: ReviewDeps, result: ReviewResult): Promise<void> {
  for (const [i, target] of todo.entries()) {
    try {
      const item = await reviewOne(target, run, request, deps, () => save(run, null, result.file, deps.now()));
      save(run, item, result.file, deps.now());
      (item.status === 'done' ? result.done : result.failed).push(item.node_id);
      deps.log(`  ${item.node_id}: ${item.status}  (spent $${run.cost_usd.toFixed(3)} of $${run.cost_cap_usd})`);
    } catch (err) {
      if (!(err instanceof CapReached)) throw err;
      save(run, null, result.file, deps.now());
      result.notRun.push(...todo.slice(i).map(t => t.node.id));
      deps.log(`Stopped: the next call could pass the $${run.cost_cap_usd} cap. ${result.notRun.length} ideas left; run again with a higher --cost-cap.`);
      return;
    }
  }
}

export async function runReview(request: ReviewRequest, deps: ReviewDeps): Promise<ReviewResult> {
  if (!(request.costCapUsd > 0)) throw fail('a cost cap above zero is required', ['Give --cost-cap <US dollars>.']);
  const dir = path.join(request.dataRoot, ...REFLECTION_REVIEW_DIR.split('/'));
  const file = path.join(dir, reviewFileName(request.runId));
  // Before anything else: a cap cannot be kept for a model with no price.
  priced(deps, request.model, { inputTokens: 1, outputTokens: 1 });
  const run = openRun(request, file, deps.now());
  assertRedoable(request, dir);
  const todo = stillToDo(current(selectTargets(request), deps.log), run, request.redo);
  const result: ReviewResult = { file, planned: todo.map(t => t.node.id), done: [], failed: [], notRun: [], calls: 0, costUsd: run.cost_usd, estimatedUsd: 0 };
  if (request.dryRun) {
    result.estimatedUsd = await estimate(todo, request, deps);
    deps.log(`Dry run: ${todo.length} ideas, ${todo.length} calls (more if a reply has to be asked again), about $${result.estimatedUsd.toFixed(2)}. Cap $${request.costCapUsd}. Nothing was called or written.`);
    return result;
  }
  fs.mkdirSync(dir, { recursive: true });
  await reviewAll(todo, run, request, deps, result);
  return { ...result, calls: run.calls, costUsd: run.cost_usd };
}
