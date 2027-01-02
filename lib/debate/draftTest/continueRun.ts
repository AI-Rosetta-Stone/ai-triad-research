// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// For the command-line run only (t/3854): carry on from the saved first reading of an earlier run instead of paying for
// it again, and add a given proposed change to the list before the later rounds (t/3810 mark 5). The app uses neither.

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import { listing, type Listing, type PartTurn } from './listing.js';
import { renderStatement, type DraftReply } from './reply.js';
import { runPart, type RunPartDeps } from './runPart.js';
import type { DraftTest } from './types.js';
import { wordsIn } from './quote.js';

function refuse(problem: string): never {
  throw new ActionableError({
    goal: 'Continue from a saved first reading', problem, location: 'lib/debate/draftTest/continueRun.ts',
    nextSteps: ['Give --from the --out folder of a run of the same part, model and code, or leave --from out and pay for a new first reading.'],
  });
}

export type FirstReadingDeps = Pick<RunPartDeps, 'camps' | 'grounding' | 'taxonomy' | 'matchAgainst' | 'knownTaxonomyId'>;

/** The first-reading prompt each viewpoint would be sent now, built by the run itself. Nothing is sent. */
export async function firstReadingPrompts(test: DraftTest, partId: string, deps: FirstReadingDeps): Promise<Map<string, string>> {
  const prompts = new Map<string, string>();
  await runPart(test, partId, [], {
    ...deps, rounds: 1, newId: () => `unsent-${prompts.size}`, now: () => '', save: async () => {},
    ask: async (prompt, camp) => { prompts.set(camp, prompt); return '{"position":"none","problems":[],"taxonomy_ids":[]}'; },
  });
  return prompts;
}

/** The model an earlier run of this part used. */
export function savedModel(folder: string): string {
  return savedRun(folder).model;
}

