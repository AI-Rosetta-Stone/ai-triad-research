// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/656: the batching monitor (tickets per PR). No PR-count threshold anywhere (TL p/9#630), the
// alerts (single-ticket non-incident merges today; a 7-day median under 6, the PI's t/1021 target), the TL-only message, and
// the dry-run default. Run: node --test operations/devops/pr-budget-report.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, formatText, formatTrains, isolationReason, SMALL_LINES, changedLines, formatSummary, pairing, openTrainAreas, planMessages, run, ticketsOf, trainAreaOf, vehicleOf, withBodies } from './pr-budget-report.mjs';

const TODAY = '2026-11-26';
const NOW = `${TODAY}T18:00:00Z`;
let n = 1000;
const table = (tickets) => ['| Ticket | Owner |', '|---|---|', ...tickets.map((t) => `| ${t} | A |`)].join('\n');
const mk = (over = {}) => ({ number: ++n, title: `pr ${n}`, body: '', createdAt: `${TODAY}T01:00:00Z`, mergedAt: `${TODAY}T10:00:00Z`, headRefName: `fix/x-${n}`, state: 'MERGED', author: 'jpsnover', ...over });
const quiet = { log: () => {}, warn: () => {} };
// t/2737: the stalled/owed sources, injected so the older tests never reach the ticket-nudge interface.
const STALL_STUB = async () => ({ stalled: { ok: true, count: 0, snapshotAt: Date.parse(NOW) }, owed: { ok: true, snapshotAt: Date.parse(NOW), items: [], unreadable: [] } });

test('ticketsOf: the body table wins; else the t/<N> refs in title and branch', () => {
  assert.deepEqual(ticketsOf(mk({ body: table(['t/1', 't/2', 't/2', 't/3']) })), ['t/1', 't/2', 't/3']);
  assert.deepEqual(ticketsOf(mk({ title: 'fix(t/77): x', headRefName: 'feat/t77-x' })), ['t/77']);
  assert.deepEqual(ticketsOf(mk({ title: 'x', headRefName: 'fix/t12-y' })), ['t/12']);
  assert.deepEqual(ticketsOf(mk({ title: 'no ticket', headRefName: 'misc/x' })), []);
});

test('vehicleOf: Dependabot, automated, incident, train, feature, other', () => {
  assert.equal(vehicleOf(mk({ author: 'app/dependabot' })), 'dependabot');
  assert.equal(vehicleOf(mk({ headRefName: 'docker/base-repin-x' })), 'automated');
  assert.equal(vehicleOf(mk({ headRefName: 'incident/t650-x' })), 'incident');
  assert.equal(vehicleOf(mk({ headRefName: 'train/devops-20261126' })), 'train');
  assert.equal(vehicleOf(mk({ headRefName: 'feat/t9-x' })), 'feature');
  assert.equal(vehicleOf(mk({ headRefName: 'fix/x' })), 'other');
});

const files = (lines, extra = []) => ({ changedFiles: 1 + extra.length, files: [{ path: 'a.mjs', additions: lines, deletions: 0 }, ...extra] });
const landedPr = (tickets, lines, over = {}) => mk({ headRefName: 'train/devops-20261126', body: table(tickets), ...files(lines), ...over });

test('changedLines: generated files and lockfiles are left out; 400 is not small', () => {
  const gen = [{ path: 'x/y.generated.ts', additions: 900, deletions: 0 }, { path: 'pnpm-lock.yaml', additions: 900, deletions: 9 }];
  assert.equal(changedLines(mk(files(10, gen))), 10);
  assert.equal(pairing([{ pr: mk(files(399)), tickets: ['t/1', 't/2'] }]).small, 2);
  assert.equal(pairing([{ pr: mk(files(SMALL_LINES)), tickets: ['t/1', 't/2'] }]).small, 0);
});

test('changedLines: unknown, never guessed: no file list, a bad count, or a cut list still under the limit', () => {
  assert.equal(changedLines(mk()), null);
  assert.equal(changedLines(mk({ changedFiles: 1, files: [{ path: 'a', additions: null, deletions: 0 }] })), null);
  assert.equal(changedLines(mk({ changedFiles: 101, files: [{ path: 'a', additions: 5, deletions: 0 }] })), null);
  assert.equal(changedLines(mk({ changedFiles: 101, files: [{ path: 'a', additions: 500, deletions: 0 }] })), 500);
  assert.deepEqual(pairing([{ pr: mk({ number: 7 }), tickets: ['t/1'] }]).unknown, [7]);
});

