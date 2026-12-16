// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2376 (t/2375 A; Lead p/233#1622; TL conditions t/2375#3): the pre-push COMPLETENESS subset. Cross-area completeness tests (the prompt catalog lint, the config-panel coverage, the prompt-parity
// registry, the behaviour revision, the usage registry) check something an author added in THEIR area but live in another owner's area, so authors never ran them and CI found the miss about 7 minutes
// after the push (12-16: #7677, #7679). This runs ONLY the entries of operations/devops/prepush-completeness-tests.json whose `whenChanged` globs match the push's changed files, ALL in ONE vitest call
// (the startup is paid once; measured at 8-15 s for the whole list), and says which assertion failed and whose area it is in.
//
//   node operations/devops/run-completeness-tests.mjs --base <ref> [--repo <dir>] [--changed a,b] [--list]
//
// EXIT: 0 = nothing matched, or every matched test passed. 1 = a matched test FAILED (blocks the push): prints the failing assertion(s) and the owner. 3 = it COULD NOT RUN (no vitest or
// node_modules, a spawn error, a timeout, unreadable output, a git or data-file error): a WARN, and the push is NOT blocked (a broken tool must never lock pushes; it also never reads as a pass).
// OVERRIDE: AITRIAD_COMPLETENESS=skip skips it, and prints that it did, so a skipped push is visible in the log. CI still runs the whole suite.
//   --changed a,b  use this list of changed files instead of `git diff --name-only <base>...HEAD` (tests and manual checks).   --list  print what would run, run nothing.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DATA_FILE = 'operations/devops/prepush-completeness-tests.json';
export const RUN_TIMEOUT_MS = 180000;   // far above the ~15 s measured; a hang is a failure to RUN (exit 3), not a failure of a test
const REF_RE = /^[A-Za-z0-9._\/-]{1,200}$/;

/** PURE. A repo-relative glob (`/` separators, `**` any depth, `*` within one segment, `?` one character) as an anchored RegExp. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[\\^$.+()|[\]{}]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** PURE. The data file's entries, validated (throws an Error naming the problem: the caller maps it to exit 3). */
export function parseEntries(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`the data file is not JSON: ${e.message}`); }
  if (!data || !Array.isArray(data.tests)) throw new Error('the data file has no "tests" array');
  const seen = new Set();
  for (const t of data.tests) {
    for (const k of ['id', 'test', 'runner', 'owner']) if (typeof t?.[k] !== 'string' || !t[k]) throw new Error(`an entry has no "${k}": ${JSON.stringify(t).slice(0, 120)}`);
    if (!Array.isArray(t.whenChanged) || !t.whenChanged.length || t.whenChanged.some((g) => typeof g !== 'string' || !g)) throw new Error(`${t.id}: "whenChanged" must be a non-empty list of globs`);
    if (t.runner !== 'vitest') throw new Error(`${t.id}: unknown runner "${t.runner}" (only vitest)`);
    if (seen.has(t.id)) throw new Error(`${t.id}: listed twice`);
    seen.add(t.id);
  }
  return data.tests;
}

/** PURE. { run: [entry], ciOnly: [entry] } for the changed files. A ciOnly entry that matched is reported, never run. */
export function selectEntries(entries, changed) {
  const files = changed.map((f) => String(f).replace(/\\/g, '/'));
  const run = []; const ciOnly = [];
  for (const e of entries) {
    const res = e.whenChanged.map(globToRegExp);
    if (!files.some((f) => res.some((r) => r.test(f)))) continue;
    (e.ciOnly === true ? ciOnly : run).push(e);
  }
  return { run, ciOnly };
}

/**
 * PURE. Reads vitest's `--reporter=json` output. Returns { ok: true, failed: [{ file, name, message }], total, passed } when it parsed and ran tests, or { ok: false, why } when the output cannot be trusted
 * (not JSON, no results): the caller treats that as a failure to RUN, never as a pass. A test FILE that failed to load (an import error) is also `ok: false`: that is not a failed assertion.
 */
