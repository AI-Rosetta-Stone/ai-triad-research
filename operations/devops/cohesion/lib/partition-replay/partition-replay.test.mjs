// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1132: partition-replay with hand-computable cases.
// Run: node --test operations/devops/cohesion/lib/partition-replay/partition-replay.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_KEYS, median, mulberry32, percentileNearestRank, randomLayout, replayPartition as replayPartition0, ticketCost } from './partition-replay.mjs';

// The tool has no config defaults; this is the tests' own example config (the spec's starting values).
const CFG = { openChargeLines: 50, minTickets: 8, minMedianCut: 0.1, randomPartitions: 200, randomPercentile: 95, bootstrapResamples: 1000, intervalLevel: 0.9, seed: 20261204 };
const replayPartition = (input) => replayPartition0({ ...input, config: { ...CFG, ...(input.config ?? {}) } });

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
  // unpartitioned file has no barrel: 100 + 7 = 107 lines, 2 files -> 207
  assert.deepEqual(ticketCost({ symbols: ['a'] }, one, noRefs, modelOf(0, [7]), 50), { cost: 207, linesRead: 107, filesOpened: 2 });
  // edits c and references a: part2 (70) + part1 (30) + 10 = 110 lines, 4 files -> 310
  const refs = new Map([['c', ['a']]]);
  assert.deepEqual(ticketCost({ symbols: ['c'] }, part, refs, m, 50), { cost: 310, linesRead: 110, filesOpened: 4 });
  // a reference inside the same part adds nothing: edits c, references d -> 70 + 10 = 80 lines, 3 files -> 230
  assert.deepEqual(ticketCost({ symbols: ['c'] }, part, new Map([['c', ['d']]]), m, 50), { cost: 230, linesRead: 80, filesOpened: 3 });
  // no barrel, no tests: 1 file
  assert.deepEqual(ticketCost({ symbols: ['d'] }, part, noRefs, modelOf(0, []), 50), { cost: 120, linesRead: 70, filesOpened: 1 });
});

test('replayPartition by hand: eight tickets editing a, cost 190 vs 207', () => {
  const tickets = Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['a'] }));
  const r = replayPartition({ candidateId: 'c1', partitionSource: 'judge', symbols: tinySymbols, partition: tinyPartition, tickets, model: tinyModel, warn: quiet });
  assert.equal(r.heldOutTickets, 8);
  assert.equal(r.readCostChange, Math.round((190 / 207 - 1) * 10000) / 10000); // -0.2692
  assert.equal(r.detail.medianCostBefore, 207);
  assert.equal(r.detail.medianCostAfter, 190);
  assert.deepEqual(r.interval90, [r.readCostChange, r.readCostChange]); // identical tickets: zero-width interval
  // A cut of only 8% is under the 10% floor: fail.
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

