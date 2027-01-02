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
// A model the registry doesn't mark for Test my draft (`draft_test`) is refused; --any-model runs it, to measure it.
// --rounds 1 stops after the first reading.
// --from <dir> (the --out of an earlier run of the same part, match and --run) starts at the later rounds from its saved
// first reading, with no first-reading call; with --print it writes the second round's prompts (t/3854).
// --plant <file.json> adds {by, problem | quote + what, change, cost?} to the list before those rounds; session.json marks
// it `planted`. `by` is shown as its proposer and is not asked about it.
// --earlier <dir>[,<dir>] adds the app's EARLIER PARTS text, from the lists that earlier runs of other parts of this
// draft saved (their --out folders); without it no part has earlier ones (t/3894).
// --run <n> keeps a repeat of the same part in its own folder. A planted part is a --parts file with the planted text in `text`.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getModelCapabilities, loadModelRegistry, resolveBackend } from '../../ai-client/index.js';
import { BUILTIN_AI_CONTEXT as topic } from '../../topic/builtinContext.js';
import { createCLIAdapter } from '../aiAdapter.js';
import { allCampNodes } from '../campAccessors.js';
import { ActionableError } from '../errors.js';
import { resolvePoverInfo } from '../soulDocLoader.js';
import { loadTaxonomyIn, resolveRepoRoot } from '../taxonomyLoader.js';
import type { TranscriptEntry } from '../types/session.js';
import { initialAgenda } from './agenda.js';
import { readSavedLists, withEarlierLists } from './earlier.js';
import { limitCost } from '../servedCost.js';
import { loadFirstReading, plantChange, savedModel, type FirstReading, type Plant } from './continueRun.js';
import { draftFirstLook } from './firstLook.js';
import { DRAFT_CHECK_TIMEOUT_MS, assertDraftCompany, draftCamps, draftGrounding, draftModelAccess, draftReadTokens, draftUsesTaxonomy } from './host.js';
import { localNodeSelection } from './nodeSelection.js';
import { splitDraft } from './parts.js';
import { runPart } from './runPart.js';
import { checkPart } from './check.js';
import { askReasons } from './why.js';
import { groupProblems } from './join.js';
import { summarizePart } from './summary.js';
import { draftWording } from './callCount.js';
import { wordPart } from './wording.js';
import { paidReply, spendLedger } from './spendLedger.js';
import { addDraftCall, type DraftCallLog, type RecordCall } from './callLog.js';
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

const here = (): string => resolveRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

