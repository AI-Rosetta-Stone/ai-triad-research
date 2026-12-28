#!/usr/bin/env npx tsx
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3563: the past-edit review command. It proposes corrected texts for ideas reflections have rewritten, and never changes an idea.
 *
 *   npx tsx lib/debate/reflectionReviewCli.ts --model <id> --cost-cap <usd> [--ids a,b] [--run-id <id>] [--redo <id>] [--dry-run]
 *
 * The model and the cost cap have no default. A resumed run (same --run-id) skips what is done. The built-in AI topic only.
 */

import fs from 'fs';
import path from 'path';
import { estimateCost } from '../ai-client/registry.js';
import { isKeyRoutingRefusal } from '../ai-client/apiKeyFallback.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { createCLIAdapter } from './aiAdapter.js';
import { ActionableError } from './errors.js';
import { isBatchToolEntry, requireBuiltinAiTopic, type BatchTool } from './batchToolTopic.js';
import { loadVocabularyDir, resolveDataRoot } from './taxonomyLoader.js';
import { formatAmbiguousWordsRule } from './vocabularyContext.js';
import type { ColloquialTerm, StandardizedTerm } from '../dictionary/types.js';
import { MAX_OUTPUT_TOKENS, runReview, type Refusal, type ReviewCamp, type ReviewDeps, type ReviewRequest, type TokenCount } from './reflectionReview/run.js';

const USAGE = 'npx tsx lib/debate/reflectionReviewCli.ts --model <id> --cost-cap <usd> [--ids a,b] [--run-id <id>] [--redo <id>] [--dry-run]';

const TOOL: BatchTool = {
  goal: 'Review past reflection edits',
  scope: "this command reads and writes only the built-in AI topic's files",
  location: 'reflectionReviewCli',
  nextSteps: ['Leave --topic-pack and AI_TRIAD_TOPIC_PACK unset.'],
};

const fail = (problem: string): ActionableError =>
  new ActionableError({ goal: 'Start the past-edit review', problem, location: 'reflectionReviewCli', nextSteps: [USAGE] });

// --topic-pack is read by requireBuiltinAiTopic, which refuses any other topic.
const VALUE_FLAGS = ['--model', '--cost-cap', '--ids', '--run-id', '--redo', '--topic-pack'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

/** The flags and their values; an unknown flag or a missing value stops the run before anything is spent. */
function readFlags(argv: readonly string[]): { values: Partial<Record<ValueFlag, string>>; dryRun: boolean } {
  const values: Partial<Record<ValueFlag, string>> = {};
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') { dryRun = true; continue; }
    const flag = VALUE_FLAGS.find(f => f === argv[i]);
    const value = argv[i + 1];
    if (!flag || value === undefined || value.startsWith('--')) throw fail(flag ? `${flag} has no value` : `unknown argument '${argv[i]}'`);
    values[flag] = value;
    i++;
  }
  return { values, dryRun };
}

const idList = (value: string | undefined): string[] => (value ?? '').split(',').map(s => s.trim()).filter(Boolean);

