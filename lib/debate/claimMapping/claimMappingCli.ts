// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI of claim-extraction spec r5 step 7 over a few nodes (t/1272, part 3b).
 *
 *   npx tsx lib/debate/claimMapping/claimMappingCli.ts (--node <id> ... | --nodes-file <ids.json> | --select <n>)
 *        [--out <dir>] [--index <dir>] [--max-usd <n> --ledger-ref t/1050#N --confirm-spend] [--first-node-max-usd <n>]
 *
 * Without --confirm-spend it is a DRY RUN: it checks the family rule, retrieves for each node (free, local embedding) and prints how many
 * candidates each node has. A real run needs --confirm-spend, --max-usd and --ledger-ref (the posted ledger line), GEMINI_API_KEY (or AI_API_KEY)
 * in the environment, and an --out folder OUTSIDE the repository: it gets summary.json and one file per node with the served claims.
 * The data root is resolved the standard way (AI_TRIAD_DATA_ROOT, then .aitriad.json). The relation cache is
 * <data root>/cache/claim-mapping/<prompt hash>/relations.jsonl (derived, git-ignored, never published).
 *
 * Stop rules (TL t/1272#8): the judge's family is checked against the extractor ids in the claim run records before any call; the run stops at
 * --max-usd and after the first node when that node cost more than --first-node-max-usd (default 0.05). Exit codes: 0 done, 2 refused,
 * 3 stopped by a cost rule, 1 unexpected error. stdout is counts and costs only; no key is ever printed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ActionableError } from '../errors.js';
import { resolveRepoRoot, resolveDataRoot, loadTaxonomy } from '../taxonomyLoader.js';
import { loadClaimIndex } from '../../claims/claimIndex.js';
import { computeEmbedding } from '../../embeddings/onnxEmbedding.js';
import { callByUsage, getUsage, type UsageCallDeps } from '../../ai-client/usageRegistry.js';
import { loadModelRegistry, resolvePricingKey } from '../../ai-client/registry.js';
import { parseArgs, type CliArgs } from './cliArgs.js';
import { createFileRelationCache, relationCacheDir } from './fileCache.js';
import { createMemoryRelationCache } from './cache.js';
import { createEvidenceReader } from './evidence.js';
import { mapNode, type MapDeps } from './map.js';
import { RELATION_PROMPT_HASH, type RelationNode } from './relation.js';
import { retrieveForNode, nodeQueryText } from './retrieve.js';
import { readExtractorModels, relationNodesOf, selectNodes } from './inputs.js';
import { runNodes, checkJudgeFamily, type RunSummary } from './runner.js';

const USAGE_ID = 'claims.relation';

function refuse(problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Run the claim-to-node mapping', problem, location: 'claimMapping/claimMappingCli', nextSteps });
}

/** The newest built index under <data root>/cache/claim-index, or the one --index names. */
function indexDirOf(dataRoot: string, explicit: string | undefined): string {
  if (explicit) return path.resolve(explicit);
  const base = path.join(dataRoot, 'cache', 'claim-index');
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).map(d => path.join(base, d)).filter(d => fs.statSync(d).isDirectory()) : [];
  if (dirs.length === 0) refuse(`No claim index under ${base}`, ['Build it: npx tsx lib/claims/claimIndexCli.ts --data-root <data root>']);
  return dirs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

function outDirOf(args: CliArgs, repoRoot: string): string | undefined {
  if (!args.out) return undefined;
  const out = path.resolve(args.out);
  const rel = path.relative(repoRoot, out);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) refuse(`--out ${out} is inside the repository`, ['Use a folder outside every repo, for example C:\\Users\\<you>\\AITriadPrivate\\t1272\\run1']);
  return out;
}

function apiKey(): string {
  const key = process.env.GEMINI_API_KEY ?? process.env.AI_API_KEY;
  if (!key) refuse('No model key: set GEMINI_API_KEY (or AI_API_KEY) in the environment', ['The key is never printed or written']);
  return key;
}

function nodesOf(args: CliArgs, all: readonly RelationNode[], candidatesOf: (n: RelationNode) => Promise<number>): Promise<RelationNode[]> | RelationNode[] {
  if (args.nodes.length > 0) return args.nodes.map(id => all.find(n => n.id === id) ?? refuse(`Unknown node id ${id}`, ['Check the id against the taxonomy']));
  if (args.nodesFile) {
    const ids = JSON.parse(fs.readFileSync(args.nodesFile, 'utf8')) as string[];
    return ids.map(id => all.find(n => n.id === id) ?? refuse(`Unknown node id ${id} in ${args.nodesFile}`, ['Check the id against the taxonomy']));
  }
  return (async () => {
    const counts = new Map<string, number>();
    for (const n of all) counts.set(n.id, await candidatesOf(n));
    return selectNodes(all, n => counts.get(n.id) ?? 0, args.select ?? 20);
  })();
}

