// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Runs one or more parts of a draft the way the app does, saving every prompt and reply (t/3806, for t/3810).
//   npx tsx lib/debate/draftTest/run.ts --parts parts.json --ids ga-17 --match part --out <dir> [--print]
//   npx tsx lib/debate/draftTest/run.ts --draft policy.txt --ids P2 --match draft --out <dir> --model <id> [--fixed]
// --print writes the first-reading prompts and sends nothing. Without it, the draft text goes to the model's company.
// Add --model to --print to print what that model would be sent: on Gemini Flash-Lite the taxonomy block is left out (t/3834).
// --cap <usd> refuses any call that could take the ledger (--ledger, default <out>/ledger.jsonl) past it.
//   npx tsx lib/debate/draftTest/run.ts --first-look --draft policy.txt --out <dir> [--print | --model <id>]
// --first-look reads the whole draft once per viewpoint (t/3791); nodes are always matched against the whole draft.
// A part that finishes its debate is then summarised and the list checked; both are in session.json.
// --check-model <id> picks another checking model than --model.
// --rounds 1 stops after the first reading.
// --run <n> keeps a repeat of the same part in its own folder. A planted part is a --parts file with the planted text in `text`.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateCost, getModelCapabilities, loadModelRegistry, resolveBackend } from '../../ai-client/index.js';
import { BUILTIN_AI_CONTEXT as topic } from '../../topic/builtinContext.js';
import { createCLIAdapter } from '../aiAdapter.js';
import { allCampNodes } from '../campAccessors.js';
import { ActionableError } from '../errors.js';
import { resolvePoverInfo } from '../soulDocLoader.js';
import { loadTaxonomyIn, resolveRepoRoot } from '../taxonomyLoader.js';
import type { TranscriptEntry } from '../types/session.js';
import { initialAgenda } from './agenda.js';
import { draftFirstLook } from './firstLook.js';
import { assertDraftCompany, draftCamps, draftGrounding, draftUsesTaxonomy } from './host.js';
import { localNodeSelection } from './nodeSelection.js';
import { splitDraft } from './parts.js';
import { runPart } from './runPart.js';
import { checkPart } from './check.js';
import { summarizePart } from './summary.js';
import { spendLedger } from './spendLedger.js';
import type { DraftPart, DraftTest } from './types.js';

const NO_OBJECTION = '{"position":"none","problems":[],"taxonomy_ids":[]}';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

function usage(problem: string): never {
  throw new ActionableError({
    goal: 'Run parts of a draft', problem, location: 'lib/debate/draftTest/run.ts',
    nextSteps: ['--parts <parts.json> or --draft <text file>, --ids <a,b>, --match part|draft, --out <dir>, then --print or --model <id>.'],
  });
}

/** An optional number above zero; anything else is refused, so a mistyped limit never means no limit. */
function positive(name: string): number | undefined {
  if (!process.argv.includes(`--${name}`)) return undefined;
  const value = Number(arg(name));
  return value > 0 ? value : usage(`--${name} must be a number above zero.`);
}

/** A draft per document: from a list of {doc, id, text} parts, or from a text file cut by the app's own splitter. */
function drafts(ids: string[]): { test: DraftTest; partId: string; name: string }[] {
  const partsFile = arg('parts');
  const draftFile = arg('draft');
  if (draftFile) {
    const parts = splitDraft(fs.readFileSync(draftFile, 'utf8'));
    return ids.map(id => ({ name: id, partId: id, test: { parts, agenda: initialAgenda(parts) } }));
  }
  if (!partsFile) usage('No draft was given.');
  const listed = JSON.parse(fs.readFileSync(partsFile, 'utf8')) as { doc: string; id: string; text: string }[];
  return ids.map(id => {
    const wanted = listed.find(p => p.id === id) ?? usage(`There is no part ${id} in ${partsFile}.`);
    const same = listed.filter(p => p.doc === wanted.doc);
    const parts: DraftPart[] = same.map((p, i) => ({ id: `P${i + 1}`, title: p.id, text: p.text, after: '\n\n', state: 'not_started', entry_ids: [] }));
    return { name: id, partId: `P${same.indexOf(wanted) + 1}`, test: { parts, agenda: parts.map(p => p.id) } };
  });
}

/** The output limit asked for, kept within the model's own when the registry names one. */
function withinModel(repoRoot: string, model: string, maxTokens: number | undefined): number | undefined {
  const most = getModelCapabilities(loadModelRegistry(repoRoot), model).maxOutputTokens;
  return maxTokens === undefined || most === undefined ? maxTokens : Math.min(maxTokens, most);
}