export function parseReviewArgs(argv: readonly string[], now: Date): Pick<ReviewRequest, 'model' | 'costCapUsd' | 'ids' | 'redo' | 'runId' | 'dryRun'> {
  const { values, dryRun } = readFlags(argv);
  const model = values['--model'];
  const costCapUsd = Number(values['--cost-cap']);
  if (!model) throw fail('--model is required');
  if (!(costCapUsd > 0)) throw fail('--cost-cap is required: a number of US dollars above zero');
  const redo = idList(values['--redo']);
  const ids = idList(values['--ids']);
  const runId = values['--run-id'] ?? `review-${now.toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw fail(`--run-id '${runId}' has characters a file name cannot take`);
  if (redo.length > 0 && !values['--run-id']) throw fail('--redo needs the --run-id of the run it replaces a proposal in');
  // --redo alone does only those ideas, not every rewritten one.
  return { model, costCapUsd, runId, redo, dryRun, ids: ids.length > 0 || redo.length > 0 ? ids : null };
}

function readCamps(dataRoot: string): ReviewCamp[] {
  return BUILTIN_AI_CONTEXT.camps.map(camp => ({
    pov: camp.key,
    nodes: (JSON.parse(fs.readFileSync(path.join(dataRoot, 'taxonomy', 'Origin', camp.taxonomyFile), 'utf-8')) as { nodes: ReviewCamp['nodes'] }).nodes,
  }));
}

/** The saved debate's title, or null when the debate is not saved or cannot be read. */
function readWordingRule(dataRoot: string): string {
  const { standardized, colloquial } = loadVocabularyDir(path.join(dataRoot, 'dictionary'));
  const rule = formatAmbiguousWordsRule(standardized as StandardizedTerm[], colloquial as ColloquialTerm[]);
  if (!rule) process.stderr.write(`[reflection-review] WARN: no ambiguous words in ${path.join(dataRoot, 'dictionary')}; the prompt has no wording rule\n`);
  return rule;
}

function debateTitles(dataRoot: string): ReviewRequest['debateTitle'] {
  const found = new Map<string, string | null>();
  return id => {
    if (!found.has(id)) {
      const file = path.join(dataRoot, 'debates', `debate-${path.basename(id)}.json`);
      let title: string | null = null;
      try {
        const debate = JSON.parse(fs.readFileSync(file, 'utf-8')) as { title?: string; topic?: { final?: string } };
        title = debate.title ?? debate.topic?.final ?? null;
      } catch (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        console.warn(`WARN: debate ${id} ${missing ? 'is not saved' : `could not be read: ${(err as Error).message}`}; the model is told it has no title`);
      }
      found.set(id, title);
    }
    return found.get(id)!;
  };
}

/** A provider names the status in its message: `Claude API error 400:`. 408 is a timeout, which may have been billed. */
const REFUSED_STATUS = /\b(?:API error|Claude|Gemini|OpenAI|Groq|DeepSeek|Moonshot|Ollama|Z\.AI) (4\d\d):/;

/** These statuses can be about one prompt; a key or a limit reported under them still stops the run. */
const PROMPT_STATUSES = [400, 413, 422];
const ACCOUNT_REFUSAL = /usage limit|credit balance|quota|billing|api[ _-]?key/i;

/** Whether the call was turned away before any work (a 4xx, a key limit, no usable key), and whether the next one would be too. */
export function refusedCall(err: unknown): Refusal | null {
  const e = err as Partial<ActionableError> | undefined;
  if (isKeyRoutingRefusal(err) || e?.location === 'aiAdapter.resolveApiKey') return 'run';
  const message = String(e?.message);
  const status = e?.httpStatus ?? Number(REFUSED_STATUS.exec(message)?.[1]);
  if (!(status >= 400 && status < 500) || status === 408) return null;
  return PROMPT_STATUSES.includes(status) && !ACCOUNT_REFUSAL.test(message) ? 'idea' : 'run';
}

function cliDeps(repoRoot: string): ReviewDeps {
  const adapter = createCLIAdapter(repoRoot);
  return {
    async generate(prompt, model) {
      let usage: TokenCount | undefined;
      const text = await adapter.generateText(prompt, model, { maxTokens: MAX_OUTPUT_TOKENS, noFallback: true, onUsage: u => { usage = u; } });
      return { text, usage: usage && (usage.inputTokens > 0 || usage.outputTokens > 0) ? usage : undefined };
    },
    cost: (model, u) => estimateCost(adapter.registry, model, { promptTokens: u.inputTokens, completionTokens: u.outputTokens }),
    embed: texts => adapter.computeEmbeddings!(texts),
    refused: refusedCall,
    now: () => new Date(),
    log: line => console.log(line),
  };
}

if (isBatchToolEntry('reflectionReviewCli')) {
  await requireBuiltinAiTopic(TOOL);
  const repoRoot = path.resolve(import.meta.dirname ?? '.', '..', '..');
  const args = parseReviewArgs(process.argv.slice(2), new Date());
  const dataRoot = resolveDataRoot(repoRoot);
  const result = await runReview({ ...args, dataRoot, camps: readCamps(dataRoot), debateTitle: debateTitles(dataRoot), wordingRule: readWordingRule(dataRoot) }, cliDeps(repoRoot));
  console.log(`Run ${args.runId}: ${result.done.length} done, ${result.failed.length} failed, ${result.notRun.length} not run; ${result.calls} calls, $${result.costUsd.toFixed(3)}`);
  if (!args.dryRun) console.log(`Review file: ${result.file}`);
}
