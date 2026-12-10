// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1837 (t/1832): the public additions of a community debate, so How (details) has data on the website. Spec: Security's
 * ruling t/1832#8, TL t/1832#7/#9, shapes t/1832#10.
 *
 * One pure projector, used twice:
 *  - at SUBMIT (sanitizeForCommunity) it is fed the RAW debate (diagnostics.entries[*].extraction_trace, the gap and proposal
 *    arrays, injection_manifest in transcript metadata);
 *  - at READ (projectStoredForRead) it is fed the STORED public blob, which already holds the public forms.
 * Every output is built key by key from an explicit list, never by spreading an input object, so an input key the list does
 * not name (moderator_trace, model, prompt_hash, prompt text, scope_filter_trace, ...) cannot get out. The projection is
 * idempotent: projecting its own output gives byte-identical output (communityCleanup relies on it).
 *
 * `published` is the set of node ids of the currently published taxonomy. A node id outside it is dropped everywhere and only
 * COUNTED (filtered_out_count). `undefined` (not supplied) and `null` (the lookup failed) both fail closed: no injection_manifest
 * and no taxonomy reference in the extraction trace. `null` also reports the degradation (WARN once a minute, a counter).
 */

import { log } from '../logger.js';

/** The published-taxonomy node ids; null when the lookup failed; undefined when the caller did not supply one. For undefined and null the
 *  input is treated as RAW (user-submitted): taxonomy references are omitted, never kept on the data's say-so. */
export type PublishedIds = ReadonlySet<string> | null | undefined;

/** The explicit trust marker, passed ONLY by the callers that re-read a blob this projector wrote (communityCleanup, glossary apply, which
 *  have no taxonomy in hand): taxonomy references already in the stored item are kept as stored. A raw submission can never obtain it:
 *  sanitizeForCommunity does not accept it (Security p/238#114). */
export const STORED = 'stored' as const;
export type PublishedOrStored = PublishedIds | typeof STORED;

const MAX_STR = 80;
const MAX_TEXT = 500;
const MAX_LIST = 200;
const MAX_IDS = 500;
const MAX_ENTRIES = 1000;
const MAX_CONVERGENCE = 500;
const MAX_KEYS = 50;
/** A projected field larger than this is omitted whole (with a WARN), like projectSynthesis (t/940): measured fields are 0.4 to 63 KB. */
export const MAX_FIELD_BYTES = 256 * 1024;
const MAX_DROPPED = 1_000_000;
const SPEAKER_RE = /^[a-z0-9_-]{1,40}$/;

// ── degraded reporting (TaxonomyServer reads the counter for /health and the response header) ──

let degradedCount = 0;
let lastDegradedWarnAt = 0;
const DEGRADED_WARN_EVERY_MS = 60_000;

/** How many times the published-taxonomy lookup was down for a projection (public_projection_degraded). */
export function getPublicProjectionDegradedCount(): number { return degradedCount; }

/** Count one degraded projection and WARN with the reason, at most once a minute. */
export function notePublicProjectionDegraded(reason: string, now: number = Date.now()): void {
  degradedCount++;
  if (now - lastDegradedWarnAt < DEGRADED_WARN_EVERY_MS && lastDegradedWarnAt !== 0) return;
  lastDegradedWarnAt = now;
  log.server.warn({ reason: reason.slice(0, 200), count: degradedCount }, 'Public debate projection degraded: the published-taxonomy lookup is down, so injection_manifest and taxonomy references are omitted (t/1832)');
}

/** Test seam. */
export function resetPublicProjectionDegradedForTest(): void { degradedCount = 0; lastDegradedWarnAt = 0; }

// ── small readers ──

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number = MAX_STR): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const text = (v: unknown, max: number = MAX_TEXT): string | undefined => (typeof v === 'string' ? (v.length <= max ? v : v.slice(0, max)) : undefined);