test('analyze: the share of small tickets that land paired, today, 7 days and the 7 before; exempt PRs are not counted', () => {
  const past = (d, tickets, lines) => landedPr(tickets, lines, { createdAt: `2026-11-${d}T01:00:00Z`, mergedAt: `2026-11-${d}T10:00:00Z` });
  const prs = [
    landedPr(['t/1', 't/2'], 100), landedPr(['t/3'], 100), landedPr(['t/4'], 900),
    mk({ author: 'app/dependabot', headRefName: 'dependabot/npm/x', ...files(3) }),
    mk({ headRefName: 'incident/t650-x', title: 't/650', ...files(3) }),
    past('22', ['t/5', 't/6', 't/7'], 50),
    past('15', ['t/8'], 50), past('16', ['t/9'], 50),
  ];
  const r = analyze(prs, NOW);
  assert.deepEqual([r.day.paired, r.day.small], [2, 3]);
  assert.deepEqual([r.week.paired, r.week.small], [5, 6]);
  assert.deepEqual([r.prevWeek.paired, r.prevWeek.small], [0, 2]);
  assert.match(formatSummary(r), /today 67% \(2\/3\); last 7 days 83% \(5\/6\)\./);
  assert.match(formatSummary(r), /Trend: \+83 points against the 7 days before \(0% \(0\/2\)\)/);
});

test('the sent message is about 10 lines however many PRs merged, names the detail file, and the file holds the lists', async () => {
  const prs = Array.from({ length: 104 }, (_, i) => landedPr([`t/${i + 1}`], 10));
  const written = []; const sent = [];
  await run({ repo: 'o/r', json: false, send: true, sender: 's', tl: 'tl-id', out: 'C:/x/detail.txt' }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), writeOut: (p, text) => written.push([p, text]), appRun: async (a, c, args) => { sent.push(args.body); }, ...quiet });
  assert.ok(sent[0].split('\n').length <= 11, sent[0]);
  assert.match(sent[0], /Per-PR and per-close lists: C:\/x\/detail\.txt/);
  assert.doesNotMatch(sent[0], /#\d+ \[train\]/);
  assert.equal(written[0][0], 'C:/x/detail.txt');
  assert.equal(written[0][1].split('\n').filter((l) => /^  #\d+ \[train\]/.test(l)).length, 104);
});

test('a detail file that cannot be written is a WARN, and the message still goes out without a path', async () => {
  const warns = []; const sent = [];
  await run({ repo: 'o/r', json: false, send: true, sender: 's', tl: 'tl-id', out: 'C:/x/detail.txt' }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [], calls: 1 }), writeOut: () => { throw new Error('disk full'); }, appRun: async (a, c, args) => { sent.push(args.body); }, log: () => {}, warn: (w) => warns.push(w) });
  assert.match(warns.join('\n'), /could not write the detail file C:\/x\/detail\.txt \(disk full\)/);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /detail\.txt/);
});

test('TL p/9#638: every feature PR merged today is named with its tickets, so a padded table can be spot-checked', () => {
  const f = mk({ headRefName: 'feat/t9-x', body: table(['t/1', 't/2', 't/3']) });
  const r = analyze([f, mk({ headRefName: 'train/devops-20261126', body: table(['t/4', 't/5', 't/6']) })], NOW);
  assert.deepEqual(r.featureMerges.map((x) => x.pr.number), [f.number]);
  assert.match(formatText(r), new RegExp(`Feature PRs merged today[^\\n]*\\(1\\):\\n  #${f.number}: 3 ticket\\(s\\) \\(t/1, t/2, t/3\\)`));
});

test('no PR-count threshold: 60 PRs opened today raise nothing about the count', () => {
  const prs = Array.from({ length: 60 }, () => landedPr(['t/1', 't/2'], 10));
  const r = analyze(prs, NOW);
  assert.equal(r.openedToday, 60);
  assert.doesNotMatch(formatText(r), /budget|refused|over\b|alert/i);
});

test('messages: exactly one, to the TL; never to the sender or human; dry-run sends nothing', async () => {
  const prs = [mk({ title: 'fix(t/9): x', headRefName: 'fix/t9-x' })];
  const r = analyze(prs, NOW);
  assert.deepEqual(planMessages(r, { tl: 'tl-id' }).map((m) => m.to), ['tl-id']);
  const sent = [];
  const out = await run({ repo: 'o/r', json: false, send: true, sender: 's', tl: 'tl-id' }, { writeOut: () => {}, now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), appRun: async (app, cmd, args) => { sent.push(args.to); return {}; }, ...quiet });
  assert.deepEqual(sent, ['tl-id']); assert.equal(out.failed.length, 0);
  const self = [];
  await run({ repo: 'o/r', json: false, send: true, sender: 'tl-id', tl: 'tl-id' }, { writeOut: () => {}, now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), appRun: async (a, c, args) => { self.push(args.to); }, ...quiet });
  assert.deepEqual(self, []);
  const dry = [];
  await run({ repo: 'o/r', json: true, send: false, tl: 'tl-id' }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), appRun: async (...a) => { dry.push(a); }, ...quiet });
  assert.equal(dry.length, 0);
});

