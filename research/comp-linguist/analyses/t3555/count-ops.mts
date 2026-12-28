// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555#29: apply each saved list-of-changes reply to today's idea text, twice (P1 'review', P2 'note'), and write
 * the readers' sheet and the counts. No model call.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/count-ops.mts --calls <dir written by run.mts>
 *
 * Run from a checkout of the trial branch (it imports the applier). Writes <dir>/counts/: sheet.json (what the
 * readers see), key.json (hidden), third.json (every sheet id), edits.json, summary.json.
 *
 * A refused change sends the whole edit to a person (decided before the run). A retirement changes no text, so it is
 * counted apart and is not on the sheet.
 */

import fs from 'fs';
import path from 'path';
import { parseAIJson } from '../../../../lib/debate/helpers.js';
import { applyReflectionOperations, readReflectionOperations, removalEvidence } from '../../../../lib/debate/reflectionListEdits.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const SEED = 35552;
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const i = process.argv.indexOf('--calls');
const callsDir = i === -1 ? undefined : process.argv[i + 1];
if (!callsDir) throw new Error('need --calls <dir>');

const dataRoot = resolveDataRoot(repoRoot);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
const nodes = new Map<string, any>(BUILTIN_AI_CONTEXT.camps.flatMap(c =>
  readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes.map((n: any) => [n.id, n])));
const debates = new Map<string, any>();
const debateOf = (id: string): any => {
  if (!debates.has(id)) debates.set(id, readJson(path.join(dataRoot, 'debates', `debate-${path.basename(id)}.json`)));
  return debates.get(id);
};

/** One cited claim and how it ended, as sheet.py gives it. */
function claim(debate: any, ref: string) {
  const an = debate.argument_network;
  const node = an.nodes.find((n: any) => n.id === ref);
  if (node) {
    const attacks = an.edges.filter((e: any) => e.type === 'attacks' && e.target === ref)
      .flatMap((e: any) => an.nodes.filter((n: any) => n.id === e.source).map((n: any) => n.text));
    return { id: ref, text: node.text, final_strength: node.computed_strength ?? null, attacked_by: attacks };
  }
  const entry = debate.transcript.find((t: any) => t.id === ref);
  if (entry) return { id: ref, text: entry.content };
  console.warn(`WARN cited ${ref} is neither a claim nor a transcript entry`);
  return { id: ref, text: null };
}

const edits: any[] = [];
const replies: any[] = [];
for (const name of fs.readdirSync(callsDir).filter(f => /^[0-9a-f]{8}-operations-\d-.+\.json$/.test(f)).sort()) {
  const call = readJson(path.join(callsDir, name));
  const debate = debateOf(call.debate_id);
  let items: any[] | undefined;
  try {
    const parsed = parseAIJson<{ edits?: unknown[] }>(call.reply);
    if (Array.isArray(parsed?.edits)) items = parsed.edits;
  } catch (err) {
    console.warn(`WARN ${name}: ${(err as Error).message}`);
  }
  if (!items) console.warn(`WARN ${name}: no edits list; counted as not read`);
  const reply = { name, run: call.run, parsed: Boolean(items), unreadable_operations: 0, cannot_apply: 0, rewrites: 0, new_items: 0, unknown_node: 0 };
  for (const [position, item] of (items ?? []).entries()) {
    if (item.operations === undefined) {
      // A new idea, or an existing one rewritten whole, which this setting forbids.
      if (item.proposed_description && nodes.has(item.node_id)) { reply.rewrites++; console.warn(`WARN ${name}: ${item.node_id} rewritten, not listed`); }
      else reply.new_items++;
      continue;
    }
    const node = nodes.get(item.node_id);
    if (!node) { reply.unknown_node++; console.warn(`WARN ${name}: unknown node ${item.node_id}`); continue; }
    const { operations, unreadable } = readReflectionOperations(item.operations);
    reply.unreadable_operations += unreadable.length;
    const evidence = removalEvidence(debate, call.pover, item.node_id);
    const versions = { p1: applyReflectionOperations(node.description, operations, evidence, 'review'), p2: applyReflectionOperations(node.description, operations, evidence, 'note') };
    reply.cannot_apply += versions.p1.refused.filter(r => r.cause === 'cannot_apply').length;
    const cited = [...new Set([...(item.evidence_entries ?? []), ...operations.flatMap(o => ('claim_id' in o ? [o.claim_id] : []))])];
    edits.push({
      debate: call.debate_id.slice(0, 8), run: call.run, pover: call.pover, position, node_id: item.node_id,
      title: debate.title, old_text: node.description, cited: cited.map(c => claim(debate, c)), operations,
      ...Object.fromEntries(Object.entries(versions).map(([v, r]) => [v, {
        new_text: r.description, changed: r.description !== node.description, retire: r.retire, notes: r.notes,
        needs_person: r.needs_reviewer || r.refused.length > 0,
        applied: r.applied.map(o => o.op), refused: r.refused.map(x => ({ op: x.operation.op, cause: x.cause, reason: x.reason })),
      }])),
    });
  }
  replies.push(reply);
}

