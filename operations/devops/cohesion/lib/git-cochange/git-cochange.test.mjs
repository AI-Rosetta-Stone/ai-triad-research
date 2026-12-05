// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1131: git-cochange over a scripted temporary git repo. TS and PS extractors are stubs (line-based), Python uses the real
// `python -I` helper (skipped loudly without python).
// Run: node --test operations/devops/cohesion/lib/git-cochange/git-cochange.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { analyze as analyze0, assignTickets, commitSymbols, fileCochange, filterCommits as filterCommits0, groupByTicket, loadCommits, parseDiff, splitCommits, splitWindows as splitWindows0, symbolChanges, ticketsOf as ticketsOf0, TOP_LEVEL } from './index.mjs';
import { defaultExtractors, pythonExtractor, symbolsFromAst } from './extractors.mjs';
import { compare as compare0, compilePattern, checkCrosscheckArgs, parseSince } from './crosscheck.mjs';
import { parseArgs as parseCliArgs } from './cli.mjs';

// The library has no repo-specific defaults, so the tests supply their own example config (it happens to look like this repo's).
const RULES = { ticketRegex: /(?<![\w/])t\/(\d+)\b/gi, maxFiles: 20, isDocsFile: (p) => /\.(?:md|mdx|txt|rst)$/i.test(p) || /^docs\//i.test(p) };
const CFG = { ...RULES, windowDays: 180, trainDays: 120 };
const analyze = (repo, c = {}) => analyze0(repo, { ...CFG, ...c });
const filterCommits = (commits, o = {}) => filterCommits0(commits, { ...RULES, ...o });
const splitWindows = (o) => splitWindows0({ windowDays: 180, trainDays: 120, ...o });
const ticketsOf = (c, re = RULES.ticketRegex, id) => ticketsOf0(c, re, id);
const compare = (repo, o = {}) => compare0(repo, { ...RULES, ...o });

const HAS_PY = spawnSync('python', ['-I', '-c', 'import ast'], { encoding: 'utf8' }).status === 0;
const needPy = { skip: !HAS_PY && 'python is not on PATH' };
const T0 = Date.parse('2026-01-01T12:00:00Z');
const DAY = 86400000;

/** A scripted repo: commit({ day, msg, files: {path: text|null}, author }) with a fixed date `day` days after T0. */
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1131-'));
  const g = (day, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: new Date(T0 + day * DAY).toISOString(), GIT_COMMITTER_DATE: new Date(T0 + day * DAY).toISOString(), GIT_CONFIG_NOSYSTEM: "1" } });
  g(0, 'init', '-q', '-b', 'main');
  g(0, 'config', 'user.name', 'Dev One'); g(0, 'config', 'user.email', 'dev@example.com'); g(0, 'config', 'commit.gpgsign', 'false');
  const commit = ({ day, msg, files, author }) => {
    for (const [p, text] of Object.entries(files)) {
      const abs = path.join(dir, p);
      if (text === null) { fs.rmSync(abs); continue; }
      fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, text);
    }
    g(day, 'add', '-A');
    g(day, ...(author ? ['-c', `user.name=${author}`] : []), 'commit', '-q', '--allow-empty', '-m', msg);
    return g(day, 'rev-parse', 'HEAD').trim();
  };
  return { dir, commit, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const noWarn = () => { const w = []; const fn = (m) => w.push(m); fn.list = w; return fn; };
const reasons = (ex) => Object.fromEntries(ex.map((e) => [e.sha, e.reason]));

test('ticketsOf: default pattern, distinct, sorted, not fooled by paths or PR numbers', () => {
  assert.deepEqual(ticketsOf({ subject: 't/12: fix (#5854)', body: 'also t/3 and t/12 again; see docs/t/99 and dot/55' }), ['t/12', 't/3']);
  assert.deepEqual(ticketsOf({ subject: 'JIRA-7 stuff', body: '' }, /JIRA-(\d+)/, (m) => `j${m[1]}`), ['j7']);
});

test('grouping by ticket, with the four exclusions and no_ticket', () => {
  const f = fixture();
  try {
    const A = f.commit({ day: 1, msg: 't/1: first', files: { 'src/a.ts': 'a1', 'src/b.ts': 'b1' } });
    const A2 = f.commit({ day: 2, msg: 't/1: second', files: { 'src/a.ts': 'a2', 'src/c.ts': 'c1' } });
    const B = f.commit({ day: 3, msg: 't/2: other', files: { 'src/a.ts': 'a3', 'src/b.ts': 'b3' } });
    const MULTI = f.commit({ day: 4, msg: 't/3 and t/4: both', files: { 'src/m.ts': 'm' } });
    const big = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`big/f${i}.ts`, `x${i}`]));
    const BIG = f.commit({ day: 5, msg: 't/5: wide', files: big });
    const exact = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`ok/f${i}.ts`, `x${i}`]));
    const EXACT = f.commit({ day: 5, msg: 't/6: exactly twenty', files: exact });
    const DOCS = f.commit({ day: 6, msg: 't/7: docs', files: { 'README.md': 'r', 'docs/guide.txt': 'g' } });
    const MIXED = f.commit({ day: 6, msg: 't/8: docs and code', files: { 'NOTES.md': 'n', 'src/d.ts': 'd' } });
    const REF = f.commit({ day: 7, msg: 't/9: refactor', files: { 'src/e.ts': 'e' }, author: 'Refactorer Bot' });
    const NONE = f.commit({ day: 8, msg: 'no ticket here', files: { 'src/z.ts': 'z' } });

    const commits = loadCommits(f.dir);
    assert.equal(commits.length, 10);
    const { kept, excluded } = filterCommits(commits, { isRefactorerCommit: (c) => c.author === 'Refactorer Bot' });
    assert.deepEqual(reasons(excluded), { [MULTI]: 'multi_ticket', [BIG]: 'too_many_files', [DOCS]: 'docs_only', [REF]: 'refactorer', [NONE]: 'no_ticket' });
    assert.deepEqual(kept.map((c) => c.sha).sort(), [A, A2, B, EXACT, MIXED].sort());

    const groups = groupByTicket(kept);
    assert.deepEqual(groups.map((g) => g.ticket), ['t/1', 't/2', 't/6', 't/8']);
    assert.deepEqual(groups[0].files, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
    assert.deepEqual(groups[0].commits, [A, A2].sort());

    const co = fileCochange(groups);
    const ab = co.pairs.find((p) => p.a === 'src/a.ts' && p.b === 'src/b.ts');
    assert.deepEqual({ shared: ab.shared, aTickets: ab.aTickets, bTickets: ab.bTickets, ratioA: ab.ratioA, ratioB: ab.ratioB }, { shared: 2, aTickets: 2, bTickets: 2, ratioA: 1, ratioB: 1 });
    const ac = co.pairs.find((p) => p.a === 'src/a.ts' && p.b === 'src/c.ts');
    assert.equal(ac.shared, 1);
    assert.equal(co.pairs[0].shared, 2, 'sorted by shared descending');
    assert.equal(co.files.find((x) => x.file === 'src/a.ts').tickets, 2);
  } finally { f.done(); }
});