// ── t/889 (TL ruling p/9#951): one open train per area at a time ──
const open = (branch, over = {}) => mk({ headRefName: branch, state: 'OPEN', mergedAt: null, ...over });
const bodies = (map) => (num) => { if (!(num in map)) throw new Error(`no body for #${num}`); return map[num]; };

test('t/889 trainAreaOf: the <area> of train/<area>-YYYYMMDD[x]; nothing else is a train area', () => {
  assert.equal(trainAreaOf('train/devops-20261130'), 'devops');
  assert.equal(trainAreaOf('train/renderer-20261130b'), 'renderer');
  for (const b of ['incident/t876-merge-group-scope', 'docs/weekly-2026-53', 'feat/t9-x', 'train/devops-2026113', 'train/nope-20261130', 'wip/train/devops-20261130', '', null]) assert.equal(trainAreaOf(b), null, String(b));
});

test('t/889 isolationReason: an `Isolation: <why>` line with a real reason; a bare marker or a placeholder is not one', () => {
  assert.equal(isolationReason('Tier: T2\nIsolation: deploys alone, signs every prod user out once\n'), 'deploys alone, signs every prod user out once');
  // line start with optional leading whitespace and tabs; a short reason is still a reason; any later line works
  assert.equal(isolationReason('  Isolation:   needs its own deploy window (t/669)'), 'needs its own deploy window (t/669)');
  assert.equal(isolationReason('\tIsolation: T2 deploy'), 'T2 deploy');
  assert.equal(isolationReason('Summary\n\nTier: T2\n   Isolation:signs prod users out once\nmore text'), 'signs prod users out once');
  assert.equal(isolationReason('line one\r\nIsolation: windows line endings\r\n'), 'windows line endings');
  // NOT a marker: empty reason, the doc's own placeholder, no colon, a mid-sentence mention, a quote or list prefix, another word, another case
  for (const b of ['', null, 'Isolation:', 'Isolation:   \n', 'Isolation: <why>', 'Isolation deploys alone', 'no marker here',
    'The Isolation: word inside a sentence is not a line start', '> Isolation: quoted reason', '- Isolation: a bullet reason', 'Non-Isolation: x', 'isolation: lower case', 'ISOLATION: upper case']) {
    assert.equal(isolationReason(b), null, String(b));
  }
});

test('t/1438: a devops train already in the merge queue is closed to additions, so the next devops train is not a second open one', () => {
  const queued = open('train/devops-20261201', { queued: true });
  const next = open('train/devops-20261202');
  assert.deepEqual(openTrainAreas([queued, next], () => { throw new Error('no body should be read'); }).flagged, []);
  // the failing arm: neither queued (or queued: false) is still two open trains
  const both = openTrainAreas([open('train/devops-20261201', { queued: false }), next], bodies({ [n - 1]: '', [n]: '' }));
  assert.deepEqual(both.flagged.map((a) => a.area), ['devops']);
  // two queued trains and none open: nothing to flag
  assert.deepEqual(openTrainAreas([queued, open('train/devops-20261203', { queued: true })], () => '').flagged, []);
});

test('t/889: two open devops trains are flagged; one devops plus one renderer is not', () => {
  const two = openTrainAreas([open('train/devops-20261201'), open('train/devops-20261202')], bodies({ [n - 1]: '', [n]: '' }));
  assert.deepEqual(two.flagged.map((a) => a.area), ['devops']);
  assert.equal(two.flagged[0].counted, 2);
  const mixed = openTrainAreas([open('train/devops-20261201'), open('train/renderer-20261201')], () => { throw new Error('no body should be read'); });
  assert.deepEqual(mixed.areas, []);
  assert.deepEqual(mixed.flagged, []);
});