export function parseVitestJson(stdout) {
  const start = String(stdout).indexOf('{'); const end = String(stdout).lastIndexOf('}');
  let r;
  try { r = JSON.parse(String(stdout).slice(start, end + 1)); } catch { return { ok: false, why: 'vitest printed no JSON result' }; }
  if (!r || !Array.isArray(r.testResults)) return { ok: false, why: 'vitest JSON has no testResults' };
  const failed = [];
  let total = 0; let passed = 0; let loadError = null; const perFile = [];
  for (const f of r.testResults) {
    const rs = Array.isArray(f.assertionResults) ? f.assertionResults : [];
    total += rs.length;
    perFile.push({ file: String(f.name).replace(/\\/g, '/'), total: rs.length, passed: rs.filter((a) => a.status === 'passed').length, failed: rs.filter((a) => a.status === 'failed').length });
    for (const a of rs) {
      if (a.status === 'passed') passed += 1;
      else if (a.status === 'failed') failed.push({ file: f.name, name: [...(a.ancestorTitles ?? []), a.title ?? a.fullName ?? ''].filter(Boolean).join(' > '), message: String((a.failureMessages ?? [])[0] ?? '').split('\n').slice(0, 6).join('\n') });
    }
    if (f.status === 'failed' && rs.length === 0) loadError = `${f.name}: ${String(f.message ?? '').split('\n')[0].slice(0, 200) || 'the test file did not load'}`;
  }
  if (loadError) return { ok: false, why: `a test file did not load (${loadError})` };
  if (total === 0) return { ok: false, why: 'vitest ran no tests' };
  return { ok: true, failed, total, passed, perFile };
}

/** PURE. The text printed for a failed run. */
export function failureReport(failed, entries) {
  const owners = new Map(entries.map((e) => [path.posix.normalize(e.test), e.owner]));
  const rel = (f) => { const x = String(f).replace(/\\/g, '/'); const i = x.indexOf('/ai-triad-research/'); const k = [...owners.keys()].find((t) => x.endsWith(`/${t}`) || x.endsWith(t)); return k ?? (i >= 0 ? x.slice(i + 19) : x); };
  const lines = [];
  for (const f of failed) {
    const t = rel(f.file);
    lines.push(`FAILED  ${t}  (area owner: ${owners.get(t) ?? 'unknown'})`, `  test: ${f.name}`, ...String(f.message).split('\n').map((l) => `  ${l}`));
  }
  return lines.join('\n');
}

