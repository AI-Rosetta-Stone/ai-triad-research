// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: the statistics of the landed-split study (study-analysis-plan.md sections 1, 3, 4). Pure, node built-ins only, deterministic
// (the only randomness is a seeded mulberry32). No bootstrap anywhere in the headline: exact signed-rank and exact sign intervals.

import { mulberry32, percentileNearestRank } from '../partition-replay/partition-replay.mjs';

export { mulberry32, percentileNearestRank };

export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
export const mean = (xs) => (xs.length ? sum(xs) / xs.length : NaN);
export const median = (xs) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Sample standard deviation (n - 1). NaN below two values. */
export const sd = (xs) => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1));
};
export const log1p = (x) => Math.log(1 + x);

/** Winsorisation cap for raw values: the nearest-rank `p`th percentile of the pooled values. */
export const winsorCap = (values, p = 95) => (values.length ? percentileNearestRank(values, p) : NaN);
/** Upper-tail winsorising: values above `cap` become `cap`. */
export const winsorise = (values, cap) => values.map((v) => Math.min(v, cap));
/** The family-window statistic of P, S1 and the modelled cost: mean of log(1 + x) with x capped at `cap` (raw scale; log is monotone). `cap` null = unwinsorised. */
export const meanLog = (raw, cap = null) => mean(raw.map((x) => log1p(cap === null ? x : Math.min(x, cap))));
/** The unwinsorised median of log(1 + x) (sensitivity). */
export const medianLog = (raw) => median(raw.map(log1p));
/** S2 statistic: the share of tickets with at least one fix-up commit. */
export const shareAtLeastOne = (counts) => (counts.length ? counts.filter((c) => c >= 1).length / counts.length : NaN);

// ---------------------------------------------------------------------------------------------------------------------------------
// Exact signed-rank distribution

const distCache = new Map();
/**
 * Number of sign patterns giving each doubled rank sum, for doubled (integer) ranks `r2`: counts[s] = #subsets of ranks with doubled sum s.
 * Midranks are multiples of 0.5, so doubling makes every sum an integer and the enumeration exact. DP, not 2^n enumeration (same counts).
 */
export function signPatternCounts(r2) {
  const key = r2.join(',');
  const hit = distCache.get(key);
  if (hit) return hit;
  const total = sum(r2);
  let counts = new Float64Array(total + 1); counts[0] = 1;
  let top = 0;
  for (const r of r2) {
    const next = new Float64Array(total + 1);
    for (let s = 0; s <= top; s++) if (counts[s]) { next[s] += counts[s]; next[s + r] += counts[s]; }
    counts = next; top += r;
  }
  if (distCache.size > 5000) distCache.clear();
  const out = { counts, total, patterns: 2 ** r2.length };
  distCache.set(key, out);
  return out;
}

/** Doubled midranks of |d| (zeros already removed). */
function doubledMidranks(abs) {
  const idx = abs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const r2 = new Array(abs.length);
  for (let i = 0; i < idx.length;) {
    let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const doubledMid = i + j + 2; // midrank = (i + j + 2) / 2
    for (let k = i; k <= j; k++) r2[idx[k][1]] = doubledMid;
    i = j + 1;
  }
  return r2;
}

/**
 * Exact signed-rank test of "centre = 0" (zeros dropped, midranks for ties), by the exact null distribution over all 2^n sign patterns.
 * Returns { n (nonzero values), tPlus, pTwoSided, pLess (T <= observed: evidence of a negative centre), pGreater }.
 */
