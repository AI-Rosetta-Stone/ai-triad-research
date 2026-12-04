// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 (Cohesion P0-3): collect. Runs git-cochange over history and the AST passes over the files AT HEAD, and writes
// <out-dir>/signals.json. No model, no clock: every number is a function of the commit hash and config/aitriad.json, and the file is
// byte-identical on a second run. Held-out data (the last 60 days) is stored under `heldOut` for replay only; nominate.mjs never reads it.
//
//   node collect.mjs [--repo .] [--since 180d] [--out-dir <dir>] [--config <file>] [--changed-since <ref>] [--tools-root <dir>] [--until <iso>]
//                    [--backfill] [--fetch]
// --backfill (t/1145): replace each merged train PR's squash commit by the PR's own commits from refs/pr/<N> (config.prHistory). --fetch first
// runs `git fetch origin '+refs/pull/*/head:refs/pr/*'` (implies --backfill); a failed fetch is a WARN and the refs already local are used.
//
// Default out-dir is operations/devops/cohesion/.cohesion (gitignored by cohesion/.gitignore).
// Language coverage: TS/TSX full (symbols, reference graph through barrels, call graph). Python: import edges (regex) everywhere, symbols
// and call graph for files at or above the split size. PowerShell: symbols and call graph (token match against the file's own function table)
// for files at or above the split size only, because the nomination rules give PowerShell only the split rule.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  git, loadCommits, newestCommitDate, splitWindows, splitCommits, filterCommits, assignTickets, groupByTicket, fileCochange, symbolChanges,
} from './lib/git-cochange/index.mjs';
import { defaultExtractors } from './lib/git-cochange/extractors.mjs';
import { backfillPreSquash, fetchPrRefs, selectByHeadRef, squashCandidates } from './lib/git-cochange/pre-squash.mjs';
import * as measure from '../refactorer/measure.mjs';
import { analyzeAst, buildGraph, topLevelExtents } from './ts-graph.mjs';
import { dirOf, langOf, makeScope } from './scope.mjs';
import {
  DEFAULT_CONFIG_PATH, DEFAULT_OUT_DIR, actionableError, cmp, loadConfig, makeWarn, resolveToolsRoot, toJson,
} from './util.mjs';

const DAY_MS = 86400000;
const countLines = (text) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Blob contents by sha through one `git cat-file --batch`. */
function readBlobs(repo, shas) {
  const uniq = [...new Set(shas)];
  const buf = execFileSync('git', ['cat-file', '--batch'], { cwd: repo, input: `${uniq.join('\n')}\n`, maxBuffer: 1 << 30 });
  const out = new Map();
  let pos = 0;
  for (const sha of uniq) {
    const nl = buf.indexOf(10, pos);
    const [, type, size] = buf.toString('utf8', pos, nl).split(' ');
    if (type !== 'blob') { pos = nl + 1; continue; }
    const start = nl + 1;
    out.set(sha, buf.toString('utf8', start, start + Number(size)));
    pos = start + Number(size) + 1;
  }
  return out;
}

function lsTree(repo) {
  const out = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30 });
  return out.split('\0').filter(Boolean).map((e) => { const tab = e.indexOf('\t'); const [, , sha] = e.slice(0, tab).split(' '); return { path: e.slice(tab + 1), sha }; })
    .sort((a, b) => cmp(a.path, b.path));
}

/** Top-level extents only: drops an extent lying inside another extent of a different name (a nested function). */
function outermost(extents) {
  return extents.filter((e, i) => !extents.some((o, j) => j !== i && o.startLine <= e.startLine && o.endLine >= e.endLine && (o.endLine - o.startLine > e.endLine - e.startLine)));
}