test('maxFiles and docs predicate are configurable', () => {
  const c = (files) => ({ sha: 's', subject: 't/1', body: '', files });
  assert.equal(filterCommits([c(['a.ts', 'b.ts', 'c.ts'])], { maxFiles: 2 }).excluded[0].reason, 'too_many_files');
  assert.equal(filterCommits([c(['a.rst'])], { isDocsFile: (p) => p.endsWith('.ts') }).kept.length, 1);
});

test('120/60 split: window, boundary and held-out side', () => {
  const w = splitWindows({ until: '2026-07-01T00:00:00.000Z' });
  assert.equal((Date.parse(w.end) - Date.parse(w.start)) / DAY, 180);
  assert.equal((Date.parse(w.split) - Date.parse(w.start)) / DAY, 120);
  assert.equal((Date.parse(w.end) - Date.parse(w.split)) / DAY, 60);
  const at = (ms) => ({ sha: String(ms), ms });
  const s = Date.parse(w.start); const m = Date.parse(w.split); const e = Date.parse(w.end);
  const { train, heldOut } = splitCommits([at(s - 1), at(s), at(m - 1), at(m), at(e), at(e + 1)], w);
  assert.deepEqual(train.map((c) => c.ms), [s, m - 1]);
  assert.deepEqual(heldOut.map((c) => c.ms), [m, e]);
  assert.throws(() => splitWindows({ until: '2026-07-01', trainDays: 180 }), (err) => err.name === 'ActionableError' && /Next Steps/.test(err.message));
  assert.throws(() => splitWindows({ until: 'nope' }), /not a date/);
});

