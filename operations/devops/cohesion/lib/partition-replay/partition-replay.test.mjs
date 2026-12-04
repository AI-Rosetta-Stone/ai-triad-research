// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1132: partition-replay with hand-computable cases.
// Run: node --test operations/devops/cohesion/lib/partition-replay/partition-replay.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, median, mulberry32, percentileNearestRank, replayPartition, ticketCost } from './partition-replay.mjs';

const quiet = () => {};

// Tiny file: a=10, b=20, c=30, d=40 lines (100 total). Barrel 3 lines, one paired test of 7 lines, open charge 50.
const tinySymbols = [{ name: 'a', lines: 10 }, { name: 'b', lines: 20 }, { name: 'c', lines: 30 }, { name: 'd', lines: 40 }];
const tinyPartition = [{ symbols: ['a', 'b'] }, { symbols: ['c', 'd'] }]; // part lines 30 and 70
const tinyModel = { barrelLines: 3, pairedTests: [{ path: 'x.test.ts', lines: 7 }] };

function layoutOf(parts, lines) {
  const partOf = new Map();
  const partLines = parts.map((p, i) => {
    let t = 0;
    for (const n of p.symbols) { partOf.set(n, i); t += lines[n]; }
    return t;
  });
  return { partOf, partLines };
}
const tinyLines = { a: 10, b: 20, c: 30, d: 40 };
const modelOf = (barrelLines, tests) => ({ barrelLines, barrelFiles: barrelLines > 0 ? 1 : 0, testLines: tests.reduce((a, t) => a + t, 0), testFiles: tests.length });

test('ticketCost by hand: edited part, one-hop part, barrel, test, open charges', () => {
  const part = layoutOf(tinyPartition, tinyLines);
  const one = layoutOf([{ symbols: ['a', 'b', 'c', 'd'] }], tinyLines);
  const m = modelOf(3, [7]);
  const noRefs = new Map();
  // edits a: part1 (30) + barrel 3 + test 7 = 40 lines; files 1 part + barrel + test = 3 -> +150 = 190
  assert.deepEqual(ticketCost({ symbols: ['a'] }, part, noRefs, m, 50), { cost: 190, linesRead: 40, filesOpened: 3 });
  // unpartitioned: 100 + 3 + 7 = 110 lines, 3 files -> 260
  assert.deepEqual(ticketCost({ symbols: ['a'] }, one, noRefs, m, 50), { cost: 260, linesRead: 110, filesOpened: 3 });
  // edits c and references a: part2 (70) + part1 (30) + 10 = 110 lines, 4 files -> 310
  const refs = new Map([['c', ['a']]]);
  assert.deepEqual(ticketCost({ symbols: ['c'] }, part, refs, m, 50), { cost: 310, linesRead: 110, filesOpened: 4 });
  // a reference inside the same part adds nothing: edits c, references d -> 70 + 10 = 80 lines, 3 files -> 230
  assert.deepEqual(ticketCost({ symbols: ['c'] }, part, new Map([['c', ['d']]]), m, 50), { cost: 230, linesRead: 80, filesOpened: 3 });
  // no barrel, no tests: 1 file
  assert.deepEqual(ticketCost({ symbols: ['d'] }, part, noRefs, modelOf(0, []), 50), { cost: 120, linesRead: 70, filesOpened: 1 });
});

test('replayPartition by hand: eight tickets editing a, cost 190 vs 260', () => {
  const tickets = Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['a'] }));
  const r = replayPartition({ candidateId: 'c1', partitionSource: 'judge', symbols: tinySymbols, partition: tinyPartition, tickets, model: tinyModel, warn: quiet });
  assert.equal(r.heldOutTickets, 8);
  assert.equal(r.readCostChange, Math.round((190 / 260 - 1) * 10000) / 10000); // -0.2692
  assert.equal(r.detail.medianCostBefore, 260);
  assert.equal(r.detail.medianCostAfter, 190);
  assert.deepEqual(r.interval90, [r.readCostChange, r.readCostChange]); // identical tickets: zero-width interval
  // Only 3 distinct 2+2 partitions exist and ours ties the best one, so it cannot beat the 95th percentile: fail.
  assert.equal(r.verdict, 'fail');
  assert.equal(r.beatsBaseline, null);
  assert.deepEqual(Object.keys(r).slice(0, 8), ['candidateId', 'partitionSource', 'heldOutTickets', 'readCostChange', 'interval90', 'randomPercentile', 'beatsBaseline', 'verdict']);
});

