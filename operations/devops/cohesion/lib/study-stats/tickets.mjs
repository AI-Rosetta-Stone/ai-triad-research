// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: windows, tickets and per-ticket outcomes of the landed-split study (study-analysis-plan.md sections 0, 1, 6 and Amendment 1).
// Pure: the history arrives as plain commit objects { sha, ms (AUTHOR date), files, subject, body, tickets (every id named), excluded (reason | null),
// viaPr?, landedMs? }; nothing here runs git.

import { mean, median } from './stats.mjs';

export const DAY_MS = 86400000;
export const WEEK_DAYS = 7;

/** 'YYYY-MM-DD' minus `days` calendar days (UTC arithmetic on the date string). */
export function dateMinusDays(dateStr, days) {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The windows around a date (the family's split day, or a placebo date). Boundaries are midnight at `offset` (the split commit's own offset)
 * on that calendar day: pre = the 120 days before it; settle = the day itself and the 7 days after (8 days, excluded); post = the 120 days after the
 * settling days. Plan section 0 ("the post window is cut to the same length for every family, 120 days").
 */
export function makeWindows(dateStr, offset = '-04:00', { preDays = 120, settleDays = 8, postDays = 120 } = {}) {
  const base = Date.parse(`${dateStr}T00:00:00${offset}`);
  if (Number.isNaN(base)) throw new Error(`makeWindows: bad date ${dateStr} ${offset}`);
  return { date: dateStr, offset, preStart: base - preDays * DAY_MS, preEnd: base, settleEnd: base + settleDays * DAY_MS, postStart: base + settleDays * DAY_MS, postEnd: base + (settleDays + postDays) * DAY_MS, preDays, postDays };
}

/** 'pre' | 'settle' | 'post' | null for a commit instant (half-open intervals). */
export function regionOf(ms, w) {
  if (ms >= w.preStart && ms < w.preEnd) return 'pre';
  if (ms >= w.preEnd && ms < w.settleEnd) return 'settle';
  if (ms >= w.postStart && ms < w.postEnd) return 'post';
  return null;
}

/** file -> commits touching it (in input order). */
export function makeIndex(commits) {
  const idx = new Map();
  for (const c of commits) for (const f of c.files) { let a = idx.get(f); if (!a) { a = []; idx.set(f, a); } a.push(c); }
  return idx;
}

/** The distinct commits touching any file of `fileSet`, oldest first (ties by sha). */
export function familyCommits(index, fileSet) {
  const seen = new Set(); const out = [];
  for (const f of fileSet) for (const c of index.get(f) ?? []) if (!seen.has(c.sha)) { seen.add(c.sha); out.push(c); }
  return out.sort((a, b) => a.ms - b.ms || (a.sha < b.sha ? -1 : 1));
}

const FIXUP_DAYS = 14;

/**
 * One family's tickets in both windows (plan sections 0, 1, 6).
 *   famCommits: familyCommits(...) for this family (every cleaned commit touching a family file, kept or excluded).
 *   opts: { windows, numstat (sha -> Map file -> lines added + deleted), fileSet, cutoffMs, lines (optional: file -> lines at the post/pre revision for the modelled cost) }
 * A ticket is one observation per window whether it touches one family file or twenty; its outcomes are SUMS over the family's files.
 * A ticket (kept commits only) whose family-touching commits fall in more than one of pre/settle/post is a straddler and is dropped (as git-cochange
 * does); a ticket entirely inside the settling days is excluded. Commits outside the three windows are ignored.
 * Outcomes per ticket: P (commits), Pevents (landing events: one per recovered PR / squash / direct commit), S1 (lines changed in family files),
 * S2 (fix-up commits: any non-excluded-by-refactorer commit touching the family within 14 days after the ticket's last family commit whose subject starts
 * `fix` or that names the ticket again, not one of the ticket's own commits), s2Censored (last commit within 14 days of the cut-off), files touched.
 */
export function formTickets(famCommits, { windows, numstat, fileSet, cutoffMs }) {
  const byTicket = new Map();
  const dropped = { straddlers: 0, settleOnly: 0, straddlersByWindow: { pre: 0, settle: 0, post: 0 } };
  for (const c of famCommits) {
    if (c.excluded) continue;
    if (!regionOf(c.ms, windows)) continue;
    const t = c.tickets[0];
    let g = byTicket.get(t); if (!g) { g = { ticket: t, commits: [] }; byTicket.set(t, g); }
    g.commits.push(c);
  }
  const out = { pre: [], post: [] };
  for (const g of [...byTicket.values()].sort((a, b) => (a.ticket < b.ticket ? -1 : 1))) {
    const regions = new Set(g.commits.map((c) => regionOf(c.ms, windows)));
    if (regions.size > 1) { dropped.straddlers++; for (const r of regions) dropped.straddlersByWindow[r]++; continue; }
    const region = [...regions][0];
    if (region === 'settle') { dropped.settleOnly++; continue; }
    const own = new Set(g.commits.map((c) => c.sha));
    const lastMs = Math.max(...g.commits.map((c) => c.ms));
    const lines = (c) => { let n = 0; const m = numstat.get(c.sha); if (m) for (const f of fileSet) n += m.get(f) ?? 0; return n; };
    const fixups = famCommits.filter((c) => !own.has(c.sha) && c.ms > lastMs && c.ms <= lastMs + FIXUP_DAYS * DAY_MS && c.excluded !== 'refactorer'
      && (/^fix/i.test(c.subject) || c.tickets.includes(g.ticket)));
    const files = new Set(); for (const c of g.commits) for (const f of c.files) if (fileSet.has(f)) files.add(f);
    out[region].push({
      ticket: g.ticket, region, firstMs: Math.min(...g.commits.map((c) => c.ms)), lastMs,
      P: g.commits.length,
      Pevents: new Set(g.commits.map((c) => (c.viaPr !== undefined ? `pr:${c.viaPr}` : c.sha))).size,
      S1: g.commits.reduce((a, c) => a + lines(c), 0),
      S2: fixups.length,
      s2Censored: lastMs > cutoffMs - FIXUP_DAYS * DAY_MS,
      files: [...files].sort(), commitMs: g.commits.map((c) => c.ms), shas: g.commits.map((c) => c.sha).sort(),
    });
  }
  return { tickets: out, dropped };
}

/** Modelled read cost per ticket (circular, never evidence): sum over the family files it touched of (lines + openChargeLines). */
export function modelledCost(ticket, linesOf, openChargeLines) {
  let c = 0; for (const f of ticket.files) c += (linesOf.get(f) ?? 0) + openChargeLines;
  return c;
}

/** Per window per family: share of commits touching the family that the git-cochange exclusions dropped, by reason (plan section 7 iii). */
export function exclusionShares(famCommits, windows) {
  const res = {};
  for (const r of ['pre', 'post']) {
    const cs = famCommits.filter((c) => regionOf(c.ms, windows) === r);
    const counts = {}; for (const c of cs) if (c.excluded) counts[c.excluded] = (counts[c.excluded] ?? 0) + 1;
    const ex = Object.values(counts).reduce((a, b) => a + b, 0);
    res[r] = { commits: cs.length, excluded: ex, share: cs.length ? ex / cs.length : null, byReason: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1))) };
  }
  return res;
}

