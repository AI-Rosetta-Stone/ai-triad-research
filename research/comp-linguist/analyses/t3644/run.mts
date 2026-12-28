// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3644: the classic reflection prompt on saved debates without and with the ambiguous-word rule.
 * Reads debates, camp files and the dictionary; writes only under --out.
 *
 *   npx tsx research/comp-linguist/analyses/t3644/run.mts --cells <model@debate-id-prefix,...> --out <dir> --cap <usd>
 *
 * The input of each call is assembled as the app assembles it (copied from ../t3555/run.mts). A rerun skips saved calls.
 */

import fs from 'fs';
import path from 'path';
import { estimateCost } from '../../../../lib/ai-client/registry.js';
import { loadPovTagRegistry } from '../../../../lib/schema/povTags.js';
import { createCLIAdapter } from '../../../../lib/debate/aiAdapter.js';
import { formatArgumentNetworkContext, formatCommitments } from '../../../../lib/debate/argumentNetwork.js';
import { formatRecentTranscript } from '../../../../lib/debate/helpers.js';
import { reflectionPrompt, type ReflectionTaxonomyNode } from '../../../../lib/debate/prompts/reflection.js';
import { computeNodeEngagement, rankByEngagement } from '../../../../lib/debate/reflectionScope.js';
import { seatLabelFor } from '../../../../lib/debate/seatInfo.js';
import { resolvePoverInfo } from '../../../../lib/debate/soulDocLoader.js';
import { resolveDataRoot } from '../../../../lib/debate/taxonomyLoader.js';
import { formatAmbiguousWordsRule } from '../../../../lib/debate/vocabularyContext.js';
import { DictionaryLoader } from '../../../../lib/dictionary/loader.js';
import { lintNodes } from '../../../../lib/dictionary/lint.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const MAX_OUTPUT_TOKENS = 16_000;
const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const flag = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const cells = flag('--cells');
const outDir = flag('--out');
const cap = Number(flag('--cap'));
if (!cells || !outDir || !(cap > 0)) throw new Error('need --cells <model@id,...> --out <dir> --cap <usd>');

const dataRoot = resolveDataRoot(repoRoot);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
const camps = BUILTIN_AI_CONTEXT;
const nodesByPov = new Map<string, any[]>(
  camps.camps.map(c => [c.key, readJson(path.join(dataRoot, 'taxonomy', 'Origin', c.taxonomyFile)).nodes]),
);
const allNodes = [...nodesByPov.values()].flat();
const dictionary = new DictionaryLoader(path.join(dataRoot, 'dictionary'));
const rule = formatAmbiguousWordsRule(dictionary.listStandardized(), dictionary.listColloquial());
const ruleWords = new Set([...rule.matchAll(/^ {2}(.+?): /gm)].map(m => m[1]));
if (ruleWords.size === 0) throw new Error(`no ambiguous words in ${dataRoot}/dictionary`);

const fixed2 = (v: number | undefined): string => v?.toFixed(2) ?? 'N/A';

function buildPrompt(debate: any, pover: any, wordingRule: string, priors: any[]): string {
  const seat = debate.seat_tags?.[pover];
  const soul = resolvePoverInfo(pover, seat ? { tag: seat.pov_tag, mode: seat.tag_mode } : undefined).soul;
  const povNodes = nodesByPov.get(soul.pov)!;
  const an = debate.argument_network;
  if (!an?.nodes?.length) throw new Error(`${debate.id}: no argument network`);

  const engagements = rankByEngagement(computeNodeEngagement(
    { transcript: debate.transcript, anNodes: an.nodes, anEdges: an.edges ?? [] }, povNodes[0].id.slice(0, 4),
  ));
  const byId = new Map(povNodes.map(n => [n.id, n]));
  const toPromptNode = (n: any, e?: (typeof engagements)[number]): ReflectionTaxonomyNode => ({
    id: n.id, category: n.category, label: n.label, description: n.description, pov_tags: n.pov_tags ?? [],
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

  return reflectionPrompt(
    camps, soul.label, soul.pov, soul.personality, debate.topic.final, nodes,
    formatRecentTranscript(debate.transcript, camps, 50), anBlock || undefined, commitBlock || undefined, convBlock,
    debate.audience, priors.length > 0 ? priors : undefined, undefined, soul,
    tags.length > 0 ? (seat?.pov_tag ?? null) : undefined,
    tags.length > 0 ? new Map(tags.map((t: any) => [t.id, t.label])) : undefined,
    undefined, 'classic', wordingRule,
  );
}

const parseEdits = (reply: string): any[] => JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)).edits ?? [];

/** The earlier camps' proposals of the same run, as the app passes them on. */
function priorOf(pover: string, reply: string): { pov: string; edits: any[] } {
  try {
    return { pov: pover, edits: parseEdits(reply).map((e: any) => ({ edit_type: e.edit_type ?? e.disposition, proposed_label: e.proposed_label, category: e.category })) };
  } catch {
    console.warn(`WARN ${pover}: reply did not parse; the next camp gets no prior list from it`);
    return { pov: pover, edits: [] };
  }
}

