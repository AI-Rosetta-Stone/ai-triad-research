// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '../flight-recorder/index.js';
import { formatVerbatim } from '../sourceIndex/verbatim.js';

/**
 * Source evidence retrieval from the pre-built index.
 * No filesystem access — operates on an in-memory index object.
 *
 * The index is built by scripts/build-evidence-index.py
 * and stored at taxonomy/Origin/source_evidence_index.json in the data repo.
 * Structure: { [nodeId]: { facts: SourceFact[], keyPoints: SourceKeyPoint[] } }
 */

// ── Types ─────────────────────────────────────────────────

export interface SourceFact {
  claim: string;
  label: string;
  doc_id: string;
  specificity: string;
  temporal_bound?: string | null;
  /** Stance toward the linked taxonomy node: supports/disputes/qualifies. */
  doc_position?: string;
}

export interface SourceKeyPoint {
  stance: string;
  pov: string;
  point: string;
  verbatim?: string | string[]; // an array in some live entries (t/296): one span per element
  doc_id: string;
  /** New-topic summaries (t/3440): the document's heading path for the quote, e.g. "Effects > London"; absent with no headings. */
  section?: string;
  /** New-topic summaries (t/3395): the document sentences the quote is copied from, e.g. "S41"; `point` then repeats them. */
  sentence_ids?: string[];
}

export interface SourceEvidenceIndex {
  [nodeId: string]: {
    facts: SourceFact[];
    keyPoints: SourceKeyPoint[];
  };
}

export interface EvidenceDiversityDiag {
  raw_count: number;
  candidate_count: number;
  dedup_removed: number;
  source_diversity: number;
  has_dispute: boolean;
  temporal_range: [string | null, string | null];
  /** t/2329 (Comp-Linguist p/183#210): when the brief was ranked by the plan's argument, how many significant words each SELECTED and each REJECTED candidate fact shared with it (uncapped), to read whether the 5-word cap saturates. Absent without a query. */
  shared_words?: { selected: number[]; rejected: number[] };
}

export interface EvidenceBrief {
  /** The selected facts, then (t/2330) the contradicting ones; `contradicting` names which. */
  facts: SourceFact[];
  /** t/2330: the facts that cut against the opponent's last claim (a suffix of `facts`); empty when none were asked for or none exist. */
  contradicting: SourceFact[];
  /** t/2330: the key points that oppose the opponent's last claim (a suffix of `keyPoints`); empty when none were asked for or none exist. */
  contradictingKeyPoints: SourceKeyPoint[];
  keyPoints: SourceKeyPoint[];
  formattedBlock: string;
  nodesCovered: string[];
  totalCandidates: number;
  diversity?: EvidenceDiversityDiag;
}

/** Map of doc_id → human-readable document title (legacy, still accepted) */
export type DocTitleMap = Record<string, string>;

/** Map of doc_id → source metadata with title, URL, and provenance label */
export interface DocMeta {
  title: string;
  resolved_url?: string | null;
  provenance_label?: string;
  /** Stored source facts, for the exports' source list (t/3773). Absent when the source records none. */
  authors?: string[];
  date_published?: string;
}
export type DocMetaMap = Record<string, DocMeta>;

// ── Diverse evidence configuration ────────────────────────

export interface DiverseEvidenceConfig {
  /** Significant word overlap threshold for semantic dedup. Default 0.50. */
  dedupOverlapThreshold: number;
  /** Diversity bonus for facts from unused source documents. Default 0.20. */
  sourceBonus: number;
  /** Diversity bonus for facts from unused temporal periods. Default 0.10. */
  temporalBonus: number;
  /** One-time bonus for the first disputing fact. Default 0.30. */
  disputeBonus: number;
  /** Penalty for docs that were provided as evidence but not cited in the prior turn. Default -0.10. */
  ignoredPenalty: number;
  /** Doc IDs that were provided as evidence but not cited last turn. */
  ignoredDocIds?: Set<string>;
  /** t/2329: the plan's argument (sketch, claims, moves). When present, a fact or key point that shares significant words with it ranks higher. Absent = no relevance ranking. */
  queryText?: string;
  /** t/2329: the most a fact gets for matching `queryText` (reached at RELEVANCE_WORDS_CAP shared words). STIPULATED (about one specificity step), not measured. Default 0.4. */
  relevanceWeight: number;
  /**
   * t/2330 (t/2328 B): the node ids the opponent's last statement rests on (its taxonomy_refs). With `maxContradicting` > 0, up to that many items that OPPOSE those nodes are added to the brief under their
   * own heading: facts whose stored `doc_position` is 'disputes' first (none in today's index: 0 of 6065 carry it), then key points whose stored `stance` is opposed or strongly_opposed. The stance is the
   * document's toward the NODE, not a contradiction of the sentence the opponent wrote; no model call.
   */
  opponentNodeIds?: string[];
  /** t/2330: how many contradicting facts to add (0 = none). Default 0 here; the turn stage passes DEFAULT_CONTRADICTING_FACTS on a turn that has an opponent. STIPULATED. */
  maxContradicting: number;
}