function printSummary(s: RunSummary): void {
  const t = s.totals;
  console.log(JSON.stringify({
    dryRun: s.dryRun, nodesRequested: s.nodesRequested, nodesDone: s.nodesDone, failed: s.failed, stopped: s.stopped, notRun: s.notRun,
    totalCostUsd: Number(s.totalCostUsd.toFixed(6)), costPerNodeUsd: s.costPerNodeUsd === null ? null : Number(s.costPerNodeUsd.toFixed(6)),
    relatedByRank: t.relatedByRank, directByRank: t.directByRank, candidatesBySource: t.candidatesBySource, relatedBySource: t.relatedBySource, directBySource: t.directBySource, relationCalls: t.relationCalls, relationRecalls: t.relationRecalls,
    perNode: s.perNode.map(p => ({ node: p.nodeId, costUsd: Number(p.costUsd.toFixed(6)), candidates: p.mapping.stats.candidates, relationRecalls: p.mapping.stats.relationRecalls, candidatesBySource: p.mapping.stats.candidatesBySource, relatedBySource: p.mapping.stats.relatedBySource, directBySource: p.mapping.stats.directBySource, related: p.related, served: p.served })),
    preview: s.preview,
  }, null, 1));
}

export async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  const repoRoot = resolveRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const dataRoot = resolveDataRoot(repoRoot);
  const out = outDirOf(args, repoRoot);
  if (args.confirmSpend && !out) refuse('A real run needs --out (a folder outside the repository)', ['Pass --out <dir>']);
  // The family rule first, before the key is read, the index is loaded or anything is embedded or called (TL p/32#497, p/32#500): the extractor
  // ids come from the claim runs' own records, the judge from the claims.relation usage id. runNodes checks the same pair again before its first call.
  const docs = fs.readdirSync(path.join(dataRoot, 'claims', 'v2'));
  const judgeModel = getUsage(USAGE_ID, repoRoot).model;
  const extractorModels = readExtractorModels(dataRoot, docs); // from the run records, never a constant
  checkJudgeFamily(extractorModels, judgeModel);
  const index = loadClaimIndex(indexDirOf(dataRoot, args.index));

  let spent = 0;
  const key = args.confirmSpend ? apiKey() : '';
  if (args.confirmSpend && !resolvePricingKey(loadModelRegistry(repoRoot), judgeModel)) refuse(`The judge model ${judgeModel} has no price in ai-models.json, so a cap cannot be enforced`, ['Add its pricing']);
  const usageDeps: UsageCallDeps = { repoRoot, fetch: globalThis.fetch as never, resolveApiKey: () => key };
  const embed = async (text: string): Promise<number[]> => computeEmbedding(text);
  const all = relationNodesOf(loadTaxonomy(repoRoot));
  const candidatesOf = async (n: RelationNode): Promise<number> => retrieveForNode(n, index, () => vectors.get(n.id) ?? [], {}).length;
  const vectors = new Map<string, number[]>();
  const vectorOf = async (n: RelationNode): Promise<number[]> => { let v = vectors.get(n.id); if (!v) { v = await embed(nodeQueryText(n)); vectors.set(n.id, v); } return v; };
  const prepared = async (n: RelationNode): Promise<number> => { await vectorOf(n); return candidatesOf(n); };

  // The cache folder is created only by a real run: a dry run writes nothing into the data root.
  const cache = args.confirmSpend ? createFileRelationCache(relationCacheDir(dataRoot, RELATION_PROMPT_HASH)) : createMemoryRelationCache();
  const deps: MapDeps = {
    index: index as never,
    embedNode: async text => (await embed(text)),
    evidenceFor: createEvidenceReader(dataRoot) as never,
    relation: {
      model: judgeModel,
      call: async req => {
        const r = await callByUsage(USAGE_ID, { system: req.system, user: req.user }, usageDeps);
        spent += r.estimatedCostUsd ?? 0;
        return r.text;
      },
    },
    relationCache: cache,
  };
  const chosen = await nodesOf(args, all, prepared);
  const summary = await runNodes(chosen, {
    extractorModels, judgeModel, costUsd: () => spent, mapNode: n => mapNode(n, deps), previewNode: prepared,
  }, { confirmSpend: args.confirmSpend, ledgerRef: args.ledgerRef, maxUsd: args.maxUsd, firstNodeMaxUsd: args.firstNodeMaxUsd });
  if (out) writeOutputs(out, summary);
  printSummary(summary);
  return summary.stopped ? 3 : 0;
}

function writeOutputs(out: string, s: RunSummary): void {
  fs.mkdirSync(path.join(out, 'nodes'), { recursive: true });
  fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify({ ...s, perNode: s.perNode.map(p => ({ nodeId: p.nodeId, costUsd: p.costUsd, served: p.served, related: p.related, stats: p.mapping.stats })) }, null, 2)}\n`);
  for (const p of s.perNode) fs.writeFileSync(path.join(out, 'nodes', `${p.nodeId}.json`), `${JSON.stringify({ nodeId: p.nodeId, links: p.mapping.links, served: p.mapping.served }, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, err => {
    console.error(err instanceof ActionableError ? `${err.message}` : String(err));
    process.exitCode = err instanceof ActionableError ? 2 : 1;
  });
}
