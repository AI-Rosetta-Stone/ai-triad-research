// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Precision measurement for alias mentions (t/1411): a seeded random sample, a Wilson lower bound, and a rescan of the
 * containers under a policy. Pure: no I/O (the CLI in mentionPrecisionCli.ts reads and writes the files).
 *
 * precision = correct mentions / sampled mentions, where 'correct' is a human (here: Shared Lib's) judgement of the
 * quote in its context: does it refer to the linked entity? The Wilson interval is the one-sided 95% lower bound the TL
 * asked for, reported next to the point estimate and n.
 */

import { ActionableError } from '../debate/errors.js';
import { buildAliasMatchers, scanAliases, type AliasSource } from './aliasScan.js';
import type { AliasPolicy } from './aliasPolicy.js';

export interface MentionRow {
  cid: string;
  ref: string;
  offset: number;
  length: number;
  quote: string;
  surface: string;
}

/** A policy that changes nothing: every surface is matched the D1 way. The 'before' of t/1411. */
export const NO_POLICY: AliasPolicy = { version: 0, commonWords: [], exactCase: [], stop: [] };

/** Rescan every container under a policy; mentions come back in container order, then offset. */
export function rescan(containers: Record<string, string>, entities: readonly AliasSource[], policy: AliasPolicy): MentionRow[] {
  const matchers = buildAliasMatchers(entities, { policy });
  const rows: MentionRow[] = [];
  for (const cid of Object.keys(containers).sort()) {
    for (const h of scanAliases(containers[cid], matchers)) rows.push({ cid, ref: h.ref, offset: h.offset, length: h.length, quote: h.quote, surface: h.surface });
  }
  return rows;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seeded random sample of n items without replacement (all of them when there are fewer than n), in source order. */
export function sample<T>(items: readonly T[], n: number, seed: number): T[] {
  const idx = items.map((_, i) => i);
  const rand = mulberry32(seed);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, Math.min(n, items.length)).sort((a, b) => a - b).map((i) => items[i]);
}

/** Wilson score interval for k successes in n trials; `lower` is the one-sided lower bound at z (default 1.645 = 95%). */
export function wilson(k: number, n: number, z = 1.645): { lower: number; upper: number; point: number } {
  if (n === 0) return { lower: 0, upper: 1, point: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { lower: Math.max(0, centre - half), upper: Math.min(1, centre + half), point: p };
}

export interface PrecisionReport {
  n: number;
  correct: number;
  precision: number;
  /** One-sided 95% Wilson lower bound. */
  wilsonLower: number;
  meetsTarget: boolean;
  target: number;
}

/** Precision of a labelled sample: labels maps a mention key to true (correct) or false. A missing label is an error. */
export function precisionOf(keys: readonly string[], labels: Record<string, boolean>, target = 0.9): PrecisionReport {
  const missing = keys.filter((k) => labels[k] === undefined);
  if (missing.length > 0) {
    throw new ActionableError({
      goal: 'Score the labelled mention sample',
      problem: `${missing.length} sampled mentions have no label (first: ${missing[0]})`,
      location: 'mentionPrecision.precisionOf',
      nextSteps: ['Label every sampled mention true or false', 'Re-run score'],
    });
  }
  const correct = keys.filter((k) => labels[k]).length;
  const w = wilson(correct, keys.length);
  return { n: keys.length, correct, precision: w.point, wilsonLower: w.lower, meetsTarget: w.lower >= target, target };
}

/** The key a mention is labelled under: container, offset and entity (the quote is implied by them). */
export const mentionKey = (m: Pick<MentionRow, 'cid' | 'offset' | 'ref'>): string => `${m.cid}@${m.offset}#${m.ref}`;
