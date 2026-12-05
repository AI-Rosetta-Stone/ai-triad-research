// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: tests of windows, tickets and per-ticket outcomes (family sums, P vs P_events, S2, straddlers, controls) on synthetic commits.
// Run: node --test operations/devops/cohesion/lib/study-stats/tickets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS, dateMinusDays, exclusionShares, familyCommits, formTickets, makeIndex, makeWindows, preSlope, recoveryStats, regionOf, selectControls, topQuartileCut,
} from './tickets.mjs';

const W = makeWindows('2026-07-22', '-04:00');
const day = (n) => W.preEnd + n * DAY_MS + 3600000; // n days after the split day (negative = before)
let k = 0;
const commit = (over) => ({ sha: `s${++k}`, ms: day(-10), files: ['a.ts'], subject: 'feat: x', body: '', tickets: ['t/1'], excluded: null, ...over });
const FILES = new Set(['a.ts', 'b.ts', 'c.ts']);
const run = (commits, numstat = new Map()) => formTickets(familyCommits(makeIndex(commits), FILES), { windows: W, numstat, fileSet: FILES, cutoffMs: Date.parse('2026-12-04T12:55:55Z') });

test('windows: 120 days pre, split day plus 7 days settling excluded, 120 days post; date arithmetic', () => {
  assert.equal(W.preEnd - W.preStart, 120 * DAY_MS);
  assert.equal(W.settleEnd - W.preEnd, 8 * DAY_MS);
  assert.equal(W.postEnd - W.postStart, 120 * DAY_MS);
  assert.equal(regionOf(day(-1), W), 'pre');
  assert.equal(regionOf(day(0), W), 'settle');
  assert.equal(regionOf(day(7), W), 'settle');
  assert.equal(regionOf(day(8), W), 'post');
  assert.equal(regionOf(day(130), W), null);
  assert.equal(dateMinusDays('2026-07-22', 130), '2026-03-14');
});

test('a ticket is one observation whatever the number of family files; outcomes are family sums', () => {
  const cs = [
    commit({ ms: day(-20), files: ['a.ts', 'b.ts', 'c.ts', 'other.ts'] }),
    commit({ ms: day(-19), files: ['b.ts'] }),
    commit({ ms: day(-15), files: ['elsewhere.ts'] }), // not in the family
  ];
  const ns = new Map([[cs[0].sha, new Map([['a.ts', 3], ['b.ts', 4], ['other.ts', 100]])], [cs[1].sha, new Map([['b.ts', 5]])]]);
  const { tickets } = run(cs, ns);
  assert.equal(tickets.pre.length, 1);
  const t = tickets.pre[0];
  assert.equal(t.P, 2);
  assert.equal(t.S1, 3 + 4 + 5, 'lines of family files only');
  assert.deepEqual(t.files, ['a.ts', 'b.ts', 'c.ts']);
});

test('P counts commits, P_events counts landing events (recovered PR = one event, squash or direct commit = one)', () => {
  const cs = [
    commit({ ms: day(10), viaPr: 7 }), commit({ ms: day(10) + 1000, viaPr: 7 }), commit({ ms: day(11), viaPr: 7 }), // three commits in one PR
    commit({ ms: day(12), tickets: ['t/1'] }), // a direct commit
  ];
  const { tickets } = run(cs);
  assert.equal(tickets.post[0].P, 4);
  assert.equal(tickets.post[0].Pevents, 2);
  // the same two landings without branch-internal iteration give the same P_events
  const { tickets: t2 } = run([commit({ ms: day(10), viaPr: 7 }), commit({ ms: day(12) })]);
  assert.equal(t2.post[0].Pevents, 2);
  assert.equal(t2.post[0].P, 2);
});

test('excluded commits never count; straddlers and settling-only tickets are dropped and counted', () => {
  const { tickets, dropped } = run([
    commit({ tickets: ['t/1'], ms: day(-30) }), commit({ tickets: ['t/1'], ms: day(20) }), // straddler
    commit({ tickets: ['t/2'], ms: day(2) }), // settling only
    commit({ tickets: ['t/3'], ms: day(-5), excluded: 'docs_only' }),
    commit({ tickets: ['t/4'], ms: day(-6) }),
  ]);
  assert.deepEqual(tickets.pre.map((t) => t.ticket), ['t/4']);
  assert.equal(tickets.post.length, 0);
  assert.equal(dropped.straddlers, 1);
  assert.equal(dropped.settleOnly, 1);
});