function savedRun(folder: string): { model: string; draft_test: DraftTest; transcript: TranscriptEntry[] } {
  const file = path.join(folder, 'session.json');
  if (!fs.existsSync(file)) refuse(`There is no saved run in ${folder}.`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ReturnType<typeof savedRun>;
}

export interface FirstReading {
  /** The test with the part stopped after round 1, so `runPart` carries on at round 2. */
  test: DraftTest;
  entries: TranscriptEntry[];
  /** The saved first-round prompts and replies, by file name, and how many calls each camp's took. */
  files: { name: string; text: string }[];
  calls: Map<string, number>;
}

/**
 * The first round of a saved run of the same part. Refused when the part's text, its "can't change" mark, the model, the
 * viewpoints or any first-reading prompt differs from what was saved, so a stale answer is never mixed in.
 */
export async function loadFirstReading(
  folder: string, test: DraftTest, partId: string, model: string, deps: FirstReadingDeps,
): Promise<FirstReading> {
  const saved = savedRun(folder);
  if (saved.model !== model) refuse(`The saved run used ${saved.model}, not ${model}.`);
  const part = test.parts.find(p => p.id === partId)!;
  const before = saved.draft_test.parts.find(p => p.id === partId);
  if (!before || before.debated_text !== part.text) refuse(`The text of ${partId} differs from the text the saved run debated.`);
  if ((before.debated_fixed === true) !== (part.fixed === true)) refuse(`${partId} was debated with a different "can't change" mark.`);
  const entries = saved.transcript.filter(e => before.entry_ids.includes(e.id) && (e.metadata?.draft as PartTurn | undefined)?.round === 1);
  const answered = entries.map(e => (e.metadata!.draft as PartTurn).camp).sort().join(', ');
  const wanted = deps.camps.map(c => c.id).sort().join(', ');
  if (answered !== wanted) refuse(`The saved first reading is from ${answered || 'no viewpoint'}; this run has ${wanted}.`);

  const files: FirstReading['files'] = [];
  const calls = new Map<string, number>();
  const read = (name: string): string | undefined => (fs.existsSync(path.join(folder, name)) ? fs.readFileSync(path.join(folder, name), 'utf8') : undefined);
  for (const [camp, prompt] of await firstReadingPrompts(test, partId, deps)) {
    if (read(`${camp}-1.prompt.txt`) !== prompt) refuse(`The first-reading prompt for ${camp} differs from the saved one.`);
    // A retried first reading sent the same prompt again; a later round's prompt differs.
    for (let n = 1; read(`${camp}-${n}.prompt.txt`) === prompt; n++) {
      calls.set(camp, n);
      files.push({ name: `${camp}-${n}.prompt.txt`, text: prompt });
      const reply = read(`${camp}-${n}.reply.txt`);
      if (reply !== undefined) files.push({ name: `${camp}-${n}.reply.txt`, text: reply });
    }
  }
  const stopped = { ...part, state: 'stopped' as const, debated_text: part.text, debated_fixed: part.fixed === true, entry_ids: entries.map(e => e.id) };
  return { test: { ...test, parts: test.parts.map(p => (p.id === partId ? stopped : p)) }, entries, files, calls };
}

/**
 * A change to add to the list: `by` is the viewpoint it is shown as coming from, which is therefore not asked about it.
 * It hangs under a listed `problem`, or, on a part with none to use, under a new one given by `quote` and `what`.
 */
export interface Plant { by: string; problem?: string; quote?: string; what?: string; change: string; cost?: string }

/** The new problem a planted change brings with it, or none when it names a listed one. */
function plantedProblem(plant: Plant, partText: string, list: Listing): DraftReply['problems'] {
  if (plant.problem) {
    const listed = list.problems.map(p => p.id).join(', ') || 'none';
    return list.problems.some(p => p.id === plant.problem) ? [] : refuse(`There is no listed problem ${plant.problem}; this part lists ${listed}.`);
  }
  const quote = wordsIn(partText, plant.quote ?? '');
  if (!quote || !plant.what) refuse('Without "problem", give "what" and a "quote" that is in the part word for word.');
  return [{ quote: quote!, what: plant.what! }];
}

/**
 * The planted change as one more saved turn of the part. Its round is 0: listed for round 2, and not taken for any
 * viewpoint's first reading. `id` is the number the list gives it.
 */
export function plantChange(
  reading: FirstReading, partId: string, plant: Plant, ids: { entry: string; now: string },
): { reading: FirstReading; planted: Plant & { id: string; entry_id: string } } {
  const part = reading.test.parts.find(p => p.id === partId)!;
  if (part.fixed) refuse('A part that cannot change lists no proposed changes, so none can be planted.');
  const turns = reading.entries.map(e => e.metadata!.draft as PartTurn);
  if (!turns.some(t => t.camp === plant.by)) refuse(`"by" must be one of the viewpoints: ${turns.map(t => t.camp).join(', ')}.`);
  if (!plant.change) refuse('A planted change needs words.');
  const list = listing(turns);
  const reply: DraftReply = {
    problems: plantedProblem(plant, part.text, list), verdicts: [], notes: [], own: [], taxonomy_ids: [],
    fixes: [{ problem: plant.problem ?? 'N1', change: plant.change, ...(plant.cost ? { cost: plant.cost } : {}) }],
  };
  const turn: PartTurn = { part: partId, round: 0, camp: plant.by as SpeakerId, reply };
  const added = listing([...turns, turn]).fixes;
  if (added.length === list.fixes.length) refuse('The list already has this change for that problem.');
  const entry: TranscriptEntry = {
    id: ids.entry, timestamp: ids.now, type: 'statement', speaker: turn.camp, content: renderStatement(reply, list.words),
    taxonomy_refs: [], metadata: { draft: turn, planted: true },
  };
  const test = { ...reading.test, parts: reading.test.parts.map(p => (p.id === partId ? { ...part, entry_ids: [...part.entry_ids, entry.id] } : p)) };
  return { reading: { ...reading, test, entries: [...reading.entries, entry] }, planted: { ...plant, id: added[added.length - 1].id, entry_id: entry.id } };
}
