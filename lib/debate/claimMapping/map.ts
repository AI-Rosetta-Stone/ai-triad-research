// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Step 7 of claim-extraction spec r5 end to end for ONE node (t/1272, W8): retrieve, judge the relation of the claims that
 * have no cached relation (one call), judge faithfulness (step 6) for each claim with a direct relation that has no verdict,
 * re-judge the relation once for a claim step 6 repaired, and serve the accepted direct claims.
 *
 * Everything outside is injected: the index, the node embedding, the evidence text of a claim, the relation model call, the
 * step-6 judge and the caches. The node id is the caller's; nothing the model returns decides it.
 */

import { claimHash, judgeWithRepair, type EvidenceItem, type JudgeClaim, type RepairDeps } from '../../extraction/claimJudge.js';
import { claimIdentity, nodeHash, relationKey, type RelationCache } from './cache.js';
import { retrieveForNode, nodeQueryText, rankBucket, retrievalSource, type RankBucket, type RetrievalSource, type ClaimIndexLike, type IndexedClaimLike, type RetrieveOptions, type Retrieved } from './retrieve.js';
import { judgeRelations, RELATION_PROMPT_HASH, type Relation, type RelationCall, type RelationNode } from './relation.js';
import { toServed, type ServedClaim } from './serve.js';

/** The record fields mapping reads (Shared Lib's IndexedClaim, lib/claims/claimIndex.ts). */
export interface MappableClaim extends IndexedClaimLike {
  claimHash: string;
  proposition: string;
  evidence: readonly { segmentId: string; textSha256: string }[];
  attribution: string;
  status: string;
}

export interface MapIndexLike extends ClaimIndexLike { get(claimId: string): MappableClaim | undefined }

export interface MapDeps {
  index: MapIndexLike;
  /** Embeds the text the node is searched with (nodeQueryText). */
  embedNode(text: string): Promise<readonly number[]>;
  /** The cited text of a claim, referent context tagged. The index holds hashes, not text. */
  evidenceFor(claim: MappableClaim): Promise<EvidenceItem[]>;
  relation: { model: string; call: RelationCall; warn?: (line: string) => void };
  relationCache: RelationCache;
  /** Step 6 for claims still `unjudged`. Without it an unjudged claim with a direct relation is stored and not served. */
  judge?: RepairDeps;
  retrieve?: RetrieveOptions;
}

export type Faithfulness = 'accepted' | 'accepted_after_repair' | 'rejected' | 'error' | 'not_judged';

export interface MappedLink {
  claimId: string;
  docId: string;
  relation: Relation;
  why: string;
  faithfulness: Faithfulness;
}

export interface MappingStats {
  candidates: number;
  relationCacheHits: number;
  /** Claims sent to the relation judge (0 when every candidate was cached). */
  relationClaimsJudged: number;
  relationCalls: number;
  /** Re-calls of the relation judge after an unusable reply (each is a paid call counted against the cap). */
  relationRecalls: number;
  faithfulnessJudged: number;
  repairReJudged: number;
  /** Where the relation judge's picks sat in the candidate list (t/1272#9, TL p/32#496): claims it called anything but unrelated, by rank bucket. */
  relatedByRank: Record<RankBucket, number>;
  /** The same for direct_support and direct_opposition only. */
  directByRank: Record<RankBucket, number>;
  /** Direct picks by which ranker found them: both, dense only, BM25 only. */
  directBySource: Record<RetrievalSource, number>;
  /** Every candidate sent to the relation judge, by which ranker found it (TL p/32#498). */
  candidatesBySource: Record<RetrievalSource, number>;
  /** The claims the judge kept (anything but unrelated), by which ranker found them: kept / candidates is each ranker's yield. */
  relatedBySource: Record<RetrievalSource, number>;
}

const emptySources = (): Record<RetrievalSource, number> => ({ both: 0, dense_only: 0, bm25_only: 0 });

const emptyBuckets = (): Record<RankBucket, number> => ({ '1-5': 0, '6-10': 0, '11+': 0 });