/** The given numeric fields of `src` that are finite numbers, in the order listed. */
function pickNums(src: unknown, keys: readonly string[]): Rec {
  const out: Rec = {};
  if (!isRec(src)) return out;
  for (const k of keys) { const n = num(src[k]); if (n !== undefined) out[k] = n; }
  return out;
}

/** { key (<= 60 chars): count } with finite counts only, at most MAX_KEYS keys. */
function countMap(v: unknown): Record<string, number> | undefined {
  if (!isRec(v)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, c] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_KEYS) break;
    const n = num(c);
    if (k.length >= 1 && k.length <= 60 && n !== undefined && k !== '__proto__') out[k] = n;
  }
  return out;
}

// ── injection_manifest (Security #8 point 1) ──

interface IdFilter { keep(ids: unknown): string[]; dropped(): number }

/** Filters id arrays with `keep`, counting every id dropped (rejected by it, not a string, too long). */
function idFilter(keep: (id: string) => boolean): IdFilter {
  let dropped = 0;
  return {
    keep(ids) {
      if (!Array.isArray(ids)) return [];
      const out: string[] = [];
      for (const id of ids.slice(0, MAX_IDS)) {
        if (typeof id === 'string' && id.length <= MAX_STR && keep(id)) out.push(id); else dropped++;
      }
      dropped += Math.max(0, ids.length - MAX_IDS);
      return out;
    },
    dropped: () => dropped,
  };
}

const TIER_KEYS = ['untested', 'cited', 'contested', 'well_tested'] as const;
const TESTING_COUNTS = ['well_tested_excluded', 'well_tested_reeligible', 'greatest_hits_excluded', 'under_tested_boosted', 'under_tested_promoted'] as const;
const TESTING_ID_LISTS = ['well_tested_excluded_ids', 'well_tested_reeligible_ids', 'greatest_hits_excluded_ids', 'under_tested_promoted_ids'] as const;

/**
 * `metadata.injection_manifest` as the public item carries it: a fixed key set, the id arrays filtered to the published taxonomy, and
 * a count of the ids dropped. Without a published set (undefined or null) it returns undefined: the manifest is omitted (fail closed).
 * Dropped, whatever the input holds: nodeScores, scoring_mode, scope_filter_trace, totalTokenEstimate and every other key.
 * Idempotent: filtered_out_count carries over from an already-projected manifest and grows only by ids newly dropped.
 */
export function projectInjectionManifest(value: unknown, published: PublishedOrStored): Rec | undefined {
  if (!isRec(value)) return undefined;
  let f: IdFilter;
  if (published !== null && typeof published === 'object') f = idFilter(id => published.has(id));
  // STORED (cleanup, glossary apply re-reading our own written blob): a manifest this projector wrote (it carries filtered_out_count) is kept as
  // stored, key set re-checked and ids untouched, so a rewrite never loses public data (TL t/1837#3). undefined and null mean RAW or lookup
  // down: the manifest is omitted, whatever the data claims about itself.
  else if (published === STORED && num(value.filtered_out_count) !== undefined) f = idFilter(() => true);
  else return undefined;
  const out: Rec = {
    povNodeIds: f.keep(value.povNodeIds),
    povPrimaryIds: f.keep(value.povPrimaryIds),
    situationNodeIds: f.keep(value.situationNodeIds),
  };
  if (isRec(value.lineage_boost)) {
    out.lineage_boost = { ...pickNums(value.lineage_boost, ['boosted', 'promoted']), boostedNodeIds: f.keep(value.lineage_boost.boostedNodeIds), promotedNodeIds: f.keep(value.lineage_boost.promotedNodeIds) };
  }
  if (isRec(value.testing_selection)) {
    const ts = value.testing_selection;
    const ids: Rec = {};
    for (const k of TESTING_ID_LISTS) ids[k] = f.keep(ts[k]);
    out.testing_selection = { selected_tiers: pickNums(ts.selected_tiers, TIER_KEYS), ...pickNums(ts, TESTING_COUNTS), ...ids };
  }
  Object.assign(out, pickNums(value, ['vulnerabilityCount', 'policyCount']));
  out.filtered_out_count = Math.min(MAX_DROPPED, Math.max(0, Math.floor(num(value.filtered_out_count) ?? 0)) + f.dropped()); // a non-negative integer (Security p/238#112)
  return out;
}

