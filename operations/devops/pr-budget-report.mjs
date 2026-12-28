#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/656 (t/655, PI 2026-11-25; replaces t/564's budget report): a BATCHING MONITOR, not a gate.
// The PI's goal (D-259, t/3038; it replaced the median of 6 tickets per PR) is 2 or 3 small tickets per PR and under 400 changed lines,
// so the report measures the share of small tickets that land paired, with no PR-count threshold anywhere (TL p/9#630).
// A SMALL ticket is one that landed in a PR under SMALL_LINES changed lines (additions + deletions, generated files and lockfiles not
// counted); it is PAIRED when that PR carried 2 or more tickets. Dependabot, automated and incident PRs are not counted.
// The sent message is short (about 10 lines); the per-PR and per-close lists go to the report's own output file, whose path it gives.
//   - each PR merged today (UTC): its landing vehicle and its tickets (the body's ticket table, else
//     the t/<N> refs in its title and branch);
//   - the paired share today, over the last 7 days and over the 7 days before them;
//   - PRs opened and merged today, for context only (no threshold).
// t/889 (TL ruling p/9#951): ONE open train per area at a time (train/<area>-YYYYMMDD, tickets added until it closes). The report also groups the OPEN
// train PRs (those NOT in the merge queue: autoMergeRequest set means closed to additions, t/1438) by area (a trailing letter suffix such as 20261130b is the same area) and names every area with 2 or more, as a **Train alert** in the same
// message. A train whose PR body has an `Isolation: <why>` line is shown but not counted (a T2 change that must deploy in isolation says so there).
// incident/* is exempt. REPORT ONLY: nothing is blocked (the PR count is monitored, not gated).
// Not measured yet: time from ticket-done to landed (needs the tickets' Done timestamps; t/656 follow-up).
// Read-only on GitHub. DRY-RUN BY DEFAULT. With `--send --sender <id> --tl <id>` it sends ONE message,
// to the Tech Lead; no PR owner is pinged, and nothing is ever refused. A failed send is a WARN.
//
// Usage: node operations/devops/pr-budget-report.mjs [--json] [--repo owner/name]
//          [--daemon http://127.0.0.1:7420] [--send --sender <collaborator id> --tl <collaborator id>] [--out <file>]
// --out writes the detail file without sending; --send always writes it (default: %LOCALAPPDATA%\aitriad\pr-budget-report-detail.txt).

import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, fetchPrsCreated, isDependabotAuthor, readPrFacts, utcDay } from './pr-budget.mjs';
import { assertLoopback, DEFAULT_DAEMON, makeAppRun } from './pr-budget-notify.mjs';
import { readStallSources, stallLine } from './stall-summary.mjs';
import { classifyBranch, closeWindow, trainArea } from './landing-vehicle.mjs';
import { SMALL_LINES, changedLines, ticketsOf } from './small-train.mjs';

export { SMALL_LINES, changedLines, ticketsOf };
export const defaultOutPath = () => path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), '.local', 'share'), 'aitriad', 'pr-budget-report-detail.txt');
export const WINDOW_DAYS = 7;
export const LOOKBACK_DAYS = 21; // the creation search (opened today, open trains); merged PRs are searched by merge date