test('t/889: a letter-suffixed train (-20261130b) counts as a SECOND train in the same area (doc: "counts as a second train"), and the suffix train alone is one train', () => {
  const base = open('train/renderer-20261130'); const suffixed = open('train/renderer-20261130b');
  const two = openTrainAreas([base, suffixed], () => '');
  assert.deepEqual(two.flagged.map((x) => [x.area, x.counted, x.trains.length]), [['renderer', 2, 2]], 'the base train plus its suffixed twin are two trains');
  assert.deepEqual(two.flagged[0].trains.map((t) => t.branch), ['train/renderer-20261130', 'train/renderer-20261130b']);
  const a = open('train/renderer-20261130'); const b = open('train/renderer-20261130b'); const c = open('train/renderer-20261130c');
  const r = openTrainAreas([a, b, c], bodies({ [a.number]: '', [b.number]: '', [c.number]: '' }));
  assert.deepEqual(r.flagged.map((x) => [x.area, x.counted]), [['renderer', 3]]);
  assert.deepEqual(openTrainAreas([b], () => '').flagged, []);
});

test('t/889: incident/* is ignored, and so are merged and closed trains, Dependabot and a non-train feature PR', () => {
  const prs = [open('incident/t876-a'), open('incident/t877-b'), open('train/devops-20261201'), mk({ headRefName: 'train/devops-20261130', state: 'MERGED' }),
    mk({ headRefName: 'train/devops-20261129', state: 'CLOSED', mergedAt: null }), open('feat/t5-x'), open('train/devops-20261202', { author: 'app/dependabot' })];
  const r = openTrainAreas(prs, () => { throw new Error('no body should be read'); });
  assert.deepEqual(r.areas, []);
});

test('t/889: an Isolation-marked second train is shown but not counted; two unmarked are flagged; two marked are not', () => {
  const a = open('train/devops-20261201'); const b = open('train/devops-20261202');
  const marked = openTrainAreas([a, b], bodies({ [a.number]: 'Tier: T2', [b.number]: 'Tier: T2\nIsolation: deploys alone, signs every prod user out once' }));
  assert.deepEqual(marked.flagged, [], 'one counted, one isolated');
  assert.equal(marked.areas[0].trains.find((t) => t.number === b.number).isolation, 'deploys alone, signs every prod user out once');
  assert.equal(marked.areas[0].counted, 1);
  const placeholder = openTrainAreas([a, b], bodies({ [a.number]: '', [b.number]: 'Isolation: <why>' }));
  assert.equal(placeholder.flagged.length, 1, 'a placeholder is not a reason');
  const midSentence = openTrainAreas([a, b], bodies({ [a.number]: '', [b.number]: 'This train needs Isolation: it must deploy alone' }));
  assert.equal(midSentence.flagged.length, 1, 'a mid-sentence mention is not the marker line');
  const indented = openTrainAreas([a, b], bodies({ [a.number]: '', [b.number]: 'Tier: T2\n    Isolation: must deploy alone' }));
  assert.deepEqual(indented.flagged, [], 'a line with leading whitespace is the marker');
  const bothMarked = openTrainAreas([a, b], bodies({ [a.number]: 'Isolation: T2 deploys in isolation (t/669)', [b.number]: 'Isolation: T2 deploys in isolation (t/670)' }));
  assert.deepEqual(bothMarked.flagged, []);
});

test('t/889: a body that cannot be read counts as no isolation reason and says so', () => {
  const a = open('train/server-20261201'); const b = open('train/server-20261202');
  const r = openTrainAreas([a, b], bodies({ [a.number]: '' }));   // b's body throws
  assert.equal(r.flagged.length, 1);
  assert.equal(r.flagged[0].trains.find((t) => t.number === b.number).unreadable, true);
  assert.match(formatTrains(r).join('\n'), /\[body unreadable: counted\]/);
});

test('t/889: formatText carries the Train alert only when an area is flagged; report only (no throw, no exit change)', async () => {
  const a = open('train/devops-20261201'); const b = open('train/devops-20261202');
  const prs = [a, b, mk({ headRefName: 'train/server-20261126', body: table(['t/1', 't/2', 't/3']) })];
  const logs = [];
  const out = await run({ repo: 'o/r', json: false, send: false, tl: 'tl-id' }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), readBody: () => '', log: (l) => logs.push(l), warn: () => {} });
  const text = logs.join('\n');
  assert.match(text, /\*\*Train alert\*\* \(t\/889, TL ruling p\/9#951: one open train per area\):\n- devops: 2 open trains counted \(2 open\)\n  #\d+ train\/devops-20261201\n  #\d+ train\/devops-20261202/);
  assert.equal(out.report.openTrains.flagged.length, 1);
  assert.equal(out.report.githubCalls.bodyReads, 2, 'bodies read only for the area with 2+ open trains');
  assert.deepEqual(out.failed, []);
  const none = [];
  await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [a, mk()], calls: 1 }), readBody: () => { throw new Error('unused'); }, log: (l) => none.push(l), warn: () => {} });
  assert.doesNotMatch(none.join('\n'), /Train alert/);
});

