// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: cross-check of file-level co-change. code-maat is the named reference but is a JVM tool and is not installed here, so the
// reference is an independent straightforward count written differently from index.mjs: a plain `git log --name-only` text scan, a
// ticket -> Set(files) map, and nested loops. Same rules (one ticket per commit, <= maxFiles files, not docs-only), no windowing.
// The rules are ARGUMENTS (no repo default here): ticketRegex, maxFiles, isDocsFile, optional ticketId.
// Compares the per-pair shared-ticket counts for the top pairs and the total. Exit 1 when any differs by more than 5% (relative).
// Usage: node crosscheck.mjs --ticket-regex <re> [--max-files N] [--docs-regex <re>] [--repo <path>] [--since <iso>] [--top 200]

import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { actionableError, fileCochange, filterCommits, groupByTicket, loadCommits } from './index.mjs';

const MAX_PATTERN_LENGTH = 200;

/**
 * Compiles an operator-supplied pattern. regex is operator-supplied config by design (t/1131); local dev tool, not run in CI.
 * An over-long or invalid pattern is an ActionableError, never a raw SyntaxError.
 */
export function compilePattern(source, flags, what) {
  const text = String(source);
  if (text.length > MAX_PATTERN_LENGTH) {
    throw actionableError({ goal: `Compile the ${what}`, problem: `the pattern is ${text.length} characters, over the ${MAX_PATTERN_LENGTH} limit`, location: 'crosscheck.mjs compilePattern', nextSteps: ['Use a shorter pattern'] });
  }
  try { return new RegExp(text, flags); } // regex is operator-supplied config by design (t/1131); local dev tool, not run in CI
  catch (e) {
    throw actionableError({ goal: `Compile the ${what}`, problem: `it is not a valid regular expression (${e.message})`, location: 'crosscheck.mjs compilePattern', nextSteps: ['Fix the pattern (JavaScript regex syntax)'] });
  }
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
/** t/1141: --since must be an ISO 8601 date or date-time. A git-style relative value ('180 days ago') used to reach `new Date(NaN).toISOString()` and throw a raw RangeError. Returns the epoch ms. */
export function parseSince(value, flag = '--since') {
  const ms = ISO_RE.test(String(value ?? '').trim()) ? Date.parse(String(value).trim()) : NaN;
  if (!Number.isFinite(ms)) {
    throw actionableError({ goal: `Read ${flag}`, problem: `${flag} ${JSON.stringify(value)} is not an ISO 8601 date (git-style relative values such as '180 days ago' are not accepted)`, location: 'crosscheck.mjs', nextSteps: [`Pass ${flag} as YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ, for example ${flag} 2026-06-01T00:00:00Z`] });
  }
  return ms;
}

/** The independent reference count: Map 'a|b' -> shared tickets. */
export function referenceCount(repo, since, { ticketRegex, maxFiles = Infinity, isDocsFile = () => false, ticketId = (m) => m[0].toLowerCase() } = {}) {
  if (!ticketRegex) throw actionableError({ goal: 'Cross-check co-change', problem: 'no ticketRegex given', location: 'crosscheck.mjs referenceCount', nextSteps: ['Pass ticketRegex (and maxFiles, isDocsFile) as the git-cochange config uses them'] });
  const re = compilePattern(ticketRegex instanceof RegExp ? ticketRegex.source : ticketRegex, 'gi', 'ticket regex');
  const args = ['log', '--no-merges', '--no-renames', '--name-only', '--format=@@@%n%aI%n%s%n%b%n###'];
  // t/1141: the same AUTHOR-date basis as the lib (loadCommits): git's --since is only a pre-filter (a day wider, it keys on the committer date), the exact cut is the author date.
  const sinceMs = since ? parseSince(since) : null;
  if (since) args.push(`--since=${new Date(sinceMs - 86400000).toISOString()}`);
  const lines = execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30 }).split(/\r?\n/);
  const byTicket = new Map();
  let i = 0;
  while (i < lines.length) {
    if (lines[i] !== '@@@') { i++; continue; }
    i++;
    const authorDate = lines[i++];
    const msg = [];
    while (i < lines.length && lines[i] !== '###') msg.push(lines[i++]);
    i++;
    const files = [];
    while (i < lines.length && lines[i] !== '@@@') { if (lines[i].trim()) files.push(lines[i].trim()); i++; }
    if (sinceMs !== null && Date.parse(authorDate) < sinceMs) continue;
    const ids = new Set();
    for (const m of msg.join('\n').matchAll(re)) ids.add(ticketId(m));
    if (ids.size !== 1 || files.length > maxFiles || (files.length > 0 && files.every(isDocsFile))) continue;
    const [t] = ids;
    if (!byTicket.has(t)) byTicket.set(t, new Set());
    for (const f of files) byTicket.get(t).add(f);
  }
  const pairs = new Map();
  for (const set of byTicket.values()) {
    const fs = [...set].sort();
    for (let a = 0; a < fs.length; a++) for (let b = a + 1; b < fs.length; b++) pairs.set(`${fs[a]}|${fs[b]}`, (pairs.get(`${fs[a]}|${fs[b]}`) ?? 0) + 1);
  }
  return pairs;
}