/** Symbols and intra-file call edges of a PowerShell or Python file from extents and a token match against the file's own symbol table. */
export function tokenTable(lang, text, extents) {
  const lines = text.split('\n');
  const syms = outermost(extents);
  const seen = new Set(); const symbols = [];
  for (const e of syms) { if (seen.has(e.name)) continue; seen.add(e.name); symbols.push({ name: e.name, startLine: e.startLine, endLine: e.endLine, lines: e.endLine - e.startLine + 1 }); }
  const res = symbols.map((s) => {
    const last = s.name.split('.').pop();
    return { name: s.name, re: lang === 'ps' ? new RegExp(`(?<![\\w-])${escRe(last)}(?![\\w-])`, 'i') : new RegExp(`\\b${escRe(last)}\\b`) };
  });
  const calls = new Set();
  for (const s of symbols) {
    const body = lines.slice(s.startLine - 1, s.endLine).join('\n');
    for (const t of res) if (t.name !== s.name && t.re.test(body)) calls.add(`${s.name}\0${t.name}`);
  }
  const callList = [...calls].map((k) => k.split('\0')).sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
  let unresolvedCallShare = null;
  if (lang === 'ps') {
    const dynamic = (text.match(/^\s*[&.]\s+[$"'(]/gm) ?? []).length + (text.match(/\b(?:Invoke-Expression|iex)\b/gi) ?? []).length;
    unresolvedCallShare = dynamic + callList.length === 0 ? 0 : dynamic / (dynamic + callList.length);
  }
  return { symbols, calls: callList, unresolvedCallShare };
}

/** Python `import` / `from ... import` edges by regex, resolved to source files. */
export function pythonEdges(file, text, sourceSet) {
  const found = new Set();
  const base = dirOf(file);
  const tryMod = (dotted, from) => {
    const rel = dotted.replace(/\./g, '/');
    for (const root of from) for (const c of [`${root}${root ? '/' : ''}${rel}.py`, `${root}${root ? '/' : ''}${rel}/__init__.py`]) if (sourceSet.has(c)) found.add(c);
  };
  for (const m of text.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+([^\n#]+)/gm)) {
    const up = m[1].length;
    let root = base;
    for (let i = 1; i < up; i++) root = dirOf(root);
    const roots = up ? [root] : ['', base];
    if (m[2]) tryMod(m[2], roots);
    for (const n of m[3].replace(/[()]/g, '').split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean)) tryMod(m[2] ? `${m[2]}.${n}` : n, roots);
  }
  for (const m of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) for (const d of m[1].split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean)) tryMod(d, ['', base]);
  found.delete(file);
  return [...found].sort();
}

/**
 * Size state as of `until`, never later: with an explicit --until in the past, HEAD's line count and the commits after it would leak the
 * future into a window that is supposed to end at `until` (t/1133 review). When `until` is the newest commit (the default) HEAD IS the state
 * at `until`, so the HEAD line count is used and no extra git call is made per file.
 */
export function sizeStates(repo, config, sourceTs, files, until, warn) {
  const { ceilings } = config; const out = {};
  const untilMs = Date.parse(until);
  const leaky = untilMs < Date.parse(newestCommitDate(repo));
  for (const f of sourceTs) {
    const exemption = ceilings.exemptions[f];
    const ceiling = exemption ?? ceilings.source;
    const low = ceiling * (1 - ceilings.nearFraction);
    const log = (leaky || files[f].lines >= low) ? git(repo, ['log', '--no-merges', '--format=%H%x1f%aI', `--until=${until}`, '--', f], { allowFail: true }) : null;
    const rows = (log ?? '').split('\n').filter(Boolean).map((r) => r.split('\x1f')).filter(([, d]) => Date.parse(d) <= untilMs);
    let lines = files[f].lines; const cache = new Map();
    const textAt = (sha) => { if (!cache.has(sha)) cache.set(sha, git(repo, ['show', `${sha}:${f}`], { allowFail: true })); return cache.get(sha); };
    if (leaky) {
      if (rows.length === 0) continue; // the file did not exist yet at `until`
      const t = textAt(rows[0][0]);
      if (t === null) { warn(`size state of ${f}: cannot read it at ${rows[0][0].slice(0, 10)}; skipped`); continue; }
      lines = countLines(t);
    }
    if (!exemption && lines < low) continue;
    let nearDays = 0;
    if (lines >= low) {
      let spanStart = null;
      for (const [sha, date] of rows) {
        const text = textAt(sha);
        if (text === null) { warn(`size state of ${f}: cannot read it at ${sha.slice(0, 10)}; the near-ceiling span stops there`); break; }
        const n = countLines(text);
        if (n >= low) spanStart = Date.parse(date); else break;
      }
      if (spanStart !== null) nearDays = Math.max(0, Math.floor((untilMs - spanStart) / DAY_MS));
    }
    out[f] = { ceiling, exempt: exemption !== undefined, lines, nearDays, growth: exemption ? Math.round((lines / exemption - 1) * 10000) / 10000 : null };
  }
  return out;
}

function familyStats(kept, isSource, headDirCount) {
  const stats = new Map();
  for (const c of kept) {
    const byDir = new Map();
    for (const f of c.files.filter(isSource)) { const d = dirOf(f); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
    for (const [dir, fl] of byDir) {
      if ((headDirCount.get(dir) ?? 0) < 2) continue;
      const s = stats.get(dir) ?? { commits: 0, sibling: 0, contained: 0, tickets: new Set(), fileTickets: new Map() };
      s.commits++; if (fl.length >= 2) s.sibling++; if (byDir.size === 1) s.contained++;
      s.tickets.add(c.tickets[0]);
      for (const f of fl) { if (!s.fileTickets.has(f)) s.fileTickets.set(f, new Set()); s.fileTickets.get(f).add(c.tickets[0]); }
      stats.set(dir, s);
    }
  }
  return Object.fromEntries([...stats].sort(([a], [b]) => cmp(a, b)).map(([dir, s]) => [dir, {
    commits: s.commits, sibling: s.sibling, contained: s.contained, tickets: s.tickets.size,
    fileTickets: Object.fromEntries([...s.fileTickets].sort(([a], [b]) => cmp(a, b)).map(([f, t]) => [f, t.size])),
  }]));
}

const compactSymbolRows = (rows) => {
  const out = {};
  for (const r of rows) { ((out[r.file] ??= {})[r.symbol] ??= new Set()).add(r.ticket); }
  return Object.fromEntries(Object.keys(out).sort().map((f) => [f, Object.fromEntries(Object.keys(out[f]).sort().map((s) => [s, [...out[f][s]].sort()]))]));
};

/**
 * Runs the whole collect stage and returns the signals object (writeSignals writes it). `deps` can replace parseTs, extractors and git for tests.
 */
export async function collect({ repo, config, configSha, toolsRoot, windowDays, trainDays, until, changedSince = null, warn = makeWarn(), deps = {}, backfill = null }) {
  const scope = makeScope(config);
  const commit = git(repo, ['rev-parse', 'HEAD']).trim();
  const untilIso = until ?? newestCommitDate(repo);
  const windows = splitWindows({ until: untilIso, windowDays: windowDays ?? config.window.windowDays, trainDays: trainDays ?? config.window.trainDays });
  const parseTs = deps.parseTs ?? measure.parseTs;

  // 1. The tree at HEAD (never the working copy, so the output is a function of the commit hash).
  const tree = lsTree(repo).filter((e) => scope.inScope(e.path));
  const blobs = readBlobs(repo, tree.map((e) => e.sha));
  const text = new Map(tree.map((e) => [e.path, blobs.get(e.sha) ?? '']));
  const allPaths = new Set(lsTree(repo).map((e) => e.path));
  const sourcePaths = tree.map((e) => e.path).filter(scope.isSource);
  const testPaths = tree.map((e) => e.path).filter(scope.isTest);
  const sourceSet = new Set(sourcePaths); const testSet = new Set(testPaths);
  const files = {};
  for (const p of sourcePaths) files[p] = { lang: langOf(p), lines: countLines(text.get(p)) };
  const tests = Object.fromEntries(testPaths.map((p) => [p, countLines(text.get(p))]));
  for (const p of sourcePaths) { const t = scope.pairedTests(p, testSet); if (t.length) files[p].tests = t; }
  const headDirCount = new Map();
  for (const p of sourcePaths) headDirCount.set(dirOf(p), (headDirCount.get(dirOf(p)) ?? 0) + 1);
  const dirs = {};
  for (const [d, n] of [...headDirCount].sort(([a], [b]) => cmp(a, b))) {
    if (n < 2) continue;
    const members = sourcePaths.filter((p) => dirOf(p) === d);
    const barrel = ['index.ts', 'index.tsx'].map((b) => (d ? `${d}/${b}` : b)).find((b) => sourceSet.has(b)) ?? null;
    dirs[d] = { files: members, lines: members.reduce((a, p) => a + files[p].lines, 0), barrel, barrelLines: barrel ? files[barrel].lines : 0 };
  }

  // 2. AST passes at HEAD.
  const minLines = config.thresholds.split.minLines;
  const toolsExtractors = deps.extractors ?? defaultExtractors({ measure, toolsRoot, python: process.env.AITRIAD_PYTHON || undefined });
  const tsExtractor = deps.tsExtractor ?? (async (file, src) => topLevelExtents(await parseTs(repo, file, src, { toolsRoot }), src));
  const extractors = { ...toolsExtractors, '.ts': tsExtractor, '.tsx': tsExtractor };
  const infos = new Map(); const calls = {};
  for (const p of sourcePaths) {
    const lang = files[p].lang;
    try {
      if (lang === 'ts') {
        const info = analyzeAst(await parseTs(repo, p, text.get(p), { toolsRoot }), text.get(p));
        infos.set(p, info);
        files[p].symbols = info.symbols;
      } else if (files[p].lines >= minLines) {
        const ext = p.slice(p.lastIndexOf('.')).toLowerCase();
        const t = tokenTable(lang, text.get(p), await extractors[ext](p, text.get(p)));
        files[p].symbols = t.symbols; calls[p] = t.calls;
        if (t.unresolvedCallShare !== null) files[p].unresolvedCallShare = t.unresolvedCallShare;
      }
    } catch (err) {
      // One file that does not parse is a WARN. An environment fault (no pwsh, no node_modules, no python) is an ActionableError without kind 'parse':
      // abort, or a run could 'succeed' with every file skipped (t/1133 review B1).
      if ((err.name === 'ActionableError' || err.actionable) && err.kind !== 'parse') throw err;
      files[p].skipped = 'unparsable';
      warn(`skipped ${p}: unparsable at ${commit.slice(0, 10)} (${String(err.message).split('\n')[0].slice(0, 160)}); it gets no symbols, no references and cannot be nominated`);
    }
  }
  const resolveModule = (from, spec) => {
    const r = scope.resolveModule(from, spec, sourceSet);
    if (r && r.unresolved) return scope.resolveModule(from, spec, allPaths)?.unresolved ? r : null; // exists but is out of scope: no edge, no WARN
    return r;
  };
  const graph = buildGraph(infos, resolveModule, warn);
  for (const [f, list] of graph.calls) calls[f] = list;
  for (const p of sourcePaths) if (calls[p]) files[p].calls = calls[p];
  const fileEdges = new Map();
  for (const [from, m] of graph.files) for (const [to, syms] of m) if (sourceSet.has(to)) fileEdges.set(`${from}\0${to}`, syms.size);
  for (const p of sourcePaths) if (files[p].lang === 'py') for (const to of pythonEdges(p, text.get(p), sourceSet)) fileEdges.set(`${p}\0${to}`, fileEdges.get(`${p}\0${to}`) ?? 0);
  const importers = new Map();
  for (const k of fileEdges.keys()) { const [a, b] = k.split('\0'); if (!importers.has(b)) importers.set(b, new Set()); importers.get(b).add(a); }
  for (const p of sourcePaths) files[p].fanIn = importers.get(p)?.size ?? 0;
  for (const p of graph.barrels) files[p].barrel = true;

  // 3. History: ticket-grouped co-change on both sides of the split.
  const ticketIdOf = (m) => `${config.ticketIdPrefix}${m[1]}`;
  const refRe = config.refactorer;
  const refTests = [['subject', refRe.subjectRegex], ['body', refRe.bodyRegex], ['author', refRe.authorRegex]].filter(([, re]) => re).map(([k, re]) => [k, new RegExp(re, 'i')]);
  const isRefactorerCommit = (c) => refTests.some(([k, re]) => re.test(c[k] ?? ''));
  const docsRes = (config.docsPatterns ?? []).map((re) => new RegExp(re, 'i'));
  const isDocsFile = (p) => docsRes.some((re) => re.test(p));
  const filterOpts = { ticketRegex: config.ticketRegex, ticketId: ticketIdOf, maxFiles: config.maxFiles, isDocsFile, isRefactorerCommit };
  let commits = loadCommits(repo, { since: windows.start, until: windows.end });
  // t/1145: `backfill` = { headRefs (Map prNumber -> head branch of every MERGED PR) }; the PR-number and head-ref rules come from config.prHistory.
  let history = null;
  if (backfill) {
    const ph = config.prHistory;
    const prs = selectByHeadRef(squashCandidates(commits, new RegExp(ph.subjectRegex)), backfill.headRefs, new RegExp(ph.headRefRegex));
    const r = backfillPreSquash(repo, commits, prs, { namespace: ph.namespace, since: windows.start, until: windows.end, warn });
    commits = r.commits; history = { ...r.summary, source: 'pre-squash' };
  }
  const inWindow = splitCommits(commits, windows);
  // Exclusions over the whole window first; then each ticket goes to ONE side by its first kept commit and a straddler is dropped from both.
  const { kept: keptAll, excluded } = filterCommits([...inWindow.train, ...inWindow.heldOut], filterOpts);
  const assigned = assignTickets(keptAll, windows);
  const dropped = new Set(assigned.straddlers.map((x) => x.ticket));
  const reasonOf = new Map(excluded.map((e) => [e.sha, e.reason]));
  for (const c of keptAll) if (dropped.has(c.tickets[0])) reasonOf.set(c.sha, 'straddling_ticket');
  const sides = {};
  for (const [name, cs, kept] of [['train', inWindow.train, assigned.train], ['heldOut', inWindow.heldOut, assigned.heldOut]]) {
    const exclCommits = cs.filter((c) => reasonOf.has(c.sha)).map((c) => ({ sha: c.sha, reason: reasonOf.get(c.sha) }));
    const groups = groupByTicket(kept, { includeFile: scope.isSource });
    const testGroups = new Map(groupByTicket(kept, { includeFile: scope.isTest }).map((g) => [g.ticket, g.files]));
    const co = fileCochange(groups);
    const counts = {}; for (const e of exclCommits) counts[e.reason] = (counts[e.reason] ?? 0) + 1;
    sides[name] = {
      kept,
      data: {
        commits: cs.length, kept: kept.length, excluded: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => cmp(a, b))),
        tickets: groups.filter((g) => g.files.length).map((g) => {
          const tf = testGroups.get(g.ticket) ?? [];
          const lines = (list, m) => list.reduce((a, p) => a + (m(p) ?? 0), 0);
          return { ticket: g.ticket, files: g.files, editLines: lines(g.files, (p) => files[p]?.lines), testFiles: tf, testLines: lines(tf, (p) => tests[p]) };
        }),
        cochange: { files: co.files, pairs: co.pairs.filter((x) => x.shared >= 2) },
        families: familyStats(kept, scope.isSource, headDirCount),
      },
    };
  }

  // 4. Symbol-level history, only for the files a rule could nominate (the AST per commit is the expensive part).
  const focus = new Set();
  for (const p of sourcePaths) if (files[p].lines >= minLines && !files[p].skipped) focus.add(p);
  for (const x of sides.train.data.cochange.pairs) if (x.shared >= config.thresholds.merge.minTickets) for (const f of [x.a, x.b]) if (sourceSet.has(f) && files[f].lang !== 'ps') focus.add(f);
  for (const [d, s] of Object.entries(sides.train.data.families)) {
    if (s.commits >= config.thresholds.badSplit.minCommits && s.sibling / s.commits >= config.thresholds.badSplit.minSiblingCochange) for (const f of dirs[d].files) if (files[f].lang !== 'ps') focus.add(f);
  }
  const symbolWarn = (m) => warn(m.replace(/^skipped /, 'skipped (symbol history) '));
  for (const name of ['train', 'heldOut']) {
    const rows = await symbolChanges(repo, sides[name].kept, { extractors, warn: symbolWarn, includeFile: (f) => focus.has(f) });
    sides[name].data.symbolTickets = compactSymbolRows(rows);
  }

  // 5. Size state, reference edges for the focus files, scope.
  const sizeState = sizeStates(repo, config, sourcePaths.filter((p) => files[p].lang === 'ts'), files, windows.end, warn);
  let changed = null;
  if (changedSince) {
    const out = git(repo, ['diff', '--name-only', changedSince, 'HEAD']);
    changed = { ref: changedSince, files: out.split('\n').map((l) => l.trim()).filter(Boolean).sort() };
  }
  return {
    schema: 'cohesion-signals/1', commit, until: windows.end, configSha, windows, changedSince: changed,
    counts: {
      sourceFiles: sourcePaths.length, testFiles: testPaths.length, parsedTs: infos.size, skipped: sourcePaths.filter((p) => files[p].skipped).length,
      eligibleForSplit: sourcePaths.filter((p) => files[p].lines >= minLines && !files[p].skipped).length, symbolHistoryFiles: focus.size,
    },
    files, tests, dirs,
    refs: {
      files: [...fileEdges].map(([k, n]) => [...k.split('\0'), n]).sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1])),
      symbols: graph.symbolEdges.filter((e) => focus.has(e[0]) || focus.has(e[2])).sort((a, b) => cmp(a.join('\0'), b.join('\0'))),
    },
    ...(history ? { history } : {}), sizeState, straddlers: assigned.straddlers, train: sides.train.data, heldOut: sides.heldOut.data, warnings: [...warn.sink].sort(),
  };
}

