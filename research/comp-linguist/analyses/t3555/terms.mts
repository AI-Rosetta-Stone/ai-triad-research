// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555#19: the terms of the t/3553 sum for the new-arm edits both readers say dropped part of an idea. No model call.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/terms.mts --calls <dir> --second <second-opinion.json>
 */

import fs from 'fs';
import path from 'path';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { compareScope, weighEdit } from '../../../../lib/debate/editWeighing.js';
import { readTestingFigures } from '../../../../lib/debate/testingFigures.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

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
const now = new Date();

const ids = Object.keys(key).filter(i => key[i].arm === 'scoped' && mine[i].q1 === 'yes' && second[i].q1 === 'yes');
for (const id of ids) {
  const k = key[id];
  const node = nodes.get(k.node_id);
  const scope = await compareScope(node.description, sheet.get(id).new_text, embed);
  const w = weighEdit(node, k.strength, scope, now);
  const f = readTestingFigures(node, now);
  console.log(JSON.stringify({
    id, node: k.node_id, kind: k.kind, strength: k.strength, points: w.points, needed: w.needed, standing: w.standing,
    recent: w.recent_rewrites, size: w.size, advice: w.advice, direction: scope.checked ? scope.direction : null,
    lost: scope.checked ? scope.lost : null, added: scope.checked ? scope.added : null,
    wording_since: f.current_wording.since, current: f.current_wording, whole_life: f.whole_life,
    old: node.description, new: sheet.get(id).new_text,
  }));
}