test('below the minimum number of held-out tickets: watchlist, with a WARN', () => {
  const warns = [];
  const tickets = Array.from({ length: 7 }, (_, i) => ({ id: `t/${i}`, symbols: ['a'] }));
  const r = replayPartition({ candidateId: 'c1', partitionSource: 'judge', symbols: tinySymbols, partition: tinyPartition, tickets, model: tinyModel, warn: (m) => warns.push(m) });
  assert.equal(r.verdict, 'watchlist');
  assert.equal(r.heldOutTickets, 7);
  assert.equal(r.readCostChange, null);
  assert.equal(r.interval90, null);
  assert.ok(warns.some((w) => w.startsWith('WARN') && w.includes('watchlist')));
  // the minimum comes from config
  const r2 = replayPartition({ candidateId: 'c1', partitionSource: 'judge', symbols: tinySymbols, partition: tinyPartition, tickets, model: tinyModel, config: { minTickets: 7 }, warn: quiet });
  assert.notEqual(r2.verdict, 'watchlist');
});

// 20 symbols of 10 lines; cluster A = s0..s9, cluster B = s10..s19. Every ticket edits 3 symbols within one cluster.
const names20 = Array.from({ length: 20 }, (_, i) => `s${i}`);
const symbols20 = names20.map((name) => ({ name, lines: 10 }));
const clusterA = names20.slice(0, 10);
const clusterB = names20.slice(10);
const tickets20 = Array.from({ length: 10 }, (_, i) => {
  const base = i % 2 === 0 ? clusterA : clusterB;
  return { id: `t/${i}`, symbols: [base[i % 10], base[(i + 3) % 10], base[(i + 7) % 10]] };
});
const good = [{ symbols: clusterA }, { symbols: clusterB }];
const randomLike = [{ symbols: names20.filter((_, i) => i % 2 === 0) }, { symbols: names20.filter((_, i) => i % 2 === 1) }];

test('a partition along the change clusters passes; an interleaved one fails', () => {
  const base = { candidateId: 'c2', partitionSource: 'judge', symbols: symbols20, tickets: tickets20, warn: quiet };
  const g = replayPartition({ ...base, partition: good });
  // by hand: unpartitioned = 200 lines + 1 open (50) = 250; good = 100 lines + 50 = 150: -0.4
  assert.equal(g.readCostChange, -0.4);
  assert.equal(g.verdict, 'pass');
  assert.ok(g.randomPercentile >= 95, `percentile ${g.randomPercentile}`);
  assert.ok(g.interval90[1] < 0);
  const bad = replayPartition({ ...base, partition: randomLike });
  assert.ok(bad.readCostChange > 0, 'interleaved parts read both halves: cost goes up');
  assert.equal(bad.verdict, 'fail');
});

test('beats-baseline-partition: a worse baseline passes, a better-or-equal one fails the pass rule', () => {
  const base = { candidateId: 'c2', partitionSource: 'judge', symbols: symbols20, tickets: tickets20, warn: quiet, partition: good };
  const worse = replayPartition({ ...base, baselinePartition: randomLike });
  assert.equal(worse.beatsBaseline, true);
  assert.equal(worse.verdict, 'pass');
  const equal = replayPartition({ ...base, baselinePartition: good });
  assert.equal(equal.beatsBaseline, false);
  assert.equal(equal.verdict, 'fail');
});

test('deterministic: reruns are byte-identical, the seed is the only source of randomness', () => {
  const input = { candidateId: 'c2', partitionSource: 'judge', symbols: symbols20, tickets: tickets20, partition: good, warn: quiet };
  const a = JSON.stringify(replayPartition(input));
  const b = JSON.stringify(replayPartition(input));
  assert.equal(a, b);
  const first = [mulberry32(1)(), mulberry32(1)()];
  assert.equal(first[0], first[1]);
  const c = JSON.stringify(replayPartition({ ...input, config: { seed: 7 } }));
  assert.equal(JSON.parse(c).detail.seed, 7);
});