test('analyze splits a scripted history 120/60 and is byte-identical on rerun', async () => {
  const f = fixture();
  try {
    f.commit({ day: 0, msg: 't/1: too old (before the window)', files: { 'old.ts': 'o' } });
    f.commit({ day: 100, msg: 't/10: train', files: { 'a.ts': '1', 'b.ts': '1' } });
    f.commit({ day: 110, msg: 't/11: train', files: { 'a.ts': '2', 'b.ts': '2' } });
    f.commit({ day: 250, msg: 't/20: held out', files: { 'a.ts': '3', 'b.ts': '3' } });
    f.commit({ day: 280, msg: 't/21: held out', files: { 'a.ts': '4', 'c.ts': '4' } });
    const until = new Date(T0 + 280 * DAY).toISOString();
    // window = [day 100, day 280]; split at day 220.
    const r1 = await analyze(f.dir, { until });
    assert.deepEqual(r1.train.tickets.map((t) => t.ticket), ['t/10', 't/11']);
    assert.deepEqual(r1.heldOut.tickets.map((t) => t.ticket), ['t/20', 't/21']);
    assert.equal(r1.train.cochange.pairs[0].shared, 2);
    assert.equal(r1.heldOut.cochange.pairs.length, 2);
    const r2 = await analyze(f.dir, { until });
    assert.equal(JSON.stringify(r2), JSON.stringify(r1));
    const r3 = await analyze(f.dir, {});
    assert.equal(r3.windows.end, until, 'until defaults to the newest commit, not the clock');
  } finally { f.done(); }
});

test('an empty repository is an ActionableError', async () => {
  const f = fixture();
  try { await assert.rejects(analyze(f.dir, {}), (err) => err.name === 'ActionableError' && /no commits/.test(err.message)); } finally { f.done(); }
});

// A stub "function extractor" for TS and PS: a line starting with `function NAME` opens an extent that runs to the line before the next one.
const lineExtractor = (kw) => (file, text) => {
  const lines = text.split('\n'); const starts = [];
  lines.forEach((l, i) => { const m = new RegExp(`^(?:export )?${kw} (\\w[\\w-]*)`).exec(l); if (m) starts.push({ name: m[1], startLine: i + 1 }); });
  if (text.includes('SYNTAX ERROR')) throw new Error('unexpected token');
  return starts.map((s, i) => ({ ...s, endLine: i + 1 < starts.length ? starts[i + 1].startLine - 1 : lines.length }));
};