/** Count the judge's picks by rank bucket and by source. Uses the first judgement of each retrieved claim (a repair re-judge is not a retrieval pick). */
function countPicks(stats: MappingStats, retrieved: readonly Retrieved[], relations: ReadonlyMap<string, { relation: Relation }>): void {
  for (const r of retrieved) {
    stats.candidatesBySource[retrievalSource(r)]++;
    const relation = relations.get(r.claimId)?.relation ?? 'unrelated';
    if (relation === 'unrelated') continue;
    stats.relatedByRank[rankBucket(r.rank)]++;
    stats.relatedBySource[retrievalSource(r)]++;
    if (!isDirect(relation)) continue;
    stats.directByRank[rankBucket(r.rank)]++;
    stats.directBySource[retrievalSource(r)]++;
  }
}

export interface NodeMapping {
  nodeId: string;
  nodeHash: string;
  /** Every claim with a relation other than unrelated, in retrieval order (stored, whether or not served). */
  links: MappedLink[];
  served: ServedClaim[];
  stats: MappingStats;
}

const isDirect = (r: Relation): boolean => r === 'direct_support' || r === 'direct_opposition';

interface Ctx { node: RelationNode; nHash: string; deps: MapDeps; stats: MappingStats }

const keyFor = (ctx: Ctx, identity: string): string => relationKey({ claim: identity, nodeId: ctx.node.id, nodeHash: ctx.nHash, model: ctx.deps.relation.model, promptHash: RELATION_PROMPT_HASH });
const identityOf = (c: MappableClaim): string => claimIdentity(c.claimHash, c.evidence.map(e => e.textSha256));

/** Relation of every retrieved claim: the cache first, then ONE call for the rest; each result is cached. */
async function relateAll(ctx: Ctx, claims: readonly MappableClaim[]): Promise<Map<string, { relation: Relation; why: string }>> {
  const out = new Map<string, { relation: Relation; why: string }>();
  const missing: MappableClaim[] = [];
  for (const c of claims) {
    const hit = ctx.deps.relationCache.get(keyFor(ctx, identityOf(c)));
    if (hit) { out.set(c.claimId, hit); ctx.stats.relationCacheHits++; } else missing.push(c);
  }
  if (missing.length === 0) return out;
  const evidence = await Promise.all(missing.map(c => ctx.deps.evidenceFor(c)));
  const results = await judgeRelations(ctx.node, missing.map((c, i) => ({ proposition: c.proposition, evidence: evidence[i] })), { ...ctx.deps.relation, onRecall: () => { ctx.stats.relationRecalls++; } });
  ctx.stats.relationCalls++;
  ctx.stats.relationClaimsJudged += missing.length;
  results.forEach(r => {
    const value = { relation: r.relation, why: r.why };
    ctx.deps.relationCache.set(keyFor(ctx, identityOf(missing[r.index])), value);
    out.set(missing[r.index].claimId, value);
  });
  return out;
}

interface Direct { claim: MappableClaim; relation: Relation; why: string; evidence: EvidenceItem[] }

interface Settled { faithfulness: Faithfulness; text: string; evidence: EvidenceItem[]; relation: Relation; why: string }

const repairMemos = new WeakMap<RepairDeps, Map<string, ReturnType<RepairDeps['repair']>>>();

/**
 * The judge's verdicts are cached, its repair calls are not: a claim that failed once would be repaired (a paid call) again on every
 * later map of any node in this process. The repair of a claim is remembered per judge deps for the life of the process; across
 * processes it is asked again (the trial's claims are already judged, so this is the rare path).
 */
function withRepairMemo(judge: RepairDeps): RepairDeps {
  let memo = repairMemos.get(judge);
  if (!memo) { memo = new Map(); repairMemos.set(judge, memo); }
  const m = memo;
  return { ...judge, repair: (claim, label, reason) => {
    const key = `${claimHash(claim)}|${label}`;
    let hit = m.get(key);
    if (!hit) { hit = judge.repair(claim, label, reason); m.set(key, hit); hit.catch(() => m.delete(key)); }
    return hit;
  } };
}

/** Step 6 over the direct claims that are still unjudged; the claims the index already holds as accepted need no call. */
async function judgeFaithfulness(ctx: Ctx, direct: readonly Direct[]): Promise<Map<string, Settled>> {
  const out = new Map<string, Settled>();
  const todo: Direct[] = [];
  for (const d of direct) {
    const base = { text: d.claim.proposition, evidence: d.evidence, relation: d.relation, why: d.why };
    if (d.claim.status === 'accepted') out.set(d.claim.claimId, { ...base, faithfulness: 'accepted' });
    else if (!ctx.deps.judge) out.set(d.claim.claimId, { ...base, faithfulness: 'not_judged' });
    else todo.push(d);
  }
  if (todo.length === 0 || !ctx.deps.judge) return out;
  const asJudge = (d: Direct): JudgeClaim => ({ proposition: d.claim.proposition, evidence: d.evidence, windowId: d.claim.docId });
  const finals = await judgeWithRepair(todo.map(asJudge), withRepairMemo(ctx.deps.judge));
  ctx.stats.faithfulnessJudged += todo.length;
  for (let i = 0; i < todo.length; i++) {
    out.set(todo[i].claim.claimId, await settle(ctx, todo[i], finals[i]));
  }
  return out;
}