/** The debaters' model must be one the app would offer, unless the run is to measure it. */
function assertDraftModel(model: string): void {
  const registry = loadModelRegistry(here());
  if (process.argv.includes('--any-model') || draftModelAccess(model, registry) !== 'off') return;
  usage(`${model} is not marked for Test my draft in ai-models.json. Add --any-model to run it anyway.`);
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

async function main(): Promise<void> {
  const out = arg('out') ?? usage('No output folder was given.');
  const firstLook = process.argv.includes('--first-look');
  const { match, ids } = firstLook ? firstLookTarget() : partTargets();
  const print = process.argv.includes('--print');
  const model = print ? undefined : arg('model') ?? usage('A run needs --model.');

  const run = arg('run');
  if (model) assertDraftModel(model);
  const cap = positive('cap');
  const rounds = positive('rounds');
  if (rounds !== undefined && !Number.isInteger(rounds)) usage('--rounds must be a whole number.');
  const from = sourceFolder(out, firstLook);
  assertEarlier(firstLook);

  const repoRoot = here();
  const taxonomy = loadTaxonomyIn(topic, repoRoot);
  const soulFor = (camp: string) => resolvePoverInfo(camp as Parameters<typeof resolvePoverInfo>[0]).soul;
  const known = new Set([...allCampNodes(taxonomy), ...taxonomy.situations.nodes].map(n => n.id));
  const camps = draftCamps(topic, soulFor);
  const grounding = draftGrounding(topic, localNodeSelection(topic, taxonomy, soulFor));
  const adapter = model ? createCLIAdapter(repoRoot) : undefined;
  const ledger = spendLedger(arg('ledger') ?? path.join(out, 'ledger.jsonl'), cap, (called, usage, served) =>
    limitCost(loadModelRegistry(repoRoot), called, served, usage));
  const stop = new AbortController();

  const named = arg('model');
  const ideas = named ? draftUsesTaxonomy(named, loadModelRegistry(repoRoot)) : true;
  const setup: Setup = { from, out, match, run, model, repoRoot, ideas, camps, grounding, known, adapter, ledger, stop, rounds };
  if (firstLook) await runFirstLook(setup);
  else await runParts(ids, setup);
  if (stop.signal.aborted) {
    console.error('Stopped at the cap.');
    process.exitCode = 1;
  }
}

/** The --from folder, when one is given. */
function sourceFolder(out: string, firstLook: boolean): string | undefined {
  const from = arg('from');
  if (process.argv.includes('--from') && (!from || firstLook || path.resolve(from) === path.resolve(out))) usage('--from needs the folder of an earlier run of a part, other than --out.');
  if (process.argv.includes('--plant') && (!arg('plant') || !from)) usage('--plant <file.json> works only with --from.');
  return from;
}

function assertEarlier(firstLook: boolean): void {
  if (process.argv.includes('--earlier') && (!arg('earlier') || firstLook)) usage('--earlier <dir>[,<dir>] works only when running parts.');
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

/** Keeps each try of each call in the folder's calls.json (t/3990), as the app keeps them with the debate. */
function callsIn(dir: string): (model: string) => RecordCall {
  const file = path.join(dir, 'calls.json');
  let log: DraftCallLog = {};
  return model => call => {
    log = addDraftCall(log, { ...call, model });
    fs.writeFileSync(file, JSON.stringify(log));
  };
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
    ...(model ? { record: callsIn(dir)(model) } : {}),
    ask: async (prompt, camp, maxTokens) => {
      const n = (calls.get(camp) ?? 0) + 1;
      calls.set(camp, n);
      fs.writeFileSync(path.join(dir, `${camp}-${n}.prompt.txt`), prompt);
      if (!model) return unsent;
      const reply = await paidReply(prompt, model, s.adapter!, s.ledger, s.stop, { name, firstLook: true, run, camp, n }, withinModel(s.repoRoot, model, maxTokens));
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
  from: string | undefined;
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

/** The finished part's list of problems, the second reader's check and each reader's reasons, each with its own prompt and reply saved. */
async function summarize(
  test: DraftTest, partId: string, transcript: TranscriptEntry[], saveAs: Summarising, s: Setup,
): Promise<void> {
  const { dir, model, name, planted, calledBy } = saveAs;
  const call = (step: 'summary' | 'check' | 'join' | 'mark' | 'wording', stepModel: string) => {
    let n = 0;
    return async (prompt: string): Promise<string> => {
      n += 1;
      fs.writeFileSync(path.join(dir, `${step}-${n}.prompt.txt`), prompt);
      const most = getModelCapabilities(loadModelRegistry(s.repoRoot), stepModel).maxOutputTokens;
      const reply = await paidReply(prompt, stepModel, s.adapter!, s.ledger, s.stop, { name, step, run: s.run, n }, draftReadTokens(most),
        step === 'check' ? { timeoutMs: DRAFT_CHECK_TIMEOUT_MS, retryTimeout: false } : undefined);
      fs.writeFileSync(path.join(dir, `${step}-${n}.reply.txt`), reply);
      return reply;
    };
  };
  let latest = test;
  const save = async (saved: DraftTest): Promise<void> => {
    latest = saved;
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ model, draft_test: saved, transcript, planted }, null, 2));
  };
  const summarised = await summarizePart(test, partId, transcript, { signal: s.stop.signal, ask: call('summary', model), save, record: calledBy(model) });
  if (!summarised.parts.find(p => p.id === partId)!.problems) return;
  const checkModel = arg('check-model') ?? model;
  const registry = loadModelRegistry(s.repoRoot);
  const backend = resolveBackend(checkModel, registry);
  const runBackend = resolveBackend(model, registry);
  // Whoever runs the command is the author: the companies of the two models named are the ones kept.
  const kept = summarised.ai_companies ?? { run: runBackend, ...(backend === runBackend ? {} : { check: backend }) };
  await checkPart({ ...summarised, ai_companies: kept }, partId, transcript, {
    signal: s.stop.signal, ask: call('check', checkModel), save, model: checkModel, backend, sameFamily: backend === runBackend, record: calledBy(checkModel),
  });
  const asking = { join: call('join', model), mark: call('mark', model) };
  const grouped = await groupProblems(latest, partId, { signal: s.stop.signal, ask: (prompt, step) => asking[step](prompt), model, save, record: calledBy(model) });
  const worded = !draftWording.on ? grouped : await wordPart(grouped, partId, transcript, { signal: s.stop.signal, ask: call('wording', model), model, save, record: calledBy(model) });
  await reasons(worded, partId, transcript, saveAs, save, s);
}

interface Summarising { dir: string; model: string; name: string; ideas: boolean; planted?: object; calledBy: (model: string) => RecordCall }

/** Each reader's reasons, asked of the debaters' model once the list is checked. */
async function reasons(
  test: DraftTest, partId: string, transcript: TranscriptEntry[], { dir, model, name, ideas, calledBy }: Summarising,
  write: (saved: DraftTest) => Promise<void>, s: Setup,
): Promise<void> {
  let latest = test;
  const calls = new Map<string, number>();
  await askReasons(test, partId, transcript, {
    camps: s.camps, grounding: s.grounding, taxonomy: ideas, matchAgainst: s.match, signal: s.stop.signal, record: calledBy(model),
    ask: async (prompt, camp) => {
      const n = (calls.get(camp) ?? 0) + 1;
      calls.set(camp, n);
      fs.writeFileSync(path.join(dir, `why-${camp}-${n}.prompt.txt`), prompt);
      const most = getModelCapabilities(loadModelRegistry(s.repoRoot), model).maxOutputTokens;
      const reply = await paidReply(prompt, model, s.adapter!, s.ledger, s.stop, { name, step: 'why', run: s.run, camp, n }, draftReadTokens(most));
      fs.writeFileSync(path.join(dir, `why-${camp}-${n}.reply.txt`), reply);
      return reply;
    },
    save: async change => { latest = change(latest); await write(latest); return latest; },
  });
}

/** The saved first reading of the same part, checked against this run, with the planted change added when one is given. */
async function continuation(
  folder: string, test: DraftTest, partId: string, ideas: boolean, s: Setup,
): Promise<{ reading: FirstReading; planted?: object }> {
  const model = arg('model') ?? savedModel(folder);
  const reading = await loadFirstReading(folder, test, partId, model, {
    camps: s.camps, grounding: s.grounding, taxonomy: ideas, matchAgainst: s.match, knownTaxonomyId: id => s.known.has(id),
  });
  const file = arg('plant');
  if (!file) return { reading };
  return plantChange(reading, partId, JSON.parse(fs.readFileSync(file, 'utf8')) as Plant, { entry: randomUUID(), now: new Date().toISOString() });
}

/** The folder a part is run into, and what it starts from: nothing, or a saved first reading (checked before any write). */
async function openPart(name: string, partId: string, test: DraftTest, s: Setup) {
  const folder = `${name}-${s.match}${s.run ? `-r${s.run}` : ''}`;
  const dir = path.join(s.out, folder);
  const source = s.from ? path.join(s.from, folder) : undefined;
  // Without --model (printing), the saved run's model decides whether the taxonomy ideas are in the prompts.
  const ideas = source && !arg('model') ? draftUsesTaxonomy(savedModel(source), loadModelRegistry(s.repoRoot)) : s.ideas;
  const from = source ? await continuation(source, test, partId, ideas, s) : undefined;
  fs.mkdirSync(dir, { recursive: true });
  if (!from) return { dir, ideas, test, transcript: [] as TranscriptEntry[], calls: new Map<string, number>(), rounds: s.rounds, planted: undefined };
  for (const file of from.reading.files) fs.writeFileSync(path.join(dir, file.name), file.text);
  // Printing stops after the second round: the stand-in replies could not carry a part further.
  const rounds = s.model ? s.rounds : 2;
  return { dir, ideas, test: from.reading.test, transcript: [...from.reading.entries], calls: new Map(from.reading.calls), rounds, planted: from.planted };
}

/** One camp's call: the prompt is saved, and without a model nothing is sent. */
function asker(name: string, dir: string, calls: Map<string, number>, s: Setup): (prompt: string, camp: string) => Promise<string> {
  const { match, run, model } = s;
  const printed = new Map<string, string>();
  return async (prompt, camp) => {
    // Printing: the stand-in reply may be refused and asked again; the same prompt is written once.
    if (!model && printed.get(camp) === prompt) return NO_OBJECTION;
    printed.set(camp, prompt);
    const n = (calls.get(camp) ?? 0) + 1;
    calls.set(camp, n);
    fs.writeFileSync(path.join(dir, `${camp}-${n}.prompt.txt`), prompt);
    if (!model) return NO_OBJECTION;
    const reply = await paidReply(prompt, model, s.adapter!, s.ledger, s.stop, { name, match, run, camp, n });
    fs.writeFileSync(path.join(dir, `${camp}-${n}.reply.txt`), reply);
    return reply;
  };
}

/** The draft with the saved lists of --earlier on it, or unchanged without the option. */
function withEarlier(test: DraftTest, partId: string, name: string): DraftTest {
  const dirs = arg('earlier');
  if (!dirs) return test;
  // A --parts file has ids for titles; the app's titles come from its splitter.
  const title = (p: DraftPart): string => (arg('draft') ? p.title : splitDraft(p.text)[0]?.title ?? p.title);
  const filled = withEarlierLists(test, partId, readSavedLists(dirs.split(',')), title);
  console.log(`${name}: earlier parts filled from saved lists: ${filled.used.length}`);
  return filled.test;
}

/** One part, with its prompts, replies and session in a folder of its own. Without a model nothing is sent. */
async function runDraft({ name, partId, test }: ReturnType<typeof drafts>[number], s: Setup): Promise<void> {
  const { match, model } = s;
  if (process.argv.includes('--fixed')) test.parts.find(p => p.id === partId)!.fixed = true;
  if (model) assertDraftCompany(test, resolveBackend(model, loadModelRegistry(s.repoRoot)));
  const opened = await openPart(name, partId, withEarlier(test, partId, name), s);
  const { dir, transcript, calls, planted } = opened;
  // One list for the part: every step after the debate adds to it.
  const calledBy = callsIn(dir);
  const result = await runPart(opened.test, partId, transcript, {
    camps: s.camps, grounding: s.grounding, taxonomy: opened.ideas, matchAgainst: match, signal: s.stop.signal, record: model ? calledBy(model) : undefined, rounds: opened.rounds, knownTaxonomyId: id => s.known.has(id),
    newId: () => randomUUID(), now: () => new Date().toISOString(),
    ask: asker(name, dir, calls, s),
    save: async (saved, added) => {
      if (added) transcript.push(added);
      if (model) fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ model, draft_test: saved, transcript, planted }, null, 2));
    },
  });
  const state = result.test.parts.find(p => p.id === partId)!.state;
  if (model && state === 'done') await summarize(result.test, partId, transcript, { dir, model, name, planted, ideas: opened.ideas, calledBy }, s);
  console.log(`${name}: ${model ? state : 'printed'}, ${[...calls.values()].reduce((a, b) => a + b, 0)} debater prompts in ${dir}`);
  if (model) console.log(`spent so far: $${s.ledger.spent().toFixed(4)}`);
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
