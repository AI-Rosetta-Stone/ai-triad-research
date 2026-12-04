// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: cross-check of file-level co-change. code-maat is the named reference but is a JVM tool and is not installed here, so the
// reference is an independent straightforward count written differently from index.mjs: a plain `git log --name-only` text scan, a
// ticket -> Set(files) map, and nested loops. Same rules (one ticket per commit, <= 20 files, not docs-only), no windowing.
// Compares the per-pair shared-ticket counts for the top pairs and the total. Exit 1 when any differs by more than 5% (relative).
// Usage: node crosscheck.mjs [--repo <path>] [--since <iso>] [--top 200]

import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileCochange, filterCommits, groupByTicket, loadCommits } from './index.mjs';

/** The independent reference count: Map 'a|b' -> shared tickets. */
export function referenceCount(repo, since) {
  const args = ['log', '--no-merges', '--no-renames', '--name-only', '--format=@@@%n%s%n%b%n###'];
  if (since) args.push(`--since=${since}`);
  const lines = execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30 }).split(/\r?\n/);
  const byTicket = new Map();
  let i = 0;
  while (i < lines.length) {
    if (lines[i] !== '@@@') { i++; continue; }
    i++;
    const msg = [];
    while (i < lines.length && lines[i] !== '###') msg.push(lines[i++]);
    i++;
    const files = [];
    while (i < lines.length && lines[i] !== '@@@') { if (lines[i].trim()) files.push(lines[i].trim()); i++; }
    const ids = new Set();
    for (const m of msg.join('\n').matchAll(/(?:^|[^\w/])(t\/\d+)(?!\d)/gi)) ids.add(m[1].toLowerCase());
    if (ids.size !== 1 || files.length > 20 || (files.length > 0 && files.every((f) => /\.(md|mdx|txt|rst)$/i.test(f) || f.toLowerCase().startsWith('docs/')))) continue;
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

export function compare(repo, { since, top = 200 } = {}) {
  const mine = fileCochange(groupByTicket(filterCommits(loadCommits(repo, { since })).kept)).pairs;
  const ref = referenceCount(repo, since);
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const a = process.argv.slice(2); const get = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  const r = compare(path.resolve(get('--repo', '.')), { since: get('--since'), top: Number(get('--top', '200')) });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  process.exit(r.totalDiff <= 0.05 && r.worstTopPairDiff <= 0.05 ? 0 : 1);
}