const defaultGit = (root, args) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${r.error?.message ?? String(r.stderr).trim().slice(0, 200)}`);
  return r.stdout;
};

/** Runs ONE vitest call over `files` (repo-relative) in taxonomy-editor. Returns { ok, status, stdout, why }. Injectable for tests. */
export function runVitest(root, files, { timeoutMs = RUN_TIMEOUT_MS, spawn = spawnSync } = {}) {
  const cwd = path.join(root, 'taxonomy-editor');
  const bin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(bin)) return { ok: false, why: `vitest is not installed (${path.relative(root, bin)} is missing): run pnpm install` };
  // This vitest writes its JSON report to a FILE (its default is taxonomy-editor/src/renderer/.vitest/json/output.json, which is not git-ignored), not to stdout. So name our own file inside
  // taxonomy-editor, read it, and delete it in a finally. A KILLED run can leave an untracked `.completeness-*.json` there. The file must be new (made by this run), or it is not trusted.
  const outFile = path.join(cwd, `.completeness-${process.pid}-${Date.now()}.json`);
  const started = Date.now();
  try {
    const r = spawn(process.execPath, [bin, 'run', '--reporter=json', `--outputFile=${outFile}`, ...files.map((f) => path.resolve(root, f).replace(/\\/g, '/'))], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, CI: process.env.CI ?? '' } });
    if (r.error) return { ok: false, why: r.error.code === 'ETIMEDOUT' ? `vitest ran over ${Math.round(timeoutMs / 1000)} s and was stopped` : `could not start vitest: ${r.error.message}` };
    let report = '';
    // One open, then fstat and read on the SAME descriptor (no check-then-use gap, code-scanning js/file-system-race); a missing file is the ENOENT of the open.
    let fd;
    try { fd = fs.openSync(outFile, 'r'); if (fs.fstatSync(fd).mtimeMs >= started - 1000) report = fs.readFileSync(fd, 'utf8'); } catch { /* no report: parseVitestJson says so */ } finally { if (fd !== undefined) fs.closeSync(fd); }
    return { ok: true, status: r.status, stdout: report || (r.stdout ?? ''), stderr: r.stderr ?? '' };
  } finally { fs.rmSync(outFile, { force: true }); }
}

export function main(argv, { log = console.log, err = console.error, env = process.env, git = defaultGit, vitest = runVitest } = {}) {
  const o = { base: null, repo: process.cwd(), changed: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--base') o.base = argv[++i]; else if (k === '--repo') o.repo = path.resolve(argv[++i]);
    else if (k === '--changed') o.changed = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--list') o.list = true;
    else { err(`run-completeness-tests: unknown argument ${JSON.stringify(k)}`); return 3; }
  }
  if (env.AITRIAD_COMPLETENESS === 'skip') { log('run-completeness-tests: SKIPPED by AITRIAD_COMPLETENESS=skip (CI still runs these tests; a miss costs a new head and a re-clear)'); return 0; }
  try {
    if (o.changed === null) {
      if (!o.base || !REF_RE.test(o.base) || o.base.startsWith('-')) { err(`WARN: run-completeness-tests could not run: --base ${JSON.stringify(o.base)} is not a ref name; the push is NOT blocked`); return 3; }
      o.changed = git(o.repo, ['diff', '--name-only', `${o.base}...HEAD`]).split('\n').map((s) => s.trim()).filter(Boolean);
    }
    const entries = parseEntries(fs.readFileSync(path.join(o.repo, DATA_FILE), 'utf8'));
    const { run, ciOnly } = selectEntries(entries, o.changed);
    for (const e of ciOnly) log(`run-completeness-tests: ${e.id} matched but is ci-only (${e.ciOnlyReason ?? 'no reason given'}); CI runs it`);
    if (!run.length) { log(`run-completeness-tests: no completeness test matches this push (${o.changed.length} changed file(s))`); return 0; }
    const files = [...new Set(run.map((e) => e.test))];
    for (const f of files) if (!fs.existsSync(path.join(o.repo, f))) throw new Error(`the data file names ${f}, which does not exist`);
    log(`run-completeness-tests: ${files.length} test file(s) in one vitest call: ${run.map((e) => e.id).join(', ')}`);
    if (o.list) return 0;
    const t0 = Date.now();
    const r = vitest(o.repo, files);
    if (!r.ok) { err(`WARN: run-completeness-tests could not run: ${r.why}; the push is NOT blocked (CI still runs these tests)`); return 3; }
    const p = parseVitestJson(r.stdout);
    if (!p.ok) { err(`WARN: run-completeness-tests could not read vitest's result: ${p.why}; the push is NOT blocked (CI still runs these tests)\n${String(r.stderr ?? '').split('\n').slice(0, 4).join('\n')}`); return 3; }
    // One line per file, always (t/2376, Lead p/233#1630): a file that was silently skipped or ran no assertion is visible forever, and is a failure to RUN, never a pass.
    const countLines = files.map((t) => { const pf = p.perFile.find((x) => x.file.endsWith(`/${t}`)); return pf ? `  ${t}: ${pf.passed} passed, ${pf.failed} failed (${pf.total} tests)` : `  ${t}: DID NOT RUN`; });
    log(`run-completeness-tests: per file:\n${countLines.join('\n')}`);
    const empty = files.filter((t) => { const pf = p.perFile.find((x) => x.file.endsWith(`/${t}`)); return !pf || pf.total === 0; });
    if (empty.length) { err(`WARN: run-completeness-tests: vitest ran no assertion in ${empty.join(', ')}; the push is NOT blocked (CI still runs these tests)`); return 3; }
    if (p.failed.length) {
      err(`${failureReport(p.failed, entries)}\n\nrun-completeness-tests: ${p.failed.length} of ${p.total} assertion(s) FAILED: the push is blocked. Fix it, or override once with AITRIAD_COMPLETENESS=skip (printed in the log; CI will still run it).`);
      return 1;
    }
    log(`run-completeness-tests: ${p.passed} assertion(s) in ${files.length} file(s) passed in ${Math.round((Date.now() - t0) / 100) / 10} s`);
    return 0;
  } catch (e) { err(`WARN: run-completeness-tests could not run: ${e.message}; the push is NOT blocked`); return 3; }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2));
