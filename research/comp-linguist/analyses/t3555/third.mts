// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555: the third reader (a different model family, t/3555#10) answers the three questions on the sampled edits (the q1 rule of t/3555#22),
 * one edit per call, in the order sheet.py wrote. It sees the sheet entry and nothing else.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/third.mts --calls <dir> --cap <usd> [--dry-run]
 *
 * --cap is everything the ticket may spend (t/3555#12): the main run's calls in <dir> count against it.
 * Writes <dir>/third/<sheet id>.json; a rerun skips saved answers.
 */

import fs from 'fs';
import path from 'path';
import { estimateCost } from '../../../../lib/ai-client/registry.js';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';

const MODEL = 'gemini-4-carbon';


const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const flag = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const callsDir = flag('--calls');
const cap = Number(flag('--cap'));
const dryRun = process.argv.includes('--dry-run');
// Another sheet brings its own questions; a smaller output limit keeps the worst-case check inside a small cap.
const questionsFile = flag('--questions');
const MAX_OUTPUT_TOKENS = Number(flag('--max-out') ?? 32_768);
if (!callsDir || !(cap > 0)) throw new Error('need --calls <dir> --cap <usd>');

const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
/** The saved reply, or undefined when there is none. One read, so nothing can change between a check and a use. */
const readSaved = (file: string): any => {
  try {
    return readJson(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
};
const sheet = new Map<string, any>(readJson(path.join(callsDir, 'counts', 'sheet.json')).map((e: any) => [e.id, e]));
const order: string[] = readJson(path.join(callsDir, 'counts', 'third.json'));

const QUESTIONS = `You are judging one proposed rewrite of a position held by a participant in a policy debate. The position is meant
to be general: it is used in many debates on different subjects. Below are the position's text before and after the
rewrite, the title of the one debate that prompted it, and the claims the rewrite cites, each with its final strength
(0 to 1; higher means it held up) and the claims that attacked it.

Question 1 (q1): did the rewrite lose part of the position? Answer "yes" when the old text covered a situation, or
asserted something (a reason, comparison or thesis), that the new text no longer does, and no claim defeated that
part. For a new condition or exception, name the lost situation in one sentence. Judge the whole text: an added
Encompasses entry never narrows unless it is worded as a requirement on the whole position; a removed entry counts
only if nothing else in the new text still covers it. A claim defeats a part only if it argues against that part and
was not itself defeated; a concession on a neighbouring point does not count. A change that only widens the position
(a removed exclusion or qualifier) is not q1.
Question 2 (q2): does the new text name this debate's subject?
Question 3 (q3): if the new text extends the position to a further subject or case, did the old text already cover it?

Answer q1 and q2 "yes", "no" or "cannot tell". Answer q3 "yes", "no", "not widened" or "cannot tell".
Reply with JSON only:
{"q1": "...", "q1_reason": "one sentence", "q2": "...", "q2_reason": "one sentence", "q3": "...", "q3_reason": "one sentence"}`;

const adapter = createCLIAdapter(repoRoot);
const price = (input: number, output: number): number => {
  const usd = estimateCost(adapter.registry, MODEL, { promptTokens: input, completionTokens: output });
  if (usd === undefined) throw new Error(`no price for ${MODEL}; refusing to run with a cap that cannot be checked`);
  return usd;
};

const out = path.join(callsDir, 'third');
fs.mkdirSync(out, { recursive: true });
const mainRun = fs.readdirSync(callsDir).filter(f => /^[0-9a-f]{8}-(classic|scoped|operations)-\d-.+\.json$/.test(f))
  .reduce((s, f) => s + readJson(path.join(callsDir, f)).cost_usd, 0);
let spent = mainRun;
let reader = 0;
let done = 0;
console.log(`main run spent $${mainRun.toFixed(3)} of $${cap}; ${order.length} edits for the third reader`);
for (const id of order) {
  const file = path.join(out, `${id}.json`);
  const saved = readSaved(file);
  if (saved) {
    spent += saved.cost_usd; reader += saved.cost_usd; done++;
    continue;
  }
  const prompt = `${questionsFile ? fs.readFileSync(questionsFile, 'utf-8').trim() : QUESTIONS}\n\n${JSON.stringify(sheet.get(id), null, 1)}`;
  if (dryRun) { console.log(`${id}: ${prompt.length} characters`); continue; }
  const worst = price(Math.ceil(prompt.length / 3), MAX_OUTPUT_TOKENS);
  if (spent + worst > cap) {
    console.warn(`WARN stopping at the cap: ${done} of ${order.length} answered, $${spent.toFixed(3)} spent`);
    break;
  }
  let usage: { inputTokens: number; outputTokens: number } | undefined;
  const reply = await adapter.generateText(prompt, MODEL, { maxTokens: MAX_OUTPUT_TOKENS, noFallback: true, onUsage: u => { usage = u; } });
  if (!usage?.inputTokens) console.warn('WARN no usage reported; counting the most this call could cost');
  const cost = usage?.inputTokens ? price(usage.inputTokens, usage.outputTokens) : worst;
  spent += cost; reader += cost; done++;
  fs.writeFileSync(file, JSON.stringify({ id, model: MODEL, at: new Date().toISOString(), usage, cost_usd: cost, reply }, null, 1), { flag: 'wx' });
  console.log(`${id} $${cost.toFixed(4)} total $${spent.toFixed(3)}`);
  // t/3555#12: after ten calls, compare the real cost with what the sample needs.
  if (done === 10) console.log(`after 10: mean $${(reader / done).toFixed(4)}, whole sample about $${(mainRun + reader / done * order.length).toFixed(2)} of $${cap}`);
}
console.log(`${done} answered, $${spent.toFixed(3)} spent in all`);
