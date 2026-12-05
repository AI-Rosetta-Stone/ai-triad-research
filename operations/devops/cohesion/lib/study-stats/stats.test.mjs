// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: tests of the study statistics on synthetic data. Every exact number is checked against an independent brute force over all sign patterns.
// Run: node --test operations/devops/cohesion/lib/study-stats/stats.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backTransform, hodgesLehmann, inferFamilies, log1p, mean, meanLog, medianLog, shareAtLeastOne, signCoverage, signedRankCoverage, signedRankInterval,
  signedRankTest, signInterval, signTest, simulateMde, stopArmReachable, walshAverages, winsorCap, winsorise,
} from './stats.mjs';

/** Brute force: T+ for every one of the 2^n sign patterns over integer ranks 1..n. */
function bruteCdf(n, k) {
  let hit = 0;
  for (let m = 0; m < 2 ** n; m++) { let t = 0; for (let i = 0; i < n; i++) if (m & (1 << i)) t += i + 1; if (t <= k) hit++; }
  return hit / 2 ** n;
}

test('signed-rank coverage for n=8 matches enumeration of 2^8 sign patterns, and the chosen level is 92.19%', () => {
  for (let k = 0; k <= 10; k++) assert.equal(signedRankCoverage(8, k), 1 - 2 * bruteCdf(8, k));
  assert.equal(signedRankCoverage(8, 5), 1 - (2 * 10) / 256);
  assert.ok(signedRankCoverage(8, 6) < 0.9, 'k=6 would be below 90%');
  const r = signedRankInterval([3, 1, 4, 1.5, 5, 9, 2, 6], 0.9);
  assert.equal(r.k, 5);
  assert.equal(r.coverage, 0.921875);
});

test('the signed-rank interval is [w(k+1), w(N-k)] of the sorted Walsh averages', () => {
  const xs = [-0.4, -0.3, -0.25, -0.2, -0.15, -0.1, 0.05, 0.1];
  const w = walshAverages(xs);
  assert.equal(w.length, 36);
  const r = signedRankInterval(xs);
  assert.equal(r.lower, w[5]); // 6th smallest
  assert.equal(r.upper, w[30]); // 31st smallest = 6th largest
  assert.equal(r.estimate, (w[17] + w[18]) / 2);
});