export const DEFAULT_CONTRADICTING_FACTS = 1;

/** t/2329: how many shared significant words earn the full relevance bonus. STIPULATED. */
export const RELEVANCE_WORDS_CAP = 5;

/** How many facts and key points a turn's evidence brief carries (t/2328 C tests 2+1, 3+2 and 5+3; the retrieval takes it as a parameter). */
export interface EvidenceBudget { facts: number; keyPoints: number }
export const DEFAULT_EVIDENCE_BUDGET: EvidenceBudget = { facts: 3, keyPoints: 2 };

const DEFAULT_DIVERSE_CONFIG: DiverseEvidenceConfig = {
  dedupOverlapThreshold: 0.50,
  sourceBonus: 0.20,
  temporalBonus: 0.10,
  disputeBonus: 0.30,
  ignoredPenalty: -0.10,
  relevanceWeight: 0.4,
  maxContradicting: 0,
};

// ── Evidence retrieval ────────────────────────────────────

const SPECIFICITY_RANK: Record<string, number> = {
  precise: 3,
  qualified: 2,
  vague: 1,
  unknown: 0,
};

const SPECIFICITY_WEIGHT: Record<string, number> = {
  precise: 1.0,
  qualified: 0.67,
  vague: 0.33,
  unknown: 0.1,
};

// Stopwords for semantic dedup — words that don't contribute to meaning comparison
const STOPWORDS = new Set([
  'the', 'and', 'that', 'this', 'with', 'from', 'have', 'will', 'their', 'they',
  'there', 'which', 'what', 'when', 'where', 'because', 'these', 'those', 'about',
  'would', 'could', 'should', 'than', 'then', 'also', 'into', 'over', 'under',
  'such', 'some', 'been', 'being', 'other', 'more', 'most', 'just', 'like',
]);

/** How many significant words of `text` the query shares (0 without a query). */
function sharedWordCount(text: string, query: Set<string> | null): number {
  if (!query || query.size === 0) return 0;
  let shared = 0;
  for (const w of sigWords(text)) if (query.has(w)) shared++;
  return shared;
}

/**
 * 0..1: the shared words, capped at RELEVANCE_WORDS_CAP. The bonus a fact earns is `relevanceWeight` times this. 0.4 is deliberately a little MORE than one specificity step (0.33):
 * a vague fact about the plan's argument can outrank a qualified fact that is not, and a qualified one a precise one. That is the intent (the plan's argument decides what is useful),
 * but it is a stipulated choice, not a measured one (t/2328 C measures the budget, not this). Longer fact claims match more words by chance; the cap limits that.
 */
function relevanceOf(text: string, query: Set<string> | null): number {
  return Math.min(sharedWordCount(text, query), RELEVANCE_WORDS_CAP) / RELEVANCE_WORDS_CAP;
}

// ── Semantic dedup ────────────────────────────────────────

const MIN_WORD_LENGTH = 4;

/** Extract significant words (≥4 chars, lowered, stopwords removed). */
function sigWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length >= MIN_WORD_LENGTH && !STOPWORDS.has(w)) words.add(w);
  }
  return words;
}

/** Compute overlap ratio: shared words / smaller set size. */
function wordOverlap(a: Set<string>, b: Set<string>): number {
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size > b.size ? a : b;
  let shared = 0;
  for (const w of smaller) if (larger.has(w)) shared++;
  return shared / Math.max(smaller.size, 1);
}

