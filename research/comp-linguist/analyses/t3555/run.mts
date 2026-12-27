// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3555: run the reflection prompt on saved debates with the classic and the scoped instructions.
 * Reads debates and camp files; writes only under --out. It never changes a debate or an idea.
 *
 *   npx tsx research/comp-linguist/analyses/t3555/run.mts --debates <debates.json> --out <dir> --cap <usd> [--runs <n>] [--dry-run]
 *
 * --runs <n> (the second wording, t/3555#20): n runs of every scoped cell, 3 at least on the TRIPLE debates. Without it,
 * one run, and 3 scoped runs on the TRIPLE debates, as the first trial. The classic arm always runs once; copy an
 * earlier run's classic files into --out to reuse them.
 *
 * The input of each call is assembled as the app assembles it (debateReflectionSlice.ts, buildCampReflectionPrompt),
 * without the full-taxonomy sweep. One file per call; a rerun skips calls already saved and counts their cost.
 */

import fs from 'fs';
import path from 'path';
import { estimateCost } from '../../../../lib/ai-client/registry.js';
import { loadPovTagRegistry } from '../../../../lib/schema/povTags.js';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { formatArgumentNetworkContext, formatCommitments } from '../../../../lib/debate/argumentNetwork.js';
import { formatRecentTranscript } from '../../../../lib/debate/helpers.js';
import { reflectionPrompt, type ReflectionTaxonomyNode } from '../../../../lib/debate/prompts/reflection.js';
import { reflectionNodeHistory } from '../../../../lib/debate/reflectionChange.js';
import { computeNodeEngagement, rankByEngagement } from '../../../../lib/debate/reflectionScope.js';
import { seatLabelFor } from '../../../../lib/debate/seatInfo.js';
import { resolvePoverInfo } from '../../../../lib/debate/soulDocLoader.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const MAX_OUTPUT_TOKENS = 32_768;
/** The two debates confirmed by hand, id prefix to idea id. Debate ids are not public, so they are read from a local file. */
const PRIVATE_KEY = path.resolve(import.meta.dirname, '..', '..', 'scratch', 't3555-private.json');
if (!fs.existsSync(PRIVATE_KEY)) console.warn(`WARN: ${PRIVATE_KEY} not found; no debate is treated as confirmed`);
/** The new instructions run three times on them (t/3555#8). */
const TRIPLE: string[] = fs.existsSync(PRIVATE_KEY) ? Object.keys(JSON.parse(fs.readFileSync(PRIVATE_KEY, 'utf-8')).confirmed) : [];
// 'operations' is the list-of-changes trial (t/3555#29): it runs only when named with --arms.
const ARMS = ['classic', 'scoped', 'operations'] as const;

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const flag = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const debatesFile = flag('--debates');
const outDir = flag('--out');
const cap = Number(flag('--cap'));
// The stronger-model check (t/3555#19 point 4) names another model and runs the new instructions only.
const MODEL = flag('--model') ?? 'gemini-3.5-flash-lite';
const wantArms = flag('--arms');
const dryRun = process.argv.includes('--dry-run');
const scopedRuns = Number(flag('--runs') ?? 1);
if (!debatesFile || !outDir || !(cap > 0)) throw new Error('need --debates <file> --out <dir> --cap <usd>');

const dataRoot = resolveDataRoot(repoRoot);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
/** The saved reply, or undefined when there is none. One read, so nothing can change between a check and a use. */
const readSaved = (file: string): any => {
  try {
    return readJson(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
};
const camps = BUILTIN_AI_CONTEXT;
const nodesByPov = new Map<string, any[]>(
  camps.camps.map(c => [c.key, readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes]),
);
const titles = new Map<string, string | undefined>();
function titleOf(id: string): string | undefined {
  if (!titles.has(id)) {
    const file = path.join(dataRoot, 'debates', `debate-${path.basename(id)}.json`);
    const d = fs.existsSync(file) ? readJson(file) : undefined;
    titles.set(id, d?.title ?? d?.topic?.final);
  }
  return titles.get(id);
}

const fixed2 = (v: number | undefined): string => v?.toFixed(2) ?? 'N/A';

function buildPrompt(debate: any, pover: any, arm: (typeof ARMS)[number], priors: any[], now: Date): { prompt: string; nodeIds: string[] } {
  const seat = debate.seat_tags?.[pover];
  const soul = resolvePoverInfo(pover, seat ? { tag: seat.pov_tag, mode: seat.tag_mode } : undefined).soul;
  const povNodes = nodesByPov.get(soul.pov)!;
  const an = debate.argument_network;
  if (!an?.nodes?.length) throw new Error(`${debate.id}: no argument network; replace it from the same group (t/3555#5)`);

  const engagements = rankByEngagement(computeNodeEngagement(
    { transcript: debate.transcript, anNodes: an.nodes, anEdges: an.edges ?? [] }, povNodes[0].id.slice(0, 4),
  ));
  const byId = new Map(povNodes.map(n => [n.id, n]));
  const toPromptNode = (n: any, e?: (typeof engagements)[number]): ReflectionTaxonomyNode => ({
    id: n.id, category: n.category, label: n.label, description: n.description, pov_tags: n.pov_tags ?? [],
    ...(arm !== 'classic' ? reflectionNodeHistory(n, now, titleOf) : {}),
    ...(e ? { engagement: { injected: e.injected, citations: e.citations, claimIds: e.claimIds, attackedClaimIds: e.attackedClaimIds, strongestAttack: e.strongestAttack } } : {}),
  });
  let nodes = engagements.flatMap(e => (byId.has(e.nodeId) ? [toPromptNode(byId.get(e.nodeId), e)] : []));
  if (nodes.length === 0) {
    console.warn(`WARN ${debate.id} ${pover}: no engaged nodes, using the whole camp (as the app does)`);
    nodes = povNodes.map(n => toPromptNode(n));
  }

  const anBlock = formatArgumentNetworkContext(
    an.nodes.map((n: any) => ({ id: n.id, text: n.text, speaker: seatLabelFor(camps, n.speaker) })), an.edges ?? [],
  );
  const commitBlock = formatCommitments(
    debate.commitments?.[pover] ?? { asserted: [], conceded: [], challenged: [] }, an.nodes.filter((n: any) => n.speaker === pover),
  );
  const convBlock = debate.convergence_signals?.length
    ? debate.convergence_signals.slice(-5).map((s: any) => `Turn ${s.entry_id} (${seatLabelFor(camps, s.speaker)}): `
      + `move_polarity=${fixed2(s.move_polarity?.ratio)}, dialectical_engagement=${fixed2(s.dialectical_engagement?.ratio)}, `
      + `argument_redundancy=${fixed2(s.argument_redundancy?.max_self_overlap)}`).join('\n')
    : undefined;
  const tags = loadPovTagRegistry().povs[soul.pov as keyof ReturnType<typeof loadPovTagRegistry>['povs']] ?? [];

  const prompt = reflectionPrompt(
    camps, soul.label, soul.pov, soul.personality, debate.topic.final, nodes,
    formatRecentTranscript(debate.transcript, camps, 50), anBlock || undefined, commitBlock || undefined, convBlock,
    debate.audience, priors.length > 0 ? priors : undefined, undefined, soul,
    tags.length > 0 ? (seat?.pov_tag ?? null) : undefined,
    tags.length > 0 ? new Map(tags.map((t: any) => [t.id, t.label])) : undefined,
    undefined, arm,
  );
  return { prompt, nodeIds: nodes.map(n => n.id) };
}

/** The earlier camps' proposals of the same run, as the app passes them on. */
function priorOf(pover: string, reply: string): { pov: string; edits: any[] } {
  const start = reply.indexOf('{');
  try {
    const edits = JSON.parse(reply.slice(start, reply.lastIndexOf('}') + 1)).edits ?? [];
    return { pov: pover, edits: edits.map((e: any) => ({ edit_type: e.edit_type ?? e.change_kind ?? e.disposition ?? (e.operations ?? []).map((o: any) => o?.op).join(', '), proposed_label: e.proposed_label ?? e.label, category: e.category })) };
  } catch {
    console.warn(`WARN ${pover}: reply did not parse; the next camp gets no prior list from it`);
    return { pov: pover, edits: [] };
  }
}

const adapter = createCLIAdapter(repoRoot);
const price = (input: number, output: number): number => {
  const usd = estimateCost(adapter.registry, MODEL, { promptTokens: input, completionTokens: output });
  if (usd === undefined) throw new Error(`no price for ${MODEL}; refusing to run with a cap that cannot be checked`);
  return usd;
};

fs.mkdirSync(outDir, { recursive: true });
let spent = 0;
let calls = 0;
let skipped = 0;
let chars = 0;
const now = new Date();
for (const pick of readJson(debatesFile).debates) {
  const debate = readJson(path.join(dataRoot, 'debates', `debate-${pick.debate_id}.json`));
  const povers = debate.active_povers.filter((p: string) => p !== 'user');
  for (const arm of ARMS.filter(x => (wantArms ? wantArms === x : x !== 'operations'))) {
    const runs = arm === 'classic' ? 1 : arm === 'operations' ? scopedRuns : Math.max(scopedRuns, TRIPLE.some(t => pick.debate_id.startsWith(t)) ? 3 : 1);
    for (let run = 1; run <= runs; run++) {
      const priors: any[] = [];
      for (const pover of povers) {
        const file = path.join(outDir, `${pick.debate_id.slice(0, 8)}-${arm}-${run}-${pover}.json`);
        const saved = readSaved(file);
        if (saved) {
          spent += saved.cost_usd;
          priors.push(priorOf(pover, saved.reply));
          skipped++;
          continue;
        }
        const { prompt, nodeIds } = buildPrompt(debate, pover, arm, priors, now);
        calls++;
        chars += prompt.length;
        if (dryRun) {
          fs.mkdirSync(path.join(outDir, 'dry'), { recursive: true });
          fs.writeFileSync(path.join(outDir, 'dry', `${path.basename(file, '.json')}.txt`), prompt);
          continue;
        }
        const worst = price(Math.ceil(prompt.length / 3), MAX_OUTPUT_TOKENS);
        if (spent + worst > cap) throw new Error(`stopping: $${spent.toFixed(3)} spent, next call could pass the $${cap} cap`);
        let usage: { inputTokens: number; outputTokens: number } | undefined;
        const reply = await adapter.generateText(prompt, MODEL, { maxTokens: MAX_OUTPUT_TOKENS, noFallback: true, onUsage: u => { usage = u; } });
        if (!usage?.inputTokens) console.warn('WARN no usage reported; counting the most this call could cost');
        const cost = usage?.inputTokens ? price(usage.inputTokens, usage.outputTokens) : worst;
        spent += cost;
        fs.writeFileSync(file, JSON.stringify({ debate_id: pick.debate_id, group: pick.group, arm, run, pover, model: MODEL, at: new Date().toISOString(), node_ids: nodeIds, usage, cost_usd: cost, prompt, reply }, null, 1), { flag: 'wx' });
        priors.push(priorOf(pover, reply));
        console.log(`${path.basename(file)} $${cost.toFixed(4)} total $${spent.toFixed(3)}`);
      }
    }
  }
}
console.log(`${dryRun ? 'DRY RUN: ' : ''}${calls} calls, ${skipped} already saved, ${chars} prompt characters, $${spent.toFixed(3)} spent`);