test('Hodges-Lehmann estimate is the median Walsh average', () => {
  assert.equal(hodgesLehmann([1, 2, 3]), 2);
  assert.equal(hodgesLehmann([0, 0, 0, 0]), 0);
  assert.equal(hodgesLehmann([1, 2, 3, 10]), median5([1, 1.5, 2, 5.5, 2, 2.5, 6, 3, 6.5, 10]));
});
function median5(xs) { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

test('sign-test interval n=8: order statistics x(2)..x(7), coverage 92.97%', () => {
  const xs = [5, 1, 8, 3, 7, 2, 6, 4];
  const r = signInterval(xs, 0.9);
  assert.equal(r.r, 2);
  assert.equal(r.lower, 2);
  assert.equal(r.upper, 7);
  assert.equal(r.coverage, 1 - (2 * 9) / 256);
  assert.equal(signCoverage(8, 3), 1 - (2 * 37) / 256);
  assert.ok(signCoverage(8, 3) < 0.9);
});

test('exact signed-rank p-values equal brute-force enumeration of the sign patterns (with ties)', () => {
  const d = [-0.3, -0.3, 0.2, -0.1, 0.1, -0.5, 0.4, -0.2];
  const abs = d.map(Math.abs);
  const ranks = abs.map((a) => { const below = abs.filter((x) => x < a).length; const eq = abs.filter((x) => x === a).length; return below + (eq + 1) / 2; });
  const obs = ranks.reduce((a, r, i) => a + (d[i] > 0 ? r : 0), 0);
  const total = ranks.reduce((a, b) => a + b, 0);
  let less = 0; let greater = 0; let two = 0;
  for (let m = 0; m < 256; m++) {
    let t = 0; for (let i = 0; i < 8; i++) if (m & (1 << i)) t += ranks[i];
    if (t <= obs) less++; if (t >= obs) greater++; if (Math.abs(t - total / 2) >= Math.abs(obs - total / 2)) two++;
  }
  const r = signedRankTest(d);
  assert.equal(r.pLess, less / 256);
  assert.equal(r.pGreater, greater / 256);
  assert.equal(r.pTwoSided, two / 256);
  assert.equal(r.n, 8);
  assert.equal(signedRankTest([0, 0]).pTwoSided, 1);
});

test('sign test and the inference summary', () => {
  const t = signTest([-1, -2, -3, -4, -5, -6, -7, 1]);
  assert.equal(t.positives, 1);
  assert.equal(t.pLess, 9 / 256);
  assert.equal(t.pTwoSided, 18 / 256);
  const s = inferFamilies([-1, -2, -3, -4, -5, -6, -7, 1]);
  assert.equal(s.hl.coverage, 0.921875);
  assert.equal(s.sign.coverage, 0.9296875);
  assert.ok(s.signedRankTest.pLess < 0.05);
});

test('winsorising: one cap at the nearest-rank 95th percentile of the pooled pre values, upper tail only', () => {
  const pooled = Array.from({ length: 20 }, (_, i) => i + 1); // 1..20
  assert.equal(winsorCap(pooled, 95), 19); // ceil(.95 * 20) = 19th value
  assert.deepEqual(winsorise([1, 19, 20, 50], 19), [1, 19, 19, 19]);
  const raw = [0, 1, 1, 100];
  assert.ok(meanLog(raw, 19) < meanLog(raw), 'a capped outlier lowers the mean of the log');
  assert.equal(meanLog(raw, 19), (0 + 2 * Math.log(2) + Math.log(20)) / 4);
});

test('mean of log(1+x) and its median sensitivity; S2 is a share', () => {
  assert.equal(meanLog([0, 1, 3]), (0 + Math.log(2) + Math.log(4)) / 3);
  assert.equal(medianLog([0, 1, 3]), Math.log(2));
  assert.equal(log1p(0), 0);
  assert.equal(shareAtLeastOne([0, 0, 2, 1, 0]), 2 / 5);
  assert.ok(Number.isNaN(shareAtLeastOne([])));
});

test('the MDE simulation is reproducible for a seed, differs across seeds, and is monotone in the placebo spread', () => {
  const placebo = Array.from({ length: 24 }, (_, i) => Math.sin(i * 3.1) * 0.2);
  const a = simulateMde(placebo, { draws: 400, seed: 7 });
  const b = simulateMde(placebo, { draws: 400, seed: 7 });
  assert.deepEqual(a, b);
  assert.ok(a.mde > 0 && a.mde <= 3);
  assert.ok(a.powerAtMde >= 0.8);
  assert.equal(a.n, 8);
  assert.equal(a.placeboCount, 24);
  const wide = simulateMde(placebo.map((x) => x * 3), { draws: 400, seed: 7 });
  assert.ok(wide.mde > a.mde);
  assert.throws(() => simulateMde(placebo, { draws: 10 }), /seed/);
  // the grid is 0.005
  assert.ok(Math.abs(a.mde / 0.005 - Math.round(a.mde / 0.005)) < 1e-9);
});

test('MDE back-transform to commits per ticket, and the stop arm is defined on that reading', () => {
  const m = Math.log(2); // mean log(1+P) = ln 2: one commit per ticket
  const b = backTransform(m, 0.1);
  assert.ok(Math.abs(b.commitsBefore - 1) < 1e-12);
  assert.ok(Math.abs(b.commitsAfter - (Math.exp(m - 0.1) - 1)) < 1e-12);
  assert.ok(Math.abs(b.percentCut - (1 - (2 * Math.exp(-0.1) - 1))) < 1e-12);
  // a 5% cut of (1+P) is about 8-10% of P when P is 1 or 2: here delta ln(0.95)
  const five = backTransform(m, -Math.log(0.95));
  assert.ok(five.percentCut > 0.09 && five.percentCut < 0.11);
  assert.equal(stopArmReachable(0.049), true);
  assert.equal(stopArmReachable(0.051), false);
  assert.equal(mean([1, 2, 3]), 2);
});
