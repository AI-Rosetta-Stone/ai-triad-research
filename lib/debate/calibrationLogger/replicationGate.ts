// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Replication gate + metric distributions (ADR-007 file-size split, t/1686; logic t/1668).
 *
 * Turns a regression from a post-hoc excuse into a pre-condition: a regression
 * may only be acted on when a fixed config has been replicated n ≥ MIN_N times,
 * and the metric is reported as a robust distribution, never a single draw.
 */

import type { CalibrationDataPoint } from './schema.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { PLAIN_REVISION } from './revisionForm.js';

// ── Replication gate + metric distributions (t/1668, R-1) ──────────────────
//
// Instrument-effects review (arXiv:2607.14399) F-1: our >5%/7-day regression
// trigger fires on what may be a single draw from a non-stable distribution
// (3 of 4 fixed configs were non-stable at n=10 in the paper). This gate turns
// root-cause class 5 ("Stochastic — within expected variance") from a post-hoc
// excuse into a pre-condition: a regression may only be acted on when the fixed
// config has been replicated n ≥ REPLICATION_GATE_MIN_N times, and the metric is
// reported as a distribution (median + spread), never a single point.
//
// Provenance: n=10 is STIPULATED (borrowed from the paper; re-derive our own
// stability threshold once replication data exists — t/1668 AC#3, CL's register).

/** Minimum clean-tree replications of a fixed config before a regression may fire. */
export const REPLICATION_GATE_MIN_N = 10;

/**
 * Identity of one "instrument" (Bronder's sense): the t/1672 provenance triple.
 * Runs sharing a fixedConfigKey are replications of the same committed config.
 * Endorsed by CL (t/1668#2) — do NOT widen with temperature/situation_cap; if a
 * run varies those without a config_revision bump, that is a provenance-binding
 * gap to fix in t/1672, not by widening this key.
 *
 * 5th segment: behaviour_revision (t/4166) — first 12 hex of SHA-256 over declared
 * behaviour-bearing source files (see behaviourRevisionFiles.ts), generated at build time.
 * Absent on legacy rows, which pool under the empty-string segment exactly as they did
 * before this key widened. Rows with different behaviour_revision values are different
 * instruments and must not pool.
 */
export function fixedConfigKey(dp: CalibrationDataPoint): string {
  return [
    dp.config_revision,
    dp.prompt_version,
    dp.model,
    dp.model_pool ?? dp.model_api_id ?? '',
    dp.behaviour_revision ?? '',
  ].join('|');
}

/**
 * t/2389: the two halves of a key, kept next to fixedConfigKey so the layout lives in one place. The LAST segment is behaviour_revision (empty = a legacy row), so reading from the end never depends on
 * what an earlier segment contains; the rest is the config (config_revision | prompt_version | model | model fingerprint).
 */
export function revisionOfKey(key: string): string {
  return key.slice(key.lastIndexOf('|') + 1);
}
export function configOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf('|'));
}

/** A metric's value for one run; null/undefined means "not measured for this run". */
export type MetricSelector = (dp: CalibrationDataPoint) => number | null | undefined;

/** Robust distribution summary of a metric over a replication set. */
export interface MetricDistribution {
  /** Count of runs contributing a finite value. */
  n: number;
  median: number;
  /** Inter-quartile range (Q3 − Q1) — robust spread. */
  iqr: number;
  /** Median absolute deviation from the median — robust spread. */
  mad: number;
  min: number;
  max: number;
}

export const LEGACY_NOT_PINNED_NOTE = 'behaviour not pinned: legacy rows with no behaviour_revision are replications of an UNKNOWN instrument';
export const LEGACY_SUNSET_NOTE = 'legacy rows sunset: a plain-revision key of this config has n >= 10';
export const NON_PLAIN_KEY_NOTE = 'behaviour not pinned: the key carries a revision that is not a plain 12 hex, so no row counts for it';

