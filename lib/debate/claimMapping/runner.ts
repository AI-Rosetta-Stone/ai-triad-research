// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The run of claim-extraction spec r5 step 7 over a list of nodes (t/1272, W8, part 3b). Pure of any model, index or disk:
 * the caller injects what maps a node, what a node costs and where the claim run's extractor ids come from.
 *
 * The rules the TL set for the first real run (t/1272#8, p/32#497):
 *  - BEFORE any model call: the judge must be of another family than every extractor id the claim runs record
 *    (assertDifferentFamily, ids READ from the run records, never a constant); a failure stops the run with zero calls;
 *  - a real run needs the ledger line posted first (`ledgerRef`) and a spend cap;
 *  - the run stops at the cap, and stops after the FIRST node when that node cost more than `firstNodeMaxUsd`;
 *  - the summary reports cost per node, and where the judge's picks sat in the candidate list (rank buckets and rankers).
 */

import { ActionableError } from '../errors.js';
import { callByUsage, type UsageCallDeps } from '../../ai-client/usageRegistry.js';
import type { ModelRegistry } from '../../ai-client/registry.js';
import { limitCost } from '../servedCost.js';
import type { RelationCall } from './relation.js';
import { assertDifferentFamily } from './family.js';
import type { MappingStats, NodeMapping } from './map.js';
import type { RelationNode } from './relation.js';
import type { RankBucket, RetrievalSource } from './retrieve.js';

export type StopReason = 'cap' | 'first_node_over';

export interface RunnerDeps {
  /** The extractor model ids the claim runs record (provenance), read by the caller from the run records. */
  extractorModels: readonly string[];
  /** The relation and step-6 judge model (the claims.relation usage id's model). */
  judgeModel: string;
  /** Maps one node (retrieve, judge, serve). Spends money. */
  mapNode(node: RelationNode): Promise<NodeMapping>;
  /** The cost so far, in dollars, of everything the run has spent. */
  costUsd(): number;
  /** Free: how many candidates retrieval finds for a node (the dry run). */
  previewNode?(node: RelationNode): Promise<number>;
}

export interface RunnerOptions {
  /** Real run: spends money. Without it only previewNode runs. */
  confirmSpend: boolean;
  /** The posted ledger line, for example `t/1050#168`. Required for a real run. */
  ledgerRef?: string;
  /** Total cap in dollars. Required for a real run. */
  maxUsd?: number;
  /** Stop after the first node when it cost more than this (TL: 0.05). */
  firstNodeMaxUsd?: number;
}

export interface NodeRun {
  nodeId: string;
  costUsd: number;
  served: number;
  related: number;
  mapping: NodeMapping;
}

export interface RunSummary {
  dryRun: boolean;
  nodesRequested: number;
  nodesDone: number;
  /** Nodes whose mapping threw (for example two unusable relation replies in a row): an error for that node, the run goes on (CL, p/183#186). */
  failed: { nodeId: string; problem: string; costUsd: number }[];
  /** Ids of the nodes not run because the run stopped. */
  notRun: string[];
  stopped: StopReason | null;
  totalCostUsd: number;
  costPerNodeUsd: number | null;
  perNode: NodeRun[];
  totals: { relatedByRank: Record<RankBucket, number>; directByRank: Record<RankBucket, number>; directBySource: Record<RetrievalSource, number>; candidatesBySource: Record<RetrievalSource, number>; relatedBySource: Record<RetrievalSource, number>; candidates: number; relationCalls: number; relationRecalls: number; faithfulnessJudged: number };
  /** Dry run only: candidates found per node, no model call. */
  preview: { nodeId: string; candidates: number }[];
}

const zeroBuckets = (): Record<RankBucket, number> => ({ '1-5': 0, '6-10': 0, '11+': 0 });

function addStats(t: RunSummary['totals'], s: MappingStats): void {
  t.candidates += s.candidates;
  t.relationCalls += s.relationCalls;
  t.relationRecalls += s.relationRecalls;
  t.faithfulnessJudged += s.faithfulnessJudged;
  for (const k of Object.keys(t.relatedByRank) as RankBucket[]) { t.relatedByRank[k] += s.relatedByRank[k]; t.directByRank[k] += s.directByRank[k]; }
  for (const k of Object.keys(t.directBySource) as RetrievalSource[]) { t.directBySource[k] += s.directBySource[k]; t.candidatesBySource[k] += s.candidatesBySource[k]; t.relatedBySource[k] += s.relatedBySource[k]; }
}

function refuse(problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Run the claim-to-node mapping', problem, location: 'claimMapping/runner.runNodes', nextSteps });
}

/** The family check for every extractor the runs record. Zero extractor ids is a failure too: nothing to prove the judge differs from. */
export function checkJudgeFamily(extractorModels: readonly string[], judgeModel: string): void {
  if (extractorModels.length === 0) refuse('No extractor model id was found in the claim run records, so the judge cannot be shown to be of another family', ['Check claims/v2/<doc>/current.json and the run\'s claims.jsonl provenance', 'Rebuild the index from runs that record their model']);
  for (const extractor of new Set(extractorModels)) assertDifferentFamily(extractor, judgeModel);
}

function checkRealRun(opts: RunnerOptions): { maxUsd: number; firstNodeMaxUsd: number } {
  if (!opts.ledgerRef || !/^t\/\d+#\d+$/.test(opts.ledgerRef)) refuse('A real run needs the ledger line posted first and named with --ledger-ref (for example t/1050#168)', ['Post the ledger line on t/1050, then pass its reference']);
  if (!(typeof opts.maxUsd === 'number' && opts.maxUsd > 0)) refuse('A real run needs a spend cap: --max-usd <dollars>', ['Pass the cap the TL approved, for example --max-usd 1.00']);
  return { maxUsd: opts.maxUsd, firstNodeMaxUsd: opts.firstNodeMaxUsd ?? 0.05 };
}

export async function runNodes(nodes: readonly RelationNode[], deps: RunnerDeps, opts: RunnerOptions): Promise<RunSummary> {
  checkJudgeFamily(deps.extractorModels, deps.judgeModel); // before anything else, so a failure costs nothing
  const summary: RunSummary = {
    dryRun: !opts.confirmSpend, nodesRequested: nodes.length, nodesDone: 0, notRun: [], failed: [], stopped: null, totalCostUsd: 0, costPerNodeUsd: null, perNode: [],
    totals: { relatedByRank: zeroBuckets(), directByRank: zeroBuckets(), directBySource: { both: 0, dense_only: 0, bm25_only: 0 }, candidatesBySource: { both: 0, dense_only: 0, bm25_only: 0 }, relatedBySource: { both: 0, dense_only: 0, bm25_only: 0 }, candidates: 0, relationCalls: 0, relationRecalls: 0, faithfulnessJudged: 0 },
    preview: [],
  };
  if (!opts.confirmSpend) {
    for (const n of nodes) summary.preview.push({ nodeId: n.id, candidates: deps.previewNode ? await deps.previewNode(n) : 0 });
    return summary;
  }
  const { maxUsd, firstNodeMaxUsd } = checkRealRun(opts);
  const startCost = deps.costUsd();
  for (let i = 0; i < nodes.length; i++) {
    if (deps.costUsd() - startCost >= maxUsd) { summary.stopped = 'cap'; summary.notRun = nodes.slice(i).map(n => n.id); break; }
    const before = deps.costUsd();
    let mapping: NodeMapping;
    try { mapping = await deps.mapNode(nodes[i]); } catch (err) {
      const problem = err instanceof Error ? err.message : String(err);
      console.warn(`WARN runNodes: node ${nodes[i].id} failed and was skipped: ${problem}`);
      summary.failed.push({ nodeId: nodes[i].id, problem, costUsd: deps.costUsd() - before });
      continue;
    }
    const cost = deps.costUsd() - before;
    summary.perNode.push({ nodeId: nodes[i].id, costUsd: cost, served: mapping.served.length, related: mapping.links.length, mapping });
    summary.nodesDone++;
    addStats(summary.totals, mapping.stats);
    if (i === 0 && cost > firstNodeMaxUsd) { summary.stopped = 'first_node_over'; summary.notRun = nodes.slice(1).map(n => n.id); break; }
  }
  summary.totalCostUsd = deps.costUsd() - startCost;
  summary.costPerNodeUsd = summary.nodesDone > 0 ? summary.totalCostUsd / summary.nodesDone : null;
  return summary;
}

/** The JSON the CLI prints: the run's cost, failures, re-calls and the per-source statistics. */
export function summaryJson(s: RunSummary): string {
  const t = s.totals;
  return JSON.stringify({
    dryRun: s.dryRun, nodesRequested: s.nodesRequested, nodesDone: s.nodesDone, failed: s.failed, stopped: s.stopped, notRun: s.notRun,
    totalCostUsd: Number(s.totalCostUsd.toFixed(6)), costPerNodeUsd: s.costPerNodeUsd === null ? null : Number(s.costPerNodeUsd.toFixed(6)),
    relatedByRank: t.relatedByRank, directByRank: t.directByRank, candidatesBySource: t.candidatesBySource, relatedBySource: t.relatedBySource, directBySource: t.directBySource, relationCalls: t.relationCalls, relationRecalls: t.relationRecalls,
    perNode: s.perNode.map(p => ({ node: p.nodeId, costUsd: Number(p.costUsd.toFixed(6)), candidates: p.mapping.stats.candidates, relationRecalls: p.mapping.stats.relationRecalls, candidatesBySource: p.mapping.stats.candidatesBySource, relatedBySource: p.mapping.stats.relatedBySource, directBySource: p.mapping.stats.directBySource, related: p.related, served: p.served })),
    preview: s.preview,
  }, null, 1);
}

/** The token usage of one call as the provider layer returns it. */
export interface CallUsage { promptTokens?: number; completionTokens?: number; cachedTokens?: number; totalTokens?: number }

/**
 * The dollar cost of ONE call, priced from the token usage the provider returned. callByUsage does not price a call (only client.generate does),
 * so the first real run reported $0 and the cap was blind (t/1272, 2026-12-10). This FAILS CLOSED: a call with no usage, or a price that cannot be
 * computed, throws instead of counting as free. Gemini bills thinking tokens as output but leaves them out of completionTokens, so the output is
 * taken as the larger of completionTokens and totalTokens - promptTokens (never under-counts).
 */
export function costOfCall(usage: CallUsage | undefined, price: (u: CallUsage) => number | undefined, model: string, warn: (line: string) => void = line => console.warn(line)): number {
  if (!usage) throw new ActionableError({ goal: 'Count the cost of a model call against the cap', problem: `The reply of ${model} carries no token usage, so its cost cannot be known`, location: 'claimMapping/runner.costOfCall', nextSteps: ['Stop: do not continue a paid run whose spend cannot be counted'] });
  const prompt = usage.promptTokens ?? 0;
  const output = Math.max(usage.completionTokens ?? 0, (usage.totalTokens ?? 0) - prompt);
  const cost = price({ ...usage, completionTokens: output });
  if (cost === undefined || !Number.isFinite(cost)) throw new ActionableError({ goal: 'Count the cost of a model call against the cap', problem: `No price for ${model}, so a call's cost cannot be computed`, location: 'claimMapping/runner.costOfCall', nextSteps: ['Add its pricing to ai-models.json'] });
  if (cost === 0) warn(`WARN costOfCall: a call to ${model} priced at $0 (usage ${JSON.stringify(usage)}): the cap would not see it`);
  return cost;
}

/**
 * The relation call the CLI hands to mapNode: one callByUsage call, its cost priced from the returned usage and passed to `addSpent` BEFORE the text
 * is returned (a call that cannot be priced throws, so unpriced spend never goes on). This is the line that fixes the t/1272 $0 run.
 */
export function makePricedRelationCall(usageId: string, usageDeps: UsageCallDeps, registry: ModelRegistry, model: string, addSpent: (usd: number) => void): RelationCall {
  return async req => {
    const r = await callByUsage(usageId, { system: req.system, user: req.user }, usageDeps);
    addSpent(costOfCall(r.usage, u => limitCost(registry, model, r.providerReportedModel, u as never), model));
    return r.text;
  };
}
