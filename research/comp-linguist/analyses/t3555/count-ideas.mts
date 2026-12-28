// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555#38: the last variant. Count the new ideas of saved replies, run the two code checks, and write the readers'
 * sheet. No model call except the local embedder.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/count-ideas.mts --calls <dir written by run.mts>
 *
 * Writes <dir>/counts/: sheet.json, third.json, ideas.json (hidden), summary.json.
 */

import fs from 'fs';
import path from 'path';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { parseAIJson } from '../../../../lib/debate/helpers.js';
import { applyReflectionOperations, readReflectionOperations, removalEvidence } from '../../../../lib/debate/reflectionListEdits.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const NEAR_COPY = 0.85;
const CLAIM_HELD = 0.5;
const SEED = 35554;
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const i = process.argv.indexOf('--calls');
const callsDir = i === -1 ? undefined : process.argv[i + 1];
if (!callsDir) throw new Error('need --calls <dir>');

const dataRoot = resolveDataRoot(repoRoot);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
const nodeList: any[] = BUILTIN_AI_CONTEXT.camps.flatMap(c => readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes);
const nodes = new Map<string, any>(nodeList.map(n => [n.id, n]));
const adapter = createCLIAdapter(repoRoot);
const embed = (texts: string[]) => adapter.computeEmbeddings!(texts);
const fold = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const cosine = (a: number[], b: number[]): number => {
  let d = 0, x = 0, y = 0;
  for (let k = 0; k < a.length; k++) { d += a[k] * b[k]; x += a[k] * a[k]; y += b[k] * b[k]; }
  return d / Math.sqrt(x * y);
};
const nodeVectors = await embed(nodeList.map(n => n.description));

const ideas: any[] = [];
const replies: any[] = [];
const removals: any[] = [];
let notes = 0;
for (const name of fs.readdirSync(callsDir).filter(f => /^[0-9a-f]{8}-operations-\d-.+\.json$/.test(f)).sort()) {
  const call = readJson(path.join(callsDir, name));
  const debate = readJson(path.join(dataRoot, 'debates', `debate-${path.basename(call.debate_id)}.json`));
  let items: any[] | undefined;
  try {
    const parsed = parseAIJson<{ edits?: unknown[] }>(call.reply);
    if (Array.isArray(parsed?.edits)) items = parsed.edits;
  } catch (err) {
    console.warn(`WARN ${name}: ${(err as Error).message}`);
  }
  if (!items) console.warn(`WARN ${name}: no edits list; counted as not read`);
  const reply = { name, debate: call.debate_id.slice(0, 8), run: call.run, parsed: Boolean(items), bad: 0, new_items: 0 };
  for (const item of items ?? []) {
    if (item.operations !== undefined) {
      const { operations, unreadable } = readReflectionOperations(item.operations);
      reply.bad += unreadable.length + operations.filter(o => o.op === 'add_entry').length;
      notes += operations.filter(o => o.op === 'add_condition' || o.op === 'change_line_1').length;
      const node = nodes.get(item.node_id);
      if (!node) { reply.bad++; console.warn(`WARN ${name}: unknown node ${item.node_id}`); continue; }
      const changes = operations.filter(o => o.op === 'remove_entry' || o.op === 'retire');
      const result = applyReflectionOperations(node.description, changes, removalEvidence(debate, call.pover, item.node_id), 'note');
      reply.bad += result.refused.filter(r => r.cause === 'cannot_apply').length;
      for (const op of changes) removals.push({ op: op.op, refused: result.refused.find(r => r.operation === op)?.reason ?? null });
      continue;
    }
    if (item.proposed_description && nodes.has(item.node_id)) { reply.bad++; console.warn(`WARN ${name}: ${item.node_id} rewritten`); continue; }
    if (++reply.new_items > 1) continue; // at most one per debater; the rest are counted and ignored
    const description = String(item.proposed_description ?? '');
    if (!description.trim()) { reply.bad++; continue; }
    const an = debate.argument_network;
    const conceded = new Set<string>((debate.commitments?.[call.pover]?.conceded ?? []).map(fold));
    const concededIds = new Set(an.nodes.filter((c: any) => conceded.has(fold(c.text))).map((c: any) => c.id));
    const cited = (item.evidence_entries ?? []).map((ref: string) => an.nodes.find((c: any) => c.id === ref)).filter(Boolean);
    const claimHeld = cited.some((c: any) => (c.computed_strength ?? c.base_strength ?? 0) >= CLAIM_HELD
      && !an.edges.some((e: any) => e.type === 'attacks' && e.target === c.id && concededIds.has(e.source)));
    const [vector] = await embed([description]);
    const near = nodeList.map((n, k) => ({ n, s: cosine(vector, nodeVectors[k]) })).sort((a, b) => b.s - a.s).slice(0, 3);
    const edge = (item.proposed_edges ?? []).find((e: any) => e.edge_type === 'ASSUMES') ?? item.proposed_edges?.[0];
    const linked = nodes.get(edge?.target_node_id ?? edge?.target_id ?? edge?.node_id);
    ideas.push({
      debate: reply.debate, run: call.run, pover: call.pover, label: item.label ?? item.proposed_label, description,
      claim_held: claimHeld, near_copy: near[0].s >= NEAR_COPY, top_similarity: Math.round(near[0].s * 1000) / 1000,
      linked: linked ? { id: linked.id, text: linked.description } : null, closest: near.map(x => ({ id: x.n.id, text: x.n.description })),
    });
  }
  replies.push(reply);
}

let state = SEED;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
for (let a = ideas.length - 1; a > 0; a--) {
  const b = Math.floor(random() * (a + 1));
  [ideas[a], ideas[b]] = [ideas[b], ideas[a]];
}
ideas.forEach((x, n) => { x.id = `N${String(n + 1).padStart(3, '0')}`; });
const sheet = ideas.map(x => ({ id: x.id, new_idea: { label: x.label, description: x.description }, linked_to: x.linked?.text ?? null,
  closest_existing: x.closest.map((c: any) => c.text) }));
const count = (f: (r: any) => boolean, list: any[]): number => list.filter(f).length;
const summary = {
  replies: replies.length,
  unread_by_run: Object.fromEntries([1, 2].map(run => [`run ${run}`, count(r => r.run === run && (!r.parsed || r.bad > 0), replies)])),
  ideas: ideas.length,
  extra_ideas_ignored: replies.reduce((s, r) => s + Math.max(0, r.new_items - 1), 0),
  fail_claim: count(x => !x.claim_held, ideas), near_copy: count(x => x.near_copy, ideas), no_link: count(x => !x.linked, ideas),
  ideas_by_debate: ideas.reduce((a, x) => ({ ...a, [x.debate]: (a[x.debate] ?? 0) + 1 }), {} as Record<string, number>),
  removals_offered: removals.length, removals_refused: count(r => r.refused, removals), notes,
};
const out = path.join(callsDir, 'counts');
fs.mkdirSync(out, { recursive: true });
for (const [name, value] of Object.entries({ sheet, third: sheet.map(s => s.id), ideas, summary })) {
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(value, null, 1));
}
console.log(JSON.stringify(summary, null, 1));