/** One call, refused if it could pass the cap, and written to the ledger whether it succeeds or not. */
async function paidReply(
  prompt: string, model: string, adapter: ReturnType<typeof createCLIAdapter>, ledger: ReturnType<typeof spendLedger>,
  stop: AbortController, call: object, maxTokens?: number,
): Promise<string> {
  const refusal = ledger.refuses(prompt, maxTokens);
  if (refusal) {
    console.error(refusal);
    stop.abort();
    throw new ActionableError({ goal: 'Run parts of a draft', problem: refusal, location: 'lib/debate/draftTest/run.ts', nextSteps: ['Raise --cap or run fewer parts.'] });
  }
  let used: { inputTokens: number; outputTokens: number } | undefined;
  try {
    // Only the named model: a fallback model may belong to a company the author did not keep.
    return await adapter.generateText(prompt, model, { noFallback: true, maxTokens, onUsage: u => { used = u; } });
  } finally {
    ledger.record(call, prompt, used, maxTokens);
  }
}

async function main(): Promise<void> {
  const out = arg('out') ?? usage('No output folder was given.');
  const firstLook = process.argv.includes('--first-look');
  const { match, ids } = firstLook ? firstLookTarget() : partTargets();
  const print = process.argv.includes('--print');
  const model = print ? undefined : arg('model') ?? usage('A run needs --model.');

  const run = arg('run');
  const cap = positive('cap');
  const rounds = positive('rounds');
  if (rounds !== undefined && !Number.isInteger(rounds)) usage('--rounds must be a whole number.');

  const repoRoot = resolveRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const taxonomy = loadTaxonomyIn(topic, repoRoot);
  const soulFor = (camp: string) => resolvePoverInfo(camp as Parameters<typeof resolvePoverInfo>[0]).soul;
  const known = new Set([...allCampNodes(taxonomy), ...taxonomy.situations.nodes].map(n => n.id));
  const camps = draftCamps(topic, soulFor);
  const grounding = draftGrounding(topic, localNodeSelection(topic, taxonomy, soulFor));
  const adapter = model ? createCLIAdapter(repoRoot) : undefined;
  const ledger = spendLedger(arg('ledger') ?? path.join(out, 'ledger.jsonl'), cap, (tokensIn, tokensOut) =>
    model ? estimateCost(loadModelRegistry(repoRoot), model, { promptTokens: tokensIn, completionTokens: tokensOut }) ?? undefined : undefined);
  const stop = new AbortController();

  const named = arg('model');
  const ideas = named ? draftUsesTaxonomy(named, loadModelRegistry(repoRoot)) : true;
  const setup: Setup = { out, match, run, model, repoRoot, ideas, camps, grounding, known, adapter, ledger, stop, rounds };
  if (firstLook) await runFirstLook(setup);
  else await runParts(ids, setup);
  if (stop.signal.aborted) {
    console.error('Stopped at the cap.');
    process.exitCode = 1;
  }
}

function partTargets(): { match: 'part' | 'draft'; ids: string[] } {
  const match = arg('match');
  if (match !== 'part' && match !== 'draft') usage('--match must be part or draft.');
  return { match, ids: (arg('ids') ?? usage('No part ids were given.')).split(',') };
}

/** The first look has no single part to match against, so asking for that is refused rather than ignored. */
function firstLookTarget(): { match: 'draft'; ids: string[] } {
  if ((arg('match') ?? 'draft') !== 'draft') usage('The first look matches the whole draft; leave --match out or give draft.');
  return { match: 'draft', ids: [] };
}

async function runParts(ids: string[], setup: Setup): Promise<void> {
  for (const draft of drafts(ids)) {
    await runDraft(draft, setup);
    if (setup.stop.signal.aborted) break;
  }
}