// ── extraction_trace_public (Security #8 point 3) ──

const TRACE_NUMS = [
  'round', 'attempt_count', 'response_chars', 'candidates_proposed', 'candidates_accepted', 'candidates_rejected',
  'max_overlap_vs_existing', 'an_node_count_before', 'an_node_count_after',
  'attribution_attributed', 'attribution_unattributed', 'attribution_missing_embedding', 'attribution_novel_argument',
] as const;

function projectDecisions(list: unknown[], keepRef: (ref: string) => boolean): Rec[] {
  const decisions: Rec[] = [];
  for (const d of list.slice(0, MAX_LIST)) {
    if (!isRec(d)) continue;
    const claimId = str(d.claim_id);
    if (claimId === undefined) continue;
    const item: Rec = { claim_id: claimId };
    const ref = str(d.primary_ref);
    if (ref !== undefined && keepRef(ref)) item.primary_ref = ref; // a taxonomy node id: kept only if published
    Object.assign(item, pickNums(d, ['attribution_confidence', 'secondary_refs_count']));
    decisions.push(item);
  }
  return decisions;
}

/** One extraction trace, raw or public, as the public shape. Never copies model, prompt_hash, extraction_prompt_version, prompt_chars,
 *  prompt_token_estimate, response_time_ms, extracted_claims or stage_diagnostics. */
function projectTrace(t: unknown, keepRef: (ref: string) => boolean, anNodeIds: ReadonlySet<string>): Rec | undefined {
  if (!isRec(t)) return undefined;
  const entryId = str(t.entry_id);
  if (entryId === undefined) return undefined;
  const out: Rec = { entry_id: entryId };
  const speaker = str(t.speaker); if (speaker !== undefined) out.speaker = speaker;
  const status = str(t.status, 40); if (status !== undefined) out.status = status;
  Object.assign(out, pickNums(t, TRACE_NUMS));
  if (typeof t.response_truncated === 'boolean') out.response_truncated = t.response_truncated;
  const reasons = countMap(t.rejection_reasons); if (reasons !== undefined) out.rejection_reasons = reasons;
  if (Array.isArray(t.rejected_overlap_pcts)) out.rejected_overlap_pcts = t.rejected_overlap_pcts.slice(0, 50).map(num).filter((n): n is number => n !== undefined);
  if (Array.isArray(t.an_nodes_added_ids)) out.an_nodes_added_ids = t.an_nodes_added_ids.slice(0, MAX_IDS).filter((id): id is string => typeof id === 'string' && anNodeIds.has(id));
  if (Array.isArray(t.attribution_decisions)) out.attribution_decisions = projectDecisions(t.attribution_decisions, keepRef);
  return out;
}

/** The argument_network node ids the item serves (an_nodes_added_ids is kept only if the node is in the served network). */
function anNodeIdsOf(src: Rec): ReadonlySet<string> {
  const nodes = isRec(src.argument_network) && Array.isArray(src.argument_network.nodes) ? src.argument_network.nodes : [];
  return new Set(nodes.map(n => (isRec(n) ? n.id : undefined)).filter((id): id is string => typeof id === 'string'));
}

function extractionTraces(src: Rec, published: PublishedOrStored): Rec[] | undefined {
  const an = anNodeIdsOf(src);
  let raws: unknown[] | undefined;
  // A stored (already public) trace was filtered when it was written: in STORED mode its primary_ref is kept as stored. A raw trace never is.
  const stored = Array.isArray(src.extraction_trace_public);
  const keepRef = (ref: string): boolean => (published !== null && typeof published === 'object' ? published.has(ref) : published === STORED && stored);
  if (stored) raws = src.extraction_trace_public as unknown[];
  else if (isRec(src.diagnostics) && isRec(src.diagnostics.entries)) { // the raw form
    raws = Object.values(src.diagnostics.entries).map(e => (isRec(e) ? e.extraction_trace : undefined));
  }
  if (!raws) return undefined;
  const out = raws.slice(0, MAX_ENTRIES).map(t => projectTrace(t, keepRef, an)).filter((t): t is Rec => t !== undefined);
  return out.length > 0 ? out : undefined;
}