/**
 * Amendment 1 items 3, 5, 6, 8 for one family and window: squash commits replaced (distinct PRs with a recovered commit touching the family),
 * recovered commits counted (by author date), recovered commits dropped (no ticket / bot / empty) with the ticketless share, commits per recovered PR
 * (median, p90), and recovered commits that cross `boundaryMs` (authored on one side, landed on the other) per boundary.
 */
export function recoveryStats(famCommits, famDropped, windows, boundaries = {}) {
  const res = {};
  for (const r of ['pre', 'post']) {
    const rec = famCommits.filter((c) => c.viaPr !== undefined && regionOf(c.ms, windows) === r);
    const drop = famDropped.filter((c) => regionOf(c.ms, windows) === r);
    const perPr = new Map(); for (const c of [...rec, ...drop]) perPr.set(c.viaPr, (perPr.get(c.viaPr) ?? 0) + 1);
    const sizes = [...perPr.values()].sort((a, b) => a - b);
    const ticketless = drop.filter((c) => c.reason === 'no_ticket').length;
    res[r] = {
      replacedPrs: new Set([...rec, ...drop].map((c) => c.viaPr)).size, recoveredCounted: rec.length, recoveredDropped: drop.length,
      droppedByReason: drop.reduce((a, c) => ({ ...a, [c.reason]: (a[c.reason] ?? 0) + 1 }), {}),
      ticketlessShare: rec.length + drop.length ? ticketless / (rec.length + drop.length) : null,
      commitsPerPrMedian: sizes.length ? median(sizes) : null, commitsPerPrP90: sizes.length ? sizes[Math.min(sizes.length - 1, Math.ceil(0.9 * sizes.length) - 1)] : null,
    };
  }
  const crossing = {};
  for (const [name, b] of Object.entries(boundaries)) {
    const x = [...famCommits, ...famDropped].filter((c) => c.viaPr !== undefined && c.landedMs !== undefined && c.ms < b && c.landedMs >= b);
    crossing[name] = { count: x.length, countedInWindow: x.reduce((a, c) => { const r = regionOf(c.ms, windows) ?? 'outside'; return { ...a, [r]: (a[r] ?? 0) + 1 }; }, {}) };
  }
  res.crossing = crossing;
  return res;
}