export function writeSignals(signals, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'signals.json');
  fs.writeFileSync(file, toJson(signals));
  return file;
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw actionableError({ goal: 'Parse arguments', problem: `unexpected argument ${a}`, location: 'collect.mjs', nextSteps: ['Use --repo, --since, --out-dir, --config, --changed-since, --tools-root, --until'] });
    const val = argv[++i];
    if (val === undefined) throw actionableError({ goal: 'Parse arguments', problem: `${a} needs a value`, location: 'collect.mjs', nextSteps: [`Pass a value after ${a}`] });
    o[a.slice(2)] = val;
  }
  return o;
}

/** prNumber -> head branch of every merged PR, from `gh pr list`. ActionableError when gh fails (the train rule cannot be applied without it). */
export function ghMergedHeadRefs(repo, run = (a) => execFileSync('gh', a, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })) {
  let rows;
  try { rows = JSON.parse(run(['pr', 'list', '--state', 'merged', '--limit', '20000', '--json', 'number,headRefName'])); } catch (err) {
    throw actionableError({ goal: 'List merged PRs and their head branches', problem: String(err.stderr || err.message).trim().slice(0, 300), location: 'gh pr list', nextSteps: ['Run `gh auth status`', 'Run collect without --backfill to use the squash commits as they are'] });
  }
  return new Map(rows.map((r) => [r.number, r.headRefName]));
}

