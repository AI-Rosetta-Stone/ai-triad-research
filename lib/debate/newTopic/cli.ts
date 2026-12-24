// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3176: `cli.ts --step <name> [--part <p>] --input <file> --out <file> [--model <id>]`, or `--plan` to list the calls
// without making any. The person's text arrives only through --input; the API key only through the environment.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCLIAdapter } from '../aiAdapter.js';
import { ActionableError } from '../errors.js';
import { planStep, runStep } from './run.js';
import { STEPS, type ModelCall, type StepName } from './types.js';

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface Args { step: StepName; part?: string; input: string; out?: string; model: string; plan: boolean }

export function parseArgs(argv: readonly string[]): Args {
  const value = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const step = value('--step') as StepName;
  const input = value('--input');
  const plan = argv.includes('--plan');
  if (!STEPS.includes(step) || !input || (!plan && !value('--out'))) {
    throw new ActionableError({
      goal: 'Run a new-topic setup step',
      problem: 'A required argument is missing or the step is unknown',
      location: 'lib/debate/newTopic/cli.ts',
      nextSteps: [`Usage: cli.ts --step <${STEPS.join('|')}> [--part <p>] --input <file> (--out <file> | --plan) [--model <id>]`],
    });
  }
  return { step, part: value('--part'), input, out: value('--out'), model: value('--model') ?? DEFAULT_MODEL, plan };
}

function modelCall(model: string): ModelCall {
  return async (prompt, maxOutputTokens) => {
    let used = { inputTokens: 0, outputTokens: 0, model };
    const text = await createCLIAdapter(repoRoot).generateText(prompt, model, { maxTokens: maxOutputTokens, jsonMode: true, onUsage: u => { used = u; } });
    return { text, ...used };
  };
}

/** Run the command. `call` is the paid call; tests pass a stub. Returns the process exit code. */
export async function main(argv: readonly string[], call?: ModelCall): Promise<number> {
  const args = parseArgs(argv);
  const input: unknown = JSON.parse(fs.readFileSync(args.input, 'utf-8'));
  if (args.plan) {
    process.stdout.write(JSON.stringify({ step: args.step, calls: planStep(args.step, input, args.model, args.part) }) + '\n');
    return 0;
  }
  const { rawAnswer, ...reply } = await runStep(args.step, input, call ?? modelCall(args.model), args.part);
  // Written on failure too, so what was spent is recorded; the refused text is kept beside it.
  fs.writeFileSync(args.out!, JSON.stringify(reply, null, 2) + '\n', 'utf-8');
  if (!reply.ok && rawAnswer !== undefined) fs.writeFileSync(`${args.out}.raw.txt`, rawAnswer, 'utf-8');
  return reply.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  });
}