/**
 * Semantic dedup: group facts with >threshold significant word overlap,
 * keep the highest-specificity representative per cluster.
 */
function semanticDedup(facts: SourceFact[], threshold: number): SourceFact[] {
  // Sort by specificity first — ensures the best fact becomes the representative
  const sorted = [...facts].sort((a, b) =>
    (SPECIFICITY_RANK[b.specificity] ?? 0) - (SPECIFICITY_RANK[a.specificity] ?? 0),
  );

  const clusters: { representative: SourceFact; words: Set<string> }[] = [];
  for (const fact of sorted) {
    const fw = sigWords(fact.claim);
    let merged = false;
    for (const cluster of clusters) {
      if (wordOverlap(fw, cluster.words) >= threshold) {
        merged = true;
        break;
      }
    }
    if (!merged) {
      clusters.push({ representative: fact, words: fw });
    }
  }
  return clusters.map(c => c.representative);
}

// ── Diverse greedy select ─────────────────────────────────

/** Extract a year from temporal_bound (e.g., "2024", "pre-2020", "2023-2024"). */
function extractYear(temporal: string | null | undefined): string | null {
  if (!temporal) return null;
  const match = temporal.match(/\d{4}/);
  return match ? match[0] : null;
}

/**
 * Greedy selection maximizing information diversity within a budget.
 * Diversity bonuses: new source, new year, first disputing fact.
 */
function diverseGreedySelect(
  facts: SourceFact[],
  maxFacts: number,
  config: DiverseEvidenceConfig,
  query: Set<string> | null = null,
): SourceFact[] {
  if (facts.length <= maxFacts) return facts;

  // Pre-sort by base specificity score (descending)
  const base = (f: SourceFact): number => (SPECIFICITY_WEIGHT[f.specificity] ?? 0.1) + config.relevanceWeight * relevanceOf(f.claim, query);
  const sorted = [...facts].sort((a, b) => base(b) - base(a));

  const selected: SourceFact[] = [];
  const usedDocs = new Set<string>();
  const usedYears = new Set<string>();
  let hasDispute = false;

  // Score each candidate with diversity bonuses relative to already-selected facts
  const scored: { fact: SourceFact; adjustedScore: number }[] = [];

  for (const fact of sorted) {
    let bonus = 0;
    if (!usedDocs.has(fact.doc_id)) bonus += config.sourceBonus;
    const year = extractYear(fact.temporal_bound);
    if (year && !usedYears.has(year)) bonus += config.temporalBonus;
    if (fact.doc_position === 'disputes' && !hasDispute) bonus += config.disputeBonus;
    if (config.ignoredDocIds?.has(fact.doc_id)) bonus += config.ignoredPenalty;

    scored.push({ fact, adjustedScore: base(fact) + bonus });
  }

  // Greedy: pick best adjusted score, update state, re-score remaining
  while (selected.length < maxFacts && scored.length > 0) {
    // Find best
    let bestIdx = 0;
    for (let i = 1; i < scored.length; i++) {
      if (scored[i].adjustedScore > scored[bestIdx].adjustedScore) bestIdx = i;
    }

    const pick = scored[bestIdx];
    selected.push(pick.fact);
    usedDocs.add(pick.fact.doc_id);
    const pickYear = extractYear(pick.fact.temporal_bound);
    if (pickYear) usedYears.add(pickYear);
    if (pick.fact.doc_position === 'disputes') hasDispute = true;

    // Remove selected
    scored.splice(bestIdx, 1);

    // Re-score remaining with updated state
    for (const entry of scored) {
      let bonus = 0;
      if (!usedDocs.has(entry.fact.doc_id)) bonus += config.sourceBonus;
      const yr = extractYear(entry.fact.temporal_bound);
      if (yr && !usedYears.has(yr)) bonus += config.temporalBonus;
      if (entry.fact.doc_position === 'disputes' && !hasDispute) bonus += config.disputeBonus;
      if (config.ignoredDocIds?.has(entry.fact.doc_id)) bonus += config.ignoredPenalty;
      entry.adjustedScore = base(entry.fact) + bonus;
    }
  }

  return selected;
}

// ── Key-point selection (t/1247) ──────────────────────────