export async function main(argv) {
  const flags = new Set(['--backfill', '--fetch']);
  const bare = new Set(argv.filter((a) => flags.has(a)));
  argv = argv.filter((a) => !flags.has(a));
  const args = parseArgs(argv);
  const repo = path.resolve(args.repo ?? '.');
  const { config, configSha } = loadConfig(args.config ?? DEFAULT_CONFIG_PATH);
  let windowDays; let trainDays;
  if (args.since) {
    const m = /^(\d+)d$/.exec(args.since);
    if (!m) throw actionableError({ goal: 'Parse --since', problem: `"${args.since}" is not <N>d`, location: 'collect.mjs', nextSteps: ['Use for example --since 180d'] });
    windowDays = Number(m[1]); trainDays = Math.round((windowDays * config.window.trainDays) / config.window.windowDays);
  }
  const toolsRoot = args['tools-root'] ? path.resolve(args['tools-root']) : resolveToolsRoot(repo, git);
  const warn = makeWarn();
  let backfill = null;
  if (bare.has('--backfill') || bare.has('--fetch')) {
    if (bare.has('--fetch')) {
      try { fetchPrRefs(repo, { remote: config.prHistory.remote, refspec: config.prHistory.refspec }); } catch (err) { warn(`fetching ${config.prHistory.refspec} failed; using the PR refs already local (${String(err.problem ?? err.message).split('\n')[0]})`); }
    }
    backfill = { headRefs: ghMergedHeadRefs(repo) };
  }
  const signals = await collect({ repo, config, configSha, toolsRoot, windowDays, trainDays, until: args.until, changedSince: args['changed-since'] ?? null, warn, backfill });
  const file = writeSignals(signals, path.resolve(args['out-dir'] ?? DEFAULT_OUT_DIR));
  process.stdout.write(`signals: ${file} (commit ${signals.commit.slice(0, 10)}, ${signals.counts.sourceFiles} source files, ${signals.counts.eligibleForSplit} at ${config.thresholds.split.minLines}+ lines, ${signals.warnings.length} WARN)\n`);
  if (signals.history) process.stdout.write(`history: ${signals.history.replaced} train PRs replaced by ${signals.history.recovered} pre-squash commits (${signals.history.duplicates} duplicates skipped, ${signals.history.missingRef} PRs without a ref kept as squash, ${signals.history.warnings} WARN)
`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