export function parseArgs(argv) {
  const o = { repo: 'AI-Rosetta-Stone/ai-triad-research', daemon: DEFAULT_DAEMON, json: false, send: false, sender: null, tl: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--send') o.send = true;
    else if (['--repo', '--daemon', '--sender', '--tl', '--out'].includes(a) && argv[i + 1]) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  assertLoopback(o.daemon);
  if (o.send && (!o.sender || !o.tl)) throw new Error('--send needs --sender <collaborator id> and --tl <collaborator id>');
  return o;
}

/** PURE. 'dependabot' | 'automated' | 'incident' | 'train' | 'feature' | 'other'. */
export function vehicleOf(pr) {
  if (isDependabotAuthor(pr.author)) return 'dependabot';
  const k = classifyBranch(pr.headRefName).kind;
  return k === 'none' ? 'other' : k;
}

/** PURE. The area of a train branch (train/<area>-YYYYMMDD[x]), or null for anything else (incident/*, docs/weekly-*, a feature branch). */
export function trainAreaOf(branch) {
  return trainArea(branch); // one parser (t/1094): landing-vehicle.mjs's, shared with the enqueue-pr warning (t/1090)
}

/**
 * PURE. The isolation reason from a PR body, or null. The marker is a LINE that starts with `Isolation:` (docs/pr-landing.md, the wording the Lead and
 * AI Rosetta Stone landed in e7daff424): optional leading whitespace, the word exactly as written, a colon, then a NON-EMPTY reason. A mention inside a
 * sentence does not count. The one literal that does not count is the doc's own placeholder `<why>` (copying the template names no reason).
 */
export function isolationReason(body) {
  const m = /^[ \t]*Isolation:[ \t]*(\S.*)$/m.exec(String(body ?? ''));
  if (!m) return null;
  const why = m[1].trim();
  return why === '<why>' ? null : why;
}

/**
 * PURE. The areas with 2 or more OPEN train PRs, from the PR list and a body reader (called ONLY for the areas with 2+ open trains, so the common case reads
 * no body). `bodyOf(number)` returns the body text or throws; an unreadable body counts as no isolation reason (it is flagged, with the note).
 * Returns { areas: [{ area, trains: [{ number, branch, title, isolation, unreadable }], counted }], flagged: [area rows with counted >= 2] }.
 */
export function openTrainAreas(prs, bodyOf) {
  const byArea = new Map();
  for (const p of prs) {
    if (p.state !== 'OPEN' || isDependabotAuthor(p.author)) continue;
    if (p.queued) continue; // t/1438 (TL ruling p/9#1447): a train in the merge queue is closed to additions, so the next train for the area may be open
    const area = trainAreaOf(p.headRefName);
    if (!area) continue;
    if (!byArea.has(area)) byArea.set(area, []);
    byArea.get(area).push(p);
  }
  const areas = [];
  for (const [area, list] of [...byArea].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    const trains = list.sort((a, b) => a.number - b.number).map((p) => {
      let isolation = null; let unreadable = false;
      try { isolation = isolationReason(bodyOf(p.number)); } catch { unreadable = true; }
      return { number: p.number, branch: p.headRefName, title: p.title, isolation, unreadable };
    });
    areas.push({ area, trains, counted: trains.filter((t) => !t.isolation).length });
  }
  return { areas, flagged: areas.filter((a) => a.counted >= 2) };
}

const EXCLUDED = new Set(['dependabot', 'automated']);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * PURE (t/1094). Train landings per close window, per area, over the report's window (WINDOW_DAYS, UTC days up to nowIso). A window is a
 * 01:00/13:00 US Eastern close (landing-vehicle.mjs closeWindow, zone-aware like the enqueue warning of t/1090); the area parser is
 * landing-vehicle's `trainArea` (via trainAreaOf). `n windows` counts the windows that had at least one landing in that area. A window with more
 * than one landing is listed in `multi`; a security train whose body has a `Security-fix:` line is counted but marked `exempt` (the body is read
 * through `bodyOf(number)` ONLY for security PRs inside a multi-landing window; a failed read leaves it counted and not exempt, `unreadable`).
 * Returns { areas: [{ area, windows, max, mean, multi: [{ label, startIso, prs: [{ number, branch, exempt, unreadable }] }] }], bodyReads }.
 */
export function landingsPerClose(prs, nowIso, { bodyOf = null } = {}) {
  const from = Date.parse(`${addDays(utcDay(nowIso), -(WINDOW_DAYS - 1))}T00:00:00Z`);
  const to = Date.parse(nowIso);
  const byArea = new Map();
  for (const p of prs) {
    const area = trainAreaOf(p.headRefName);
    const at = Date.parse(p.mergedAt);
    if (!area || !Number.isFinite(at) || at < from || at > to) continue;
    const w = closeWindow(at);
    const windows = byArea.get(area) ?? new Map();
    const bucket = windows.get(w.startMs) ?? { label: w.label, startIso: w.startIso, prs: [] };
    bucket.prs.push({ number: p.number, branch: p.headRefName, exempt: false, unreadable: false });
    windows.set(w.startMs, bucket);
    byArea.set(area, windows);
  }
  let bodyReads = 0;
  const areas = [...byArea.keys()].sort().map((area) => {
    const buckets = [...byArea.get(area).entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
    const counts = buckets.map((b) => b.prs.length);
    const multi = buckets.filter((b) => b.prs.length > 1);
    if (area === 'security' && bodyOf) {
      for (const b of multi) for (const x of b.prs) {
        bodyReads++;
        try { x.exempt = /^\s*Security-fix:/im.test(String(bodyOf(x.number) ?? '')); } catch { x.unreadable = true; }
      }
    }
    return { area, windows: buckets.length, max: Math.max(...counts), mean: counts.reduce((a, c) => a + c, 0) / counts.length, multi };
  });
  return { areas, bodyReads };
}

/** PURE. The `landings per close` lines: one per area, then each multi-landing window highlighted. Empty when no train merged in the window. */
export function formatLandings(l) {
  if (!l || !l.areas.length) return ['Landings per close (t/1086): no area train merged in the window.'];
  const mark = (x) => `#${x.number}${x.exempt ? ' [exempt: Security-fix]' : ''}${x.unreadable ? ' [body unreadable: counted]' : ''}`;
  return ['Landings per close (t/1086; one per area per close is the aim):',
    ...l.areas.flatMap((a) => [
      `landings per close, ${a.area}: ${a.windows} windows, max ${a.max}, mean ${a.mean.toFixed(1)}`,
      ...a.multi.map((m) => `  ! ${m.label}: ${m.prs.length} landings (${m.prs.map(mark).join(', ')})`),
    ])];
}

/** PURE. Over merged, counted PRs: the tickets in small PRs, and how many of them shared their PR. PRs left out (unknown size, or an unreadable body) are named by reason, not guessed. */
export function pairing(rows) {
  let small = 0; let paired = 0;
  const unknown = []; const unreadable = [];
  for (const x of rows) {
    if (x.pr.bodyUnreadable) { unreadable.push(x.pr.number); continue; }
    const lines = changedLines(x.pr);
    if (lines === null) { unknown.push(x.pr.number); continue; }
    if (lines >= SMALL_LINES) continue;
    small += x.tickets.length;
    if (x.tickets.length >= 2) paired += x.tickets.length;
  }
  return { small, paired, share: small ? paired / small : null, unknown, unreadable };
}

/** PURE. The batching numbers from every PR created in the lookback. */
export function analyze(prs, nowIso) {
  const today = utcDay(nowIso);
  const from = addDays(today, -(WINDOW_DAYS - 1));
  const merged = prs.filter((p) => p.mergedAt).map((p) => ({ pr: p, day: utcDay(p.mergedAt), vehicle: vehicleOf(p), tickets: ticketsOf(p) }));
  const counted = (xs) => xs.filter((x) => !EXCLUDED.has(x.vehicle));
  const mergedToday = merged.filter((x) => x.day === today);
  const mergedWeek = merged.filter((x) => x.day >= from && x.day <= today);
  const prevFrom = addDays(from, -WINDOW_DAYS);
  // `prs` counts every PR but Dependabot and automated; incidents are left out of pairing only (they land alone on purpose).
  const stats = (rows) => ({ prs: counted(rows).length, ...pairing(counted(rows).filter((x) => x.vehicle !== 'incident')) });
  const day = stats(mergedToday);
  const week = stats(mergedWeek);
  const prevWeek = stats(merged.filter((x) => x.day >= prevFrom && x.day < from));
  // TL p/9#638: a feature PR's ticket table is author-written and could be padded to reach 3, so every
  // feature PR merged today is named with its tickets, for the TL to spot-check.
  const featureMerges = mergedToday.filter((x) => x.vehicle === 'feature');
  return {
    today, from, prevFrom, day, week, prevWeek, featureMerges,
    openedToday: prs.filter((p) => utcDay(p.createdAt) === today).length,
    mergedToday: mergedToday.length,
    mergedTodayList: mergedToday,
  };
}

const pct = (x) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
const share = (s) => `${pct(s.share)} (${s.paired}/${s.small})`;
const trend = (now, before) => (now == null || before == null ? 'n/a' : `${now - before >= 0 ? '+' : ''}${Math.round((now - before) * 100)} points`);

/** PURE. The lines that are sent: PRs merged today, the paired share, the 7-day trend, stalled waits, open-train alerts and where the detail is. */
export function formatSummary(r, { outPath = null } = {}) {
  const windows = [['today', r.day], [`last ${WINDOW_DAYS} days`, r.week], [`${WINDOW_DAYS} days before`, r.prevWeek]];
  const gaps = windows.flatMap(([label, s]) => {
    const why = [...(s.unknown.length ? [`${s.unknown.length} of unknown size`] : []), ...(s.unreadable.length ? [`${s.unreadable.length} with an unreadable body`] : [])];
    return why.length ? [`${label}: ${why.join(', ')}`] : [];
  });
  const partial = r.week.unknown.length + r.week.unreadable.length + r.prevWeek.unknown.length + r.prevWeek.unreadable.length > 0;
  return [
    ...formatTrains(r.openTrains),
    `Batching ${r.today} (UTC). Goal: 2-3 small tickets per PR, under ${SMALL_LINES} lines (D-259).`,
    `Merged today: ${r.mergedToday} PR(s) (${r.day.prs} counted); opened today: ${r.openedToday}.`,
    `Small tickets landed paired: today ${share(r.day)}; last ${WINDOW_DAYS} days ${share(r.week)}.`,
    `Trend: ${trend(r.week.share, r.prevWeek.share)} against the ${WINDOW_DAYS} days before (${share(r.prevWeek)})${partial ? ', on incomplete figures' : ''}.`,
    ...(gaps.length ? [`Incomplete, PRs left out: ${gaps.join('; ')}.`] : []),
    ...(r.stallLine ? [r.stallLine] : []),
    ...(r.imageLine ? [r.imageLine] : []),
    ...(outPath ? [`Per-PR and per-close lists: ${outPath}`] : []),
  ].join('\n');
}

/** PURE. The Train alert lines from openTrainAreas's result (empty when nothing is flagged). */
export function formatTrains(t) {
  if (!t || !t.flagged.length) return [];
  const row = (x) => `  #${x.number} ${x.branch}${x.isolation ? ` [Isolation: ${x.isolation}, not counted]` : ''}${x.unreadable ? ' [body unreadable: counted]' : ''}`;
  return ['**Train alert** (t/889, TL ruling p/9#951: one open train per area):',
    ...t.flagged.flatMap((a) => [`- ${a.area}: ${a.counted} open trains counted (${a.trains.length} open)`, ...a.trains.map(row)]),
    'Add tickets to the one open train instead; a second train needs an `Isolation: <why>` line in its PR body (T2 deploying in isolation).', ''];
}

export function formatText(r) {
  const row = (x) => `  #${x.pr.number} [${x.vehicle}] ${x.tickets.length} ticket(s)${x.tickets.length ? ` (${x.tickets.join(', ')})` : ''}, ${changedLines(x.pr) ?? 'unknown'} lines: ${x.pr.title}`;
  return [
    formatSummary(r),
    ...[['today', r.day], [`last ${WINDOW_DAYS} days`, r.week], [`${WINDOW_DAYS} days before`, r.prevWeek]].flatMap(([label, s]) => [
      ...(s.unknown.length ? [`  left out of ${label}, unknown size: ${s.unknown.map((n) => `#${n}`).join(', ')}`] : []),
      ...(s.unreadable.length ? [`  left out of ${label}, unreadable body: ${s.unreadable.map((n) => `#${n}`).join(', ')}`] : []),
    ]),
    '',
    ...formatLandings(r.landings),
    `Feature PRs merged today (author-written ticket tables; spot-check for padding) (${r.featureMerges.length}):`,
    ...(r.featureMerges.length ? r.featureMerges.map((x) => `  #${x.pr.number}: ${x.tickets.length} ticket(s) (${x.tickets.join(', ') || 'none'})`) : ['  none']),
    ...((r.bodyUnreadable ?? []).length ? [`  ! body unreadable (left out of the paired share; tickets shown from title/branch, t/1865): ${r.bodyUnreadable.map((n) => `#${n}`).join(', ')}`] : []),
    `Merged today (${r.mergedTodayList.length}):`, ...(r.mergedTodayList.length ? r.mergedTodayList.map(row) : ['  none']),
    'Not measured yet: time from ticket-done to landed.',
  ].join('\n');
}

/** PURE. The one message a --send run sends: to the Tech Lead. Nobody else is pinged. */
export function planMessages(r, { tl, outPath = null }) {
  const header = '**Batching report** (automated, t/656; `node operations/devops/pr-budget-report.mjs`).';
  return [{ to: tl, kind: 'tl', body: `${header}\n\n${formatSummary(r, { outPath })}` }];
}

/**
 * t/1865, t/3163: a PR's tickets live in its body's ticket table (#6589: 12 tickets counted as 1 without it). Reads the body of every MERGED PR
 * that analyze counts and that has none, through `bodyOf(number)`; Dependabot, automated and unmerged PRs are never read. A body that cannot
 * be read is marked `bodyUnreadable` (left out of the paired share, never guessed) and listed in `unreadable`. The input is not mutated.
 */
export function withBodies(prs, bodyOf) {
  let reads = 0;
  const unreadable = [];
  const out = prs.map((p) => {
    if (!p.mergedAt || p.body || EXCLUDED.has(vehicleOf(p))) return p; // a PR with no body in the search result has not been read yet
    reads++;
    try { return { ...p, body: String(bodyOf(p.number) ?? '') }; } catch { unreadable.push(p.number); return { ...p, bodyUnreadable: true }; }
  });
  return { prs: out, reads, unreadable };
}

/** The whole run; every dependency injectable. Returns { report, messages, sent, failed }. */
export async function run(o, deps = {}) {
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  const now = deps.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const start = Date.parse(`${addDays(utcDay(nowIso), -LOOKBACK_DAYS)}T00:00:00Z`);
  const fetch = deps.fetch ?? fetchPrsCreated;
  // Two searches: by creation (opened today, open trains) and by MERGE date for the today, 7-day and previous-7-day windows, so a PR opened
  // long before it merged is still counted. The merged search carries bodies and file counts; its rows replace the creation search's.
  const mergedStart = Date.parse(`${addDays(utcDay(nowIso), -(2 * WINDOW_DAYS - 1))}T00:00:00Z`);
  const created = fetch(o.repo, start, now, deps.gh, { by: 'created' });
  const mergedSearch = fetch(o.repo, mergedStart, now, deps.gh, { files: true, by: 'merged' });
  const calls = created.calls + mergedSearch.calls;
  const byNumber = new Map([...created.prs, ...mergedSearch.prs].map((p) => [p.number, p]));
  // t/1865: any body the searches did not give is read, but only for PRs merged inside the windows (the creation search also returns older merges).
  const all = [...byNumber.values()];
  const windowed = (p) => Date.parse(p.mergedAt) >= mergedStart;
  const fb = withBodies(all.filter(windowed), (n) => (deps.readBody ?? ((x) => readPrFacts(o.repo, x, deps.gh).body))(n));
  const prs = [...all.filter((p) => !windowed(p)), ...fb.prs];
  const r = analyze(prs, nowIso);
  r.bodyUnreadable = fb.unreadable;
  // t/889: bodies are not in the search result (they would make it heavy), so they are read ONLY for the areas that already have 2+ open trains.
  let bodyReads = fb.reads;
  r.openTrains = openTrainAreas(prs, (n) => { bodyReads++; return (deps.readBody ?? ((x) => readPrFacts(o.repo, x, deps.gh).body))(n); });
  // t/1094: landings per close, from the same merged-PR read (no new call); a body is read only for a security PR in a multi-landing window.
  r.landings = landingsPerClose(prs, nowIso, { bodyOf: (n) => { bodyReads++; return (deps.readBody ?? ((x) => readPrFacts(o.repo, x, deps.gh).body))(n); } });
  // t/2737 (t/2350): the stalled/owed line, from the ticket-nudge interface. A failed or stale source says so in the line; it never prints 0 and never stops the report.
  const stallSources = await (deps.readStall ?? (() => defaultReadStall(o, deps)))().catch((e) => {
    const reason = String(e?.message ?? e).split('\n')[0];
    return { stalled: { ok: false, reason }, owed: { ok: false, reason } };
  });
  r.stallLine = stallLine(stallSources, now);
  // t/3213: the image-fallback line, from its own bounded child. Its failure says so in the message and never stops the report.
  if (deps.readImages) {
    r.imageLine = await deps.readImages().catch((e) => {
      warn(`WARN: pr-budget-report: the image-fallback count failed (${whyImages(e)}); the message says it is missing.`);
      return `image fallbacks: count missing (${whyImages(e)})`;
    });
  }
  const report = { ...r, githubCalls: { search: calls, bodyReads } };
  if (o.json) log(JSON.stringify({ ...report, mergedTodayList: r.mergedTodayList.map(slim), }, null, 2));
  else log(formatText(r));
  // The detail file, written before the ping that names it. A failed write is a WARN and the ping names no path.
  let outPath = o.out ?? (o.send ? defaultOutPath() : null);
  if (outPath) {
    try {
      (deps.writeOut ?? ((p, text) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); }))(outPath, `${formatText(r)}\n`);
    } catch (e) {
      warn(`WARN: pr-budget-report: could not write the detail file ${outPath} (${String(e.message).split('\n')[0]}); the message names no file.`);
      outPath = null;
    }
  }
  // Never ping yourself: chat refuses a send to the sender.
  const messages = o.tl ? planMessages(r, { tl: o.tl, outPath }).filter((m) => m.to && m.to !== 'human' && m.to !== o.sender) : [];
  const sent = [];
  const failed = [];
  if (!o.send) {
    if (!o.json) log(`[dry-run] nothing sent${messages.length ? ` (${messages.length} message(s) planned)` : ''}; pass --send --sender <id> --tl <id> to ping.`);
  } else {
    const appRun = deps.appRun ?? makeAppRun(o.daemon);
    for (const m of messages) {
      try {
        await appRun('chat', 'send', { sender: o.sender, to: m.to, body: m.body });
        sent.push(m);
      } catch (e) {
        failed.push(m);
        warn(`WARN: pr-budget-report: send to ${m.to} failed (${e.message}).`);
      }
    }
    log(`pr-budget-report: sent ${sent.length}, failed ${failed.length}.`);
  }
  return { report, messages, sent, failed };
}

/** The real sources: ticket-nudge `stalled {hours}` and `owed {all: true}` through the daemon (t/2870, t/2873); nothing else is read. */
async function defaultReadStall(o, deps) {
  return readStallSources({ appRun: deps.appRun ?? makeAppRun(o.daemon) });
}

const IMAGE_LIMIT_MS = 240000; // inside the wrapper's node cap, with the report's own work

const whyImages = (e) => (e?.killed ? `no answer in ${IMAGE_LIMIT_MS / 1000} s` : String(e?.message ?? e).split('\n')[0].slice(0, 160));

/** t/3213: runs ci-image-fallback-report.mjs as a child that is killed at the time limit; its WARN lines are passed on. Its ticket parent is t/2381. */
export async function readImageLine(o, { exec = promisify(execFile), warn = console.warn } = {}) {
  const script = fileURLToPath(new URL('./ci-image-fallback-report.mjs', import.meta.url));
  const args = [script, '--repo', o.repo, '--daemon', o.daemon, '--seconds', String(IMAGE_LIMIT_MS / 1000), '--send', '--sender', o.sender, '--assignee', o.sender, '--parent', 't/2381'];
  const { stdout, stderr } = await exec(process.execPath, args, { timeout: IMAGE_LIMIT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  for (const l of String(stderr).split('\n').filter((x) => x.trim())) warn(l.trimEnd());
  const line = JSON.parse(String(stdout).trim().split('\n').at(-1)).line;
  if (typeof line !== 'string' || !line) throw new Error('the image count printed no line');
  return line;
}

const slim = (x) => ({ number: x.pr.number, title: x.pr.title, vehicle: x.vehicle, tickets: x.tickets });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`pr-budget-report: ${e.message}`); process.exit(2); }
  run(o, o.send ? { readImages: () => readImageLine(o) } : {}).then((r) => { if (r.failed.length) process.exitCode = 1; }, (e) => {
    console.error(`pr-budget-report: refusing to report (read_failed).\n  Goal:       report how well changes are batched (t/656).\n  Problem:    ${e.message}\n` +
      '  Location:   operations/devops/pr-budget-report.mjs.\n  Next steps: check `gh auth status` and the API rate limit, then rerun.');
    process.exit(1);
  });
}