/** Saves each prompt, raw reply and, after a paid run, the answers and the agenda they give. */
async function runFirstLook(s: Setup): Promise<void> {
  const { run, model } = s;
  const file = arg('draft') ?? usage('--first-look needs --draft <text file>.');
  const name = path.basename(file, path.extname(file));
  const parts = splitDraft(fs.readFileSync(file, 'utf8'));
  const test: DraftTest = { parts, agenda: initialAgenda(parts) };
  if (model) assertDraftCompany(test, resolveBackend(model, loadModelRegistry(s.repoRoot)));
  const dir = path.join(s.out, `${name}-first-look${run ? `-r${run}` : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  const unsent = JSON.stringify({ parts: parts.map(p => ({ part: p.id, answer: 'none' })) });
  const calls = new Map<string, number>();
  const result = await draftFirstLook(test, {
    camps: s.camps, grounding: s.grounding, taxonomy: s.ideas, signal: s.stop.signal,
    ask: async (prompt, camp, maxTokens) => {
      const n = (calls.get(camp) ?? 0) + 1;
      calls.set(camp, n);
      fs.writeFileSync(path.join(dir, `${camp}-${n}.prompt.txt`), prompt);
      if (!model) return unsent;
      const reply = await paidReply(prompt, model, s.adapter!, s.ledger, s.stop, { name, firstLook: true, run, camp, n, model }, withinModel(s.repoRoot, model, maxTokens));
      fs.writeFileSync(path.join(dir, `${camp}-${n}.reply.txt`), reply);
      return reply;
    },
  });
  if (model) {
    const sorted = result.test.parts.map(p => ({ id: p.id, text: p.text, sort: p.sort, sort_needs: p.sort_needs }));
    const saved = { model, unanswered: result.unanswered, missing: result.missing, stopped: s.stop.signal.aborted, agenda: result.test.agenda, parts: sorted };
    fs.writeFileSync(path.join(dir, 'first-look.json'), JSON.stringify(saved, null, 2));
  }
  console.log(`${name}: ${parts.length} parts, ${[...calls.values()].reduce((a, b) => a + b, 0)} prompts in ${dir}`);
  if (model) console.log(`spent so far: $${s.ledger.spent().toFixed(4)}; no usable answer from: ${result.unanswered.join(', ') || 'none'}`);
}

interface Setup {
  out: string;
  match: 'part' | 'draft';
  run: string | undefined;
  model: string | undefined;
  /** Whether the debaters are given their taxonomy ideas. */
  ideas: boolean;
  repoRoot: string;
  camps: ReturnType<typeof draftCamps>;
  grounding: ReturnType<typeof draftGrounding>;
  known: Set<string>;
  adapter: ReturnType<typeof createCLIAdapter> | undefined;
  ledger: ReturnType<typeof spendLedger>;
  stop: AbortController;
  rounds: number | undefined;
}

/** The finished part's list of problems, then the second reader's check, each with its own prompt and reply saved. */
async function summarize(
  test: DraftTest, partId: string, transcript: TranscriptEntry[], { dir, model, name }: { dir: string; model: string; name: string }, s: Setup,
): Promise<void> {
  const call = (step: 'summary' | 'check', stepModel: string) => {
    let n = 0;
    return async (prompt: string): Promise<string> => {
      n += 1;
      fs.writeFileSync(path.join(dir, `${step}-${n}.prompt.txt`), prompt);
      const reply = await paidReply(prompt, stepModel, s.adapter!, s.ledger, s.stop, { name, step, run: s.run, n, model: stepModel });
      fs.writeFileSync(path.join(dir, `${step}-${n}.reply.txt`), reply);
      return reply;
    };
  };
  const save = async (saved: DraftTest): Promise<void> => { fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ model, draft_test: saved, transcript }, null, 2)); };
  const summarised = await summarizePart(test, partId, transcript, { signal: s.stop.signal, ask: call('summary', model), save });
  if (!summarised.parts.find(p => p.id === partId)!.problems) return;
  const checkModel = arg('check-model') ?? model;
  const registry = loadModelRegistry(s.repoRoot);
  const backend = resolveBackend(checkModel, registry);
  const runBackend = resolveBackend(model, registry);
  // Whoever runs the command is the author: the companies of the two models named are the ones kept.
  const kept = summarised.ai_companies ?? { run: runBackend, ...(backend === runBackend ? {} : { check: backend }) };
  await checkPart({ ...summarised, ai_companies: kept }, partId, transcript, {
    signal: s.stop.signal, ask: call('check', checkModel), save, model: checkModel, backend, sameFamily: backend === runBackend,
  });
}

/** One part, with its prompts, replies and session in a folder of its own. Without a model nothing is sent. */
async function runDraft({ name, partId, test }: ReturnType<typeof drafts>[number], s: Setup): Promise<void> {
  const { match, run, model } = s;
  if (process.argv.includes('--fixed')) test.parts.find(p => p.id === partId)!.fixed = true;
  if (model) assertDraftCompany(test, resolveBackend(model, loadModelRegistry(s.repoRoot)));
  const dir = path.join(s.out, `${name}-${match}${run ? `-r${run}` : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  const transcript: TranscriptEntry[] = [];
  const calls = new Map<string, number>();
  const result = await runPart(test, partId, transcript, {
    camps: s.camps, grounding: s.grounding, taxonomy: s.ideas, matchAgainst: match, signal: s.stop.signal, rounds: s.rounds, knownTaxonomyId: id => s.known.has(id),
    newId: () => randomUUID(), now: () => new Date().toISOString(),
    ask: async (prompt, camp) => {
      const n = (calls.get(camp) ?? 0) + 1;
      calls.set(camp, n);
      fs.writeFileSync(path.join(dir, `${camp}-${n}.prompt.txt`), prompt);
      if (!model) return NO_OBJECTION;
      const reply = await paidReply(prompt, model, s.adapter!, s.ledger, s.stop, { name, match, run, camp, n, model });
      fs.writeFileSync(path.join(dir, `${camp}-${n}.reply.txt`), reply);
      return reply;
    },
    save: async (saved, added) => {
      if (added) transcript.push(added);
      if (model) fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ model, draft_test: saved, transcript }, null, 2));
    },
  });
  const state = result.test.parts.find(p => p.id === partId)!.state;
  if (model && state === 'done') await summarize(result.test, partId, transcript, { dir, model, name }, s);
  console.log(`${name}: ${model ? state : 'printed'}, ${[...calls.values()].reduce((a, b) => a + b, 0)} debater prompts in ${dir}`);
  if (model) console.log(`spent so far: $${s.ledger.spent().toFixed(4)}`);
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
