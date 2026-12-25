// t/2892: which policy actions the taxonomy block lists. It used to be the first N of the registry, in file order,
// so every debate saw the same 10 (retraining, AI-profit taxes, copyright) whatever its topic, under a label that said
// "most relevant to current topic". Now: rank by the share of an action's content words found in the debate topic text.
// Ties and zero scores keep registry order; when nothing matches at all the registry order is used and a WARN says so
// (a fallback, logged). The query is the topic and its background only, so the list is stable across a debate's turns
// (prefix-cache friendly). The ranking is stipulated (same lexical rank as t/2844#5/t/2851), not validated for policy ids.

import { isRetiredPolicy } from '../policy/mergedPolicies.js';
import { contentWords } from './claimExtractionPipeline/priorClaimsSelector.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { cosineSimilarity } from '../embeddings/similarity.js';

/** `policies` is the list to show; `matched` is how many of its first entries may be starred: those that share a content word with the query, or, under the embedding rank, those ranked by cosine. The rest are filler. */
export interface PolicySelection<T> { policies: T[]; matched: number; ranking?: PolicyRankingRecord }

/** t/2895: which rank one policy list used, and how many policies had no usable vector (embedding rank only). */
export interface PolicyRankingRecord { ranking: 'embedding' | 'word_overlap'; missing_vectors?: number }

/** URLs carry no topic words ("https", the host): the query is the text around them (t/2892, CL 2: 12 of 65 stored topics are URL-only). */
export function policyQueryText(parts: readonly (string | undefined)[]): string {
  return parts.filter((p): p is string => !!p).join(' ').replace(/https?:\/\/\S+/gi, ' ');
}

export function selectPolicyActions<T extends { id: string; action: string }>(
  registry: readonly T[],
  query: string | undefined,
  limit: number,
): PolicySelection<T> {
  // A caller that passes no query has not opted in (the desktop callers do not yet): registry order, as before.
  if (query === undefined) return { policies: registry.slice(0, limit), matched: Math.min(limit, registry.length) };
  const words = contentWords(query);
  if (words.size === 0) {
    warnFallback('the debate topic text has no content words', registry.length);
    return { policies: registry.slice(0, limit), matched: 0 };
  }
  const scored = registry.map((p, idx) => {
    const aw = contentWords(p.action);
    let hit = 0;
    for (const w of aw) if (words.has(w)) hit++;
    return { p, idx, score: aw.size > 0 ? hit / aw.size : 0 };
  });
  if (!scored.some(x => x.score > 0)) {
    warnFallback('no policy action shares a content word with the topic', registry.length);
    return { policies: registry.slice(0, limit), matched: 0 };
  }
  const top = scored.sort((a, b) => b.score - a.score || a.idx - b.idx).slice(0, limit);
  return { policies: top.map(x => x.p), matched: top.filter(x => x.score > 0).length };
}

function warnFallback(reason: string, registrySize: number, what = 'policy selection'): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'policy-select', level: 'warn',
    message: `${what} fell back: ${reason} (t/2892, t/2895)`,
    data: { registry_size: registrySize, reason },
  });
}

/** How the policy list is ranked when the caller supplies its own ranking (t/2895: embedding similarity to the topic). */
export type PolicyRanker<T> = (registry: readonly T[], limit: number) => PolicySelection<T>;

/**
 * t/2895: rank by cosine similarity between the topic vector and each policy's stored embedding (flag
 * `network.policy_rank_embedding_enabled`, default off; ranking was the main cause of the 17.1% on-topic share, t/2895#6).
 * Fallbacks, each logged with a WARN: no topic vector, or no policy with a vector, ranks the whole list by word overlap;
 * a policy with no vector is ranked after the embedded ones, by word overlap among themselves.
 * The ranking is stipulated, not validated until its paired replay and CL review.
 */