test('hunk-to-symbol for TS and PowerShell (stub extractors): edits, additions, deletions, new and deleted files', async () => {
  const f = fixture();
  try {
    const ts1 = ['import x from "y";', 'export function alpha() {', '  return 1;', '}', 'export function beta() {', '  return 2;', '}', ''].join('\n');
    const ps1 = ['function Get-One {', '  1', '}', 'function Get-Two {', '  2', '}', ''].join('\n');
    f.commit({ day: 1, msg: 't/1: seed', files: { 'm.ts': ts1, 'm.ps1': ps1 } });
    const ts2 = ts1.replace('return 1', 'return 11');
    const ps2 = ps1.replace('  2', '  22').replace('function Get-One {', 'function Get-One {\n  0');
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'm.ts': ts2, 'm.ps1': ps2 } });
    const warn = noWarn();
    const extractors = { '.ts': lineExtractor('function'), '.ps1': lineExtractor('function') };
    const out = await commitSymbols(f.dir, C, { extractors, warn });
    assert.deepEqual(out, [{ file: 'm.ps1', symbols: ['Get-One', 'Get-Two'] }, { file: 'm.ts', symbols: ['alpha'] }]);

    // top-level edit (import line), a pure deletion inside beta, and a new file.
    const ts3 = ts2.replace('import x from "y";', 'import z from "y";').replace('  return 2;\n', '');
    const D = f.commit({ day: 3, msg: 't/3: more', files: { 'm.ts': ts3, 'n.ts': 'export function gamma() {\n}\n' } });
    assert.deepEqual(await commitSymbols(f.dir, D, { extractors, warn }), [
      { file: 'm.ts', symbols: [TOP_LEVEL, 'beta'] }, { file: 'n.ts', symbols: ['gamma'] },
    ]);

    // deleting a file maps to the symbols it had at the parent.
    const E = f.commit({ day: 4, msg: 't/4: drop', files: { 'n.ts': null } });
    assert.deepEqual(await commitSymbols(f.dir, E, { extractors, warn }), [{ file: 'n.ts', symbols: ['gamma'] }]);
    assert.deepEqual(warn.list, []);
  } finally { f.done(); }
});

test('every skipped file logs a WARN: no extractor, unparsable, and the others still map', async () => {
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: seed', files: { 'a.ts': 'export function a() {\n}\n', 'data.json': '{}' } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'a.ts': 'export function a() {\n  1\n}\n', 'data.json': '{"a":1}', 'bad.ts': 'SYNTAX ERROR\n' } });
    const warn = noWarn();
    const out = await commitSymbols(f.dir, C, { extractors: { '.ts': lineExtractor('function') }, warn });
    assert.deepEqual(out, [{ file: 'a.ts', symbols: ['a'] }]);
    assert.equal(warn.list.length, 2);
    assert.match(warn.list.find((w) => w.includes('data.json')), /no symbol extractor for '\.json'/);
    assert.match(warn.list.find((w) => w.includes('bad.ts')), /unparsable \(unexpected token\)/);
  } finally { f.done(); }
});

test('the default warn sink writes WARN to stderr', async () => {
  const f = fixture();
  try {
    const C = f.commit({ day: 1, msg: 't/1: x', files: { 'a.json': '{}' } });
    const orig = process.stderr.write; let seen = '';
    process.stderr.write = (s) => { seen += s; return true; };
    try { await commitSymbols(f.dir, C, { extractors: {} }); } finally { process.stderr.write = orig; }
    assert.match(seen, /^WARN git-cochange: skipped a\.json/);
  } finally { f.done(); }
});

test('hunk-to-symbol for Python via the real python -I helper', needPy, async () => {
  const f = fixture();
  try {
    const py1 = ['import os', '', 'def top():', '    return 1', '', 'class K:', '    @staticmethod', '    def m(self):', '        return 2', '', '    async def n(self):', '        return 3', ''].join('\n');
    f.commit({ day: 1, msg: 't/1: seed', files: { 'p.py': py1 } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'p.py': py1.replace('return 2', 'return 22').replace('return 3', 'return 33').replace('import os', 'import sys') } });
    const warn = noWarn();
    const extractors = { '.py': pythonExtractor() };
    assert.deepEqual(await commitSymbols(f.dir, C, { extractors, warn }), [{ file: 'p.py', symbols: [TOP_LEVEL, 'K.m', 'K.n'] }]);
    const D = f.commit({ day: 3, msg: 't/3: break', files: { 'p.py': 'def (:\n' } });
    assert.deepEqual(await commitSymbols(f.dir, D, { extractors, warn }), []);
    assert.equal(warn.list.length, 1);
    assert.match(warn.list[0], /p\.py.*unparsable \(SyntaxError/);
  } finally { f.done(); }
});