/** Weekly P of the pre window, first half vs second half: slope = (commits/week in the second half) - (commits/week in the first half). */
export function preSlope(preTickets, windows) {
  const mid = (windows.preStart + windows.preEnd) / 2;
  const halfWeeks = (windows.preDays / 2) / WEEK_DAYS;
  let a = 0; let b = 0;
  for (const t of preTickets) for (const ms of t.commitMs) { if (ms < mid) a++; else b++; }
  return b / halfWeeks - a / halfWeeks;
}

/** The nearest-rank 75th-percentile cut-off of `values`; a value at or above it is in the top quartile. */
export function topQuartileCut(values) {
  const s = [...values].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(0.75 * s.length) - 1))] : Infinity;
}

/** Scale-free distance on lines and tickets per week: sum of absolute log ratios. */
export function matchDistance(a, b) {
  return Math.abs(Math.log((a.lines + 1) / (b.lines + 1))) + Math.abs(Math.log((a.ticketsPerWeek + 1e-9) / (b.ticketsPerWeek + 1e-9)));
}

/**
 * Controls for one family (plan section 2). `pool` = candidate families (already restricted to the same area, contamination-free, not sharing a file
 * with a treated family, passing the minimum tickets in both windows) each { name, lines, ticketsPerWeek, topQuartile, uses }.
 * Takes the 3 nearest top-quartile candidates; if fewer than 3 qualify the nearest others fill up and are flagged `notTopQuartile`.
 * `reuseCap` (null = none): a candidate already used that many times is skipped (the next nearest is taken). Returns [{ name, distance, notTopQuartile }].
 */
export function selectControls(target, pool, { n = 3, reuseCap = null, used = new Map() } = {}) {
  const ok = pool.filter((c) => c.name !== target.name && (reuseCap === null || (used.get(c.name) ?? 0) < reuseCap))
    .map((c) => ({ c, d: matchDistance(target, c) })).sort((x, y) => x.d - y.d || (x.c.name < y.c.name ? -1 : 1));
  const chosen = [...ok.filter((x) => x.c.topQuartile), ...ok.filter((x) => !x.c.topQuartile)].slice(0, n);
  return chosen.map((x) => ({ name: x.c.name, distance: x.d, notTopQuartile: !x.c.topQuartile }));
}

export { mean };