test('barrel is not charged to the unsplit baseline: 1000 lines, barrel 90 -> before 1050, not 1140', () => {
  const symbols = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}`, lines: 100 }));
  const tickets = Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['f0'] }));
  const partition = [{ symbols: symbols.slice(0, 5).map((s) => s.name) }, { symbols: symbols.slice(5).map((s) => s.name) }];
  const r = replayPartition({ candidateId: 'b', partitionSource: 'judge', symbols, partition, tickets, model: { barrelLines: 90 }, warn: quiet });
  assert.equal(r.detail.medianCostBefore, 1050); // 1000 lines + 1 open (50)
  assert.equal(r.detail.medianCostAfter, 500 + 90 + 100); // part 500 + barrel 90 + 2 opens
  // an explicit before keeps the barrel by default (a merge: the files exist today)
  const m = replayPartition({ candidateId: 'b', partitionSource: 'judge', symbols, before: partition, partition: [{ symbols: symbols.map((s) => s.name) }], tickets, model: { barrelLines: 90 }, warn: quiet });
  assert.equal(m.detail.medianCostBefore, 500 + 90 + 100);
});

test('random partitions are line-size-matched: each part within +-10% of the proposal\'s part', () => {
  // 40 symbols of 5..12 lines; proposal parts of 3 symbols' worth up to many: uneven budgets
  const lines = Array.from({ length: 40 }, (_, i) => 5 + ((i * 7) % 8));
  const symbols = lines.map((l, i) => ({ name: `q${i}`, lines: l }));
  const symbolLines = new Map(symbols.map((s) => [s.name, s.lines]));
  const budgets = [60, 120, 40, 40]; // sums to 260 = total lines? check below
  const total = lines.reduce((a, b) => a + b, 0);
  budgets[3] = total - 220;
  const rand = mulberry32(5);
  for (let k = 0; k < 50; k++) {
    const rl = randomLayout(symbols.map((s) => s.name), budgets, symbolLines, rand);
    assert.equal(rl.partOf.size, 40);
    rl.partLines.forEach((pl, p) => {
      assert.ok(Math.abs(pl - budgets[p]) <= 0.1 * budgets[p], `part ${p}: ${pl} vs budget ${budgets[p]}`);
    });
  }
});

test('merge mode: same rule as a split (10% cut, beats random) plus a file open removed without more lines read', () => {
  // family: five 5-symbol files A..E (25 symbols of 10 lines). Proposal merges D and E.
  const sy = Array.from({ length: 25 }, (_, i) => ({ name: `m${i}`, lines: 10 }));
  const nm = sy.map((s) => s.name);
  const file = (k) => ({ symbols: nm.slice(5 * k, 5 * k + 5) });
  const before = [0, 1, 2, 3, 4].map(file);
  const partition = [file(0), file(1), file(2), { symbols: nm.slice(15) }];
  const pairs = Array.from({ length: 10 }, (_, i) => ({ id: `t/${i}`, symbols: [nm[15 + (i % 5)], nm[15 + ((i + 1) % 5)], nm[20 + ((i + 2) % 5)], nm[20 + ((i + 4) % 5)]] }));
  const base = { candidateId: 'm', partitionSource: 'judge', mode: 'merge', symbols: sy, before, partition, warn: quiet };
  const r = replayPartition({ ...base, tickets: pairs });
  // before: D and E opened = 100 lines, 2 files = 200; after: 100 lines, 1 file = 150
  assert.equal(r.detail.medianCostBefore, 200);
  assert.equal(r.detail.medianCostAfter, 150);
  assert.equal(r.readCostChange, -0.25);
  assert.equal(r.verdict, 'pass');
  assert.ok(r.randomPercentile >= 95);
  // tickets that edit only D: the merge adds lines (100 vs 50): fail
  const onlyY = pairs.map((t) => ({ ...t, symbols: [t.symbols[0]] }));
  assert.equal(replayPartition({ ...base, tickets: onlyY }).verdict, 'fail');
  // a merge that cuts nothing fails the 10% floor even though it removes an open
  const warns = [];
  const one = replayPartition({ ...base, before: [file(0), file(1), file(2), file(3), file(4)], partition: [{ symbols: nm }], tickets: pairs, warn: (m) => warns.push(m) });
  assert.equal(one.verdict, 'fail'); // nothing to beat: a one-part layout is its own random alternative
  assert.ok(warns.some((w) => w.includes('one part')));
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

test('helpers: median, nearest-rank percentile, config keys', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentileNearestRank(Array.from({ length: 200 }, (_, i) => i + 1), 95), 190);
  assert.deepEqual([...CONFIG_KEYS].sort(), Object.keys(CFG).sort());
});

test('config is required: a missing key is an ActionableError naming it, no silent default', () => {
  const input = { candidateId: 'c', partitionSource: 'x', symbols: tinySymbols, partition: tinyPartition, tickets: [], warn: quiet };
  assert.throws(() => replayPartition0(input), (e) => e.name === 'ActionableError' && /missing openChargeLines/.test(e.message));
  const { seed, ...rest } = CFG;
  assert.throws(() => replayPartition0({ ...input, config: rest }), /missing seed/);
});
