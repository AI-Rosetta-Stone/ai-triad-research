// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3584: the idea rewrites on the PI's computer that data main does not have, run through the t/3553 scope
 * comparison, and the new ideas against their nearest existing ones. No model call but the local embedder.
 * Reads the data folder and its origin/main; writes only under --out.
 *
 *   npx tsx research/comp-linguist/analyses/t3584/check.mts --data <data repo> --out <dir>
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { compareScope } from '../../../../lib/debate/editWeighing.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const flag = (name: string): string => {
  const i = process.argv.indexOf(name);
  if (i === -1 || !process.argv[i + 1]) throw new Error(`need ${name}`);
  return process.argv[i + 1];
};
const data = flag('--data');
const out = flag('--out');
const embed = (texts: string[]) => createdAdapter.computeEmbeddings!(texts);
const createdAdapter = createCLIAdapter(repoRoot);

const cosine = (a: number[], b: number[]): number => {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return dot / Math.sqrt(aa * bb);
};

const local: any[] = [];
const main = new Map<string, any>();
for (const camp of ['accelerationist', 'safetyist', 'skeptic']) {
  const rel = `taxonomy/Origin/${camp}.json`;
  const committed = execFileSync('git', ['-C', data, 'show', `origin/main:${rel}`], { maxBuffer: 1 << 28 }).toString('utf-8');
  for (const n of JSON.parse(committed).nodes) main.set(n.id, n);
  local.push(...JSON.parse(fs.readFileSync(path.join(data, rel), 'utf-8')).nodes);
}

const rewritten = local.filter(n => main.has(n.id) && (main.get(n.id).description !== n.description || main.get(n.id).label !== n.label));
const fresh = local.filter(n => !main.has(n.id));

const rows = [];
for (const n of rewritten) {
  const old = main.get(n.id);
  const known = new Set((old.description_history ?? []).map((h: any) => JSON.stringify(h)));
  const history = (n.description_history ?? []).filter((h: any) => !known.has(JSON.stringify(h)));
  rows.push({
    id: n.id, old_label: old.label, new_label: n.label, old: old.description, new: n.description,
    scope: await compareScope(old.description, n.description, embed),
    changes: history.map((h: any) => ({ date: h.date, source: h.source, debate_id: h.debate_id, reason: h.reason })),
  });
}

const everything = local.map(n => ({ id: n.id, text: `${n.label}\n${n.description}` }));
const vectors = await embed(everything.map(e => e.text));
const newIdeas = fresh.map(n => {
  const i = everything.findIndex(e => e.id === n.id);
  const nearest = everything.map((e, j) => ({ id: e.id, score: j === i ? -1 : cosine(vectors[i], vectors[j]) }))
    .sort((a, b) => b.score - a.score).slice(0, 3)
    .map(x => ({ ...x, label: local.find(l => l.id === x.id).label, description: local.find(l => l.id === x.id).description }));
  return { id: n.id, label: n.label, description: n.description, nearest };
});

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ rewrites: rows, new_ideas: newIdeas }, null, 1));
console.log(`${rows.length} rewritten, ${newIdeas.length} new`);