export function rankPolicyActionsByEmbedding<T extends { id: string; action: string }>(
  registry: readonly T[],
  query: string | undefined,
  topicVector: readonly number[] | undefined,
  vectors: Readonly<Record<string, { vector: number[] } | undefined>>,
  limit: number,
): PolicySelection<T> {
  // A vector of another length (a 768-d fallback query against 384-d policy vectors) scores 0 everywhere, so it counts as not embedded.
  const isEmbedded = (p: T): boolean => !!topicVector?.length && vectors[p.id]?.vector?.length === topicVector.length;
  const embedded = registry.filter(isEmbedded);
  if (embedded.length === 0) {
    warnFallback(topicVector && topicVector.length > 0 ? 'no policy action has a stored embedding of the topic vector\'s length' : 'there is no topic embedding', registry.length, 'embedding rank');
    return { ...selectPolicyActions(registry, query, limit), ranking: { ranking: 'word_overlap', missing_vectors: registry.length } };
  }
  const ranked = embedded
    .map((p, idx) => ({ p, idx, score: cosineSimilarity(topicVector as number[], vectors[p.id]!.vector) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  const top = ranked.slice(0, limit).map(x => x.p);
  const missing = registry.length - embedded.length;
  if (missing > 0) {
    warnFallback(`${missing} policy action(s) have no stored embedding and are ranked by word overlap after the embedded ones`, registry.length, 'embedding rank');
  }
  if (top.length < limit && missing > 0) {
    const rest = selectPolicyActions(registry.filter(p => !isEmbedded(p)), query, limit - top.length);
    return { policies: [...top, ...rest.policies], matched: top.length, ranking: { ranking: 'embedding', missing_vectors: missing } };
  }
  return { policies: top, matched: top.length, ranking: { ranking: 'embedding', missing_vectors: missing } };
}

/** The POLICY ACTIONS section of the taxonomy block (empty when disabled or no registry); only matched entries are starred. */
export function policySectionLines(
  all: readonly { id: string; action: string; source_povs?: string[]; status?: string }[] | undefined,
  cfg: { policyEnabled?: boolean; policyMax?: number; policyQuery?: string; policyRanker?: PolicyRanker<{ id: string; action: string; source_povs?: string[] }> },
): string[] {
  const registry = Array.isArray(all) ? all.filter(p => !isRetiredPolicy(p)) : undefined;
  if (!registry || !(registry.length > 0) || !(cfg.policyEnabled ?? true)) return [];
  const limit = cfg.policyMax ?? 10;
  const { policies, matched } = cfg.policyRanker ? cfg.policyRanker(registry, limit) : selectPolicyActions(registry, cfg.policyQuery, limit);
  const starred = Math.min(3, matched);
  const lines = [
    '',
    '=== POLICY ACTIONS (reference by pol-NNN ID when relevant) ===',
    'These are concrete policy actions identified in the research. When your argument supports or opposes a specific policy, reference its ID in your policy_refs.',
  ];
  if (starred > 0 && policies.length > starred) lines.push('(★ = most relevant to current topic)');
  policies.forEach((pol, i) => {
    const povTag = pol.source_povs && pol.source_povs.length > 0 ? ` (${pol.source_povs.join(', ')})` : '';
    lines.push(`${i < starred ? '★ ' : '  '}[${pol.id}] ${pol.action}${povTag}`);
  });
  return lines;
}

/** A turn's saved citation of a policy. */
export type PolicyCitation = string | { policy_id: string; relevance: string };
/** A citation as the model returned it: the citing prompts also ask for a quote, a stance and a condition. */
type ReturnedCitation = string | { policy_id: string; relevance: string; quote?: unknown };

/**
 * t/3236: what a saved turn may carry. An id that is not in the loaded list is dropped with a WARN; with no list
 * loaded nothing can be checked, so the ids are kept and that is logged. An entry whose `quote` is not in the statement is
 * dropped with a WARN too (spacing and quote marks ignored). Undefined when nothing is left.
 * Only `policy_id` and `relevance` are saved: the returned stance was right too seldom to keep.
 */
export function savedPolicyRefs(refs: readonly ReturnedCitation[] | undefined, knownIds: Iterable<string> | undefined, speaker: string, statement: string): PolicyCitation[] | undefined {
  if (!refs?.length) return undefined;
  const idOf = (r: ReturnedCitation): string => (typeof r === 'string' ? r : r?.policy_id);
  const known = new Set(knownIds ?? []);
  let kept = refs.filter(r => !!idOf(r));
  if (known.size === 0) warnCitation(`no policy list is loaded, so ${kept.length} id(s) cited by ${speaker} were not checked`);
  else {
    const unknown = kept.filter(r => !known.has(idOf(r))).map(idOf);
    if (unknown.length > 0) warnCitation(`dropped unknown policy ids cited by ${speaker}: ${unknown.join(', ')}`);
    kept = kept.filter(r => known.has(idOf(r)));
  }
  kept = quotedRefs(kept, statement, speaker);
  return kept.length > 0 ? kept.map(r => (typeof r === 'string' ? r : { policy_id: r.policy_id, relevance: r.relevance })) : undefined;
}

/** Text compared for the quote check: quote marks removed and runs of spacing made one space. Nothing else is forgiven. */
const quoteText = (s: string): string => s.replace(/["'`\u00ab\u00bb\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f]/g, '').replace(/\s+/g, ' ').trim();

/** The entries whose quote is a passage of the statement; each other one is dropped and logged with what it quoted. */
function quotedRefs(refs: ReturnedCitation[], statement: string, speaker: string): ReturnedCitation[] {
  const text = quoteText(statement);
  return refs.filter(r => {
    const quote = typeof r === 'string' || typeof r.quote !== 'string' ? '' : quoteText(r.quote);
    if (quote && text.includes(quote)) return true;
    const id = typeof r === 'string' ? r : r.policy_id;
    const why = quote ? `its quote is not in the statement: ${quote.slice(0, 300)}` : 'it has no quote';
    warnCitation(`dropped policy ${id} cited by ${speaker}: ${why}`);
    return false;
  });
}

function warnCitation(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'policy-select', level: 'warn', message });
  console.warn(`[policy-select] ${message}`);
}