test('symbolChanges rows are sorted and carry the ticket; analyze includes them when extractors are given', async () => {
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: seed', files: { 'a.ts': 'export function a() {\n}\nexport function b() {\n}\n' } });
    f.commit({ day: 2, msg: 't/2: touch b', files: { 'a.ts': 'export function a() {\n}\nexport function b() {\n  1\n}\n' } });
    const kept = filterCommits(loadCommits(f.dir)).kept;
    const rows = await symbolChanges(f.dir, kept, { extractors: { '.ts': lineExtractor('function') }, warn: noWarn() });
    assert.deepEqual(rows.map((r) => `${r.ticket} ${r.file} ${r.symbol}`), ['t/1 a.ts a', 't/1 a.ts b', 't/2 a.ts b']);
    const r = await analyze(f.dir, { extractors: { '.ts': lineExtractor('function') }, warn: noWarn() });
    assert.equal(r.train.symbolChanges.length + r.heldOut.symbolChanges.length, 3);
  } finally { f.done(); }
});

test('parseDiff reads renames-off unified=0 output', () => {
  const d = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3 +3,2 @@\n-a\n+b\n+c\n@@ -9,2 +10,0 @@\n-q\n-r\ndiff --git a/n b/n\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+z\n';
  assert.deepEqual(parseDiff(d), [
    { file: 'x', oldFile: 'x', newFile: 'x', hunks: [{ oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 }, { oldStart: 9, oldCount: 2, newStart: 10, newCount: 0 }] },
    { file: 'n', oldFile: null, newFile: 'n', hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1 }] },
  ]);
});

test('crosscheck: the independent count agrees with fileCochange on a scripted repo', () => {
  const f = fixture();
  try {
    for (let i = 1; i <= 6; i++) f.commit({ day: i, msg: `t/${i % 3 + 1}: work ${i}`, files: { 'a.ts': `a${i}`, [`f${i % 2}.ts`]: `x${i}` } });
    f.commit({ day: 8, msg: 't/1 t/2: multi', files: { 'z.ts': 'z' } });
    const r = compare(f.dir);
    assert.equal(r.totalDiff, 0);
    assert.equal(r.worstTopPairDiff, 0);
    assert.ok(r.pairs > 0);
  } finally { f.done(); }
});

test('t/1141 crosscheck: the date basis is the AUTHOR date (a commit authored before --since but committed after it is excluded by both counts)', () => {
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: a', files: { 'a.ts': '1', 'b.ts': '1' } });
    f.commit({ day: 2, msg: 't/1: b', files: { 'a.ts': '2', 'b.ts': '2' } });
    // authored on day 3, committed on day 30: the old reference (git --since = committer date) counted it, the lib (author date) did not.
    const log = execFileSync('git', ['log', '--format=%aI', '-1'], { cwd: f.dir, encoding: 'utf8' }).trim();
    const t = Date.parse(log);
    const authored = new Date(t - 5 * 86400000).toISOString(); // before `since`
    const committed = new Date(t + 20 * 86400000).toISOString(); // after `since`
    fs.writeFileSync(path.join(f.dir, 'x.ts'), 'late'); fs.writeFileSync(path.join(f.dir, 'y.ts'), 'late');   // a pair no other ticket touches
    const e = { ...process.env, GIT_AUTHOR_DATE: authored, GIT_COMMITTER_DATE: committed, GIT_CONFIG_NOSYSTEM: '1' };
    execFileSync('git', ['add', '-A'], { cwd: f.dir, env: e });
    execFileSync('git', ['commit', '-q', '-m', 't/9: backdated author'], { cwd: f.dir, env: e });
    const since = new Date(t - 1 * 86400000).toISOString();
    const r = compare0(f.dir, { since, ...RULES });
    assert.equal(r.totalDiff, 0, JSON.stringify(r));
    assert.equal(r.worstTopPairDiff, 0);
    assert.equal(r.refPairs, r.pairs, 'the backdated pair is in neither count');
  } finally { f.done(); }
});

