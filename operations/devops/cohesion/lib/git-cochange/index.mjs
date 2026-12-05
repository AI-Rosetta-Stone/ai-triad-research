// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131 (Cohesion P0-1): git-cochange. Ticket-grouped co-change from git history, commit exclusions, hunk-to-symbol mapping and the
// 120/60 time split. General tool: NO imports from AITriad code. The ticket pattern, the exclusion predicates and the symbol extractors
// all arrive through config (no repo-specific default lives here: see README for an example config). Output is deterministic (sorted everywhere, no wall-clock reads unless `until` is omitted AND the repo is
// empty of commits, which is an error).

import { execFileSync } from 'node:child_process';
import { backfillPreSquash } from './pre-squash.mjs';

const DAY_MS = 86400000;

/** An Error with the Goal / Problem / Location / Next Steps shape (docs/error-handling.md), name 'ActionableError'. */
export function actionableError({ goal, problem, location, nextSteps }) {
  const e = new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: ${location}\nNext Steps:\n${nextSteps.map((s) => `  - ${s}`).join('\n')}`);
  e.name = 'ActionableError';
  e.actionable = true;
  Object.assign(e, { goal, problem, location, nextSteps });
  return e;
}

/** Default warning sink: one line to stderr. Tests pass their own. */
export const stderrWarn = (message) => { process.stderr.write(`WARN git-cochange: ${message}\n`); };

export const TOP_LEVEL = '<top-level>';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Runs git in `repo`. Throws an ActionableError on failure. */
export function git(repo, args, { allowFail = false, input } = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], input });
  } catch (err) {
    if (allowFail) return null;
    throw actionableError({
      goal: `Run git ${args[0]}`,
      problem: `git ${args.join(' ')} failed: ${String(err.stderr || err.message).trim().slice(0, 300)}`,
      location: repo,
      nextSteps: ['Check that the path is a git repository and git is on PATH', 'Run the same git command by hand'],
    });
  }
}

/** Compiles a ticket pattern (string or RegExp) into a global RegExp. */
export function compileTicketRegex(r) {
  if (r === undefined || r === null || r === '') {
    throw actionableError({ goal: 'Compile the ticket pattern', problem: 'no ticketRegex was given and git-cochange has no default', location: 'compileTicketRegex', nextSteps: ['Pass config.ticketRegex (a RegExp or string with one capture group per ticket, e.g. /\bPROJ-(\d+)\b/g)'] });
  }
  try {
    if (r instanceof RegExp) return new RegExp(r.source, r.flags.includes('g') ? r.flags : `${r.flags}g`);
    return new RegExp(String(r), 'gi');
  } catch (err) {
    throw actionableError({ goal: 'Compile the ticket pattern', problem: err.message, location: String(r), nextSteps: ['Pass a valid JavaScript regular expression'] });
  }
}

/** PURE. The distinct ticket ids a commit names (subject + body), sorted. `ticketId` normalises a match (default: the lowercased match). */
export function ticketsOf(commit, regex, ticketId = (m) => m[0].toLowerCase()) {
  const re = compileTicketRegex(regex);
  const ids = new Set();
  for (const m of `${commit.subject}\n${commit.body}`.matchAll(re)) ids.add(ticketId(m));
  return [...ids].sort(cmp);
}

/**
 * Commits (no merges) with author date >= sinceIso (git pre-filter, trimmed exactly in JS), oldest first, ties by sha.
 * Each: { sha, date (ISO), ms, author, email, subject, body, files (sorted) }.
 */
export function loadCommits(repo, { since, until } = {}) {
  const args = ['log', '--no-merges', '--no-renames', '--name-only', '--format=%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%b%x1d'];
  if (since) args.push(`--since=${new Date(Date.parse(since) - DAY_MS).toISOString()}`);
  const out = git(repo, args);
  const commits = [];
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    const [head, tail = ''] = rec.split('\x1d');
    const [sha, date, author, email, subject, body = ''] = head.split('\x1f');
    const ms = Date.parse(date);
    if (since && ms < Date.parse(since)) continue;
    if (until && ms > Date.parse(until)) continue;
    commits.push({ sha: sha.trim(), date, ms, author, email, subject, body, files: [...new Set(tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].sort(cmp) });
  }
  return commits.sort((a, b) => a.ms - b.ms || cmp(a.sha, b.sha));
}

/** The newest author date across the whole history reachable from HEAD (not HEAD's own date, which a rebase or backdated commit can make older). */
export function newestCommitDate(repo) {
  const out = git(repo, ['log', '--format=%aI'], { allowFail: true });
  const dates = (out ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (dates.length === 0) throw actionableError({ goal: 'Find the end of the analysis window', problem: 'the repository has no commits', location: repo, nextSteps: ['Pass --until explicitly or run in a repository with history'] });
  return dates.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

/**
 * PURE. The 120/60 split. The window is `windowDays` (180) ending at `until`; the first `trainDays` (120) days fit the signals, the last
 * windowDays - trainDays (60) days are held out and must not be read until thresholds are frozen. Train is [start, split), held-out is
 * [split, until], so every instant belongs to exactly one side.
 */
export function splitWindows({ until, windowDays, trainDays }) {
  for (const [k, v] of [['windowDays', windowDays], ['trainDays', trainDays]]) {
    if (!Number.isFinite(v)) throw actionableError({ goal: 'Compute the time split', problem: `${k} is ${v}: git-cochange has no default window`, location: 'splitWindows', nextSteps: [`Pass config.${k} as a number of days`] });
  }
  const end = Date.parse(until);
  if (Number.isNaN(end)) throw actionableError({ goal: 'Compute the time split', problem: `until is not a date: ${until}`, location: 'splitWindows', nextSteps: ['Pass an ISO 8601 date'] });
  if (!(trainDays > 0 && trainDays < windowDays)) throw actionableError({ goal: 'Compute the time split', problem: `trainDays (${trainDays}) must be between 0 and windowDays (${windowDays}) exclusive`, location: 'splitWindows', nextSteps: ['Use 120 and 180 for the standard split'] });
  const start = end - windowDays * DAY_MS;
  const split = start + trainDays * DAY_MS;
  const iso = (ms) => new Date(ms).toISOString();
  return { start: iso(start), split: iso(split), end: iso(end), trainDays, heldOutDays: windowDays - trainDays };
}

/** PURE. Partitions commits into { train, heldOut } by the windows; commits outside the window are dropped. */
export function splitCommits(commits, windows) {
  const s = Date.parse(windows.start); const m = Date.parse(windows.split); const e = Date.parse(windows.end);
  return {
    train: commits.filter((c) => c.ms >= s && c.ms < m),
    heldOut: commits.filter((c) => c.ms >= m && c.ms <= e),
  };
}

/**
 * PURE. Applies the four exclusions (plus "names no ticket", which is not an exclusion but leaves nothing to group by).
 * Order of reasons: no_ticket, multi_ticket, too_many_files, docs_only, refactorer. Returns { kept, excluded: [{ sha, reason }] }.
 * Each kept commit gets `tickets` (one id).
 */
export function filterCommits(commits, { ticketRegex, ticketId, maxFiles = Infinity, isDocsFile = () => false, isRefactorerCommit = () => false } = {}) {
  const kept = []; const excluded = [];
  for (const c of commits) {
    const tickets = ticketsOf(c, ticketRegex, ticketId);
    let reason = null;
    if (tickets.length === 0) reason = 'no_ticket';
    else if (tickets.length >= 2) reason = 'multi_ticket';
    else if (c.files.length > maxFiles) reason = 'too_many_files';
    else if (c.files.length > 0 && c.files.every(isDocsFile)) reason = 'docs_only';
    else if (isRefactorerCommit(c)) reason = 'refactorer';
    if (reason) excluded.push({ sha: c.sha, reason }); else kept.push({ ...c, tickets });
  }
  return { kept, excluded };
}

/**
 * PURE. Assigns each ticket to ONE side of the split by its first kept commit, so no ticket leaks across it. A ticket with kept commits on
 * both sides (a straddler) is dropped from both and reported. Returns { train, heldOut, straddlers } where train/heldOut are kept commits and
 * straddlers is [{ ticket, firstCommit (ISO), trainCommits, heldOutCommits }] sorted by ticket.
 */
export function assignTickets(kept, windows) {
  const m = Date.parse(windows.split);
  const by = new Map();
  for (const c of kept) {
    const g = by.get(c.tickets[0]) ?? { ticket: c.tickets[0], first: c, train: 0, heldOut: 0 };
    if (c.ms < g.first.ms || (c.ms === g.first.ms && c.sha < g.first.sha)) g.first = c;
    if (c.ms < m) g.train++; else g.heldOut++;
    by.set(g.ticket, g);
  }
  const straddlers = [...by.values()].filter((g) => g.train > 0 && g.heldOut > 0)
    .map((g) => ({ ticket: g.ticket, firstCommit: g.first.date, trainCommits: g.train, heldOutCommits: g.heldOut })).sort((a, b) => cmp(a.ticket, b.ticket));
  const drop = new Set(straddlers.map((s) => s.ticket));
  const live = kept.filter((c) => !drop.has(c.tickets[0]));
  return { train: live.filter((c) => c.ms < m), heldOut: live.filter((c) => c.ms >= m), straddlers };
}

/** PURE. Kept commits grouped by their ticket: [{ ticket, commits (shas), files (sorted union) }] sorted by ticket. */
export function groupByTicket(kept, { includeFile = () => true } = {}) {
  const map = new Map();
  for (const c of kept) {
    const t = c.tickets[0];
    const g = map.get(t) ?? { ticket: t, commits: [], files: new Set() };
    g.commits.push(c.sha);
    for (const f of c.files) if (includeFile(f)) g.files.add(f);
    map.set(t, g);
  }
  return [...map.values()].map((g) => ({ ticket: g.ticket, commits: g.commits.sort(cmp), files: [...g.files].sort(cmp) })).sort((a, b) => cmp(a.ticket, b.ticket));
}

/**
 * PURE. File-level co-change over ticket groups. Per pair (a < b): tickets touching both, tickets touching each, and the two ratios
 * (shared / a's tickets, shared / b's tickets). Also per-file ticket counts. Sorted by shared desc, then names.
 */
export function fileCochange(groups) {
  const per = new Map(); const pairs = new Map();
  for (const g of groups) {
    for (const f of g.files) per.set(f, (per.get(f) ?? 0) + 1);
    for (let i = 0; i < g.files.length; i++) {
      for (let j = i + 1; j < g.files.length; j++) {
        const k = `${g.files[i]}\0${g.files[j]}`;
        pairs.set(k, (pairs.get(k) ?? 0) + 1);
      }
    }
  }
  const out = [...pairs].map(([k, shared]) => {
    const [a, b] = k.split('\0');
    return { a, b, shared, aTickets: per.get(a), bTickets: per.get(b), ratioA: shared / per.get(a), ratioB: shared / per.get(b) };
  }).sort((x, y) => y.shared - x.shared || cmp(x.a, y.a) || cmp(x.b, y.b));
  return { files: [...per].map(([file, tickets]) => ({ file, tickets })).sort((a, b) => cmp(a.file, b.file)), pairs: out };
}

/** PURE. Parses `git show --unified=0` text into [{ file, oldFile, hunks: [{ oldStart, oldCount, newStart, newCount }] }]. */
export function parseDiff(diffText) {
  const files = []; let cur = null; let oldPath = null;
  for (const line of String(diffText).split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) { cur = null; oldPath = null; continue; }
    if (line.startsWith('--- ')) { oldPath = line.slice(4).replace(/\t.*$/, ''); continue; }
    if (line.startsWith('+++ ')) {
      const np = line.slice(4).replace(/\t.*$/, '');
      const oldFile = oldPath && oldPath !== '/dev/null' ? oldPath.replace(/^a\//, '') : null;
      const newFile = np !== '/dev/null' ? np.replace(/^b\//, '') : null;
      cur = { file: newFile ?? oldFile, oldFile, newFile, hunks: [] };
      files.push(cur);
      continue;
    }
    const m = cur && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m) cur.hunks.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return files;
}

/** PURE. Names of the extents overlapping lines [from, to]; TOP_LEVEL when none do. */
export function symbolsInRange(extents, from, to) {
  const hit = extents.filter((e) => e.startLine <= to && e.endLine >= from).map((e) => e.name);
  return hit.length ? hit : [TOP_LEVEL];
}

const extOf = (file) => { const m = /\.[^./\\]+$/.exec(file); return m ? m[0].toLowerCase() : ''; };

/**
 * Maps one commit's hunks to symbols. `extractors` is { '.ts': async (file, text) => [{ name, startLine, endLine }], ... }, injected.
 * Added/edited lines map to the extents at the commit; pure deletions (and deleted files) map to the extents at the parent. A file with
 * no extractor, an extractor that throws, or content git cannot read is skipped with a WARN naming the file and commit.
 * Returns [{ file, symbols (sorted, distinct) }] sorted by file.
 */
export async function commitSymbols(repo, sha, { extractors, warn = stderrWarn, includeFile = () => true, cache = new Map() }) {
  const diff = git(repo, ['show', '--unified=0', '--no-renames', '--format=', '--src-prefix=a/', '--dst-prefix=b/', sha]);
  const hasParent = git(repo, ['rev-parse', '--verify', '--quiet', `${sha}^`], { allowFail: true }) !== null;
  const extents = async (rev, file) => {
    const key = `${rev}\0${file}`;
    if (cache.has(key)) return cache.get(key);
    const ext = extOf(file); const ex = extractors[ext];
    let result;
    if (!ex) { warn(`skipped ${file} at ${sha.slice(0, 10)}: no symbol extractor for '${ext || '(none)'}'`); result = null; } else {
      const text = git(repo, ['show', `${rev}:${file}`], { allowFail: true });
      if (text === null) { warn(`skipped ${file} at ${sha.slice(0, 10)}: cannot read it at ${rev.slice(0, 10)}`); result = null; } else {
        try { result = (await ex(file, text)).slice().sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine || cmp(a.name, b.name)); } catch (err) {
          if ((err.name === 'ActionableError' || err.actionable) && err.kind !== 'parse') throw err; // 'parse' = one bad file (WARN below); any other ActionableError is an environment fault (python or pwsh missing): abort
          warn(`skipped ${file} at ${sha.slice(0, 10)}: unparsable (${String(err.message).split('\n')[0].slice(0, 160)})`); result = null;
        }
      }
    }
    cache.set(key, result);
    return result;
  };
  const out = [];
  for (const f of parseDiff(diff)) {
    if (!includeFile(f.file)) continue;
    const syms = new Set(); let ok = true;
    const newEx = f.newFile && f.hunks.some((h) => h.newCount > 0) ? await extents(sha, f.newFile) : [];
    const oldEx = hasParent && f.oldFile && f.hunks.some((h) => h.newCount === 0) ? await extents(`${sha}^`, f.oldFile) : [];
    if (newEx === null || oldEx === null) ok = false;
    if (ok) {
      for (const h of f.hunks) {
        const list = h.newCount > 0 ? newEx : oldEx;
        const [from, to] = h.newCount > 0 ? [h.newStart, h.newStart + h.newCount - 1] : [h.oldStart, h.oldStart + Math.max(h.oldCount, 1) - 1];
        for (const s of symbolsInRange(list, from, to)) syms.add(s);
      }
      out.push({ file: f.file, symbols: [...syms].sort(cmp) });
    }
  }
  return out.sort((a, b) => cmp(a.file, b.file));
}

/**
 * Hunk-to-symbol rows for kept commits: [{ ticket, sha, file, symbol }] sorted. This is the input to the change-partition signal
 * (cluster functions by shared tickets).
 */
export async function symbolChanges(repo, kept, opts) {
  const cache = new Map(); const rows = [];
  for (const c of kept) {
    for (const { file, symbols } of await commitSymbols(repo, c.sha, { ...opts, cache })) {
      for (const symbol of symbols) rows.push({ ticket: c.tickets[0], sha: c.sha, file, symbol });
    }
  }
  return rows.sort((a, b) => cmp(a.ticket, b.ticket) || cmp(a.sha, b.sha) || cmp(a.file, b.file) || cmp(a.symbol, b.symbol));
}

/**
 * End to end. config: { ticketRegex, ticketId, maxFiles, isDocsFile, isRefactorerCommit, includeFile, extractors, windowDays, trainDays,
 * until, warn, symbols (bool, default true when extractors given) }. Returns a plain, sorted object; JSON.stringify of it is byte-identical on
 * rerun of the same repo state and config. `until` defaults to the newest commit date, never the wall clock.
 */
export async function analyze(repo, config = {}) {
  const until = config.until ?? newestCommitDate(repo);
  const windows = splitWindows({ until, windowDays: config.windowDays, trainDays: config.trainDays });
  let commits = loadCommits(repo, { since: windows.start, until: windows.end });
  // t/1145: config.history = { prs: [{ prNumber, squashSha }], namespace } replaces those squash commits by the PRs' own commits (see pre-squash.mjs).
  let history = null;
  if (config.history?.prs?.length) {
    const r = backfillPreSquash(repo, commits, config.history.prs, { namespace: config.history.namespace, since: windows.start, until: windows.end, warn: config.warn });
    commits = r.commits; history = r.summary;
  }
  const inWindow = splitCommits(commits, windows);
  const filterOpts = { ticketRegex: config.ticketRegex, ticketId: config.ticketId, maxFiles: config.maxFiles, isDocsFile: config.isDocsFile, isRefactorerCommit: config.isRefactorerCommit };
  // Exclusions first, over the whole window; then each ticket goes to ONE side by its first kept commit, straddlers are dropped.
  const { kept, excluded } = filterCommits([...inWindow.train, ...inWindow.heldOut], filterOpts);
  const assigned = assignTickets(kept, windows);
  const dropped = new Set(assigned.straddlers.map((x) => x.ticket));
  const reasonOf = new Map(excluded.map((e) => [e.sha, e.reason]));
  for (const c of kept) if (dropped.has(c.tickets[0])) reasonOf.set(c.sha, 'straddling_ticket');
  const side = async (all, keptSide) => {
    const excludedCommits = all.filter((c) => reasonOf.has(c.sha)).map((c) => ({ sha: c.sha, reason: reasonOf.get(c.sha) }));
    const groups = groupByTicket(keptSide, { includeFile: config.includeFile });
    const counts = {}; for (const e of excludedCommits) counts[e.reason] = (counts[e.reason] ?? 0) + 1;
    const res = { commits: all.length, kept: keptSide.length, excluded: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => cmp(a, b))), excludedCommits, tickets: groups, cochange: fileCochange(groups) };
    if (config.extractors) res.symbolChanges = await symbolChanges(repo, keptSide, { extractors: config.extractors, warn: config.warn, includeFile: config.includeFile });
    return res;
  };
  return { windows, ...(history ? { history } : {}), straddlers: assigned.straddlers, train: await side(inWindow.train, assigned.train), heldOut: await side(inWindow.heldOut, assigned.heldOut) };
}