/** A key point counts as quoted only when it holds a non-blank quote. An empty string or an
 *  empty/blank array is no quote. (Local to the engine until lib/sourceIndex/verbatim.ts, t/1222,
 *  is on main; then switch to verbatimSpans.) */
function hasQuote(kp: SourceKeyPoint): boolean {
  const v: unknown = kp.verbatim;
  if (Array.isArray(v)) return v.some(x => typeof x === 'string' && x.trim() !== '');
  return typeof v === 'string' && v.trim() !== '';
}

/** For an entry copied from numbered sentences (t/3438): its document and those sentences. Null otherwise. */
function quotedSentences(kp: SourceKeyPoint): string | null {
  return kp.sentence_ids?.length ? `${kp.doc_id}\u0000${[...kp.sentence_ids].sort().join(' ')}` : null;
}

/** Entries quoting the same sentences are one item (t/3447); the others collapse on their first 80 characters. */
function keyPointDedupKey(kp: SourceKeyPoint): string {
  return quotedSentences(kp) ?? kp.point.slice(0, 80).toLowerCase();
}

/**
 * "camp, stance" for every camp that quotes the same sentences as `kp`, `kp`'s own first: one camp's stance alone
 * would mislead (t/3447). Each camp appears once. A stance is about the node its entry is filed under, so one
 * filed only under another node than `kp` says "on another claim" (t/3453).
 */
function campsQuoting(kp: SourceKeyPoint, byNode: readonly (readonly SourceKeyPoint[])[]): string {
  const own = `${kp.pov}, ${kp.stance}`;
  const sentences = quotedSentences(kp);
  if (!sentences) return own;
  const quoting = (k: SourceKeyPoint): boolean => k.pov !== kp.pov && quotedSentences(k) === sentences;
  const here = (byNode.find(node => node.includes(kp)) ?? []).filter(quoting);
  const tags = new Map<string, string>();
  for (const k of here) if (!tags.has(k.pov)) tags.set(k.pov, `${k.pov}, ${k.stance}`);
  for (const k of byNode.flat().filter(quoting)) if (!tags.has(k.pov)) tags.set(k.pov, `${k.pov}, ${k.stance} on another claim`);
  return [own, ...[...tags.keys()].sort().map(pov => tags.get(pov))].join('; ');
}

function keyPointsByNode(nodeIds: Iterable<string>, index: SourceEvidenceIndex): SourceKeyPoint[][] {
  return [...new Set(nodeIds)].map(nodeId => index[nodeId]?.keyPoints ?? []);
}

/** An item that argues against the node. The evidence block tells the model to use these items to
 *  ground its claims and labels them only `(pov, opposed)`, so they are offered only when nothing else
 *  exists (CL, t/1247). */
function isOpposed(kp: SourceKeyPoint): boolean {
  return kp.stance === 'opposed' || kp.stance === 'strongly_opposed';
}

/** 0 = own perspective with a quote, 1 = own, no quote, 2 = other with a quote, 3 = other, no quote;
 *  +4 when the item is opposed, so every non-opposed item ranks ahead of every opposed one. */
function keyPointTier(kp: SourceKeyPoint, debaterPov: string): number {
  return (isOpposed(kp) ? 4 : 0) + (kp.pov === debaterPov ? 0 : 2) + (hasQuote(kp) ? 0 : 1);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A total order that does not depend on the index's row order (which changes whenever the index is
 * rebuilt): tier, then doc_id, then the point's first 80 lowercase characters, then the full point
 * and stance so equal-keyed items still order the same way.
 */
function compareKeyPoints(a: SourceKeyPoint, b: SourceKeyPoint, debaterPov: string): number {
  return keyPointTier(a, debaterPov) - keyPointTier(b, debaterPov)
    || compareText(a.doc_id, b.doc_id)
    || compareText(keyPointDedupKey(a), keyPointDedupKey(b))
    || compareText(a.point, b.point)
    || compareText(a.stance ?? '', b.stance ?? '');
}

