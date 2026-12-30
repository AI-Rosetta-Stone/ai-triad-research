// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Runs one or more parts of a draft the way the app does, saving every prompt and reply (t/3806, for t/3810).
//   npx tsx lib/debate/draftTest/run.ts --parts parts.json --ids ga-17 --match part --out <dir> [--print]
//   npx tsx lib/debate/draftTest/run.ts --draft policy.txt --ids P2 --match draft --out <dir> --model <id> [--fixed]
// --print writes the first-reading prompts and sends nothing. Without it, the draft text goes to the model's company.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModelRegistry, resolveBackend } from '../../ai-client/index.js';
import { BUILTIN_AI_CONTEXT as topic } from '../../topic/builtinContext.js';
import { createCLIAdapter } from '../aiAdapter.js';
import { allCampNodes } from '../campAccessors.js';
import { ActionableError } from '../errors.js';
import { resolvePoverInfo } from '../soulDocLoader.js';
import { loadTaxonomyIn, resolveRepoRoot } from '../taxonomyLoader.js';
import type { TranscriptEntry } from '../types/session.js';
import { initialAgenda } from './agenda.js';
import { assertDraftCompany, draftCamps, draftGrounding } from './host.js';
import { localNodeSelection } from './nodeSelection.js';
import { splitDraft } from './parts.js';
import { runPart } from './runPart.js';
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

async function main(): Promise<void> {
  const out = arg('out') ?? usage('No output folder was given.');
  const match = arg('match');
  if (match !== 'part' && match !== 'draft') usage('--match must be part or draft.');
  const ids = (arg('ids') ?? usage('No part ids were given.')).split(',');
  const print = process.argv.includes('--print');
  const model = print ? undefined : arg('model') ?? usage('A run needs --model.');

  const repoRoot = resolveRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const taxonomy = loadTaxonomyIn(topic, repoRoot);
  const soulFor = (camp: string) => resolvePoverInfo(camp as Parameters<typeof resolvePoverInfo>[0]).soul;
  const known = new Set([...allCampNodes(taxonomy), ...taxonomy.situations.nodes].map(n => n.id));
  const camps = draftCamps(topic, soulFor);
  const grounding = draftGrounding(topic, localNodeSelection(topic, taxonomy, soulFor));
  const adapter = model ? createCLIAdapter(repoRoot) : undefined;

  for (const { name, partId, test } of drafts(ids)) {
    if (process.argv.includes('--fixed')) test.parts.find(p => p.id === partId)!.fixed = true;
    if (model) assertDraftCompany(test, resolveBackend(model, loadModelRegistry(repoRoot)));
    const dir = path.join(out, `${name}-${match}`);
    fs.mkdirSync(dir, { recursive: true });
    const transcript: TranscriptEntry[] = [];
    const calls = new Map<string, number>();
    const result = await runPart(test, partId, transcript, {
      camps, grounding, matchAgainst: match, knownTaxonomyId: id => known.has(id),
      newId: () => randomUUID(), now: () => new Date().toISOString(),
      ask: async (prompt, camp) => {
        const n = (calls.get(camp) ?? 0) + 1;
        calls.set(camp, n);
        fs.writeFileSync(path.join(dir, `${camp}-${n}.prompt.txt`), prompt);
        if (!model) return NO_OBJECTION;
        // Only the named model: a fallback model may belong to a company the author did not keep.
        const reply = await adapter!.generateText(prompt, model, { noFallback: true });
        fs.writeFileSync(path.join(dir, `${camp}-${n}.reply.txt`), reply);
        return reply;
      },
      save: async (saved, added) => {
        if (added) transcript.push(added);
        if (model) fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ model, draft_test: saved, transcript }, null, 2));
      },
    });
    console.log(`${name}: ${model ? result.test.parts.find(p => p.id === partId)!.state : 'printed'}, ${[...calls.values()].reduce((a, b) => a + b, 0)} prompts in ${dir}`);
  }
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
