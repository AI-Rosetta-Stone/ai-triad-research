// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2430 (CL pilot, p/183#309): re-synthesise SAVED debates, optionally with the `sharedCondition` option on, and write the synthesis JSON to a folder you choose.
 * It reads each debate file, builds the same Phase 1-3 input the engine would, runs `runSynthesisPhases`, and writes `<out>/<debate file name>.synthesis.<on|off>.json`.
 * It never writes to the debate file, to the data repo, or anywhere under the data root (an `--out` inside it is refused).
 *
 *   Estimate, no model call, no key:
 *     npx tsx lib/debate/tools/resynthesizeSaved.ts --dir <debates folder> --model <model id> --shared-condition --dry-run
 *   Run (the key comes from the environment and is never printed; a cap is REQUIRED):
 *     GEMINI_API_KEY=... npx tsx lib/debate/tools/resynthesizeSaved.ts --debate <file> [--debate <file>] --out <folder> --model <model id> --shared-condition --cap-usd 1
 *
 * `--shared-condition` turns the option on (off without it, the baseline arm). `--dry-run` captures the exact Phase 1 prompt of each debate with no call and prints its
 * size and worst-case cost; Phase 2 sends the transcript again, so it is estimated at the transcript size; Phase 3 depends on Phase 1's reply and is NOT estimated.
 * The spend of a live run is counted per call at its WORST case (the full prompt and all of the output budget at the registry price), before the call; the run stops
 * before a call that would pass `--cap-usd`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../errors.js';
import { callProvider } from '../../ai-client/client.js';
import { loadModelRegistry, resolveModel, estimateCost } from '../../ai-client/registry.js';
import { redactFieldValue } from '../../flight-recorder/redact.js';
import { runSynthesisPhases, SYNTHESIS_TRANSCRIPT_WINDOW, type SynthesisInput } from '../synthesisPhases.js';
import { buildSynthesisEvidenceBase } from '../synthesisEvidenceBase.js';
import { formatRecentTranscript } from '../helpers.js';
import { synthesisBudgetFor } from '../synthesisBudget.js';
import { resolveDataRoot } from '../taxonomyLoader.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MAX_CAP_USD = 5;
const DEFAULT_OUTPUT_TOKENS = 8192;

const stop = (problem: string, next: string[]): never => {
  throw new ActionableError({ goal: 'Re-synthesise saved debates', problem, location: 'lib/debate/tools/resynthesizeSaved.ts', nextSteps: next });
};

export function argValues(argv: readonly string[], name: string): string[] {
  const out: string[] = [];
  argv.forEach((a, i) => { if (a === `--${name}` && argv[i + 1] && !argv[i + 1].startsWith('--')) out.push(argv[i + 1]); });
  return out;
}

export interface Plan { files: string[]; model: string; outDir: string | undefined; sharedCondition: boolean; dryRun: boolean; capUsd: number }

/** The run's inputs, checked. A NaN or missing cap would never stop a run, so a live run needs a number above 0 and at most {@link MAX_CAP_USD}. */
export function readPlan(argv: readonly string[]): Plan {
  const files = [...argValues(argv, 'debate'), ...argValues(argv, 'dir').flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.json')).sort().map(f => path.join(d, f)))];
  if (files.length === 0) stop('no debate file: pass --debate <file> (repeatable) or --dir <folder>', ['Name the saved debates to re-synthesise']);
  const model = argValues(argv, 'model')[0] ?? stop('--model <model id> is required', ['Name the registry model to synthesise with']);
  const dryRun = argv.includes('--dry-run');
  const capUsd = Number(argValues(argv, 'cap-usd')[0] ?? 'NaN');
  if (!dryRun && (!Number.isFinite(capUsd) || capUsd <= 0 || capUsd > MAX_CAP_USD)) stop(`a live run needs --cap-usd above 0 and at most ${MAX_CAP_USD}`, ['Pass --cap-usd, or use --dry-run for the estimate']);
  const outDir = argValues(argv, 'out')[0];
  if (!dryRun && !outDir) stop('a live run needs --out <folder>', ['Pass an output folder outside the data repo']);
  return { files, model, outDir, sharedCondition: argv.includes('--shared-condition'), dryRun, capUsd };
}

/** An `--out` inside the data root is refused: this tool writes no data. */
export function refuseDataRoot(outDir: string, dataRoot: string): void {
  const rel = path.relative(path.resolve(dataRoot), path.resolve(outDir));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) stop(`--out ${outDir} is inside the data root`, ['Choose a folder outside the data repo']);
}