test('t/1141 unknown CLI flags and a stray or valueless argument are ActionableErrors in cli.mjs and crosscheck.mjs', () => {
  assert.deepEqual(parseCliArgs(['--repo', '.', '--window-days', '30']), { repo: '.', 'window-days': '30' });
  assert.throws(() => parseCliArgs(['--windows-days', '30']), (e) => e.actionable === true && /unknown argument --windows-days/.test(e.message));
  assert.throws(() => parseCliArgs(['--repo']), /needs a value/);
  assert.doesNotThrow(() => checkCrosscheckArgs(['--repo', '.', '--since', '2026-01-01T00:00:00Z']));
  assert.throws(() => checkCrosscheckArgs(['--sinse', 'x']), (e) => e.actionable === true && /unknown or misplaced argument --sinse/.test(e.message));
  assert.throws(() => checkCrosscheckArgs(['--repo']), /needs a value/);
  assert.throws(() => checkCrosscheckArgs(['stray']), /unknown or misplaced/);
});

test('t/1141 crosscheck --since: ISO dates pass; a git-style relative value is an ActionableError naming the accepted form, never a raw RangeError', () => {
  assert.equal(parseSince('2026-06-01'), Date.parse('2026-06-01'));
  assert.equal(parseSince('2026-06-01T12:30:00Z'), Date.parse('2026-06-01T12:30:00Z'));
  assert.equal(parseSince('2026-06-01T12:30:00+02:00'), Date.parse('2026-06-01T12:30:00+02:00'));
  for (const bad of ['180 days ago', '2.weeks.ago', 'yesterday', '', '2026-13-45', '2026-06', 'not a date', undefined]) {
    assert.throws(() => parseSince(bad), (e) => e.actionable === true && !(e instanceof RangeError) && /not an ISO 8601 date/.test(e.message) && /YYYY-MM-DD/.test(e.message), String(bad));
  }
  assert.doesNotThrow(() => checkCrosscheckArgs(['--since', '2026-06-01T00:00:00Z']));
  assert.throws(() => checkCrosscheckArgs(['--since', '180 days ago']), (e) => e.actionable === true && /'180 days ago'|180 days ago/.test(e.message));
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: a', files: { 'a.ts': '1', 'b.ts': '1' } });
    assert.throws(() => compare0(f.dir, { since: '180 days ago', ...RULES }), (e) => e.actionable === true && !(e instanceof RangeError));
  } finally { f.done(); }
});

test('crosscheck: an invalid or over-long operator pattern is an ActionableError, not a raw SyntaxError', () => {
  assert.throws(() => compilePattern('(', 'i', 'docs regex'), (e) => e.actionable === true && /not a valid regular expression/.test(e.message));
  assert.throws(() => compilePattern('x'.repeat(300), 'i', 'ticket regex'), (e) => e.actionable === true && /over the 200 limit/.test(e.message));
  assert.ok(compilePattern('t/([0-9]+)', 'gi', 'ticket regex').test('t/12'));
});

test('a ticket straddling the split is assigned by its first commit and dropped from both sides', async () => {
  const f = fixture();
  try {
    f.commit({ day: 100, msg: 't/10: train only', files: { 'a.ts': '1', 'b.ts': '1' } });
    f.commit({ day: 200, msg: 't/11: starts in train', files: { 'a.ts': '2', 'b.ts': '2' } });
    f.commit({ day: 250, msg: 't/11: ...continues in held-out', files: { 'a.ts': '3', 'c.ts': '3' } });
    f.commit({ day: 260, msg: 't/12: held-out only', files: { 'a.ts': '4', 'b.ts': '4' } });
    const until = new Date(T0 + 280 * DAY).toISOString(); // window [100, 280], split at day 220
    const r = await analyze(f.dir, { until });
    assert.deepEqual(r.train.tickets.map((t) => t.ticket), ['t/10']);
    assert.deepEqual(r.heldOut.tickets.map((t) => t.ticket), ['t/12']);
    assert.deepEqual(r.straddlers.map((s) => [s.ticket, s.trainCommits, s.heldOutCommits]), [['t/11', 1, 1]]);
    assert.equal(r.train.excluded.straddling_ticket, 1);
    assert.equal(r.heldOut.excluded.straddling_ticket, 1);
    const w = splitWindows({ until });
    const k = (ms, t) => ({ sha: `s${ms}`, ms, date: new Date(ms).toISOString(), tickets: [t] });
    const a = assignTickets([k(Date.parse(w.start), 't/1'), k(Date.parse(w.split), 't/1')], w);
    assert.equal(a.train.length + a.heldOut.length, 0);
  } finally { f.done(); }
});