/** Result of gating one metric on one fixed config's replication set. */
export interface ReplicationGateResult {
  fixed_config_key: string;
  /** t/2389 (Comp-Linguist p/191#35): 'legacy' when the key has no behaviour_revision, otherwise the key's revision (a plain 12 hex for any key that can count). */
  revision: string;
  /** False for a legacy key, or a key whose revision is not a plain 12 hex: the behaviour files are not pinned. Any report quoting this result must say 'behaviour not pinned'. */
  behaviour_pinned: boolean;
  /** Present exactly when behaviour_pinned is false (LEGACY_NOT_PINNED_NOTE or NON_PLAIN_KEY_NOTE), or when legacy rows were sunset (LEGACY_SUNSET_NOTE). */
  note?: string;
  /** Number of clean-tree replications of this fixed config. */
  replication_count: number;
  /** True iff replication_count ≥ REPLICATION_GATE_MIN_N — the trigger may fire. */
  fire_permitted: boolean;
  /** Metric distribution over the replication set; null if no finite values. */
  distribution: MetricDistribution | null;
}

/** Median of a pre-sorted ascending array. Caller guarantees non-empty. */
export function medianSorted(sorted: number[]): number {
  const n = sorted.length;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Linear-interpolation quantile of a pre-sorted ascending array (type-7, the
 * NumPy/R default). q in [0,1]. Caller guarantees non-empty.
 */
export function quantileSorted(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Compute a robust distribution summary from raw metric values. Non-finite
 * values (null/undefined/NaN) are dropped. Returns null if nothing finite
 * remains, so callers report "no distribution" rather than a fabricated point.
 */
export function computeDistribution(values: Array<number | null | undefined>): MetricDistribution | null {
  const finite = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const median = medianSorted(sorted);
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25);
  const absDev = sorted.map(v => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = medianSorted(absDev);
  return { n: sorted.length, median, iqr, mad, min: sorted[0], max: sorted[sorted.length - 1] };
}

/**
 * t/2389 (t/2377 design B v3, Second Opinion C4): does a row's behaviour_revision count toward n?
 *   - a PLAIN 12 hex: yes (the hash of the normalised bytes of the hashed files; "plain" is judged AFTER normalisation, so a comment-only or line-ending-only edit carries its commit's value:
 *     plain does NOT mean byte-identical to the commit);
 *   - `<hex>+dirty`, `<hex>+nogit`, 'unknown', or anything else that is not a plain 12 hex: NEVER, however many such rows there are;
 *   - ABSENT (a legacy row written before behaviour_revision existed, t/4166): per LEGACY_ABSENT_REVISION_COUNTS below.
 * A committed constant is not evidence by itself: a bare `gen:behaviour-revision` run on a dirty tree writes a plain value for bytes no commit has (Debate Engine's commit-time choice), so what makes a
 * plain value trustworthy is that CI and the image builds take it from `--expect`/`--stamp` (t/2390), never from the bare run.
 */
export function revisionCountsTowardN(revision: string | null | undefined): boolean {
  if (revision === undefined || revision === null || revision === '') return LEGACY_ABSENT_REVISION_COUNTS;
  return typeof revision === 'string' && PLAIN_REVISION.test(revision);
}

/**
 * DECIDED by Comp-Linguist (p/191#35): legacy rows with NO behaviour_revision keep counting (true). They sit in their OWN population (the key's 5th segment is empty), never mixed with a plain-revision row,
 * and dropping them would silence 76% of the data repo's clean-tree rows (6,442 of 8,494) and flip fire_permitted for configs, for no gain in correctness. The design's 'only plain 12 hex' meant 'never a
 * dirty/nogit/unknown value', not 'drop legacy'.
 * THIS IS A DOCUMENTED CONCESSION: a legacy row is a replication of an UNKNOWN instrument (nothing pins the behaviour files it ran), so counting it is weaker evidence than counting a plain-revision row.
 * Every result for a legacy key says so (`behaviour_pinned: false`, `revision: 'legacy'`, and the note); revisit this constant when legacy rows age out. They age out by rule, per config: see legacySunset.
 */
export const LEGACY_ABSENT_REVISION_COUNTS = true;

/**
 * The replication set for a fixed config: clean-tree runs only. A dirty/unknown
 * working tree is not a reproducible replication of the committed instrument, so
 * it must not count toward n (endorsed by CL, t/1668#2).
 */
export function replicationSet(entries: CalibrationDataPoint[], key: string): CalibrationDataPoint[] {
  if (legacySunset(entries, key)) return [];
  return baseReplicationSet(entries, key);
}

/**
 * t/2389 legacy sunset (TL p/143#496, t/2389#3; Comp-Linguist's STIPULATED threshold, t/2389#4). The legacy group (empty revision) of a config stops counting as soon as ANY single plain-revision key of the
 * SAME config has n >= REPLICATION_GATE_MIN_N counting rows. Not a sum across plain revisions: different revisions are different instruments, and adding them would repeat the pooling behaviour_revision
 * exists to stop. One-way: plain rows never disappear, so a sunset never flips back. The rows stay in the data; only the count changes. A config with no plain key at n >= 10 keeps its legacy count.
 */
export function legacySunset(entries: CalibrationDataPoint[], key: string): boolean {
  if (revisionOfKey(key) !== '') return false;
  const config = configOfKey(key);
  const plainKeys = new Set<string>();
  for (const e of entries) {
    if (e.working_tree_state !== 'clean' || !PLAIN_REVISION.test(e.behaviour_revision ?? '')) continue;
    const k = fixedConfigKey(e);
    if (configOfKey(k) === config) plainKeys.add(k);
  }
  for (const k of plainKeys) if (baseReplicationSet(entries, k).length >= REPLICATION_GATE_MIN_N) return true;
  return false;
}

function baseReplicationSet(entries: CalibrationDataPoint[], key: string): CalibrationDataPoint[] {
  return entries.filter(e => {
    if (e.working_tree_state !== 'clean') return false;
    if (!revisionCountsTowardN(e.behaviour_revision)) return false;   // t/2389: +dirty, +nogit, 'unknown' never count
    if (fixedConfigKey(e) !== key) return false;
    if (e.speaker_model_failovers) return false;
    // 'unavailable' is an explicit opt-out: the recording layer cannot observe
    // failover on this path. Exclude regardless of fingerprint — an unfingerprinted
    // row with this claim would otherwise skip the isFingerprinted branch and be
    // counted in the legacy group (t/4040).
    if (e.failover_tracking === 'unavailable') return false;
    // Fingerprinted rows require explicit 'tracked' claim — absent means the
    // recording layer didn't opt in, so failover visibility is unknown (t/4040).
    const isFingerprinted = Boolean(e.model_pool ?? e.model_api_id);
    if (isFingerprinted && e.failover_tracking !== 'tracked') {
      if (e.failover_tracking === undefined) {
        getGlobalRecorder()?.record({
          type: 'system.info',
          component: 'replication-gate',
          level: 'warn',
          message: `replication-gate: fingerprinted row missing failover_tracking — excluded from replication set (debate_id=${e.debate_id})`,
        });
      }
      return false;
    }
    return true;
  });
}

/**
 * Gate one metric on one fixed config. The trigger may fire only when the config
 * has ≥ REPLICATION_GATE_MIN_N clean replications; the metric is summarised as a
 * distribution over that set, never a single draw (t/1668 AC#1, AC#2).
 */
export function evaluateReplicationGate(
  entries: CalibrationDataPoint[],
  key: string,
  metric: MetricSelector,
): ReplicationGateResult {
  const set = replicationSet(entries, key);
  const raw = revisionOfKey(key);
  const legacy = raw === '';
  const plain = PLAIN_REVISION.test(raw);
  const pinned = plain;   // legacy is NOT pinned; a key with a non-plain last segment (a caller's mistake) is NOT pinned either, and nothing counts for it
  const note = legacy ? (legacySunset(entries, key) ? LEGACY_SUNSET_NOTE : LEGACY_NOT_PINNED_NOTE) : plain ? undefined : NON_PLAIN_KEY_NOTE;
  return {
    fixed_config_key: key,
    revision: legacy ? 'legacy' : raw,
    behaviour_pinned: pinned,
    ...(note ? { note } : {}),
    replication_count: set.length,
    fire_permitted: set.length >= REPLICATION_GATE_MIN_N,
    distribution: computeDistribution(set.map(metric)),
  };
}

/**
 * Evaluate the replication gate for one metric across every fixed config present
 * in the clean-tree entries. One ReplicationGateResult per distinct config,
 * sorted by descending replication_count (most-replicated instruments first).
 */
export function replicationGateByConfig(
  entries: CalibrationDataPoint[],
  metric: MetricSelector,
): ReplicationGateResult[] {
  const keys = new Set<string>();
  for (const e of entries) {
    if (e.working_tree_state === 'clean' && revisionCountsTowardN(e.behaviour_revision)) keys.add(fixedConfigKey(e));
  }
  return [...keys]
    .map(key => evaluateReplicationGate(entries, key, metric))
    .sort((a, b) => b.replication_count - a.replication_count);
}