test('S2: fix-up commits within 14 days after the last commit (subject starts fix, or names the ticket again), not the ticket\'s own, and censoring', () => {
  const own = commit({ tickets: ['t/9'], ms: day(20) });
  const fix = commit({ tickets: ['t/50'], ms: day(25), subject: 'fix: typo' });
  const again = commit({ tickets: ['t/9', 't/10'], ms: day(26), excluded: 'multi_ticket' });
  const late = commit({ tickets: ['t/51'], ms: day(40), subject: 'fix: much later' });
  const other = commit({ tickets: ['t/52'], ms: day(22), subject: 'feat: unrelated' });
  const { tickets } = run([own, fix, again, late, other]);
  const t = tickets.post.find((x) => x.ticket === 't/9');
  assert.equal(t.S2, 2);
  assert.equal(t.s2Censored, false);
  const near = commit({ tickets: ['t/60'], ms: Date.parse('2026-11-30T00:00:00Z') });
  const wide = formTickets(familyCommits(makeIndex([near]), FILES), { windows: makeWindows('2026-07-27', '-04:00'), numstat: new Map(), fileSet: FILES, cutoffMs: Date.parse('2026-12-04T12:55:55Z') });
  assert.equal(wide.tickets.post[0].s2Censored, true, 'last commit within 14 days of the cut-off');
});

test('exclusion shares, recovered-commit stats, boundary crossings and the pre-trend slope', () => {
  const cs = [commit({ ms: day(-3) }), commit({ ms: day(-4), excluded: 'too_many_files' }), commit({ ms: day(-2), viaPr: 5, landedMs: day(3) })];
  const ex = exclusionShares(cs, W);
  assert.equal(ex.pre.commits, 3);
  assert.equal(ex.pre.share, 1 / 3);
  assert.deepEqual(ex.pre.byReason, { too_many_files: 1 });
  const dropped = [{ sha: 'd1', ms: day(-2), files: ['a.ts'], viaPr: 5, landedMs: day(3), reason: 'no_ticket' }];
  const rs = recoveryStats(cs, dropped, W, { split: W.preEnd });
  assert.equal(rs.pre.recoveredCounted, 1);
  assert.equal(rs.pre.recoveredDropped, 1);
  assert.equal(rs.pre.ticketlessShare, 1 / 2);
  assert.equal(rs.crossing.split.count, 2, 'both authored before the split day and landed after it');
  assert.deepEqual(rs.crossing.split.countedInWindow, { pre: 2 });
  const mk = (ms) => ({ commitMs: [ms] });
  // 3 commits in the first half, 1 in the second half: slope negative
  const s = preSlope([mk(day(-110)), mk(day(-100)), mk(day(-90)), mk(day(-10))], W);
  assert.ok(s < 0);
});

test('controls: three nearest top-quartile candidates, reuse cap 2, fill-up flagged, target excluded', () => {
  const mkc = (name, lines, tpw, topQuartile = true) => ({ name, lines, ticketsPerWeek: tpw, topQuartile });
  const pool = [mkc('a', 1000, 5), mkc('b', 1100, 5), mkc('c', 900, 5), mkc('d', 5000, 5), mkc('e', 1000, 5, false)];
  const used = new Map();
  const t = { name: 'T', lines: 1000, ticketsPerWeek: 5 };
  const first = selectControls(t, pool, { n: 3, reuseCap: 2, used });
  assert.deepEqual(first.map((c) => c.name).sort(), ['a', 'b', 'c']);
  for (const c of first) used.set(c.name, (used.get(c.name) ?? 0) + 1);
  for (const c of first) used.set(c.name, (used.get(c.name) ?? 0) + 1);
  const next = selectControls(t, pool, { n: 3, reuseCap: 2, used });
  assert.deepEqual(next.map((c) => c.name), ['d', 'e'], 'a, b, c are used twice; the next nearest take over, the non-quartile one flagged');
  assert.equal(next.find((c) => c.name === 'e').notTopQuartile, true);
  assert.equal(selectControls({ ...t, name: 'a' }, pool, { n: 3 }).some((c) => c.name === 'a'), false);
  assert.equal(topQuartileCut([1, 2, 3, 4, 5, 6, 7, 8]), 6);
});

test('straddlers are counted per window they touch', () => {
  const { dropped } = run([
    commit({ tickets: ['t/1'], ms: day(-30) }), commit({ tickets: ['t/1'], ms: day(20) }), // pre + post
    commit({ tickets: ['t/2'], ms: day(-3) }), commit({ tickets: ['t/2'], ms: day(2) }), // pre + settling
  ]);
  assert.equal(dropped.straddlers, 2);
  assert.deepEqual(dropped.straddlersByWindow, { pre: 2, settle: 1, post: 1 });
});