// One sheet entry per different (old, new) pair: P1 and P2 share it when they give the same text.
const pairs = new Map<string, { sheet: any; uses: string[] }>();
for (const [n, e] of edits.entries()) {
  for (const v of ['p1', 'p2']) {
    if (!e[v].changed) continue;
    const k = JSON.stringify([e.debate, e.node_id, e.old_text, e[v].new_text]);
    const pair = pairs.get(k) ?? pairs.set(k, { sheet: { debate_title: e.title, old_text: e.old_text, new_text: e[v].new_text, claims_cited: e.cited }, uses: [] }).get(k)!;
    pair.uses.push(`${n}:${v}`);
  }
}
// Seeded shuffle (mulberry32), so the sheet order says nothing about run or version.
let state = SEED;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const order = [...pairs.values()];
for (let a = order.length - 1; a > 0; a--) {
  const b = Math.floor(random() * (a + 1));
  [order[a], order[b]] = [order[b], order[a]];
}
const sheet = order.map((p, n) => ({ id: `R${String(n + 1).padStart(3, '0')}`, ...p.sheet }));
const key = Object.fromEntries(order.map((p, n) => [sheet[n].id, p.uses]));

const tally = (list: string[]) => list.reduce((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {} as Record<string, number>);
const version = (v: 'p1' | 'p2') => {
  const offered = edits.filter(e => e[v].changed);
  return {
    offered: offered.length,
    needs_person: offered.filter(e => e[v].needs_person).length,
    retire: edits.filter(e => e[v].retire).length,
    notes: edits.reduce((s, e) => s + e[v].notes.length, 0),
    applied_by_op: tally(edits.flatMap(e => e[v].applied)),
    refused: tally(edits.flatMap(e => e[v].refused.map((r: any) => `${r.cause}: ${r.op}`))),
  };
};
const summary = {
  replies: replies.length,
  unread_by_run: tally(replies.filter(r => !r.parsed || r.unreadable_operations || r.cannot_apply || r.rewrites).map(r => `run ${r.run}`)),
  new_items: replies.reduce((s, r) => s + r.new_items, 0),
  rewrites: replies.reduce((s, r) => s + r.rewrites, 0),
  operations_proposed: tally(edits.flatMap(e => e.operations.map((o: any) => o.op))),
  p1: version('p1'), p2: version('p2'), sheet: sheet.length,
};

const out = path.join(callsDir, 'counts');
fs.mkdirSync(out, { recursive: true });
for (const [name, value] of Object.entries({ sheet, key, third: sheet.map(s => s.id), edits, summary })) {
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(value, null, 1));
}
console.log(JSON.stringify(summary, null, 1));
