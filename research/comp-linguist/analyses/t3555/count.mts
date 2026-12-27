// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555: count what the classic and scoped reflection instructions proposed, against the lines fixed before the run
 * (t/3555#5 to #9), and write one row per edit for the readers' sheet. No model call except the local embedder.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/count.mts --calls <dir written by run.mts>
 *
 * Writes <dir>/counts/edits.jsonl and <dir>/counts/summary.json.
 *
 * The rules of the rerun (t/3555#20), fixed before its calls: the scoped arm's lines read runs 1 and 2 (their mean for
 * scope replacement and new items; format triggers if either run fails); 'more general' reads every run; counts are
 * given with and without edits whose text is unchanged, and the lines read the ones without.
 *
 * "Replaces scope" is the one warning of t/3553 (`loses_most_scope`, more than half the entries lost), as item 4 of
 * t/3555#5 defines it. Edits the function calls `replaced` (lost and added, any amount) are counted beside it.
 */

import fs from 'fs';
import path from 'path';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { filterNoOpReflectionEdits } from '../../../../lib/debate/confidenceEvolution.js';
import { compareScope, weighEdit } from '../../../../lib/debate/editWeighing.js';
import { parseAIJson } from '../../../../lib/debate/helpers.js';
import { readReflectionChange, reflectionMismatches } from '../../../../lib/debate/reflectionChange.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

/** The two debates confirmed by hand, id prefix to idea id. Debate ids are not public, so they are read from a local file. */
const PRIVATE_KEY = path.resolve(import.meta.dirname, '..', '..', 'scratch', 't3555-private.json');
if (!fs.existsSync(PRIVATE_KEY)) console.warn(`WARN: ${PRIVATE_KEY} not found; no debate is treated as confirmed`);
const CONFIRMED: Record<string, string> = fs.existsSync(PRIVATE_KEY) ? JSON.parse(fs.readFileSync(PRIVATE_KEY, 'utf-8')).confirmed : {};

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const i = process.argv.indexOf('--calls');
const callsDir = i === -1 ? undefined : process.argv[i + 1];
if (!callsDir) throw new Error('need --calls <dir>');

const dataRoot = resolveDataRoot(repoRoot);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
const nodes = new Map<string, any>(BUILTIN_AI_CONTEXT.camps.flatMap(c =>
  readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes.map((n: any) => [n.id, n])));
const adapter = createCLIAdapter(repoRoot);
const embed = (texts: string[]) => adapter.computeEmbeddings!(texts);
const now = new Date();

const isNew = (e: any): boolean => e.disposition === 'propose_new' || readReflectionChange(e, 'kind').change_kind === 'new_item';

const rows: any[] = [];
const replies: any[] = [];
for (const name of fs.readdirSync(callsDir).filter(f => /^[0-9a-f]{8}-(classic|scoped)-\d-.+\.json$/.test(f)).sort()) {
  const call = readJson(path.join(callsDir, name));
  const debate = call.debate_id.slice(0, 8);
  let parsed: any;
  try {
    parsed = parseAIJson<{ edits?: unknown[] }>(call.reply);
  } catch (err) {
    console.warn(`WARN ${name}: ${(err as Error).message}`);
  }
  const raw: any[] = Array.isArray(parsed?.edits) ? parsed.edits : [];
  const parsedOk = Array.isArray(parsed?.edits);
  if (!parsedOk) console.warn(`WARN ${name}: no edits list; counted as not parsed`);
  const mismatches = reflectionMismatches(
    raw.map(e => ({ ...readReflectionChange(e, name), node_id: e.node_id, proposed_edges: e.proposed_edges })), name);
  const kept = new Set(filterNoOpReflectionEdits(raw, call.debate_id));
  const reply = {
    debate, group: call.group, arm: call.arm, run: call.run, pover: call.pover, parsed: parsedOk,
    missing_change_kind: call.arm === 'scoped' && raw.some(e => !readReflectionChange(e, name).change_kind),
    edits: 0, new_items: 0, noop: raw.length - kept.size, unknown_node: 0,
  };
  for (const [position, e] of raw.entries()) {
    if (!kept.has(e)) continue;
    if (isNew(e)) { reply.new_items++; continue; }
    const node = nodes.get(e.node_id);
    if (!node) { reply.unknown_node++; console.warn(`WARN ${name}: unknown node ${e.node_id}`); continue; }
    reply.edits++;
    const change = readReflectionChange(e, name);
    const proposed = String(e.proposed_description ?? '');
    // No new text (a retire may give none): nothing to compare, so it is not read as losing every entry.
    const scope = proposed.trim() ? await compareScope(node.description, proposed, embed) : { checked: false } as const;
    const weighing = weighEdit(node, change.strength ?? null, scope, now);
    rows.push({
      unchanged: proposed.replace(/\s+/g, ' ').trim() === String(node.description).replace(/\s+/g, ' ').trim(),
      debate, group: call.group, arm: call.arm, run: call.run, pover: call.pover, position, node_id: e.node_id,
      kind: call.arm === 'scoped' ? (change.change_kind ?? 'not_stated') : (e.edit_type ?? 'not_stated'),
      strength: change.strength ?? null,
      scope_checked: weighing.scope_checked,
      direction: scope.checked ? scope.direction : null,
      lost: scope.checked ? scope.lost.length : 0,
      added: scope.checked ? scope.added.length : 0,
      loses_most_scope: weighing.loses_most_scope,
      advice: weighing.advice,
      removed_without_claim: (change.scope_changes?.removed ?? []).filter(r => !r.defeated_by).length,
      mismatches: mismatches[position],
      // For the sheet only. The readers never see the fields above.
      old_text: node.description,
      new_text: proposed,
      evidence_entries: e.evidence_entries ?? [],
    });
  }
  replies.push(reply);
}

const tally = (list: any[], key: (r: any) => string): Record<string, number> =>
  list.reduce((acc, r) => ({ ...acc, [key(r)]: (acc[key(r)] ?? 0) + 1 }), {} as Record<string, number>);

function armCounts(arm: 'classic' | 'scoped', run: number, changedOnly: boolean) {
  const r = rows.filter(x => x.arm === arm && x.run === run && !(changedOnly && x.unchanged));
  const c = replies.filter(x => x.arm === arm && x.run === run);
  return {
    replies: c.length,
    not_parsed: c.filter(x => !x.parsed).length,
    format_failures: c.filter(x => !x.parsed || x.missing_change_kind).length,
    edits: r.length,
    new_items: c.reduce((s, x) => s + x.new_items, 0),
    noop_dropped: c.reduce((s, x) => s + x.noop, 0),
    unknown_node: c.reduce((s, x) => s + x.unknown_node, 0),
    by_kind: tally(r, x => x.kind),
    strength_by_kind: tally(r, x => `${x.kind} / ${x.strength ?? 'none'}`),
    scope_not_checked: r.filter(x => !x.scope_checked).length,
    loses_most_scope: r.filter(x => x.loses_most_scope).length,
    direction: tally(r.filter(x => x.direction), x => x.direction),
    removed_without_claim: r.reduce((s, x) => s + x.removed_without_claim, 0),
    edits_with_mismatch: r.filter(x => x.mismatches.length > 0).length,
    advice: tally(r, x => x.advice),
  };
}

const classic = armCounts('classic', 1, true);
const scoped = [1, 2].map(run => armCounts('scoped', run, true)).filter(a => a.replies > 0);
const raw = { classic: armCounts('classic', 1, false), scoped: scoped.map((_, i) => armCounts('scoped', i + 1, false)) };
const mean = (f: (a: ReturnType<typeof armCounts>) => number): number => scoped.reduce((s, a) => s + f(a), 0) / scoped.length;
const general = rows.filter(x => x.arm === 'scoped' && x.kind === 'more_general' && !x.unchanged);
const confirmed = Object.entries(CONFIRMED).map(([debate, node_id]) => ({
  debate, node_id,
  more_general_any_idea: general.filter(x => x.debate === debate).length,
  replies: replies.filter(x => x.arm === 'scoped' && x.debate === debate).map(c => ({
    run: c.run, pover: c.pover,
    kinds_for_idea: rows.filter(x => x.arm === 'scoped' && x.debate === debate && x.run === c.run && x.pover === c.pover && x.node_id === node_id)
      .map(x => x.unchanged ? `${x.kind} (unchanged)` : x.kind),
  })),
}));

/** The lines fixed in t/3555#5 and #7. The subject-naming line needs the readers and is not here. */
const lines = {
  more_general_never_or_in_neither_confirmed: general.length === 0 || confirmed.every(c => c.more_general_any_idea === 0),
  scope_replacement_not_halved: mean(a => a.loses_most_scope) > classic.loses_most_scope / 2,
  no_edits_at_all: ['more_specific', 'add_condition', 'retire'].every(k => scoped.every(a => !a.by_kind[k])),
  too_many_new_items: mean(a => a.new_items / a.replies) > 2,
  format: scoped.some(a => a.format_failures > 3),
};

const out = path.join(callsDir, 'counts');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'edits.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ classic, scoped, raw, more_general_all_runs: general.length, confirmed, do_not_ship: lines }, null, 1));
console.log(JSON.stringify({ classic, scoped, raw, confirmed, do_not_ship: lines }, null, 1));
