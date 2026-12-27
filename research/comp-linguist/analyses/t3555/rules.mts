// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555#21 A3: three candidate corrections to the t/3553 sum, measured on saved edits. No model call, no constant changed.
 *
 *  a  strength check: 'partly_wrong' or 'wrong' counts only if the edit cites a claim that used the idea and was
 *     defeated (computed strength under 0.5, stipulated) or conceded (its text is in the debater's conceded list).
 *     Otherwise it is weighed as 'missed_something'.
 *  b  whole-life standing, only for edits that lose or limit something (more_specific, add_condition, retire, or a
 *     lost entry).
 *  c  both.
 *
 * An edit is "held" when it is not 'recommended'. Unchanged edits are left out: the app drops them.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/rules.mts --calls <dir> --second <second-opinion.json>
 */

import fs from 'fs';
import path from 'path';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { compareScope, EDIT_WEIGHING, weighEdit } from '../../../../lib/debate/editWeighing.js';
import { readTestingFigures, standingPoints } from '../../../../lib/debate/testingFigures.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const DEFEATED_BELOW = 0.5;

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const flag = (name: string): string => {
  const i = process.argv.indexOf(name);
  if (i === -1 || !process.argv[i + 1]) throw new Error(`need ${name}`);
  return process.argv[i + 1];
};
const calls = flag('--calls');
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
const dataRoot = resolveDataRoot(repoRoot);
const nodes = new Map<string, any>(BUILTIN_AI_CONTEXT.camps.flatMap(c =>
  readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes.map((n: any) => [n.id, n])));
const adapter = createCLIAdapter(repoRoot);
const embed = (texts: string[]) => adapter.computeEmbeddings!(texts);

const key = readJson(path.join(calls, 'counts', 'key.json'));
const sheet = new Map<string, any>(readJson(path.join(calls, 'counts', 'sheet.json')).map((e: any) => [e.id, e]));
const mine = readJson(path.join(calls, 'comp-linguist.json'));
const second = readJson(flag('--second'));
const debates = new Map<string, any>();
const debateOf = (short: string): any => {
  if (!debates.has(short)) {
    const dir = path.join(dataRoot, 'debates');
    const name = fs.readdirSync(dir).find(f => f.startsWith(`debate-${short}`) && f.length === 'debate-.json'.length + 36);
    if (!name) throw new Error(`no debate file for ${short}`);
    debates.set(short, readJson(path.join(dir, name)));
  }
  return debates.get(short);
};
const norm = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').replace(/^[ ."']+|[ ."']+$/g, '');
const now = new Date();

const rows: any[] = [];
for (const [id, k] of Object.entries<any>(key)) {
  if (k.arm !== 'scoped') continue;
  const node = nodes.get(k.node_id);
  const entry = sheet.get(id);
  if (norm(node.description) === norm(entry.new_text)) continue;
  const debate = debateOf(k.debate);
  const claims = new Map<string, any>(debate.argument_network.nodes.map((n: any) => [n.id, n]));
  const conceded = new Set<string>((debate.commitments?.[k.pover]?.conceded ?? []).map(norm));
  const cited = entry.claims_cited.map((c: any) => claims.get(c.id)).filter(Boolean)
    .filter((c: any) => (c.taxonomy_refs ?? []).some((r: any) => (typeof r === 'string' ? r : r.node_id) === k.node_id));
  const defeated = cited.some((c: any) => (c.computed_strength ?? 1) < DEFEATED_BELOW);
  const wasConceded = cited.some((c: any) => conceded.has(norm(c.text)));
  const scope = await compareScope(node.description, entry.new_text, embed);
  const w = weighEdit(node, k.strength, scope, now);
  const strong = k.strength === 'partly_wrong' || k.strength === 'wrong';
  const points = strong && !(defeated || wasConceded) ? EDIT_WEIGHING.STRENGTH_POINTS.missed_something : w.points;
  const limits = ['more_specific', 'add_condition', 'retire'].includes(k.kind) || (scope.checked && scope.lost.length > 0);
  const needed = limits
    ? Math.round((standingPoints(readTestingFigures(node, now).whole_life) + w.recent_rewrites + w.size) * 100) / 100
    : w.needed;
  const held = (p: number | null, n: number): boolean => p === null || n > p;
  const answers = [mine[id].q1, second[id].q1].map((a: string) => a.toLowerCase());
  rows.push({
    id, kind: k.kind, strength: k.strength, strong, defeated, conceded: wasConceded, cited_that_used_it: cited.length,
    reading: answers.every(a => a === 'yes') ? 'lost' : answers.every(a => a === 'no') ? 'fine' : 'split',
    now: held(w.points, w.needed), a: held(points, w.needed), b: held(w.points, needed), c: held(points, needed),
  });
}

const count = (f: (r: any) => boolean): number => rows.filter(f).length;
for (const reading of ['lost', 'fine', 'split']) {
  const of = count(r => r.reading === reading);
  console.log(`${reading}: ${of} edits. held now ${count(r => r.reading === reading && r.now)}, a ${count(r => r.reading === reading && r.a)}, `
    + `b ${count(r => r.reading === reading && r.b)}, c ${count(r => r.reading === reading && r.c)}`);
}
console.log(`changed edits ${rows.length}; partly_wrong or wrong ${count(r => r.strong)}; of those supported by a defeated claim `
  + `${count(r => r.strong && r.defeated)}, by a conceded one ${count(r => r.strong && r.conceded)}, by neither ${count(r => r.strong && !r.defeated && !r.conceded)}; `
  + `citing no claim that used the idea ${count(r => r.strong && r.cited_that_used_it === 0)}`);
fs.writeFileSync(path.join(calls, 'counts', 'rules.json'), JSON.stringify(rows, null, 1));