export function signedRankTest(d) {
  const nz = d.filter((x) => x !== 0);
  const n = nz.length;
  if (n === 0) return { n: 0, tPlus: 0, pTwoSided: 1, pLess: 1, pGreater: 1 };
  const r2 = doubledMidranks(nz.map(Math.abs));
  const obs2 = sum(r2.filter((_, i) => nz[i] > 0));
  const { counts, total, patterns } = signPatternCounts(r2);
  const centre = total / 2;
  let less = 0; let greater = 0; let two = 0;
  for (let s = 0; s <= total; s++) {
    const c = counts[s]; if (!c) continue;
    if (s <= obs2) less += c;
    if (s >= obs2) greater += c;
    if (Math.abs(s - centre) >= Math.abs(obs2 - centre)) two += c;
  }
  return { n, tPlus: obs2 / 2, pTwoSided: two / patterns, pLess: less / patterns, pGreater: greater / patterns };
}

/** P(T+ <= k) for n untied nonzero values (exact, integer ranks 1..n). */
export function signedRankCdf(n, k) {
  const { counts, patterns } = signPatternCounts(Array.from({ length: n }, (_, i) => 2 * (i + 1)));
  let c = 0; for (let s = 0; s <= 2 * k && s < counts.length; s++) c += counts[s];
  return c / patterns;
}

/** Walsh averages (x_i + x_j) / 2, i <= j, ascending. */
export function walshAverages(xs) {
  const w = [];
  for (let i = 0; i < xs.length; i++) for (let j = i; j < xs.length; j++) w.push((xs[i] + xs[j]) / 2);
  return w.sort((a, b) => a - b);
}

/** Hodges-Lehmann estimate: the median of the Walsh averages. */
export const hodgesLehmann = (xs) => (xs.length ? median(walshAverages(xs)) : NaN);

/** Exact coverage of the Walsh interval [w(k+1), w(N-k)]: 1 - 2 P(T+ <= k). */
export const signedRankCoverage = (n, k) => 1 - 2 * signedRankCdf(n, k);

/**
 * Hodges-Lehmann estimate with the exact signed-rank (Walsh-average) interval at the achievable level nearest to and NOT below `level`:
 * the largest k with coverage >= level; the interval is [w(k+1), w(N-k)] (1-based order statistics of the N = n(n+1)/2 Walsh averages).
 * Returns { n, estimate, lower, upper, k, coverage } or { n, estimate, lower: null, upper: null, k: null, coverage: null } when even k = 0 is below `level`.
 */
export function signedRankInterval(xs, level = 0.9) {
  const n = xs.length;
  const w = walshAverages(xs); const N = w.length;
  const estimate = hodgesLehmann(xs);
  let k = -1;
  for (let c = 0; c < N; c++) { if (signedRankCoverage(n, c) >= level - 1e-12) k = c; else break; }
  if (k < 0 || n === 0) return { n, estimate, lower: null, upper: null, k: null, coverage: null };
  return { n, estimate, lower: w[k], upper: w[N - 1 - k], k, coverage: signedRankCoverage(n, k) };
}

const binomCdfHalf = (n, k) => { // P(Bin(n, 1/2) <= k)
  let c = 1; let acc = 0;
  for (let i = 0; i <= k; i++) { acc += c; c = (c * (n - i)) / (i + 1); }
  return acc / 2 ** n;
};
/** Exact coverage of the sign interval [x(r), x(n+1-r)]: 1 - 2 P(Bin(n,1/2) <= r-1). */
export const signCoverage = (n, r) => 1 - 2 * binomCdfHalf(n, r - 1);

/**
 * Exact sign-test interval for the median (order statistics, no symmetry needed) at the achievable level nearest to and not below `level`:
 * the largest r with coverage >= level; the interval is [x(r), x(n+1-r)].
 */
export function signInterval(xs, level = 0.9) {
  const n = xs.length; const s = [...xs].sort((a, b) => a - b);
  let r = 0;
  for (let c = 1; 2 * c <= n; c++) { if (signCoverage(n, c) >= level - 1e-12) r = c; else break; }
  if (r === 0) return { n, lower: null, upper: null, r: null, coverage: null };
  return { n, lower: s[r - 1], upper: s[n - r], r, coverage: signCoverage(n, r) };
}