test('t/889: the TL message (--send) includes the Train alert, and the JSON output carries openTrains', async () => {
  const a = open('train/devops-20261201'); const b = open('train/devops-20261202');
  const prs = [a, b];
  const sent = [];
  await run({ repo: 'o/r', json: false, send: true, sender: 's', tl: 'tl-id' }, { writeOut: () => {}, now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), readBody: () => '', appRun: async (app, cmd, args) => { sent.push(args); return {}; }, ...quiet });
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /\*\*Train alert\*\*/);
  const j = [];
  await run({ repo: 'o/r', json: true, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), readBody: () => '', log: (l) => j.push(l), warn: () => {} });
  assert.equal(JSON.parse(j.join('\n')).openTrains.flagged[0].area, 'devops');
});

// ── t/1094: landings per close ─────────────────────────────────────────────────────────────────────────────────────────────────
import { formatLandings, landingsPerClose } from './pr-budget-report.mjs';

const landed = (branch, mergedAt, over = {}) => mk({ headRefName: branch, mergedAt, createdAt: '2026-11-20T01:00:00Z', ...over });
// 2026-11-25 (EST): the 01:00-13:00 window is 06:00Z-18:00Z; the 13:00-01:00 window runs 18:00Z to 06:00Z the next day.
const byArea = (l, a) => l.areas.find((x) => x.area === a);

test('t/1094 landingsPerClose: 3 same-area merges in one window and 1 in another give 2 windows, max 3, mean 2.0; another area is separate', () => {
  const prs = [
    landed('train/devops-20261125', '2026-11-25T07:00:00Z'), landed('train/devops-20261125b', '2026-11-25T08:00:00Z'), landed('train/devops-20261125c', '2026-11-25T09:00:00Z'),
    landed('train/devops-20261125d', '2026-11-25T20:00:00Z'),
    landed('train/renderer-20261125', '2026-11-25T07:30:00Z'),
    landed('fix/not-a-train', '2026-11-25T07:40:00Z'), landed('docs/weekly-2026-48', '2026-11-25T07:41:00Z'),
  ];
  const l = landingsPerClose(prs, NOW);
  assert.deepEqual(l.areas.map((a) => a.area), ['devops', 'renderer'], 'only area trains, sorted');
  const d = byArea(l, 'devops');
  assert.equal(d.windows, 2); assert.equal(d.max, 3); assert.equal(d.mean, 2);
  assert.equal(d.multi.length, 1, 'only the 3-landing window is highlighted'); assert.equal(d.multi[0].prs.length, 3);
  const r = byArea(l, 'renderer');
  assert.deepEqual([r.windows, r.max, r.mean, r.multi.length], [1, 1, 1, 0], 'a different area is separate');
  const lines = formatLandings(l);
  assert.ok(lines.includes('landings per close, devops: 2 windows, max 3, mean 2.0'));
  assert.ok(lines.includes('landings per close, renderer: 1 windows, max 1, mean 1.0'));
  assert.ok(lines.some((x) => /^  ! .*: 3 landings \(#\d+, #\d+, #\d+\)$/.test(x)), 'the multi-landing window is highlighted');
});

test('t/1094 landingsPerClose: the 13:00 EST boundary splits (12:59 vs 13:01), zone-aware in summer too, and PRs outside the report window are not counted', () => {
  const split = landingsPerClose([landed('train/server-20261124', '2026-11-24T17:59:00Z'), landed('train/server-20261124b', '2026-11-24T18:01:00Z')], NOW);
  assert.deepEqual([byArea(split, 'server').windows, byArea(split, 'server').max], [2, 1], '12:59 EST and 13:01 EST are different closes');
  const same = landingsPerClose([landed('train/server-20261124', '2026-11-24T18:01:00Z'), landed('train/server-20261124b', '2026-11-24T23:00:00Z')], NOW);
  assert.deepEqual([byArea(same, 'server').windows, byArea(same, 'server').max], [1, 2]);
  // Summer: EDT, the close is 17:00Z, so 17:30Z is already the next window from 16:30Z.
  const summerNow = '2026-07-10T20:00:00Z';
  const summer = landingsPerClose([landed('train/debate-20260710', '2026-07-10T16:30:00Z'), landed('train/debate-20260710b', '2026-07-10T17:30:00Z')], summerNow);
  assert.deepEqual([byArea(summer, 'debate').windows, byArea(summer, 'debate').max], [2, 1], 'EDT closes are 05:00Z/17:00Z, not the winter 06:00Z/18:00Z');
  const old = landingsPerClose([landed('train/devops-20261101', '2026-11-01T07:00:00Z')], NOW);
  assert.deepEqual(old.areas, [], 'older than the 7-day report window');
});

test('t/1094 landingsPerClose: security trains with a Security-fix: line are counted but marked exempt; bodies are read only for security PRs in a multi-landing window', () => {
  const a = landed('train/security-20261125', '2026-11-25T07:00:00Z'); const b = landed('train/security-20261125b', '2026-11-25T08:00:00Z');
  const lone = landed('train/security-20261124', '2026-11-24T08:00:00Z'); const dev1 = landed('train/devops-20261125', '2026-11-25T07:00:00Z'); const dev2 = landed('train/devops-20261125b', '2026-11-25T08:00:00Z');
  const read = [];
  const bodyOf = (num) => { read.push(num); return num === a.number ? 'Tier: T1\nSecurity-fix: CVE-2026-1' : 'plain'; };
  const l = landingsPerClose([a, b, lone, dev1, dev2], NOW, { bodyOf });
  const sec = byArea(l, 'security');
  assert.equal(sec.max, 2, 'both are counted');
  assert.deepEqual(sec.multi[0].prs.map((x) => x.exempt), [true, false], 'the one with the Security-fix: line is marked exempt');
  assert.deepEqual(read.sort(), [a.number, b.number].sort(), 'no body read for devops or for the single-landing security window');
  assert.match(formatLandings(l).join('\n'), /#\d+ \[exempt: Security-fix\]/);
  const broken = landingsPerClose([a, b], NOW, { bodyOf: () => { throw new Error('HTTP 502'); } });
  assert.equal(byArea(broken, 'security').multi[0].prs[0].unreadable, true, 'an unreadable body stays counted');
});

test('t/1094 run: the line is in the report text and JSON, with no search beyond the two reads, by creation and by merge date', async () => {
  const prs = [landed('train/devops-20261125', '2026-11-25T07:00:00Z', { body: table(['t/1']) }), landed('train/devops-20261125b', '2026-11-25T08:00:00Z', { body: table(['t/2']) })];
  const out = [];
  let searches = 0;
  const res = await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => { searches++; return { prs, calls: 1 }; }, readBody: () => '', log: (l) => out.push(l), warn: () => {} });
  assert.equal(searches, 2);
  assert.equal(res.report.githubCalls.search, 2); assert.equal(res.report.githubCalls.bodyReads, 0, 'no body read: no security PR');
  assert.match(out.join('\n'), /landings per close, devops: 1 windows, max 2, mean 2\.0/);
  const j = [];
  await run({ repo: 'o/r', json: true, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs, calls: 1 }), readBody: () => '', log: (l) => j.push(l), warn: () => {} });
  assert.equal(JSON.parse(j.join('\n')).landings.areas[0].max, 2);
  assert.match(formatLandings({ areas: [] }).join(''), /no area train merged/);
});