/** The Phase 1-3 input of a saved debate (the engine's, from the saved session). */
export function inputOf(debate: Record<string, any>, model: string, sharedCondition: boolean): SynthesisInput { // eslint-disable-line @typescript-eslint/no-explicit-any
  const entries = debate.transcript ?? [];
  const summaries = debate.context_summaries;
  return {
    topic: debate.topic?.final ?? debate.topic?.refined ?? debate.topic?.original ?? '',
    transcript: formatRecentTranscript(entries, SYNTHESIS_TRANSCRIPT_WINDOW, summaries),
    audience: debate.origin?.config_summary?.audience,
    cruxTracker: debate.crux_tracker,
    hasSourceDoc: debate.source_type === 'document' || debate.source_type === 'url',
    debateId: debate.id,
    transcriptEntries: entries,
    contextSummaries: summaries,
    model,
    evidenceBase: buildSynthesisEvidenceBase(entries, debate.diagnostics),
    sharedCondition,
  };
}

const tokens = (chars: number): number => Math.ceil(chars / 4);

async function dryRun(plan: Plan): Promise<void> {
  const registry = loadModelRegistry(REPO_ROOT);
  const rows: Record<string, unknown>[] = [];
  let total = 0;
  for (const file of plan.files) {
    const input = inputOf(JSON.parse(fs.readFileSync(file, 'utf8')), plan.model, plan.sharedCondition);
    let phase1 = '';
    await runSynthesisPhases(input, async (prompt: string) => { phase1 = prompt; return '{}'; }, undefined, () => undefined, undefined, 1);
    const out = synthesisBudgetFor(plan.model, registry)?.first ?? DEFAULT_OUTPUT_TOKENS;
    const p1 = estimateCost(registry, plan.model, { promptTokens: tokens(phase1.length), completionTokens: out }) ?? Number.NaN;
    const p2 = estimateCost(registry, plan.model, { promptTokens: tokens(input.transcript.length), completionTokens: out }) ?? Number.NaN;
    total += p1 + p2;
    rows.push({ file: path.basename(file), phase1PromptTokens: tokens(phase1.length), transcriptTokens: tokens(input.transcript.length), phase1WorstUsd: Number(p1.toFixed(5)), phase2WorstUsdAtTranscriptSize: Number(p2.toFixed(5)) });
  }
  console.log(JSON.stringify({ debates: plan.files.length, option: plan.sharedCondition ? 'on' : 'off', model: plan.model, phase3: 'not estimated (depends on the Phase 1 reply)', worstUsdPhases1And2: Number(total.toFixed(4)), rows }, null, 2));
}

async function live(plan: Plan): Promise<void> {
  const apiKey: string = process.env.GEMINI_API_KEY ?? stop('GEMINI_API_KEY is not set in this shell (the key is never printed)', ['Set the key approved for this run, then rerun']);
  refuseDataRoot(plan.outDir as string, resolveDataRoot(REPO_ROOT));
  fs.mkdirSync(plan.outDir as string, { recursive: true });
  const registry = loadModelRegistry(REPO_ROOT);
  const { apiModelId, backend } = resolveModel(registry, plan.model);
  let spent = 0, calls = 0;
  for (const file of plan.files) {
    const warnings: string[] = [];
    const input = inputOf(JSON.parse(fs.readFileSync(file, 'utf8')), plan.model, plan.sharedCondition);
    input.registry = registry;
    const generate = async (prompt: string, _label: string, maxTokens?: number) => {
      const worst = estimateCost(registry, plan.model, { promptTokens: tokens(prompt.length), completionTokens: maxTokens ?? DEFAULT_OUTPUT_TOKENS }) ?? Number.POSITIVE_INFINITY;
      if (spent + worst > plan.capUsd) stop(`the $${plan.capUsd} cap would be passed by the next call (spent $${spent.toFixed(4)}); no call is made`, ['Nothing further is spent in this run; the files written so far are kept']);
      spent += worst; calls++; // worst case, counted before the call: a call that is sent and fails may still be billed
      const res = await callProvider(fetch, backend, prompt, apiModelId, apiKey, { maxTokens, temperature: 0.3, jsonMode: true, timeoutMs: 180_000, requestedModelId: plan.model });
      return { text: res.text, stopReason: res.stopReason };
    };
    const result = await runSynthesisPhases(input, generate, undefined, (ctx, problem, next) => warnings.push(`${ctx}: ${problem} (${next})`));
    const name = `${path.basename(file, '.json')}.synthesis.${plan.sharedCondition ? 'on' : 'off'}.json`;
    fs.writeFileSync(path.join(plan.outDir as string, name), JSON.stringify({ debate_id: input.debateId, option: plan.sharedCondition ? 'on' : 'off', model: plan.model, data: result.data, warnings, raw_responses: result.rawResponses }, null, 2));
    console.log(`wrote ${name} (${warnings.length} warnings)`);
  }
  console.log(JSON.stringify({ debates: plan.files.length, modelCalls: calls, worstCaseSpendUsd: Number(spent.toFixed(4)), capUsd: plan.capUsd }));
}

async function main(): Promise<void> {
  const plan = readPlan(process.argv.slice(2));
  if (plan.dryRun) await dryRun(plan); else await live(plan);
}

if (process.argv[1] && process.argv[1].endsWith('resynthesizeSaved.ts')) {
  main().catch((err: unknown) => { console.error(redactFieldValue('apiKey', err instanceof Error ? err.message : String(err))); process.exitCode = 1; });
}