/** Exact sign test of "median = 0" (zeros dropped): { n, positives, pTwoSided, pLess, pGreater }. */
export function signTest(d) {
  const nz = d.filter((x) => x !== 0); const n = nz.length; const pos = nz.filter((x) => x > 0).length;
  if (n === 0) return { n: 0, positives: 0, pTwoSided: 1, pLess: 1, pGreater: 1 };
  const cdf = (k) => (k < 0 ? 0 : binomCdfHalf(n, k));
  const pLess = cdf(pos); const pGreater = 1 - cdf(pos - 1);
  return { n, positives: pos, pLess, pGreater, pTwoSided: Math.min(1, 2 * Math.min(pLess, pGreater)) };
}

/** Inference summary for the per-family differences d_f. */
export function inferFamilies(d, { level = 0.9 } = {}) {
  return {
    n: d.length, d: [...d], hl: signedRankInterval(d, level), sign: signInterval(d, level),
    signedRankTest: signedRankTest(d), signTest: signTest(d),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Minimum detectable effect (plan section 4)

/**
 * Seeded simulation of the exact signed-rank test's power: `draws` samples of `n` values from the empirical placebo d_f distribution
 * (centred at its Hodges-Lehmann estimate, resampled with replacement), shifted by delta, tested at `alpha` two-sided. The same draws are
 * used for every delta (common random numbers). MDE = the smallest delta on the grid whose rejection rate is >= `power`.
 * Returns { mde (log units) or null, powerAtMde, draws, grid, seed, n, placeboCount, placeboSd, centre, reachedMax }.
 */
export function simulateMde(placebo, { n = 8, draws = 10000, grid = 0.005, alpha = 0.05, power = 0.8, seed, maxDelta = 3 } = {}) {
  if (!Number.isInteger(seed)) throw new Error('simulateMde: seed is required (an integer)');
  const centre = hodgesLehmann(placebo);
  const pool = placebo.map((x) => x - centre);
  const rand = mulberry32(seed);
  const sample = new Float64Array(draws * n);
  for (let i = 0; i < sample.length; i++) sample[i] = pool[Math.floor(rand() * pool.length)];
  const rejectRate = (delta) => {
    let rej = 0; const buf = new Array(n);
    for (let i = 0; i < draws; i++) {
      for (let j = 0; j < n; j++) buf[j] = sample[i * n + j] + delta;
      if (signedRankTest(buf).pTwoSided <= alpha) rej++;
    }
    return rej / draws;
  };
  let mde = null; let powerAtMde = null; let reachedMax = false;
  for (let g = 0; g * grid <= maxDelta + 1e-9; g++) {
    const delta = Math.round(g * grid * 1e6) / 1e6;
    const p = rejectRate(delta);
    if (p >= power) { mde = delta; powerAtMde = p; break; }
  }
  if (mde === null) reachedMax = true;
  return { mde, powerAtMde, draws, grid, seed, n, placeboCount: placebo.length, placeboSd: sd(placebo), centre, reachedMax };
}

/**
 * A shift delta in the mean of log(1+P) as a change in commits per ticket at the pre-period level m (the treated families' mean pre-period
 * log(1+P)): commits go from exp(m) - 1 to exp(m - delta) - 1; percentCut = 1 - (exp(m - delta) - 1) / (exp(m) - 1).
 */
export function backTransform(m, delta) {
  const before = Math.exp(m) - 1; const after = Math.exp(m - delta) - 1;
  return { commitsBefore: before, commitsAfter: after, change: after - before, percentCut: before > 0 ? 1 - after / before : NaN };
}

/** The stop rule's 5% arm is reachable only if the MDE (as a percent cut of commits per ticket) is at or below it. */
export const stopArmReachable = (percentCut, stopShare = 0.05) => Number.isFinite(percentCut) && percentCut <= stopShare;

/** Sign of x as -1, 0, 1. */
export const signOf = (x, eps = 1e-12) => (x > eps ? 1 : x < -eps ? -1 : 0);