export function compare(repo, { since, top = 200, ...rules } = {}) {
  if (since) parseSince(since);   // before any git call, so lib and reference agree and a bad value fails first
  const mine = fileCochange(groupByTicket(filterCommits(loadCommits(repo, { since }), rules).kept)).pairs;
  const ref = referenceCount(repo, since, rules);
  const total = (it) => it.reduce((s, n) => s + n, 0);
  const mineTotal = total(mine.map((p) => p.shared)); const refTotal = total([...ref.values()]);
  let worst = 0; let missing = 0;
  for (const p of mine.slice(0, top)) {
    const r = ref.get(`${p.a}|${p.b}`);
    if (r === undefined) { missing++; worst = 1; continue; }
    worst = Math.max(worst, Math.abs(p.shared - r) / r);
  }
  return { pairs: mine.length, refPairs: ref.size, mineTotal, refTotal, totalDiff: refTotal ? Math.abs(mineTotal - refTotal) / refTotal : 0, worstTopPairDiff: worst, missingFromReference: missing };
}

const FLAGS = ['--repo', '--since', '--top', '--ticket-regex', '--max-files', '--docs-regex'];
/** t/1141: an unknown flag, a stray argument or a flag without a value is an ActionableError, never ignored. */
export function checkCrosscheckArgs(a) {
  for (let i = 0; i < a.length; i++) {
    if (!FLAGS.includes(a[i])) throw actionableError({ goal: 'Parse arguments', problem: `unknown or misplaced argument ${a[i]}`, location: 'crosscheck.mjs', nextSteps: [`Use ${FLAGS.join(', ')}, each followed by a value`] });
    if (a[i] === '--since' && a[i + 1] !== undefined) parseSince(a[i + 1]);
    if (a[i + 1] === undefined || String(a[i + 1]).startsWith('--')) throw actionableError({ goal: 'Parse arguments', problem: `${a[i]} needs a value`, location: 'crosscheck.mjs', nextSteps: [`Pass a value after ${a[i]}`] });
    i++;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const a = process.argv.slice(2);
  try { checkCrosscheckArgs(a); } catch (err) { process.stderr.write(`${err.message}\n`); process.exit(1); }
  const get = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  const docs = get('--docs-regex');
  const r = compare(path.resolve(get('--repo', '.')), {
    since: get('--since'), top: Number(get('--top', '200')), ticketRegex: get('--ticket-regex'),
    maxFiles: get('--max-files') === undefined ? undefined : Number(get('--max-files')),
    isDocsFile: docs === undefined ? undefined : ((re) => (p) => re.test(p))(compilePattern(docs, 'i', 'docs regex')),
  });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  process.exit(r.totalDiff <= 0.05 && r.worstTopPairDiff <= 0.05 ? 0 : 1);
}