test('interval: tickets with different costs give a non-degenerate interval containing the point estimate', () => {
  const tickets = [...tickets20, ...Array.from({ length: 6 }, (_, i) => ({ id: `x/${i}`, symbols: [clusterA[i], clusterB[i]] }))];
  const r = replayPartition({ candidateId: 'c3', partitionSource: 'judge', symbols: symbols20, tickets, partition: good, warn: quiet });
  assert.ok(r.interval90[0] <= r.interval90[1]);
  assert.ok(r.interval90[0] <= r.readCostChange + 1e-9 && r.readCostChange <= r.interval90[1] + 1e-9);
});

test('merge mode: passes when it removes a file open without adding lines read', () => {
  const symbols = [{ name: 'a', lines: 10 }, { name: 'b', lines: 20 }];
  const tickets = Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['a', 'b'] }));
  const r = replayPartition({ candidateId: 'm', partitionSource: 'judge', mode: 'merge', symbols, before: [{ symbols: ['a'] }, { symbols: ['b'] }], partition: [{ symbols: ['a', 'b'] }], tickets, warn: quiet });
  // before: 30 lines, 2 files = 130; after: 30 lines, 1 file = 80
  assert.equal(r.detail.medianCostBefore, 130);
  assert.equal(r.detail.medianCostAfter, 80);
  assert.equal(r.verdict, 'pass');
  // a ticket set that edits only a: before reads 10 lines in 1 file; the merge adds 20 lines: fail
  const onlyA = tickets.map((t) => ({ ...t, symbols: ['a'] }));
  const f = replayPartition({ candidateId: 'm', partitionSource: 'judge', mode: 'merge', symbols, before: [{ symbols: ['a'] }, { symbols: ['b'] }], partition: [{ symbols: ['a', 'b'] }], tickets: onlyA, warn: quiet });
  assert.equal(f.verdict, 'fail');
});

test('skipped input is WARNed: unknown ticket symbols, empty tickets, unknown refs', () => {
  const warns = [];
  const tickets = [...Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['a', 'ghost'] })), { id: 't/empty', symbols: ['ghost'] }];
  const r = replayPartition({ candidateId: 'c', partitionSource: 'judge', symbols: tinySymbols, partition: tinyPartition, refs: { a: ['nope'] }, tickets, warn: (m) => warns.push(m) });
  assert.equal(r.heldOutTickets, 8);
  assert.ok(warns.some((w) => w.includes('t/empty skipped')));
  assert.ok(warns.some((w) => w.includes('ghost')));
  assert.ok(warns.some((w) => w.includes('a -> nope')));
});

test('ActionableError for a partition that misses, repeats or invents a symbol', () => {
  const run = (partition) => replayPartition({ candidateId: 'c', partitionSource: 'judge', symbols: tinySymbols, partition, tickets: [], warn: quiet });
  for (const bad of [[{ symbols: ['a', 'b'] }, { symbols: ['c'] }], [{ symbols: ['a', 'b', 'c', 'd', 'a'] }], [{ symbols: ['a', 'b', 'c', 'd', 'zz'] }]]) {
    assert.throws(() => run(bad), (e) => e.name === 'ActionableError' && e.goal && e.problem && e.location && e.nextSteps.length > 0 && /Goal:.*\n.*Problem:/s.test(e.message));
  }
  assert.throws(() => replayPartition({ candidateId: 'c', partitionSource: 'x', symbols: tinySymbols, partition: tinyPartition, tickets: [], config: { minTickets: 0 }, warn: quiet }), /minTickets/);
});

test('helpers: median, nearest-rank percentile, defaults match the spec', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentileNearestRank(Array.from({ length: 200 }, (_, i) => i + 1), 95), 190);
  assert.equal(DEFAULT_CONFIG.openChargeLines, 50);
  assert.equal(DEFAULT_CONFIG.minTickets, 8);
  assert.equal(DEFAULT_CONFIG.randomPartitions, 200);
  assert.equal(DEFAULT_CONFIG.minMedianCut, 0.1);
});