type Final = Awaited<ReturnType<typeof judgeWithRepair>>[number];

async function settle(ctx: Ctx, d: Direct, f: Final): Promise<Settled> {
  const base = { text: d.claim.proposition, evidence: d.evidence, relation: d.relation, why: d.why };
  if (f.status === 'error') return { ...base, faithfulness: 'error' };
  if (f.status === 'rejected') return { ...base, faithfulness: 'rejected' };
  if (!f.repaired) return { ...base, faithfulness: 'accepted' };
  return reJudgeRepaired(ctx, d, f.claim);
}

/** A claim step 6 repaired gets its relation judged once more, on the repaired text (spec 7.3). */
async function reJudgeRepaired(ctx: Ctx, d: Direct, repaired: JudgeClaim): Promise<Settled> {
  const key = keyFor(ctx, claimHash(repaired));
  let r = ctx.deps.relationCache.get(key);
  if (!r) {
    const [res] = await judgeRelations(ctx.node, [{ proposition: repaired.proposition, evidence: repaired.evidence }], { ...ctx.deps.relation, onRecall: () => { ctx.stats.relationRecalls++; } });
    ctx.stats.repairReJudged++;
    r = { relation: res.relation, why: res.why };
    ctx.deps.relationCache.set(key, r);
  }
  return { faithfulness: 'accepted_after_repair', text: repaired.proposition, evidence: repaired.evidence as EvidenceItem[], relation: r.relation, why: r.why };
}

/** Map one node: the result lists every non-unrelated claim and serves the accepted direct ones in retrieval order. */
export async function mapNode(node: RelationNode, deps: MapDeps): Promise<NodeMapping> {
  const stats: MappingStats = { candidates: 0, relationCacheHits: 0, relationClaimsJudged: 0, relationCalls: 0, relationRecalls: 0, faithfulnessJudged: 0, repairReJudged: 0, relatedByRank: emptyBuckets(), directByRank: emptyBuckets(), directBySource: emptySources(), candidatesBySource: emptySources(), relatedBySource: emptySources() };
  const ctx: Ctx = { node, nHash: nodeHash(node), deps, stats };
  const vector = await deps.embedNode(nodeQueryText(node));
  const retrieved: Retrieved[] = retrieveForNode(node, deps.index, () => vector, deps.retrieve);
  const claims = retrieved.flatMap(r => { const c = deps.index.get(r.claimId); return c ? [c] : []; });
  stats.candidates = claims.length;
  const relations = await relateAll(ctx, claims);
  countPicks(stats, retrieved, relations);

  const direct: Direct[] = [];
  const stored = claims.filter(c => (relations.get(c.claimId)?.relation ?? 'unrelated') !== 'unrelated');
  for (const c of stored) {
    const r = relations.get(c.claimId)!;
    if (isDirect(r.relation)) direct.push({ claim: c, relation: r.relation, why: r.why, evidence: await deps.evidenceFor(c) });
  }
  const settled = await judgeFaithfulness(ctx, direct);

  const links: MappedLink[] = stored.map(c => {
    const r = relations.get(c.claimId)!;
    const s = settled.get(c.claimId);
    return { claimId: c.claimId, docId: c.docId, relation: s?.relation ?? r.relation, why: s?.why ?? r.why, faithfulness: s?.faithfulness ?? 'not_judged' };
  }).filter(l => l.relation !== 'unrelated'); // a repaired claim can come out unrelated on its re-judge
  const served = stored.flatMap(c => {
    const s = settled.get(c.claimId);
    const ok = s && (s.faithfulness === 'accepted' || s.faithfulness === 'accepted_after_repair') && isDirect(s.relation);
    return ok ? [toServed(c, s.text, s.evidence)] : [];
  });
  return { nodeId: node.id, nodeHash: ctx.nHash, links, served, stats };
}