test('t/1865 withBodies: every merged, counted PR with no body is read; Dependabot, an unmerged PR and one that already has a body are not', () => {
  const feat = mk({ headRefName: 'feat/t1801-x', body: '' });
  const train = mk({ headRefName: 'train/devops-20261126', body: undefined });
  const inc = mk({ headRefName: 'incident/t5-x', body: undefined });
  const open = mk({ headRefName: 'feat/t7-x', body: undefined, mergedAt: null, state: 'OPEN' });
  const has = mk({ headRefName: 'feat/t8-x', body: table(['t/8']) });
  const bot = mk({ headRefName: 'dependabot/npm_and_yarn/x', body: undefined, author: 'dependabot[bot]' });
  const asked = [];
  const out = withBodies([feat, train, inc, open, has, bot], (num) => { asked.push(num); return table(['t/1', 't/2', 't/3']); });
  assert.deepEqual(asked, [feat.number, train.number, inc.number], 'the merged, counted PRs without a body');
  assert.equal(out.reads, 3); assert.deepEqual(out.unreadable, []);
  assert.equal(ticketsOf(out.prs[0]).length, 3);
  assert.equal(feat.body, '', 'the input is not mutated');
});

test('t/1865 run: a feature PR whose search result has no body counts its ticket table (3, not 1), and the body read is counted', async () => {
  const feat = mk({ headRefName: 'feat/t1801-big', title: 't/1801: big', body: '' });
  const res = await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [feat], calls: 1 }), readBody: (num) => { assert.equal(num, feat.number); return table(['t/1801', 't/1802', 't/1803']); }, ...quiet });
  assert.equal(res.report.featureMerges[0].tickets.length, 3);
  assert.equal(res.report.githubCalls.bodyReads, 1);
});

