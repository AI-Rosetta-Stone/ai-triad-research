// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: the landed-split study. Implements operations/devops/cohesion/study-analysis-plan.md (sections 0-7, Amendment 1) and nothing else.
//
//   node study.mjs predict  [--repo .] [--dry-run] [--study-dir <dir>] [--tools-root <dir>] [--head-refs <json>] [--fetch] [--force]
//   node study.mjs mde      [--repo .] [--dry-run] [--study-dir <dir>] [--tools-root <dir>] [--head-refs <json>] [--fetch] [--force]
//   node study.mjs outcomes [--repo .] [--study-dir <dir>] [--tools-root <dir>] [--head-refs <json>] [--louvain-module <file>] [--fetch]
//
// Order is enforced (plan section 5): `predict` computes ONLY the replay prediction of each July family's LANDED partition on PRE-split tickets, writes
// <study-dir>/prediction.json (default operations/devops/cohesion/.cohesion/study) and study-preregistration.json (the SHA-256 of prediction.json, the
// plan's blob sha and last commit). `outcomes` REFUSES to run unless that file exists, its hash equals a recomputed hash of prediction.json and the plan's
// blob sha matches. Deterministic: seeded, sorted, no wall clock in any output. No model call, no network except `--fetch` (git fetch of the PR refs) and
// `gh pr list` (the merged train PRs) unless --head-refs supplies them.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** Read a file, or null when it does not exist. One read, no separate existence check (a check-then-use pair is a file-system race, CodeQL js/file-system-race). */
function readIfExists(file) {
  try { return fs.readFileSync(file); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
}
import {
  git, commitSymbols, filterCommits, ticketsOf, TOP_LEVEL,
} from './lib/git-cochange/index.mjs';
import { backfillPreSquash, fetchPrRefs, selectByHeadRef, squashCandidates } from './lib/git-cochange/pre-squash.mjs';
import { ghMergedHeadRefs } from './collect.mjs';
import * as measure from '../refactorer/measure.mjs';
import { analyzeAst, topLevelExtents } from './ts-graph.mjs';
import { makeScope } from './scope.mjs';
import { loadGraphologyLouvain, runLouvain, toPartition } from './louvain.mjs';
import { ticketCost, randomLayout, replayPartition, mulberry32 } from './lib/partition-replay/partition-replay.mjs';
import { analyse, areaOf, PLACEBO_OFFSET_DAYS } from './lib/study-stats/analysis.mjs';
import { dateMinusDays, DAY_MS, familyCommits, formTickets, makeIndex, makeWindows } from './lib/study-stats/tickets.mjs';
import { median } from './lib/study-stats/stats.mjs';
import { gitBlobSha, sha256Bytes, verifyPreregistration } from './lib/study-stats/prereg.mjs';
import {
  DEFAULT_CONFIG_PATH, TOOL_DIR, DEFAULT_OUT_DIR, actionableError, cmp, loadConfig, makeWarn, resolveToolsRoot, toJson,
} from './util.mjs';

/** Plan section 0: the data cut-off. */
export const CUTOFF_SHA = '518c2448c10fbcca419d3001d44207662bb058fe';
export const CUTOFF_ISO = '2026-12-04T12:55:55Z';
export const FAMILY_NAMES = Object.freeze(['prompts', 'debateEngine', 'turnPipeline', 'types', 'calibrationLogger', 'argumentNetwork', 'turnValidator', 'claimExtractionPipeline']);
export const SPLIT_DATES = Object.freeze(['2026-07-22', '2026-07-27']);
export const FAMILY_DIR = 'lib/debate';
export const PLAN_FILE = path.join(TOOL_DIR, 'study-analysis-plan.md');
export const PREREG_FILE = path.join(TOOL_DIR, 'study-preregistration.json');
export const DEFAULT_STUDY_DIR = path.join(DEFAULT_OUT_DIR, 'study');
export const LOUVAIN_SEEDS = Object.freeze(Array.from({ length: 20 }, (_, i) => i + 1));
const STUDY_SEED = 20261204;

// ---------------------------------------------------------------------------------------------------------------------------------
// git glue

/** Like git-cochange loadCommits, but from `rev` (the data cut-off), never from HEAD. Dates are AUTHOR dates; trimmed exactly to [since, until]. */
export function loadCommitsAt(repo, rev, { since, until }) {
  const args = ['log', rev, '--no-merges', '--no-renames', '--name-only', '--format=%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%b%x1d'];
  if (since) args.push(`--since=${new Date(Date.parse(since) - 2 * DAY_MS).toISOString()}`);
  const out = git(repo, args);
  const commits = [];
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    const [head, tail = ''] = rec.split('\x1d');
    const [sha, date, author, email, subject, body = ''] = head.split('\x1f');
    const ms = Date.parse(date);
    if ((since && ms < Date.parse(since)) || (until && ms > Date.parse(until))) continue;
    commits.push({ sha: sha.trim(), date, ms, author, email, subject, body, files: [...new Set(tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].sort(cmp) });
  }
  return commits.sort((a, b) => a.ms - b.ms || cmp(a.sha, b.sha));
}

/** The exclusion predicates of collect.mjs, from config. */
export function filterOptsOf(config) {
  const refRe = config.refactorer;
  const refTests = [['subject', refRe.subjectRegex], ['body', refRe.bodyRegex], ['author', refRe.authorRegex]].filter(([, re]) => re).map(([k, re]) => [k, new RegExp(re, 'i')]);
  const docsRes = (config.docsPatterns ?? []).map((re) => new RegExp(re, 'i'));
  return {
    ticketRegex: config.ticketRegex, ticketId: (m) => `${config.ticketIdPrefix}${m[1]}`, maxFiles: config.maxFiles,
    isDocsFile: (p) => docsRes.some((re) => re.test(p)), isRefactorerCommit: (c) => refTests.some(([k, re]) => re.test(c[k] ?? '')),
  };
}

const isBot = (c) => /\[bot\]\s*$/i.test(c.author ?? '') || /dependabot/i.test(c.author ?? '') || /dependabot/i.test(c.email ?? '') || /\[bot\]@/i.test(c.email ?? '');

/**
 * PURE (Amendment 1 item 5). Recovered commits (carrying `viaPr`) that are bots, empty (no files: an update-from-main or rebase-only commit leaves no patch)
 * or name no ticket are dropped and returned beside the rest. Direct commits on main and kept squash commits are never dropped here.
 * Returns { kept, dropped: [{ sha, ms, files, viaPr, reason }] }.
 */
export function cleanRecovered(commits, filterOpts) {
  const kept = []; const dropped = [];
  for (const c of commits) {
    if (c.viaPr === undefined) { kept.push(c); continue; }
    const reason = isBot(c) ? 'bot' : c.files.length === 0 ? 'empty' : ticketsOf(c, filterOpts.ticketRegex, filterOpts.ticketId).length === 0 ? 'no_ticket' : null;
    if (reason) dropped.push({ sha: c.sha, ms: c.ms, files: c.files, viaPr: c.viaPr, landedMs: c.landedMs, reason }); else kept.push(c);
  }
  return { kept, dropped };
}

/**
 * The study history (plan Amendment 1): main as of the data cut-off with each merged train PR's squash replaced by its pre-squash commits (AUTHOR dates),
 * recovered commits cleaned (item 5), then the git-cochange exclusions. Commits are loaded to the cut-off (not to a window end) so a recovered commit
 * authored before a boundary but landed after it is seen (item 8). Returns { commits (every cleaned commit with tickets[] and excluded), droppedRecovered,
 * summary, recoveredAll }.
 */
export function loadStudyHistory({ repo, config, since, headRefs, warn }) {
  const filterOpts = filterOptsOf(config);
  const ph = config.prHistory;
  let commits = loadCommitsAt(repo, CUTOFF_SHA, { since, until: CUTOFF_ISO });
  const prs = selectByHeadRef(squashCandidates(commits, new RegExp(ph.subjectRegex)), headRefs, new RegExp(ph.headRefRegex));
  const squashMs = new Map(prs.map((p) => [p.prNumber, commits.find((c) => c.sha === p.squashSha)?.ms]));
  const r = backfillPreSquash(repo, commits, prs, { namespace: ph.namespace, since, until: CUTOFF_ISO, warn });
  commits = r.commits.map((c) => (c.viaPr === undefined ? c : { ...c, landedMs: squashMs.get(c.viaPr) }));
  const recoveredAll = commits.filter((c) => c.viaPr !== undefined);
  const { kept, dropped } = cleanRecovered(commits, filterOpts);
  const { kept: keptF, excluded } = filterCommits(kept, filterOpts);
  const reasonOf = new Map(excluded.map((e) => [e.sha, e.reason]));
  const keptSet = new Set(keptF.map((c) => c.sha));
  const out = kept.map((c) => ({ ...c, tickets: ticketsOf(c, filterOpts.ticketRegex, filterOpts.ticketId), excluded: keptSet.has(c.sha) ? null : reasonOf.get(c.sha) }));
  const perPr = new Map(); for (const c of recoveredAll) perPr.set(c.viaPr, (perPr.get(c.viaPr) ?? 0) + 1);
  const sizes = [...perPr.values()].sort((a, b) => a - b);
  return {
    commits: out, droppedRecovered: dropped, recoveredAll,
    summary: {
      replacedPrs: r.summary.replaced, recovered: r.summary.recovered, duplicates: r.summary.duplicates, missingRef: r.summary.missingRef,
      recoveredDropped: dropped.length, recoveredTicketless: dropped.filter((d) => d.reason === 'no_ticket').length,
      commitsPerRecoveredPrMedian: sizes.length ? median(sizes) : null, commitsPerRecoveredPrP90: sizes.length ? sizes[Math.min(sizes.length - 1, Math.ceil(0.9 * sizes.length) - 1)] : null,
      cutoffRecoveredCrossing: recoveredAll.filter((c) => c.landedMs !== undefined && c.ms <= Date.parse(CUTOFF_ISO) && c.landedMs > Date.parse(CUTOFF_ISO)).length,
    },
  };
}

const countLines = (text) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

/** blob sha -> text through one `git cat-file --batch`. */
function readBlobs(repo, shas) {
  const uniq = [...new Set(shas)];
  const out = new Map();
  if (!uniq.length) return out;
  const buf = execFileSync('git', ['cat-file', '--batch'], { cwd: repo, input: `${uniq.join('\n')}\n`, maxBuffer: 1 << 30 });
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

/** Source files of the study areas at the last commit (cut-off history, first parent) at or before `ms`: Map path -> line count. Blob line counts are cached. */
export function treeLines(repo, ms, scope, cache) {
  const rev = git(repo, ['rev-list', '-1', '--first-parent', `--before=${new Date(ms).toISOString()}`, CUTOFF_SHA], { allowFail: true })?.trim();
  const files = new Map();
  if (!rev) return files;
  const entries = git(repo, ['ls-tree', '-r', '-z', rev]).split('\0').filter(Boolean).map((e) => { const tab = e.indexOf('\t'); return { path: e.slice(tab + 1), sha: e.slice(0, tab).split(' ')[2] }; })
    .filter((e) => scope.isSource(e.path) && areaOf(e.path));
  const need = entries.filter((e) => !cache.has(e.sha)).map((e) => e.sha);
  for (const [sha, text] of readBlobs(repo, need)) cache.set(sha, countLines(text));
  for (const e of entries) files.set(e.path, cache.get(e.sha) ?? 0);
  return files;
}

/** sha -> Map(file -> lines added + deleted) for area files, one `git log --numstat`. */
export function loadNumstat(repo, shas, keepFile) {
  const out = new Map();
  if (!shas.length) return out;
  const text = execFileSync('git', ['-c', 'core.quotepath=off', 'log', '--no-walk=unsorted', '--stdin', '--no-renames', '--numstat', '--format=%x1e%H'], { cwd: repo, input: `${shas.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 30 });
  for (const rec of text.split('\x1e')) {
    if (!rec.trim()) continue;
    const lines = rec.split(/\r?\n/); const sha = lines[0].trim(); const m = new Map();
    for (const l of lines.slice(1)) {
      const p = l.split('\t'); if (p.length < 3) continue;
      const f = p.slice(2).join('\t');
      if (!keepFile(f)) continue;
      m.set(f, (Number(p[0]) || 0) + (Number(p[1]) || 0));
    }
    out.set(sha, m);
  }
  return out;
}

const SPLIT_SUBJECT = /\b(split|decompos\w*|ADR-007)\b/i;

/**
 * Contamination marks for the control and placebo rules (plan section 2): per area file, when it was deleted or renamed (moved/merged), touched by a commit whose
 * subject says split/decompose/ADR-007 (itself split), or touched by a Refactorer commit. [{ file, ms, kind }].
 */
export function loadContamination(repo, commits, keepFile) {
  const rows = [];
  const withArea = commits.filter((c) => c.files.some(keepFile));
  for (const c of withArea) {
    if (c.excluded === 'refactorer') for (const f of c.files.filter(keepFile)) rows.push({ file: f, ms: c.ms, kind: 'refactorer' });
    if (SPLIT_SUBJECT.test(c.subject)) for (const f of c.files.filter(keepFile)) rows.push({ file: f, ms: c.ms, kind: 'split' });
  }
  const shas = withArea.map((c) => c.sha); const byMs = new Map(withArea.map((c) => [c.sha, c.ms]));
  if (shas.length) {
    const text = execFileSync('git', ['-c', 'core.quotepath=off', 'log', '--no-walk=unsorted', '--stdin', '-M', '--name-status', '--format=%x1e%H'], { cwd: repo, input: `${shas.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 30 });
    for (const rec of text.split('\x1e')) {
      if (!rec.trim()) continue;
      const lines = rec.split(/\r?\n/); const ms = byMs.get(lines[0].trim());
      for (const l of lines.slice(1)) {
        const p = l.split('\t');
        if (p[0] === 'D' && keepFile(p[1])) rows.push({ file: p[1], ms, kind: 'deleted' });
        else if (/^R/.test(p[0])) for (const f of p.slice(1)) if (keepFile(f)) rows.push({ file: f, ms, kind: 'moved' });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Families and the landed partition (plan section 0, 5)

/** The one commit that split `lib/debate/<name>.ts` on one of the two split dates (subject says split). ActionableError unless exactly one is found. */
export function findSplitCommit(repo, name) {
  const original = `${FAMILY_DIR}/${name}.ts`;
  const out = git(repo, ['log', CUTOFF_SHA, '--no-merges', '--format=%H%x1f%aI%x1f%s', '--', original]);
  const hits = out.split(/\r?\n/).filter(Boolean).map((l) => l.split('\x1f')).filter(([, date, subject]) => SPLIT_DATES.includes(date.slice(0, 10)) && /\bsplit\b/i.test(subject) && subject.includes(`${name}.ts`));
  if (hits.length !== 1) {
    throw actionableError({
      goal: `Identify the split commit of ${original}`, problem: `${hits.length} commits on ${SPLIT_DATES.join(' / ')} touch it with a subject naming a split of ${name}.ts`, location: original,
      nextSteps: ['Inspect `git log --follow` of the file', 'The study cannot define the family without exactly one split commit'],
    });
  }
  const [sha, date] = hits[0];
  return { sha, date: date.slice(0, 10), offset: /([+-]\d\d:\d\d)$/.exec(date)?.[1] ?? 'Z', authorDate: date };
}

/** The symbol table (name, lines) and intra-file references of a file's text. Parse errors propagate. */
export async function analyzeSource(repo, file, text, toolsRoot) {
  const info = analyzeAst(await measure.parseTs(repo, file, text, { toolsRoot }), text);
  return { symbols: info.symbols.map((s) => ({ name: s.name, lines: s.lines })), refs: info.symbolRefs, lines: countLines(text) };
}

/**
 * One family from its split commit: the original path plus the NON-TEST files the split commit added (the files that came out of it), the original's symbols
 * at the parent, and the LANDED partition: each parent symbol goes to the file that defines a symbol of the same name after the split (the original wins a tie;
 * otherwise the first added file by path); a symbol found nowhere (renamed or removed by the split) goes to the original's part and is listed `unmapped`.
 * barrelLines = the original's lines after the split minus the lines of the symbols it still declares (imports and re-exports), floor 0.
 */
export async function deriveFamily(repo, name, { toolsRoot, scope, warn }) {
  const original = `${FAMILY_DIR}/${name}.ts`;
  const split = findSplitCommit(repo, name);
  const status = git(repo, ['show', '--name-status', '--no-renames', '--format=', split.sha]).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  const dir = original.replace(/\.ts$/, '');
  const added = status.filter(([s, f]) => s === 'A' && f.startsWith(`${dir}/`) && scope.isSource(f)).map(([, f]) => f).sort(cmp);
  if (!added.length) throw actionableError({ goal: `Derive the family of ${original}`, problem: `split commit ${split.sha.slice(0, 10)} added no source file under ${dir}/`, location: original, nextSteps: ['Inspect the commit'] });
  const parentText = git(repo, ['show', `${split.sha}^:${original}`]);
  const parent = await analyzeSource(repo, original, parentText, toolsRoot);
  const post = new Map();
  for (const f of [original, ...added]) post.set(f, await analyzeSource(repo, f, git(repo, ['show', `${split.sha}:${f}`]), toolsRoot));
  const place = new Map(); const unmapped = [];
  for (const s of parent.symbols) {
    const home = [original, ...added].find((f) => post.get(f).symbols.some((x) => x.name === s.name));
    if (home) place.set(s.name, home); else { place.set(s.name, original); unmapped.push(s.name); }
  }
  const parts = [original, ...added].map((f) => ({ file: f, symbols: parent.symbols.filter((s) => place.get(s.name) === f).map((s) => s.name).sort(cmp) })).filter((p) => p.symbols.length);
  const keptInOriginal = post.get(original).symbols.reduce((a, s) => a + s.lines, 0);
  const barrelLines = Math.max(0, post.get(original).lines - keptInOriginal);
  const fileSet = git(repo, ['ls-tree', '-r', '--name-only', `${split.sha}^`]).split(/\r?\n/).filter(Boolean);
  const testSet = new Set(fileSet);
  const tests = scope.pairedTests(original, testSet);
  const pairedTests = [];
  for (const t of tests) pairedTests.push({ path: t, lines: countLines(git(repo, ['show', `${split.sha}^:${t}`])) });
  if (unmapped.length) warn(`${name}: ${unmapped.length} parent symbol(s) not found in any post-split file (kept in the original's part): ${unmapped.slice(0, 6).join(', ')}`);
  return {
    name, original, splitCommit: split.sha, splitDate: split.date, offset: split.offset, files: [original, ...added], parts, unmapped: unmapped.sort(cmp), barrelLines, pairedTests,
    parentSymbols: parent.symbols, parentRefs: parent.refs,
  };
}

/** [{ id, symbols }] for tickets: the symbols their commits edit in family files (unqualified names; <top-level> dropped). */
export async function ticketSymbols(repo, tickets, fileSet, { extractors, warn, cache }) {
  const out = [];
  for (const t of tickets) {
    const syms = new Set();
    for (const sha of t.shas) {
      for (const row of await commitSymbols(repo, sha, { extractors, warn, includeFile: (f) => fileSet.has(f), cache })) for (const s of row.symbols) if (s !== TOP_LEVEL) syms.add(s);
    }
    out.push({ id: t.ticket, symbols: [...syms].sort(cmp) });
  }
  return out;
}

function makeExtractors(repo, toolsRoot) {
  const ts = async (file, text) => topLevelExtents(await measure.parseTs(repo, file, text, { toolsRoot }), text);
  return { '.ts': ts, '.tsx': ts };
}

/** hash of the plan file as git stores it (git hash-object, which applies the repo's clean filters), falling back to the exact bytes. */
export function planBlobSha(file) {
  try { return execFileSync('git', ['hash-object', '--', path.basename(file)], { cwd: path.dirname(file), encoding: 'utf8' }).trim(); } catch { return gitBlobSha(fs.readFileSync(file)); }
}
function planLastCommit(file) {
  try { return execFileSync('git', ['log', '-1', '--format=%H', '--', path.basename(file)], { cwd: path.dirname(file), encoding: 'utf8' }).trim() || null; } catch { return null; }
}

function resolveHeadRefs(args, repo) {
  if (args['head-refs']) return new Map(Object.entries(JSON.parse(fs.readFileSync(args['head-refs'], 'utf8'))).map(([k, v]) => [Number(k), v]));
  return ghMergedHeadRefs(repo);
}

function setup(args) {
  const repo = path.resolve(args.repo ?? '.');
  const { config, configSha } = loadConfig(args.config ?? DEFAULT_CONFIG_PATH);
  const toolsRoot = args['tools-root'] ? path.resolve(args['tools-root'])
    : process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : resolveToolsRoot(repo, git);
  const warn = makeWarn([], !!args.quiet);
  const cutoff = git(repo, ['show', '-s', '--format=%cI', CUTOFF_SHA], { allowFail: true })?.trim();
  if (!cutoff || Date.parse(cutoff) !== Date.parse(CUTOFF_ISO)) {
    throw actionableError({ goal: 'Check the data cut-off commit', problem: `${CUTOFF_SHA} is not in this repository or its committer date (${cutoff}) is not ${CUTOFF_ISO}`, location: repo, nextSteps: ['Fetch origin/main', 'The cut-off is fixed by plan section 0'] });
  }
  return { repo, config, configSha, toolsRoot, warn, scope: makeScope(config), studyDir: path.resolve(args['study-dir'] ?? DEFAULT_STUDY_DIR) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// predict

export async function computePrediction(ctx, args = {}) {
  const { repo, config, configSha, toolsRoot, warn, scope } = ctx;
  const families = [];
  for (const name of FAMILY_NAMES) families.push(await deriveFamily(repo, name, { toolsRoot, scope, warn }));
  const since = new Date(Math.min(...families.map((f) => makeWindows(f.splitDate, f.offset).preStart)) - DAY_MS).toISOString();
  if (args.fetch) { try { fetchPrRefs(repo, { remote: config.prHistory.remote, refspec: config.prHistory.refspec }); } catch (err) { warn(`fetching the PR refs failed; using the refs already local (${String(err.problem ?? err.message).split('\n')[0]})`); } }
  const hist = loadStudyHistory({ repo, config, since, headRefs: resolveHeadRefs(args, repo), warn });
  const index = makeIndex(hist.commits);
  const extractors = makeExtractors(repo, toolsRoot);
  const cache = new Map();
  const out = [];
  for (const f of families) {
    const fileSet = new Set(f.files);
    const w = makeWindows(f.splitDate, f.offset);
    const { tickets } = formTickets(familyCommits(index, fileSet), { windows: w, numstat: new Map(), fileSet, cutoffMs: Date.parse(CUTOFF_ISO) });
    const pre = tickets.pre; // PRE-split tickets only: nothing after the split date is read below
    const symTickets = await ticketSymbols(repo, pre, new Set([f.original]), { extractors, warn, cache });
    const sink = []; const rw = (m) => sink.push(m);
    const symbols = f.parentSymbols;
    const known = new Set(symbols.map((s) => s.name));
    const refs = Object.fromEntries(Object.entries(f.parentRefs).filter(([k]) => known.has(k)).map(([k, v]) => [k, v.filter((x) => known.has(x) && x !== k)]));
    const record = replayPartition({
      candidateId: `study:${f.name}`, partitionSource: 'landed', symbols, refs, partition: f.parts.map((p) => ({ symbols: p.symbols })), tickets: symTickets,
      model: { barrelLines: f.barrelLines, pairedTests: f.pairedTests }, mode: 'split', config: config.costModel, warn: rw,
    });
    const scorable = record.heldOutTickets;
    out.push({
      family: f.name, original: f.original, splitCommit: f.splitCommit, splitDate: f.splitDate, offset: f.offset, files: f.files,
      parts: f.parts.map((p) => ({ file: p.file, symbols: p.symbols })), unmappedSymbols: f.unmapped, barrelLines: f.barrelLines, pairedTests: f.pairedTests,
      parentSymbolCount: symbols.length, preTickets: pre.length, scorableTickets: scorable, skippedTickets: pre.length - scorable,
      verdict: record.verdict, pass: record.verdict === 'pass', readCostChange: record.readCostChange,
      predictedCut: record.readCostChange === null ? null : Math.round(-record.readCostChange * 10000) / 10000,
      interval90: record.interval90, randomPercentile: record.randomPercentile, detail: record.detail,
    });
  }
  const planSha = planBlobSha(PLAN_FILE);
  return {
    schema: 'cohesion-study-prediction/1',
    plan: { file: 'operations/devops/cohesion/study-analysis-plan.md', blobSha: planSha, commit: planLastCommit(PLAN_FILE) },
    cutoff: { sha: CUTOFF_SHA, iso: CUTOFF_ISO }, configSha, costModel: config.costModel, history: hist.summary,
    note: 'replay prediction of each family\'s LANDED partition on PRE-split tickets only (plan section 5); no outcome is computed here',
    families: out,
  };
}

async function cmdPredict(args) {
  const ctx = setup(args);
  const t0 = Date.now();
  const prediction = await computePrediction(ctx, args);
  const text = toJson(prediction, true);
  const sha = sha256Bytes(Buffer.from(text));
  const lines = [];
  for (const f of prediction.families) {
    lines.push(`${f.family}: split ${f.splitCommit.slice(0, 10)} on ${f.splitDate}; family ${f.files.length} files; ${f.parts.length} parts; ${f.unmappedSymbols.length} unmapped symbols; ${f.preTickets} pre tickets (${f.scorableTickets} scorable): predicted cut ${f.predictedCut}, verdict ${f.verdict}, pass ${f.pass}`);
    for (const p of f.parts) lines.push(`    ${p.file}: ${p.symbols.length} symbols`);
    lines.push(`    files: ${f.files.join(', ')}`);
  }
  if (args['dry-run']) {
    process.stdout.write(`${lines.join('\n')}\nprediction sha256 (dry run, nothing written): ${sha}\nplan blob ${prediction.plan.blobSha} commit ${prediction.plan.commit}\nhistory: ${JSON.stringify(prediction.history)}\n${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
    return;
  }
  const predFile = path.join(ctx.studyDir, 'prediction.json');
  const prereg = {
    schema: 'cohesion-study-preregistration/1', plan: prediction.plan, cutoff: prediction.cutoff, predictionFile: '.cohesion/study/prediction.json', predictionSha256: sha,
    planBlobSha: prediction.plan.blobSha, planCommit: prediction.plan.commit,
  };
  const preregFile = args['prereg-file'] ? path.resolve(args['prereg-file']) : PREREG_FILE;
  const oldBytes = args.force ? null : readIfExists(preregFile);
  if (oldBytes) {
    const old = JSON.parse(oldBytes.toString('utf8'));
    if (old.predictionSha256 !== sha) {
      throw actionableError({ goal: 'Write the preregistration', problem: `${preregFile} already registers ${old.predictionSha256}, this prediction hashes to ${sha}`, location: preregFile, nextSteps: ['A registered prediction is not overwritten: restore the committed file or record a dated amendment', 'Pass --force only for a deliberate re-registration before any outcome (it also clears the registered MDE)'] });
    }
    if (old.mdeSha256) { prereg.mdeSha256 = old.mdeSha256; prereg.mdeFile = old.mdeFile; }
  }
  fs.mkdirSync(ctx.studyDir, { recursive: true });
  fs.writeFileSync(predFile, text);
  fs.writeFileSync(preregFile, toJson(prereg, true));
  process.stdout.write(`${lines.join('\n')}\nprediction: ${predFile}\npreregistration: ${preregFile} (sha256 ${sha})\nCommit the preregistration file, then run \`node study.mjs mde\`.\n`);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// partition vs random vs Louvain (plan section 7)

const layoutOf = (partition, lines) => {
  const partOf = new Map(); const partLines = [];
  partition.forEach((p, i) => { let n = 0; for (const s of p.symbols) { partOf.set(s, i); n += lines.get(s); } partLines.push(n); });
  return { partOf, partLines };
};
const medianCost = (tickets, layout, refs, model, open) => median(tickets.map((t) => ticketCost(t, layout, refs, model, open).cost));

/**
 * Cut (negative change = saving; reported as reduction = -change) of a partition on tickets, the landed partition's exact rank among `n` size-matched randoms
 * (the number of randoms with a strictly smaller reduction), and the 95th-percentile random reduction. Same cost model as lib/partition-replay.
 */
export function scorePartition({ symbols, refs, partition, tickets, model, config, partitions = null }) {
  const lines = new Map(symbols.map((s) => [s.name, s.lines]));
  const names = symbols.map((s) => s.name);
  const refMap = new Map(Object.entries(refs ?? {}));
  const mdl = { barrelLines: model.barrelLines ?? 0, barrelFiles: (model.barrelLines ?? 0) > 0 ? 1 : 0, testLines: (model.pairedTests ?? []).reduce((a, t) => a + t.lines, 0), testFiles: (model.pairedTests ?? []).length };
  const before = layoutOf([{ symbols: names }], lines);
  const open = config.openChargeLines;
  const beforeModel = { ...mdl, barrelLines: 0, barrelFiles: 0 };
  const beforeMedian = medianCost(tickets, before, refMap, beforeModel, open);
  const reduction = (layout) => 1 - medianCost(tickets, layout, refMap, mdl, open) / beforeMedian;
  const landed = layoutOf(partition, lines);
  const own = reduction(landed);
  const rand = mulberry32(config.seed);
  const randoms = [];
  for (let i = 0; i < (partitions ?? config.randomPartitions); i++) randoms.push(reduction(randomLayout(names, landed.partLines, lines, rand)));
  const sorted = [...randoms].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((config.randomPercentile / 100) * sorted.length) - 1))];
  return { reduction: own, randomsBelow: randoms.filter((r) => r < own).length, randomCount: randoms.length, random95: p95, beat95: own > p95, reductionOf: (part) => reduction(layoutOf(part, lines)) };
}

/** Louvain baseline partition of the parent symbols: intra-file references (helpers removed as in nominate.mjs) plus normalised pre-split ticket co-change. */
export function louvainPartition({ symbols, refs, preTickets, louvain, seed, config }) {
  const names = symbols.map((s) => s.name).sort(cmp);
  const t = config.thresholds.split; const cfg = config.baselinePartition;
  const fanIn = new Map();
  for (const [a, tos] of Object.entries(refs)) for (const b of tos) { if (a === b) continue; if (!fanIn.has(b)) fanIn.set(b, new Set()); fanIn.get(b).add(a); }
  const cutoff = Math.max(t.helperMinFanIn, Math.ceil(t.helperShare * (names.length - 1)));
  const helpers = new Set([...fanIn].filter(([, c]) => c.size >= cutoff).map(([n]) => n));
  const edgeMap = new Map(); const bump = (a, b, w) => { const k = cmp(a, b) < 0 ? `${a}\0${b}` : `${b}\0${a}`; edgeMap.set(k, (edgeMap.get(k) ?? 0) + w); };
  for (const [a, tos] of Object.entries(refs)) for (const b of tos) if (a !== b && !helpers.has(a) && !helpers.has(b)) bump(a, b, cfg.callWeight);
  const shared = new Map();
  for (const tk of preTickets) { const l = tk.symbols.filter((s) => names.includes(s)).sort(cmp); for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) shared.set(`${l[i]}\0${l[j]}`, (shared.get(`${l[i]}\0${l[j]}`) ?? 0) + 1); }
  const maxShared = Math.max(1, ...shared.values());
  for (const [k, n] of shared) { const [a, b] = k.split('\0'); if (!helpers.has(a) && !helpers.has(b)) bump(a, b, (cfg.cochangeWeight * n) / maxShared); }
  const edges = [...edgeMap].map(([k, weight]) => { const [a, b] = k.split('\0'); return { a, b, weight: Math.round(weight * 1e6) / 1e6 }; }).sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b));
  if (!edges.length) return [{ symbols: names }];
  const degree = new Map();
  for (const e of edges) { degree.set(e.a, (degree.get(e.a) ?? 0) + 1); degree.set(e.b, (degree.get(e.b) ?? 0) + 1); }
  const r = runLouvain(louvain, { nodes: names, edges, seed, resolution: 1.0 }, `study louvain seed ${seed}`);
  return toPartition(names, r.communities, degree);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// outcomes

async function gatherData(ctx, args, prediction) {
  const { repo, config, warn, scope } = ctx;
  const treatedMeta = prediction.families;
  const dates = [...new Set(treatedMeta.map((f) => `${f.splitDate}|${f.offset}`))].sort();
  const placeboKeys = [...new Set(treatedMeta.map((f) => `${dateMinusDays(f.splitDate, PLACEBO_OFFSET_DAYS)}|${f.offset}`))].sort();
  const earliest = Math.min(...[...dates, ...placeboKeys].map((k) => { const [d, off] = k.split('|'); return makeWindows(d, off).preStart; }));
  if (args.fetch) { try { fetchPrRefs(repo, { remote: config.prHistory.remote, refspec: config.prHistory.refspec }); } catch (err) { warn(`fetching the PR refs failed; using the refs already local (${String(err.problem ?? err.message).split('\n')[0]})`); } }
  const hist = loadStudyHistory({ repo, config, since: new Date(earliest - DAY_MS).toISOString(), headRefs: resolveHeadRefs(args, repo), warn });
  const keepFile = (f) => scope.isSource(f) && !!areaOf(f);
  const numstat = loadNumstat(repo, hist.commits.filter((c) => !c.excluded && c.files.some(keepFile)).map((c) => c.sha), keepFile);
  const cache = new Map(); const trees = {};
  for (const k of [...dates, ...placeboKeys]) {
    const [d, off] = k.split('|'); const w = makeWindows(d, off);
    trees[d] = { at: treeLines(repo, w.preEnd, scope, cache), postStart: treeLines(repo, w.postStart, scope, cache) };
  }
  const contamination = loadContamination(repo, hist.commits, keepFile);
  const data = {
    commits: hist.commits, droppedRecovered: hist.droppedRecovered, numstat, cutoffMs: Date.parse(CUTOFF_ISO), cutoffIso: CUTOFF_ISO, trees, contamination,
    treated: treatedMeta.map((f) => ({ name: f.family, files: f.files, splitDate: f.splitDate, offset: f.offset, predictedCut: f.predictedCut, predictedPass: f.pass, predictedVerdict: f.verdict })),
  };
  return { data, hist, treatedMeta, analysisOpts: { seed: STUDY_SEED, minTickets: config.costModel.minTickets, openChargeLines: config.costModel.openChargeLines } };
}

async function gatherAndAnalyse(ctx, args, prediction, mdeJson) {
  const { repo, config, toolsRoot, warn, scope } = ctx;
  const louvain = args['louvain-module'] ? (await import(pathToFileURL(path.resolve(args['louvain-module'])).href)).default : await loadGraphologyLouvain();
  const { data, hist, treatedMeta, analysisOpts } = await gatherData(ctx, args, prediction);
  const result = analyse(data, { ...analysisOpts, mde: mdeJson });
  result.history = hist.summary;

  // Partition vs random vs Louvain on POST-split tickets (modelled cost: circular for the pre/post comparison, fine between partitions on the same tickets).
  const index = makeIndex(hist.commits);
  const extractors = makeExtractors(repo, toolsRoot);
  const symCache = new Map();
  result.partitionComparison = [];
  for (const f of treatedMeta) {
    const fam = await deriveFamily(repo, f.family, { toolsRoot, scope, warn });
    const fileSet = new Set(f.files); const w = makeWindows(f.splitDate, f.offset);
    const { tickets } = formTickets(familyCommits(index, fileSet), { windows: w, numstat: new Map(), fileSet, cutoffMs: Date.parse(CUTOFF_ISO) });
    const known = new Set(fam.parentSymbols.map((s) => s.name));
    const refs = Object.fromEntries(Object.entries(fam.parentRefs).filter(([k]) => known.has(k)).map(([k, v]) => [k, v.filter((x) => known.has(x) && x !== k)]));
    const post = (await ticketSymbols(repo, tickets.post, fileSet, { extractors, warn, cache: symCache })).map((t) => ({ id: t.id, symbols: t.symbols.filter((s) => known.has(s)) })).filter((t) => t.symbols.length);
    const pre = (await ticketSymbols(repo, tickets.pre, new Set([f.original]), { extractors, warn, cache: symCache }));
    const row = { family: f.family, postTickets: post.length };
    if (post.length < config.costModel.minTickets) { result.partitionComparison.push({ ...row, watchlist: true }); continue; }
    const landedPartition = f.parts.map((p) => ({ symbols: p.symbols }));
    const sc = scorePartition({ symbols: fam.parentSymbols, refs, partition: landedPartition, tickets: post, model: { barrelLines: f.barrelLines, pairedTests: f.pairedTests }, config: config.costModel });
    const lvCuts = LOUVAIN_SEEDS.map((seed) => sc.reductionOf(louvainPartition({ symbols: fam.parentSymbols, refs, preTickets: pre, louvain, seed, config })));
    result.partitionComparison.push({ ...row, landedCut: sc.reduction, randomsBelow: sc.randomsBelow, randomCount: sc.randomCount, random95: sc.random95, beat95: sc.beat95, louvainMedianCut: median(lvCuts), louvainBeatsLanded: median(lvCuts) > sc.reduction });
  }
  result.partitionBeat95 = `${result.partitionComparison.filter((r) => r.beat95).length} of ${treatedMeta.length} landed partitions beat the 95th percentile of 200 size-matched random partitions (no pooled p-value)`;
  return result;
}

const f4 = (x) => (x === null || x === undefined ? 'n/a' : Number(x).toFixed(4));
const pct = (x) => (x === null || x === undefined || Number.isNaN(x) ? 'n/a' : `${(100 * x).toFixed(1)}%`);

/** The text report (plan section 7 and Amendment 1 items 3, 5, 6, 7, 8). */
export function renderReport(r, { planSha, planCommit, predictionSha, mdeSha }) {
  const L = [];
  L.push(`# Landed-split study: outcomes (t/1135)`, '', `Plan blob ${planSha}, plan commit ${planCommit}; prediction sha256 ${predictionSha}; mde sha256 ${mdeSha}; data cut-off ${r.cutoff} (${r.options.seed ? 'seed ' + r.options.seed : ''}).`, '');
  L.push(`Treated families remaining ${r.treatedRemaining} of 8; dropped (fewer than ${r.options.minTickets} tickets in a window): ${r.treatedDropped.length ? r.treatedDropped.map((d) => `${d.name} (${d.nPre}/${d.nPost})`).join(', ') : 'none'}.`);
  L.push(`Caveat: ${r.correlationNote}.`, '');
  L.push('Pre-window tickets and ticketless commits per family (the floor is not lowered):', '', '| family | pre tickets | post tickets | pre commits touching the family | of which ticketless | ticketless share |', '|---|---|---|---|---|---|');
  for (const c of r.preCause) L.push(`| ${c.family} | ${c.preTickets} | ${c.postTickets} | ${c.preCommits} | ${c.ticketlessPreCommits} | ${pct(c.ticketlessPreShare)} |`);
  if (r.treatedRemaining < 6) {
    L.push('', `Only ${r.treatedRemaining} treated families pass the ${r.options.minTickets}-ticket floor in both windows, fewer than 6: this is the plan's table-only branch. The cause is pre-split commits that carry no ticket id (shares above), so too few pre-window tickets exist. No inference is drawn: no interval is reported. The stop rule is not triggered.`, '');
  }
  const label = { P: 'P (primary): commits to land', S1: 'S1: lines changed in family files', S2: 'S2: share of tickets with a fix-up commit', cost: 'Modelled read cost (CIRCULAR, not evidence)', Pevents: 'P_events (sensitivity): landing events per ticket' };
  for (const oc of ['P', 'S1', 'S2', 'cost', 'Pevents']) {
    L.push(`## ${label[oc]}`, '');
    for (const [v, t] of Object.entries(r.tables[oc])) {
      if (!t.rows) continue;
      L.push(`### ${oc}, statistic: ${v}`, '', '| family | pre | post | shift | controls shift | d_f | tickets pre/post |', '|---|---|---|---|---|---|---|');
      for (const row of t.rows) L.push(`| ${row.family} | ${f4(row.pre)} | ${f4(row.post)} | ${f4(row.shift)} | ${f4(row.controlShift)} | ${f4(row.d)} | ${row.nPre}/${row.nPost} |`);
      const i = t.inference;
      if (i.withheld) L.push('', i.withheld);
      else {
        L.push('', `Hodges-Lehmann estimate ${f4(i.hl.estimate)}; exact signed-rank interval [${f4(i.hl.lower)}, ${f4(i.hl.upper)}], achieved coverage ${pct(i.hl.coverage)} (assumes d_f symmetric about their centre; n=8 cannot check it).`);
        L.push(`Exact sign-test interval [${f4(i.sign.lower)}, ${f4(i.sign.upper)}], achieved coverage ${pct(i.sign.coverage)} (no symmetry needed). The headline is the signed-rank interval${(i.hl.lower > 0 || i.hl.upper < 0) !== (i.sign.lower > 0 || i.sign.upper < 0) ? '; THE TWO INTERVALS DISAGREE about zero' : '; the two intervals agree about zero'}.`);
        L.push(`Exact signed-rank p (2^n sign patterns): two-sided ${f4(i.signedRankTest.pTwoSided)}, one-sided (decrease) ${f4(i.signedRankTest.pLess)}, one-sided (increase) ${f4(i.signedRankTest.pGreater)}.`);
      }
      L.push(`Placebo: ${t.placebo.n} families, d_f SD ${f4(t.placebo.dSd)}, d_f median ${f4(t.placebo.dMedian)}, raw shift median ${f4(t.placebo.rawShiftMedian)}; treated raw shift median ${f4(t.treatedShiftMedian)}. ${t.regressionToTheMean}.`, '');
    }
  }
  L.push('## Source dependence (Amendment 1 item 7)', '', r.sourceDependence.evaluated ? r.sourceDependence.wording : 'not evaluated (an interval is missing)', '');
  L.push('## Minimum detectable effect (plan section 4; registered in mde.json before outcomes)', '');
  if (!r.mde.computable) L.push(`Not computable: ${r.mde.reason}. Interval-only report.`);
  else if (r.mde.mdeLog === null) L.push(r.mde.note);
  else L.push(`MDE ${f4(r.mde.mdeLog)} log units (80% power, 5% two-sided, n=8, exact signed-rank, ${r.mde.draws} seeded draws, grid ${r.mde.grid}, ${r.mde.placeboCount} placebo d_f, SD ${f4(r.mde.placeboSd)}). At the treated pre-period level m=${f4(r.mde.preLevelM)}: commits per ticket ${f4(r.mde.commitsBefore)} -> ${f4(r.mde.commitsAfter)} (change ${f4(r.mde.change)}), a ${pct(r.mde.percentCut)} cut. ${r.mde.wording}.`);
  if (!r.mde.computable) L.push('', 'Because the MDE is not computable, the placebo baseline is also unavailable. Regression to the mean rests on the matched controls only.');
  L.push('', '## Pre-trend check', '', '| family | slope | controls slope | difference | flagged (>2 SD of placebo slope differences) |', '|---|---|---|---|---|');
  for (const p of r.pretrend) L.push(`| ${p.family} | ${f4(p.slope)} | ${f4(p.controlSlope)} | ${f4(p.diff)} | ${p.flagged} |`);
  L.push('', `Placebo slope-difference SD ${f4(r.placeboSlopeDiffSd)} over ${r.placeboSlopeDiffCount} families. Headline keeps flagged families.`, '');
  L.push('## Placebo', '', `${r.placebo.pairs} (date, family) pairs, ${r.placebo.distinctFamilies} distinct families, over ${Object.keys(r.placebo.dates).length} placebo dates; d_f SD ${f4(r.placebo.dPSd)}; per date: ${JSON.stringify(r.placebo.dates)}. ${r.placebo.note}.`, '');
  L.push('## Straddlers (tickets dropped for commits in more than one of pre / settling / post), per treated family and window', '', '| family | straddlers | counted in pre | in settling | in post | settling-only tickets excluded |', '|---|---|---|---|---|---|');
  for (const s of r.straddlers) L.push(`| ${s.family} | ${s.straddlers} | ${s.straddlersByWindow.pre} | ${s.straddlersByWindow.settle} | ${s.straddlersByWindow.post} | ${s.settleOnly} |`);
  L.push('', '## Recovered commits dropped, per window (treated families; Amendment 1 items 5 and 6)', '');
  for (const w of ['pre', 'post']) {
    const t = r.recoveryTotals[w];
    L.push(`- ${w}: the empty-commit proxy dropped ${t.empty} recovered commits; bot drops ${t.bot}; ticketless drops ${t.no_ticket}; recovered commits counted ${t.recoveredCounted} from ${t.replacedPrs} replaced PRs.`);
  }
  L.push('');
  L.push('## Prediction check (sign agreement only)', '', '| family | predicted cut | predicted pass | d_f (P) | sign agrees |', '|---|---|---|---|---|');
  for (const p of r.predictionCheck) L.push(`| ${p.family} | ${f4(p.predictedCut)} | ${p.predictedPass} | ${f4(p.d)} | ${p.signAgrees} |`);
  L.push('', `${r.predictionAgreeCount} of ${r.predictionCheck.length} agree in sign.`, '');
  const q = r.prediction2x2; const names = (a) => (a.length ? a.join(', ') : '-');
  L.push('Full 2x2 (predicted replay verdict by sign of realised d_f on P):', '', '| predicted | d_f < 0 | d_f = 0 | d_f > 0 |', '|---|---|---|---|');
  for (const k of ['pass', 'fail']) L.push(`| ${k} | ${q[k].negative.length}: ${names(q[k].negative)} | ${q[k].zero.length}: ${names(q[k].zero)} | ${q[k].positive.length}: ${names(q[k].positive)} |`);
  L.push('', `Watchlist (replay could not score them), listed apart: ${q.watchlist.length ? q.watchlist.map((w) => `${w.family} (d_f ${f4(w.d)})`).join(', ') : 'none'}.`);
  if (q.noDf.length) L.push(`No realised d_f (below the ticket floor): ${q.noDf.map((w) => `${w.family} (${w.verdict})`).join(', ')}.`);
  L.push('');
  L.push('## Landed partition vs random vs Louvain (post-split tickets, modelled cost: circular against pre-split, fine between partitions)', '', '| family | post tickets | landed cut | rank among 200 randoms (below) | random p95 | beats p95 | Louvain median cut (seeds 1..20) |', '|---|---|---|---|---|---|---|');
  for (const p of r.partitionComparison) L.push(p.watchlist ? `| ${p.family} | ${p.postTickets} | watchlist | | | | |` : `| ${p.family} | ${p.postTickets} | ${f4(p.landedCut)} | ${p.randomsBelow} of ${p.randomCount} | ${f4(p.random95)} | ${p.beat95} | ${f4(p.louvainMedianCut)} |`);
  L.push('', r.partitionBeat95, '');
  L.push('## Controls, reuse, exclusions and recovered commits', '', `Control reuse (uses): ${r.controlUse.map((c) => `${c.name} x${c.uses}`).join(', ')}.`, '');
  for (const f of r.treated) {
    L.push(`- ${f.name}: controls ${f.controls.map((c) => `${c.name}${c.notTopQuartile ? ' (not top quartile)' : ''}`).join(', ')}; tickets ${f.nPre}/${f.nPost}; dropped ${JSON.stringify(f.dropped)}`);
    for (const w of ['pre', 'post']) L.push(`    ${w}: exclusions ${JSON.stringify(f.exclusion[w])}; recovery ${JSON.stringify(f.recovery[w])}`);
    L.push(`    recovered commits crossing a boundary (authored before, landed at or after): ${JSON.stringify(f.recovery.crossing)}`);
  }
  L.push('', `History: ${JSON.stringify(r.history)}`, '', `Winsorising caps (raw scale, 95th percentile of pooled pre-period tickets): ${JSON.stringify(r.caps)}`, '', `Stages in order: ${r.stages.join('; ')}.`, '');
  return `${L.join('\n')}\n`;
}

const preregPath = (args) => (args['prereg-file'] ? path.resolve(args['prereg-file']) : PREREG_FILE);
const planPath = (args) => (args['plan-file'] ? path.resolve(args['plan-file']) : PLAN_FILE);

/** `mde`: the registered MDE (plan section 4) from placebo and treated PRE data only. Needs the registered prediction; records mde.json's SHA-256 in the preregistration. */
async function cmdMde(args) {
  const studyDir = path.resolve(args['study-dir'] ?? DEFAULT_STUDY_DIR);
  const preregFile = preregPath(args);
  const preregBytes = readIfExists(preregFile);
  if (!preregBytes) {
    throw actionableError({ goal: 'Register the MDE', problem: `${preregFile} does not exist: the prediction is registered first (study.mjs predict)`, location: preregFile, nextSteps: ['Run `node study.mjs predict`, commit the preregistration, then run mde'] });
  }
  const predFile = path.join(studyDir, 'prediction.json');
  const old = JSON.parse(preregBytes.toString('utf8'));
  const predBytes = readIfExists(predFile);
  if (!predBytes || sha256Bytes(predBytes) !== old.predictionSha256) {
    throw actionableError({ goal: 'Register the MDE', problem: `prediction.json is missing or its SHA-256 does not match the registered ${old.predictionSha256}`, location: predFile, nextSteps: ['Restore the registered prediction.json before computing the MDE'] });
  }
  const ctx = setup(args);
  const { data, analysisOpts } = await gatherData(ctx, args, JSON.parse(predBytes.toString('utf8')));
  const mde = analyse(data, { ...analysisOpts, mdeOnly: true });
  const text = toJson(mde, true);
  const sha = sha256Bytes(Buffer.from(text));
  if (args['dry-run']) { process.stdout.write(`${text}mde sha256 (dry run, nothing written): ${sha}\n`); return; }
  if (old.mdeSha256 && old.mdeSha256 !== sha && !args.force) {
    throw actionableError({ goal: 'Register the MDE', problem: `${preregFile} already registers mde ${old.mdeSha256}, this MDE hashes to ${sha}`, location: preregFile, nextSteps: ['A registered MDE is not overwritten: restore the committed file or record a dated amendment', 'Pass --force only for a deliberate re-registration before any outcome'] });
  }
  fs.mkdirSync(studyDir, { recursive: true });
  fs.writeFileSync(path.join(studyDir, 'mde.json'), text);
  fs.writeFileSync(preregFile, toJson({ ...old, mdeFile: '.cohesion/study/mde.json', mdeSha256: sha }, true));
  process.stdout.write(`mde: ${path.join(studyDir, 'mde.json')}\npreregistration: ${preregFile} (prediction ${old.predictionSha256}, mde ${sha})\nCommit the preregistration file, then run \`node study.mjs outcomes\`.\n`);
}

async function cmdOutcomes(args) {
  const studyDir = path.resolve(args['study-dir'] ?? DEFAULT_STUDY_DIR);
  const { prereg, predictionBytes, mdeBytes } = verifyPreregistration({
    preregFile: preregPath(args), predictionFile: path.join(studyDir, 'prediction.json'), mdeFile: path.join(studyDir, 'mde.json'), planFile: planPath(args), planBlobSha,
  });
  const ctx = setup(args);
  const prediction = JSON.parse(predictionBytes.toString('utf8'));
  const result = await gatherAndAnalyse(ctx, args, prediction, JSON.parse(mdeBytes.toString('utf8')));
  fs.mkdirSync(studyDir, { recursive: true });
  fs.writeFileSync(path.join(studyDir, 'outcomes.json'), toJson(result, true));
  fs.writeFileSync(path.join(studyDir, 'report.md'), renderReport(result, { planSha: prereg.planBlobSha, planCommit: prereg.planCommit, predictionSha: prereg.predictionSha256, mdeSha: prereg.mdeSha256 }));
  process.stdout.write(`outcomes: ${path.join(studyDir, 'outcomes.json')}\nreport: ${path.join(studyDir, 'report.md')}\n`);
}

export function parseArgs(argv) {
  const flags = new Set(['--dry-run', '--fetch', '--force', '--quiet']);
  const [cmd, ...rest] = argv; const o = { _: cmd };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw actionableError({ goal: 'Parse arguments', problem: `unexpected argument ${a}`, location: 'study.mjs', nextSteps: ['Use predict, mde or outcomes with --repo, --study-dir, --tools-root, --head-refs, --louvain-module, --dry-run, --fetch'] });
    if (flags.has(a)) { o[a.slice(2)] = true; continue; }
    const v = rest[++i];
    if (v === undefined) throw actionableError({ goal: 'Parse arguments', problem: `${a} needs a value`, location: 'study.mjs', nextSteps: [`Pass a value after ${a}`] });
    o[a.slice(2)] = v;
  }
  return o;
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args._ === 'predict') return cmdPredict(args);
  if (args._ === 'mde') return cmdMde(args);
  if (args._ === 'outcomes') return cmdOutcomes(args);
  throw actionableError({ goal: 'Run the study', problem: `unknown sub-command ${JSON.stringify(args._)}`, location: 'study.mjs', nextSteps: ['node study.mjs predict   (first: replay prediction, writes the preregistration)', 'node study.mjs mde       (second: the MDE from placebo and treated PRE data; registers its hash)', 'node study.mjs outcomes  (refuses unless prediction, mde and plan hashes all match)'] });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