// ── commitments, convergence signals, summary, gaps ──

function projectCommitments(v: unknown): Rec | undefined {
  if (!isRec(v)) return undefined;
  const out: Rec = {};
  for (const [speaker, c] of Object.entries(v).slice(0, 12)) {
    if (speaker === '__proto__' || !SPEAKER_RE.test(speaker) || !isRec(c)) continue;
    const lists: Rec = {};
    for (const k of ['asserted', 'conceded', 'challenged'] as const) {
      lists[k] = Array.isArray(c[k]) ? (c[k] as unknown[]).slice(0, MAX_LIST).map(s => text(s)).filter((s): s is string => s !== undefined) : [];
    }
    out[speaker] = lists;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** dominant_counterargument.node_id is an ARGUMENT-NETWORK node id (the source of the strongest attacking edge, lib/debate/convergenceSignals.ts), not a taxonomy id, so it is not filtered by the published set. */
function projectDominant(d: unknown, anNodeIds: ReadonlySet<string>): Rec | null | undefined {
  if (d === null) return null;
  if (!isRec(d)) return undefined;
  const item: Rec = {};
  const nodeId = str(d.node_id); if (nodeId !== undefined && anNodeIds.has(nodeId)) item.node_id = nodeId; // kept only if the served argument_network has it (Security p/238#114)
  const strength = num(d.strength); if (strength !== undefined) item.strength = strength;
  const attacker = str(d.attacker); if (attacker !== undefined) item.attacker = attacker;
  const cat = str(d.bdi_category); if (cat !== undefined) item.bdi_category = cat;
  return item;
}

function projectConcession(c: Rec): Rec {
  const item = pickNums(c, ['strong_attacks_faced']);
  if (typeof c.concession_used === 'boolean') item.concession_used = c.concession_used;
  if (c.outcome === 'taken' || c.outcome === 'missed' || c.outcome === 'none') item.outcome = c.outcome; // the reader's OutcomeBadge throws on any other value (DebateDiagnostics p/411#7)
  return item;
}

function projectCruxRate(c: Rec): Rec {
  const item: Rec = {};
  if (typeof c.used_this_turn === 'boolean') item.used_this_turn = c.used_this_turn;
  return Object.assign(item, pickNums(c, ['cumulative_count', 'cumulative_follow_through']));
}

function projectConvergenceSignal(s: unknown, anNodeIds: ReadonlySet<string>): Rec | undefined {
  if (!isRec(s)) return undefined;
  const entryId = str(s.entry_id);
  if (entryId === undefined) return undefined;
  const out: Rec = { entry_id: entryId };
  const round = num(s.round); if (round !== undefined) out.round = round;
  const speaker = str(s.speaker); if (speaker !== undefined) out.speaker = speaker;
  if (isRec(s.move_polarity)) out.move_polarity = pickNums(s.move_polarity, ['confrontational', 'collaborative', 'ratio']);
  if (isRec(s.dialectical_engagement)) out.dialectical_engagement = pickNums(s.dialectical_engagement, ['targeted', 'standalone', 'ratio']);
  if (isRec(s.argument_redundancy)) out.argument_redundancy = pickNums(s.argument_redundancy, ['avg_self_overlap', 'max_self_overlap']);
  const dom = projectDominant(s.dominant_counterargument, anNodeIds); if (dom !== undefined) out.dominant_counterargument = dom;
  if (isRec(s.concession_opportunity)) out.concession_opportunity = projectConcession(s.concession_opportunity);
  if (isRec(s.position_drift)) out.position_drift = pickNums(s.position_drift, ['overlap_with_opening', 'drift']);
  if (isRec(s.crux_engagement_rate)) out.crux_engagement_rate = projectCruxRate(s.crux_engagement_rate);
  return out;
}

function projectExtractionSummary(v: unknown): Rec | undefined {
  if (!isRec(v)) return undefined;
  const out: Rec = pickNums(v, ['total_turns', 'total_proposed', 'total_accepted', 'total_rejected', 'acceptance_rate']);
  if (Array.isArray(v.an_growth_series)) {
    out.an_growth_series = v.an_growth_series.slice(0, MAX_ENTRIES).map(p => pickNums(p, ['round', 'cumulative_count'])).filter(p => Object.keys(p).length === 2);
  }
  if (typeof v.plateau_detected === 'boolean') out.plateau_detected = v.plateau_detected;
  const totals = countMap(v.rejection_reason_totals); if (totals !== undefined) out.rejection_reason_totals = totals;
  Object.assign(out, pickNums(v, ['unattributed_claim_ratio']));
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Counts only (Security #8 point 2): bdi_balance[pov][layer].{node_count, cited_count}. weakest_category, recommendation (model prose),
 *  pov_coverage (node id lists) and every other key are dropped. */
function projectGapAnalysis(v: unknown): Rec | undefined {
  if (!isRec(v) || !isRec(v.bdi_balance)) return undefined;
  const balance: Rec = {};
  for (const [pov, layers] of Object.entries(v.bdi_balance).slice(0, 12)) {
    if (pov === '__proto__' || !SPEAKER_RE.test(pov) || !isRec(layers)) continue;
    const l: Rec = {};
    for (const layer of ['beliefs', 'desires', 'intentions'] as const) {
      if (isRec(layers[layer])) l[layer] = pickNums(layers[layer], ['node_count', 'cited_count']);
    }
    if (Object.keys(l).length > 0) balance[pov] = l;
  }
  return Object.keys(balance).length > 0 ? { bdi_balance: balance } : undefined;
}

/** The length of the raw array, or an already-stored count. */
function countOf(raw: unknown, stored: unknown): number | undefined {
  if (Array.isArray(raw)) return raw.length;
  const n = num(stored);
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined;
}

// ── the projector ──

/** The top-level keys this module adds to a public debate item, in output order. A test pins this set (t/1832). */
export const PUBLIC_ADDITION_KEYS: readonly string[] = [
  'commitments', 'convergence_signals', 'extraction_summary', 'exclude_greatest_hits', 'taxonomy_gap_analysis',
  'gap_injections_count', 'cross_cutting_proposals_count', 'extraction_trace_public',
];

export interface PublicAdditions {
  /** The additions, only the keys the source had data for. */
  additions: Rec;
  /** True when `published` was null (the lookup failed) and the source held an injection_manifest that therefore was omitted. */
  degraded: boolean;
  /** What a failed lookup made this projection omit: 'manifest' (an injection_manifest) and/or 'trace_refs' (an extraction primary_ref). */
  omitted: ('manifest' | 'trace_refs')[];
}

export const DEGRADED_REASON = 'taxonomy_lookup_unavailable';

/** The record a publish stores when it had to omit taxonomy references because the lookup was down, so t/1838's backfill can find and
 *  re-derive it: { manifest?, trace_refs?, at }. Never holds an id. Server-set only: a submitted value is discarded. */
export function degradedMarker(omitted: readonly string[], at: string = new Date().toISOString()): Rec | undefined {
  if (omitted.length === 0) return undefined;
  const out: Rec = {};
  if (omitted.includes('manifest')) out.manifest = DEGRADED_REASON;
  if (omitted.includes('trace_refs')) out.trace_refs = DEGRADED_REASON;
  out.at = at;
  return out;
}

/** Sets (or, for a submitted value, discards) the degraded marker on a debate being published: only the server sets it. */
export function applyDegradedMarker(d: Rec, omitted: readonly string[]): void {
  delete d.public_additions_degraded;
  const marker = degradedMarker(omitted);
  if (marker !== undefined) d.public_additions_degraded = marker;
}

/** The approval log of a debate published with its taxonomy references omitted: names it, so the backfill (t/1838) can re-derive it. */
export function warnDegradedApproval(submissionId: string, communityId: string, marker: unknown): void {
  log.server.warn({ submissionId, communityId, marker }, 'Community debate approved with public additions degraded (taxonomy lookup unavailable); t/1838 backfill re-derives it');
}

/** The stored marker as a read keeps it: the two reason keys (only the known value) and a string `at`; anything else is dropped. */
export function projectDegradedMarker(v: unknown): Rec | undefined {
  if (!isRec(v)) return undefined;
  const out: Rec = {};
  if (v.manifest === DEGRADED_REASON) out.manifest = DEGRADED_REASON;
  if (v.trace_refs === DEGRADED_REASON) out.trace_refs = DEGRADED_REASON;
  if (Object.keys(out).length === 0) return undefined;
  const at = str(v.at, 40); if (at !== undefined) out.at = at;
  return out;
}

/** True when some extraction trace (stored or raw) names a primary_ref, the other thing a failed lookup makes us omit. */
function hasTraceRefs(src: Rec): boolean {
  const traces: unknown[] = Array.isArray(src.extraction_trace_public)
    ? src.extraction_trace_public
    : (isRec(src.diagnostics) && isRec(src.diagnostics.entries) ? Object.values(src.diagnostics.entries).map(e => (isRec(e) ? e.extraction_trace : undefined)) : []);
  return traces.some(t => isRec(t) && Array.isArray(t.attribution_decisions) && t.attribution_decisions.some(d => isRec(d) && typeof d.primary_ref === 'string'));
}

/** True when any transcript entry carries an injection_manifest (the thing a failed lookup makes us omit). */
function hasManifest(src: Rec): boolean {
  return Array.isArray(src.transcript) && src.transcript.some(e => isRec(e) && isRec(e.metadata) && e.metadata.injection_manifest !== undefined);
}

/**
 * The public additions of a debate, from the raw debate (submit) or the stored public item (read). Pure; idempotent; never reads a key
 * it does not name. `projection_degraded` is NOT part of the stored blob: the read hook adds it from `degraded`.
 */
export function projectDebatePublicAdditions(src: Rec, published: PublishedOrStored): PublicAdditions {
  const additions: Rec = {};
  const set = (k: string, v: unknown): void => {
    if (v === undefined) return;
    const bytes = Buffer.byteLength(JSON.stringify(v), 'utf8');
    if (bytes > MAX_FIELD_BYTES) { log.server.warn({ field: k, bytes }, 'Public debate addition omitted: larger than the per-field cap (t/1832)'); return; }
    additions[k] = v;
  };
  set('commitments', projectCommitments(src.commitments));
  const anIds = anNodeIdsOf(src); // once, not per signal
  const signals = Array.isArray(src.convergence_signals)
    ? src.convergence_signals.slice(0, MAX_CONVERGENCE).map(c => projectConvergenceSignal(c, anIds)).filter((s): s is Rec => s !== undefined)
    : undefined;
  set('convergence_signals', signals && signals.length > 0 ? signals : undefined);
  set('extraction_summary', projectExtractionSummary(src.extraction_summary));
  set('exclude_greatest_hits', typeof src.exclude_greatest_hits === 'boolean' ? src.exclude_greatest_hits : undefined);
  set('taxonomy_gap_analysis', projectGapAnalysis(src.taxonomy_gap_analysis));
  set('gap_injections_count', countOf(src.gap_injections, src.gap_injections_count));
  set('cross_cutting_proposals_count', countOf(src.cross_cutting_proposals, src.cross_cutting_proposals_count));
  set('extraction_trace_public', extractionTraces(src, published));
  const manifestOmitted = published === null && hasManifest(src);
  const omitted: ('manifest' | 'trace_refs')[] = [];
  if (manifestOmitted) omitted.push('manifest');
  if (published === null && hasTraceRefs(src)) omitted.push('trace_refs');
  return { additions, degraded: manifestOmitted, omitted };
}