const adapter = createCLIAdapter(repoRoot);
const price = (model: string, input: number, output: number): number => {
  const usd = estimateCost(adapter.registry, model, { promptTokens: input, completionTokens: output });
  if (usd === undefined) throw new Error(`no price for ${model}; refusing to run with a cap that cannot be checked`);
  return usd;
};

/** Uses of a rule word that the vocabulary lint counts as bare. */
const bare = (text: string): number => lintNodes([{ id: 'x', description: text } as any], dictionary, { constraints: [4], skipFields: ['label'] })
  .filter(v => ruleWords.has(v.violation_text ?? '')).length;
const entries = (text: string): string[] => (/Encompasses:\s*([^\n]*)/.exec(text)?.[1] ?? '')
  .replace(/\.\s*$/, '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

fs.mkdirSync(outDir, { recursive: true });
let spent = 0;
const rows: any[] = [];
const debateFiles = fs.readdirSync(path.join(dataRoot, 'debates')).filter(f => /^debate-[0-9a-f-]+\.json$/.test(f));
for (const cell of cells.split(',')) {
  const at = cell.lastIndexOf('@');
  const [model, prefix] = [cell.slice(0, at), cell.slice(at + 1)];
  const debateFile = debateFiles.find(f => f.startsWith(`debate-${prefix}`));
  if (!debateFile) throw new Error(`no debate ${prefix}`);
  const debate = readJson(path.join(dataRoot, 'debates', debateFile));
  const povers = debate.active_povers.filter((p: string) => p !== 'user');
  for (const arm of ['before', 'after'] as const) {
    const priors: any[] = [];
    for (const pover of povers) {
      const file = path.join(outDir, `${prefix}-${arm}-${pover}.json`);
      let saved = fs.existsSync(file) ? readJson(file) : undefined;
      if (!saved) {
        const prompt = buildPrompt(debate, pover, arm === 'after' ? rule : '', priors);
        const worst = price(model, Math.ceil(prompt.length / 3), MAX_OUTPUT_TOKENS);
        if (spent + worst > cap) throw new Error(`stopping: $${spent.toFixed(3)} spent, next call could pass the $${cap} cap`);
        let usage: { inputTokens: number; outputTokens: number } | undefined;
        const reply = await adapter.generateText(prompt, model, { maxTokens: MAX_OUTPUT_TOKENS, noFallback: true, onUsage: u => { usage = u; } });
        if (!usage?.inputTokens) console.warn('WARN no usage reported; counting the most this call could cost');
        saved = { model, arm, pover, usage, cost_usd: usage?.inputTokens ? price(model, usage.inputTokens, usage.outputTokens) : worst, prompt, reply };
        fs.writeFileSync(file, JSON.stringify(saved, null, 1), { flag: 'wx' });
        console.log(`${path.basename(file)} $${saved.cost_usd.toFixed(4)}`);
      }
      spent += saved.cost_usd;
      priors.push(priorOf(pover, saved.reply));

      const row = { model, debate: prefix, arm, pover, parsed: 1, changes: 0, same_as_current: 0, new_items: 0, entries_dropped: 0, bare_current: 0, bare_proposed: 0, bare_new_items: 0 };
      let edits: any[] = [];
      try {
        edits = parseEdits(saved.reply);
      } catch {
        console.warn(`WARN ${path.basename(file)}: reply did not parse`);
        row.parsed = 0;
      }
      for (const e of edits) {
        const node = allNodes.find(n => n.id === e.node_id);
        const text = String(e.proposed_description ?? '');
        if (!node) { row.new_items++; row.bare_new_items += bare(text); continue; }
        if (text.trim() === node.description.trim()) { row.same_as_current++; continue; }
        row.changes++;
        row.bare_current += bare(node.description);
        row.bare_proposed += bare(text);
        row.entries_dropped += entries(node.description).filter(x => !entries(text).includes(x)).length;
      }
      rows.push(row);
    }
  }
}
fs.writeFileSync(path.join(outDir, 'counts.json'), JSON.stringify(rows, null, 1));
const COUNTS = ['parsed', 'changes', 'same_as_current', 'new_items', 'entries_dropped', 'bare_current', 'bare_proposed', 'bare_new_items'] as const;
for (const model of new Set(rows.map(r => r.model))) {
  for (const arm of ['before', 'after']) {
    const mine = rows.filter(r => r.arm === arm && r.model === model);
    console.log(model, arm, COUNTS.map(k => `${k}=${mine.reduce((s, r) => s + Number(r[k]), 0)}`).join(' '));
  }
}
console.log(`rule words ${ruleWords.size}, $${spent.toFixed(3)} spent`);