test('the default until is the newest author date in the log, not HEAD', async () => {
  const f = fixture();
  try {
    f.commit({ day: 50, msg: 't/1: later date first', files: { 'a.ts': '1' } });
    f.commit({ day: 10, msg: 't/2: backdated head', files: { 'a.ts': '2' } });
    const r = await analyze(f.dir, {});
    assert.equal(r.windows.end, new Date(T0 + 50 * DAY).toISOString());
  } finally { f.done(); }
});

test('an ActionableError from an extractor (python missing) aborts, it is not a per-file WARN', async () => {
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: seed', files: { 'p.py': 'def a():\n    pass\n' } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'p.py': 'def a():\n    return 1\n' } });
    const warn = noWarn();
    await assert.rejects(commitSymbols(f.dir, C, { extractors: { '.py': pythonExtractor({ python: 'no-such-python-xyz' }) }, warn }), (err) => err.name === 'ActionableError' && /Put python on PATH/.test(err.message));
    assert.deepEqual(warn.list, []);
  } finally { f.done(); }
});

test('Python helper handles non-ASCII source under -I', needPy, async () => {
  const ex = pythonExtractor();
  const rows = await ex('u.py', '# caf\u00e9 \u2603\ndef gr\u00fc\u00dfe():\n    return "na\u00efve \u4e2d\u6587"\n');
  assert.deepEqual(rows, [{ name: 'gr\u00fc\u00dfe', startLine: 2, endLine: 3 }]);
});

// Real measure.mjs (typescript-eslint parser + the repo's PowerShell measure). Needs taxonomy-editor/node_modules (REFACTOR_TOOLS_ROOT or this
// checkout's); pwsh for the PowerShell half. Each skips with a clear message when its tool is absent.
const HERE_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..', '..', '..', '..');
const TOOLS_ROOT = process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : HERE_ROOT;
let HAS_ESLINT = true;
try { createRequire(path.join(TOOLS_ROOT, 'taxonomy-editor', 'package.json')).resolve('typescript-eslint'); } catch { HAS_ESLINT = false; }
const needEslint = { skip: !HAS_ESLINT && 'taxonomy-editor/node_modules is not installed (set REFACTOR_TOOLS_ROOT or pnpm install --filter taxonomy-editor)' };
const HAS_PWSH = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0;
const needPwsh = { skip: (!HAS_ESLINT || !HAS_PWSH) && 'pwsh or taxonomy-editor/node_modules (the PowerShell measure loads the repo module) is not available' };
const measureModule = () => import('../../../refactorer/measure.mjs');

test('symbolsFromAst via the real parser: qualified names, no line numbers, widened arrows, repeat names', needEslint, async () => {
  const m = await measureModule();
  const src = ['import x from "y";', 'export const arrow = (a: number) =>', '  a + 1;', 'const cb = [1].map((n) => n * 2);', 'export class Svc {', '  run() {', '    return 1;', '  }', '  static make = () => new Svc();', '}', 'const api = {', '  go() { return 1; },', '};', 'function outer() {', '  function inner() { return 2; }', '  return inner();', '}', 'export default () => 3;', ''].join('\n');
  const rows = symbolsFromAst(await m.parseTs(TOOLS_ROOT, 'a.ts', src, { toolsRoot: TOOLS_ROOT }));
  assert.deepEqual(rows.map((r) => `${r.name}@${r.startLine}-${r.endLine}`), ['arrow@2-3', 'Svc.run@6-8', 'Svc.make@9-9', 'api.go@12-12', 'outer@14-17', 'outer.inner@15-15', 'default@18-18']);
  // Inserting lines above must not rename anything.
  const moved = symbolsFromAst(await m.parseTs(TOOLS_ROOT, 'a.ts', `// c1\n// c2\n${src}`, { toolsRoot: TOOLS_ROOT }));
  assert.deepEqual(moved.map((r) => r.name), rows.map((r) => r.name));
  const dup = symbolsFromAst(await m.parseTs(TOOLS_ROOT, 'a.ts', 'function f() {}\nfunction f() {}\n', { toolsRoot: TOOLS_ROOT }));
  assert.deepEqual(dup.map((r) => r.name), ['f', 'f#2']);
});