test('t/1865 run: an unreadable feature body keeps the title/branch count and is marked in the report', async () => {
  const feat = mk({ headRefName: 'feat/t1801-big', title: 't/1801: big', body: '' });
  const out = [];
  const res = await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [feat], calls: 1 }), readBody: () => { throw new Error('HTTP 502'); }, log: (l) => out.push(l), warn: () => {} });
  assert.equal(res.report.featureMerges[0].tickets.length, 1);
  assert.deepEqual(res.report.bodyUnreadable, [feat.number]);
  const text = out.join('\n');
  assert.ok(text.includes('body unreadable (left out of the paired share; tickets shown from title/branch, t/1865): #' + feat.number), text);
});

test('t/1865 run: a train-only day reads no feature body (no extra calls)', async () => {
  const t = mk({ headRefName: 'train/devops-20261126', body: table(['t/4', 't/5', 't/6']) });
  const res = await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [t], calls: 1 }), readBody: () => { throw new Error('unused'); }, ...quiet });
  assert.equal(res.report.githubCalls.bodyReads, 0);
});

test('t/1865 run: a readBody that returns null does not throw and the PR counts from its title/branch', async () => {
  const feat = mk({ headRefName: 'feat/t1801-big', title: 't/1801: big', body: '' });
  const res = await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, fetch: () => ({ prs: [feat], calls: 1 }), readBody: () => null, ...quiet });
  assert.equal(res.report.featureMerges[0].tickets.length, 1);
  assert.deepEqual(res.report.bodyUnreadable, [], 'a null body is read, not unreadable');
});

// ---------------- t/2737: the stalled/owed line ----------------

test('t/2737: the report carries the stalled/owed line, in the text and in the one TL message', async () => {
  const logs = [];
  const sources = async () => ({ stalled: { ok: true, count: 2, snapshotAt: Date.parse(NOW) }, owed: { ok: true, snapshotAt: Date.parse(NOW), unreadable: [], items: [{ name: 'Tech Lead', count: 3, oldestMs: Date.parse(NOW) - 7 * 3600000 }] } });
  const out = await run({ repo: 'o/r', json: false, send: false, tl: 'tl-id' }, { now: Date.parse(NOW), readStall: sources, fetch: () => ({ prs: [], calls: 1 }), readBody: () => '', log: (l) => logs.push(l), warn: () => {} });
  const want = 'stalled: 2 wait(s) over for more than 2 h with no update; owed: Tech Lead 3 (oldest 7h)';
  assert.ok(logs.join('\n').includes(want), logs.join('\n'));
  assert.ok(out.messages[0].body.includes(want));
});

test('t/2737: a FAILED source never prints 0 and never stops the report; a throwing reader is caught too', async () => {
  const logs = [];
  const failing = async () => ({ stalled: { ok: false, reason: 'waits.json unreadable' }, owed: { ok: false, reason: 'roster down' } });
  await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: failing, fetch: () => ({ prs: [], calls: 1 }), readBody: () => '', log: (l) => logs.push(l), warn: () => {} });
  assert.ok(logs.join('\n').includes('stalled: check failed (waits.json unreadable); owed: check failed (roster down)'));
  const logs2 = [];
  await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: async () => { throw new Error('daemon down\nstack'); }, fetch: () => ({ prs: [], calls: 1 }), readBody: () => '', log: (l) => logs2.push(l), warn: () => {} });
  const text = logs2.join('\n');
  assert.ok(text.includes('stalled: check failed (daemon down); owed: check failed (daemon down)'), text);
  assert.ok(text.includes('Batching '), 'the rest of the report is still there');
});

test('t/2737: the default reader asks only the ticket-nudge interface: stalled once with the hours, then owed {all: true} once (no roster, no per-collaborator calls)', async () => {
  const calls = [];
  const appRun = async (app, cmd, input) => {
    calls.push([app, cmd, JSON.stringify(input)]);
    if (cmd === 'stalled') return { ok: true, count: 1, snapshotAt: Date.parse(NOW), items: [] };
    return { ok: true, snapshotAt: Date.parse(NOW), count: 1, collaborators: [{ id: 'i3', name: 'Three', count: 1, oldestSince: Date.parse(NOW) - 3 * 3600000, tickets: ['t/5'] }], unreadable: [] };
  };
  const logs = [];
  await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), appRun, fetch: () => ({ prs: [], calls: 1 }), readBody: () => '', log: (l) => logs.push(l), warn: () => {} });
  assert.deepEqual(calls, [['ticket-nudge', 'stalled', '{"hours":2}'], ['ticket-nudge', 'owed', '{"all":true}']]);
  assert.ok(logs.join('\n').includes('stalled: 1 wait(s) over for more than 2 h with no update; owed: Three 1 (oldest 3h)'), logs.join('\n'));
});