/** Order candidates (stable across index rebuilds), then drop repeats of the same key (`keyPointDedupKey`). */
export function rankAndDedupKeyPoints(candidates: SourceKeyPoint[], debaterPov: string): SourceKeyPoint[] {
  const ranked = [...candidates].sort((a, b) => compareKeyPoints(a, b, debaterPov));
  const seen = new Set<string>();
  return ranked.filter(kp => {
    const key = keyPointDedupKey(kp);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Pick up to `max` key points from an already ranked, deduplicated list. Each slot is filled from
 * the best tier still holding items (non-opposed ahead of opposed, own perspective ahead of other
 * perspectives, quoted ahead of unquoted, so spread never outranks a tier); inside that tier it prefers a document not yet picked,
 * then a stance not yet picked, then the list order. The first pick is therefore the top-ranked item.
 * Retrieval has no query (the statement being answered), so inside one document the choice is stance
 * spread then the stable order, not relevance.
 */
export function selectKeyPoints(ranked: SourceKeyPoint[], debaterPov: string, max: number, relevance?: (kp: SourceKeyPoint) => number): SourceKeyPoint[] {
  const remaining = [...ranked];
  const picked: SourceKeyPoint[] = [];
  const usedDocs = new Set<string>();
  const usedStances = new Set<string>();
  while (picked.length < max && remaining.length > 0) {
    const bestTier = Math.min(...remaining.map(kp => keyPointTier(kp, debaterPov)));
    const pool = remaining.filter(kp => keyPointTier(kp, debaterPov) === bestTier);
    if (relevance) pool.sort((a, b) => relevance(b) - relevance(a)); // t/2329: within a tier, the point about the plan's argument first (stable: ties keep the old order)
    // New document and new stance, then a new document, then a new stance, then the first in order.
    const chosen = pool.find(kp => !usedDocs.has(kp.doc_id) && !usedStances.has(kp.stance))
      ?? pool.find(kp => !usedDocs.has(kp.doc_id))
      ?? pool.find(kp => !usedStances.has(kp.stance))
      ?? pool[0];
    picked.push(chosen);
    usedDocs.add(chosen.doc_id);
    usedStances.add(chosen.stance);
    remaining.splice(remaining.indexOf(chosen), 1);
  }
  return picked;
}

/**
 * Retrieve evidence for a set of taxonomy node IDs from the pre-built index.
 *
 * Uses diverse evidence sampling: semantic dedup removes redundant facts,
 * then greedy selection maximizes source, temporal, and stance diversity.
 *
 * @param targetNodeIds - Node IDs from the plan's target_nodes
 * @param debaterPov - The debater's perspective (accelerationist/safetyist/skeptic)
 * @param index - The pre-loaded evidence index
 * @param maxFacts - Maximum factual claims to include (default 3)
 * @param maxKeyPoints - Maximum POV key points to include (default 2)
 */
export function retrieveSourceEvidence(
  targetNodeIds: string[],
  debaterPov: string,
  index: SourceEvidenceIndex,
  maxFacts: number = 3,
  maxKeyPoints: number = 2,
  docTitles?: DocTitleMap | DocMetaMap,
  diverseConfig?: Partial<DiverseEvidenceConfig>,
): EvidenceBrief {
  const config = { ...DEFAULT_DIVERSE_CONFIG, ...diverseConfig };
  const nodeSet = new Set(targetNodeIds);
  const query = config.queryText ? sigWords(config.queryText) : null;

  // Collect candidate facts
  const candidateFacts: SourceFact[] = [];
  for (const nodeId of nodeSet) {
    const entry = index[nodeId];
    if (entry?.facts) candidateFacts.push(...entry.facts);
  }

  // Fast path: skip dedup + diversity when pool ≤ budget
  let selectedFacts: SourceFact[];
  let deduped: SourceFact[];
  if (candidateFacts.length <= maxFacts) {
    deduped = candidateFacts;
    selectedFacts = [...candidateFacts].sort((a, b) =>
      (SPECIFICITY_RANK[b.specificity] ?? 0) - (SPECIFICITY_RANK[a.specificity] ?? 0)
      || relevanceOf(b.claim, query) - relevanceOf(a.claim, query),
    );
  } else {
    // Phase 1: Semantic dedup (replaces prefix dedup)
    deduped = semanticDedup(candidateFacts, config.dedupOverlapThreshold);

    // Phase 2: Diverse greedy select (replaces sort-and-slice)
    selectedFacts = diverseGreedySelect(deduped, maxFacts, config, query);
  }

  // Collect candidate key points — prefer matching POV
  const candidateKPs: SourceKeyPoint[] = [];
  for (const nodeId of nodeSet) {
    const entry = index[nodeId];
    if (entry?.keyPoints) candidateKPs.push(...entry.keyPoints);
  }

  // t/1247: tiered, then spread across documents and stances, then a stable tie-break (see selectKeyPoints).
  const uniqueKPs = rankAndDedupKeyPoints(candidateKPs, debaterPov);
  const selectedKPs = selectKeyPoints(uniqueKPs, debaterPov, maxKeyPoints, query ? (kp) => relevanceOf(kp.point, query) : undefined);
  const totalCandidates = deduped.length + uniqueKPs.length;
  const nodesCovered = [...nodeSet].filter(n => index[n]?.facts?.length || index[n]?.keyPoints?.length);

  const opponentNodes = config.opponentNodeIds ?? [];
  const contradicting = opponentNodes.length ? pickContradictingFacts(opponentNodes, index, config.maxContradicting, selectedFacts, query) : [];
  const contradictingKeyPoints = opponentNodes.length ? pickOpposingKeyPoints(opponentNodes, index, config.maxContradicting - contradicting.length, selectedKPs, query) : [];
  warnUntitledEvidence([...selectedFacts, ...contradicting, ...selectedKPs, ...contradictingKeyPoints].map(x => x.doc_id), docTitles);
  const quoting = keyPointsByNode([...nodeSet, ...opponentNodes], index);
  const formattedBlock = formatEvidenceBrief([...selectedFacts, ...contradicting], [...selectedKPs, ...contradictingKeyPoints], docTitles, contradicting.length, contradictingKeyPoints.length, quoting);

  // Phase 3: Diagnostics
  const years = selectedFacts.map(f => extractYear(f.temporal_bound)).filter(Boolean) as string[];
  const diversity: EvidenceDiversityDiag = {
    raw_count: candidateFacts.length,
    candidate_count: deduped.length,
    dedup_removed: candidateFacts.length - deduped.length,
    source_diversity: new Set(selectedFacts.map(f => f.doc_id)).size,
    has_dispute: selectedFacts.some(f => f.doc_position === 'disputes'),
    temporal_range: [
      years.length > 0 ? years.reduce((a, b) => a < b ? a : b) : null,
      years.length > 0 ? years.reduce((a, b) => a > b ? a : b) : null,
    ],
    ...(query ? { shared_words: { selected: selectedFacts.map(f => sharedWordCount(f.claim, query)), rejected: deduped.filter(f => !selectedFacts.includes(f)).map(f => sharedWordCount(f.claim, query)) } } : {}),
  };

  return { facts: [...selectedFacts, ...contradicting], contradicting, keyPoints: [...selectedKPs, ...contradictingKeyPoints], contradictingKeyPoints, formattedBlock, nodesCovered, totalCandidates, diversity };
}

/**
 * t/2330: facts whose document DISPUTES a node the opponent's last statement rests on (stored `doc_position: 'disputes'`), not already selected: most specific first, then the ones
 * that share most words with the plan's argument, then stored order. A document-level stance toward the node, not a check of the opponent's exact sentence. No model call.
 */
export function pickContradictingFacts(opponentNodeIds: readonly string[], index: SourceEvidenceIndex, max: number, already: readonly SourceFact[], query: Set<string> | null): SourceFact[] {
  if (max <= 0) return [];
  const seen = new Set(already.map(f => `${f.doc_id}\u0000${f.claim}`));
  const pool: SourceFact[] = [];
  for (const nodeId of new Set(opponentNodeIds)) {
    for (const f of index[nodeId]?.facts ?? []) {
      const key = `${f.doc_id}\u0000${f.claim}`;
      if (f.doc_position === 'disputes' && !seen.has(key)) { seen.add(key); pool.push(f); }
    }
  }
  return pool
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (SPECIFICITY_RANK[b.f.specificity] ?? 0) - (SPECIFICITY_RANK[a.f.specificity] ?? 0) || relevanceOf(b.f.claim, query) - relevanceOf(a.f.claim, query) || a.i - b.i)
    .slice(0, max)
    .map(x => x.f);
}

/** The stored key-point stances that oppose a node. */
const OPPOSING_STANCES: ReadonlySet<string> = new Set(['opposed', 'strongly_opposed']);

/**
 * t/2330: key points whose stored stance toward a node the opponent's last statement rests on is opposed or strongly_opposed, not already selected: strongly_opposed first, then the ones that share most
 * words with the plan's argument, then stored order. The stance is the document's toward the NODE (what the real index records: 354 such key points on 145 nodes), not a check of the opponent's words.
 */
export function pickOpposingKeyPoints(opponentNodeIds: readonly string[], index: SourceEvidenceIndex, max: number, already: readonly SourceKeyPoint[], query: Set<string> | null): SourceKeyPoint[] {
  if (max <= 0) return [];
  const keyOf = (k: SourceKeyPoint): string => quotedSentences(k) ?? `${k.doc_id}\u0000${k.point}`;
  const seen = new Set(already.map(keyOf));
  const pool: SourceKeyPoint[] = [];
  for (const nodeId of new Set(opponentNodeIds)) {
    for (const k of index[nodeId]?.keyPoints ?? []) {
      const key = keyOf(k);
      if (OPPOSING_STANCES.has(k.stance) && !seen.has(key)) { seen.add(key); pool.push(k); }
    }
  }
  const strength = (k: SourceKeyPoint): number => (k.stance === 'strongly_opposed' ? 1 : 0);
  return pool
    .map((k, i) => ({ k, i }))
    .sort((a, b) => strength(b.k) - strength(a.k) || relevanceOf(b.k.point, query) - relevanceOf(a.k.point, query) || a.i - b.i)
    .slice(0, max)
    .map(x => x.k);
}

// ── Formatting ────────────────────────────────────────────

/**
 * t/492: an evidence item whose document has no title is given to the model with its document id
 * in the title position, and the model then cites the id. That fallback was silent. One WARN per
 * evidence brief says how many items it affects and which documents.
 */
function warnUntitledEvidence(docIds: string[], docTitles?: DocTitleMap | DocMetaMap): void {
  const untitled = [...new Set(docIds.filter(id => !resolveMeta(id, docTitles).hasTitle))];
  if (untitled.length === 0) return;
  const count = docIds.filter(id => untitled.includes(id)).length;
  getGlobalRecorder()?.record({
    type: 'state.error', component: 'debate-engine', level: 'warn',
    message: `evidence brief: ${count} of ${docIds.length} items have no document title, so the document id is given to the model in its place and may be cited as written (${docTitles ? 'titles loaded, these documents are missing from them' : 'no document titles were loaded at all'}) (t/492)`,
    data: { untitled_items: count, total_items: docIds.length, titles_loaded: Boolean(docTitles), doc_ids: untitled.slice(0, 10) },
  });
}

/** Resolve doc_id to metadata. Handles both legacy DocTitleMap (string values) and DocMetaMap (object values). */
function resolveMeta(docId: string, docTitles?: DocTitleMap | DocMetaMap): DocMeta & { hasTitle: boolean } {
  const entry = docTitles?.[docId];
  if (!entry) return { title: docId, hasTitle: false };
  if (typeof entry === 'string') return { title: entry, hasTitle: true };
  return { ...entry, hasTitle: Boolean(entry.title) };
}

/** Format a source attribution line for the evidence block (plain text — LLM-friendly).
 *  Provenance labels (arXiv IDs, DOIs) are deliberately omitted here — showing them
 *  teaches the LLM the ID pattern, which it then fabricates for other citations.
 *  Links are added post-draft by linkifyEvidenceCitations(). */
function formatSourceAttribution(meta: DocMeta): string {
  return `"${meta.title}"`;
}

/** One key point's lines, numbered `n` in the brief; `camps` is who quotes it and with what stance. */
function formatKeyPoint(kp: SourceKeyPoint, n: number, meta: DocMeta, camps: string): string[] {
  const lines: string[] = [];
  // t/1129 (c): the quote comes first, the point after it, labelled as interpretive.
  const quote = kp.verbatim ? formatVerbatim(kp.verbatim) : ''; // '' for an empty array or all-empty spans: no quote
  if (quote) {
    lines.push(`  [${n}] Quote: ${quote}`);
    // t/3438: a point with sentence ids repeats the quoted sentences, so the quote is printed once, with no summary (t/3395#53).
    if (!kp.sentence_ids?.length && kp.point) lines.push(`      Summary of the quote (interpretive; the quote is the evidence): ${kp.point}`);
  } else {
    lines.push(`  [${n}] Summary (interpretive, no quote available): ${kp.point}`);
  }
  const section = kp.section?.trim() ? `, section: ${kp.section.trim()}` : '';
  lines.push(`      — ${formatSourceAttribution(meta)}${section} (${camps})`);
  return lines;
}

function formatEvidenceBrief(facts: SourceFact[], keyPoints: SourceKeyPoint[], docTitles?: DocTitleMap | DocMetaMap, contradictingCount = 0, contradictingKeyPointCount = 0, quoting: readonly (readonly SourceKeyPoint[])[] = []): string {
  if (facts.length === 0 && keyPoints.length === 0) return '';

  const lines: string[] = ['=== AVAILABLE SOURCE EVIDENCE ==='];
  lines.push('Use these facts to ground your claims with specific numbers, named entities, and timelines. Reference the source by its title. Weave the strongest 1-2 into your argument — do not list-cite all.');
  if (keyPoints.length > 0) {
    // t/1129 (c): the summariser's reading is not the evidence; the quote is.
    lines.push("Source document analysis items are a summariser's reading. Cite specifics (numbers, named actors, strength words) only if the quote contains them.");
  }
  lines.push('');

  if (facts.length > 0) {
    const own = facts.length - contradictingCount;
    lines.push('Factual claims from the research corpus:');
    for (let i = 0; i < facts.length; i++) {
      if (i === own && contradictingCount > 0) lines.push("Facts from the corpus filed against the node the opponent's last claim rests on (the document opposes that point; use one to answer the claim, not as a verdict on the opponent's exact words):");
      const f = facts[i];
      const temporal = f.temporal_bound ? ` (${f.temporal_bound})` : '';
      const stance = f.doc_position ? ` [${f.doc_position}]` : '';
      const node = f.label ? ` → ${f.label}` : '';
      const meta = resolveMeta(f.doc_id, docTitles);
      lines.push(`  [${i + 1}] "${f.claim}"`);
      lines.push(`      — ${formatSourceAttribution(meta)}${temporal}${stance}${node}`);
    }
    lines.push('');
  }

  if (keyPoints.length > 0) {
    lines.push('Source document analysis:');
    const ownKeyPoints = keyPoints.length - contradictingKeyPointCount;
    for (let i = 0; i < keyPoints.length; i++) {
      if (i === ownKeyPoints && contradictingKeyPointCount > 0) lines.push("Source analysis filed against the node the opponent's last claim rests on (the document opposes that point; the summary is a reading and the quote is the evidence; use one to answer the claim, not as a verdict on the opponent's exact words):");
      const kp = keyPoints[i];
      lines.push(...formatKeyPoint(kp, facts.length + i + 1, resolveMeta(kp.doc_id, docTitles), campsQuoting(kp, quoting)));
    }
  }

  return lines.join('\n');
}

/**
 * Post-process a debater's statement to replace title mentions with clickable markdown links.
 * Called AFTER the draft is produced — does not require the LLM to generate link syntax.
 */
export function linkifyEvidenceCitations(
  statement: string,
  docTitles?: DocTitleMap | DocMetaMap,
): string {
  if (!docTitles || !statement) return statement;

  let result = statement;
  for (const [docId, entry] of Object.entries(docTitles)) {
    const meta = typeof entry === 'string' ? { title: entry } as DocMeta : entry;
    if (!meta.resolved_url) continue;

    const title = meta.title;
    if (!title || title.length < 5) continue;

    // Match the title in the statement (case-insensitive, not already inside a markdown link)
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?<!\\[)("?)(${escaped})("?)(?!\\])(?!\\()`, 'i');
    const match = result.match(pattern);
    if (match) {
      const linkText = meta.provenance_label
        ? `${title} (${meta.provenance_label})`
        : title;
      result = result.replace(pattern, `[${linkText}](${meta.resolved_url})`);
    }
  }
  return result;
}