test('hunk-to-symbol with the real default extractors: TS and PowerShell through measure.mjs', { ...needPwsh, timeout: 240000 }, async () => {
  const f = fixture();
  try {
    const m = await measureModule();
    const ts1 = 'export const one = (x: number) =>\n  x + 1;\nexport function two() {\n  return 2;\n}\n';
    const ps1 = 'function Get-One {\n  1\n}\nfunction Get-Two {\n  2\n}\n';
    f.commit({ day: 1, msg: 't/1: seed', files: { 'm.ts': ts1, 'm.ps1': ps1 } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'm.ts': ts1.replace('x + 1', 'x + 11'), 'm.ps1': ps1.replace('  2', '  22') } });
    const warn = noWarn();
    const out = await commitSymbols(f.dir, C, { extractors: defaultExtractors({ measure: m, toolsRoot: TOOLS_ROOT }), warn });
    assert.deepEqual(out, [{ file: 'm.ps1', symbols: ['Get-Two'] }, { file: 'm.ts', symbols: ['one'] }]);
    assert.deepEqual(warn.list, []);
  } finally { f.done(); }
});

test('a .ps1 that does not parse is a WARN naming file and commit; the good file still maps (real measure.mjs)', { ...needPwsh, timeout: 240000 }, async () => {
  const f = fixture();
  try {
    const m = await measureModule();
    const good = 'function Get-One {\n  1\n}\n';
    f.commit({ day: 1, msg: 't/1: seed', files: { 'good.ps1': good, 'bad.ps1': 'function Get-Bad {\n  1\n}\n' } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'good.ps1': good.replace('  1', '  11'), 'bad.ps1': 'function Get-Bad {\n  if ( {\n' } });
    const warn = noWarn();
    const out = await commitSymbols(f.dir, C, { extractors: defaultExtractors({ measure: m, toolsRoot: TOOLS_ROOT }), warn });
    assert.deepEqual(out, [{ file: 'good.ps1', symbols: ['Get-One'] }]);
    assert.equal(warn.list.length, 1);
    assert.match(warn.list[0], new RegExp(`bad[.]ps1 at ${C.slice(0, 10)}: unparsable`));
  } finally { f.done(); }
});

test('an extractor ActionableError without kind parse still aborts (measure-style, no name set)', async () => {
  const f = fixture();
  try {
    f.commit({ day: 1, msg: 't/1: seed', files: { 'a.ps1': 'x' } });
    const C = f.commit({ day: 2, msg: 't/2: edit', files: { 'a.ps1': 'y' } });
    const env = Object.assign(new Error('pwsh failed'), { actionable: true });
    const parse = Object.assign(new Error('does not parse'), { actionable: true, kind: 'parse' });
    await assert.rejects(commitSymbols(f.dir, C, { extractors: { '.ps1': () => { throw env; } }, warn: noWarn() }), /pwsh failed/);
    const warn = noWarn();
    assert.deepEqual(await commitSymbols(f.dir, C, { extractors: { '.ps1': () => { throw parse; } }, warn }), []);
    assert.equal(warn.list.length, 1);
  } finally { f.done(); }
});

test('no repo-specific defaults: ticketRegex and the window are required; maxFiles, docs and refactorer default to "none"', () => {
  assert.throws(() => ticketsOf0({ subject: 't/1', body: '' }), (e) => e.name === 'ActionableError' && /no default/.test(e.message));
  assert.throws(() => splitWindows0({ until: '2026-07-01T00:00:00Z' }), (e) => e.name === 'ActionableError' && /no default window/.test(e.message));
  const many = { sha: 's', subject: 'X-1 y', body: '', files: Array.from({ length: 50 }, (_, i) => `docs/f${i}.md`) };
  const r = filterCommits0([many], { ticketRegex: /X-(\d+)/ });
  assert.equal(r.kept.length, 1, 'no file cap, no docs rule, no refactorer rule unless configured');
});