// ── t/3163 (DevOps Lead review): every counted merged PR's table is read, and the windows are by MERGE date ──
const runWith = async (deps) => (await run({ repo: 'o/r', json: false, send: false }, { now: Date.parse(NOW), readStall: STALL_STUB, ...quiet, ...deps })).report;
const sized = { changedFiles: 1, files: [{ path: 'a.mjs', additions: 10, deletions: 0 }] };

test('t/3163 run: a train whose search row has no body counts its ticket table, so it is paired', async () => {
  const train = mk({ headRefName: 'train/devops-20261126', title: 'train/devops-20261126: things', body: '', ...sized });
  const r = await runWith({ fetch: () => ({ prs: [train], calls: 1 }), readBody: () => table(['t/1', 't/2']) });
  assert.deepEqual([r.day.paired, r.day.small], [2, 2]);
});

test('t/3163 run: an unreadable train body is named and left out of the share, not counted as single', async () => {
  const train = mk({ headRefName: 'train/devops-20261126', title: 't/1: x', body: '', ...sized });
  const r = await runWith({ fetch: () => ({ prs: [train], calls: 1 }), readBody: () => { throw new Error('HTTP 502'); } });
  assert.deepEqual([r.day.small, r.day.unknown, r.day.unreadable, r.bodyUnreadable], [0, [], [train.number], [train.number]]);
});

test('t/3163 run: a PR created long ago and merged today is counted, through the merged-date search', async () => {
  const old = mk({ headRefName: 'train/devops-20261001', createdAt: '2026-10-01T00:00:00Z', body: table(['t/1', 't/2']), ...sized });
  const asked = [];
  const fetch = (repo, a, b, gh, opts) => { asked.push([opts.by, new Date(a).toISOString().slice(0, 10)]); return { prs: opts.by === 'merged' ? [old] : [], calls: 1 }; };
  const r = await runWith({ fetch });
  assert.deepEqual([r.day.paired, r.day.small], [2, 2]);
  assert.deepEqual(asked, [['created', '2026-11-05'], ['merged', '2026-11-13']]);
});

test('t/3163 analyze: the two 7-day windows meet without overlap or gap', () => {
  const at = (mergedAt) => mk({ createdAt: '2026-09-01T00:00:00Z', mergedAt, headRefName: 'train/devops-x', body: table(['t/1', 't/2']), ...sized });
  const r = analyze([at('2026-11-20T00:00:00Z'), at('2026-11-19T23:59:59Z'), at('2026-11-13T00:00:00Z'), at('2026-11-12T23:59:59Z')], NOW);
  assert.deepEqual([r.week.small, r.prevWeek.small], [2, 4]);
});

test('t/3163 run: a PR merged before both windows costs no body read', async () => {
  const before = mk({ headRefName: 'train/devops-20261101', createdAt: '2026-11-08T00:00:00Z', mergedAt: '2026-11-12T23:59:59Z', body: '' });
  const r = await runWith({ fetch: () => ({ prs: [before], calls: 1 }), readBody: () => { throw new Error('must not be read'); } });
  assert.deepEqual([r.githubCalls.bodyReads, r.bodyUnreadable], [0, []]);
});

test('t/3163: an incomplete previous week is said so, with the reason, and the detail names the PRs', () => {
  const past = (d, over) => mk({ createdAt: `2026-11-${d}T01:00:00Z`, mergedAt: `2026-11-${d}T10:00:00Z`, headRefName: 'train/devops-x', body: table(['t/1', 't/2']), ...sized, ...over });
  const complete = [past('25'), past('15')];
  assert.doesNotMatch(formatText(analyze(complete, NOW)), /incomplete|left out/i);
  const noSize = past('16', { files: undefined });
  const noBody = past('17', { bodyUnreadable: true });
  const r = analyze([...complete, noSize, noBody], NOW);
  const summary = formatSummary(r);
  assert.match(summary, /\(100% \(2\/2\)\), on incomplete figures\./);
  assert.match(summary, /Incomplete, PRs left out: 7 days before: 1 of unknown size, 1 with an unreadable body\./);
  assert.doesNotMatch(summary, /last 7 days: 1/);
  const detail = formatText(r);
  assert.match(detail, new RegExp(`left out of 7 days before, unknown size: #${noSize.number}`));
  assert.match(detail, new RegExp(`left out of 7 days before, unreadable body: #${noBody.number}`));
});
