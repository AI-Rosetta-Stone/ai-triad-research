#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1069 (t/1064 step 2): verify one refactor packet.
//
//   node operations/devops/refactorer/verify.mjs <packet.json> [--repo DIR] [--timeout-min 10] [--baseline]
//   node operations/devops/refactorer/verify.mjs <packet.json> --mutation [--mutation-cap-min 10]   (t/1095 part 3; see mutation.mjs: do the packet's tests
//     defend the function? Run it on the ORIGINAL code before the model session. PASS = kill rate >= 80% over >= 5 valid mutants; FAIL =
//     UNDEFENDED; exit 2 = could not run or ran out of time.)
//
// Re-measures the packet's ONE function with measure.mjs (the same measure packets.mjs used), runs the packet's testCommand and
// the file's linter, and prints exactly one summary line, then at most 20 lines of failure detail:
//   PASS cc=7/10 tests=ok lint=ok
//   FAIL cc=13/10 tests=2 failed lint=ok
//   FAIL function not found: <name> in <file>        (then the functions the file has now)
// --baseline (t/1081): the UNTOUCHED worktree, before the model session. Skips the cc and fileBaseline checks and judges only the tests
// and lint, with the same code: `PASS baseline tests=ok lint=ok`. A characterization test that does not exist yet is exempt from the tests
// part (writing it is the model's first job): tests=skipped, lint still counts.
// Exit 0 only on PASS; 1 on a FAIL; 2 when verify itself could not run (an unreadable packet and so on: an actionable error).
//
// Flaky tests (t/1153): a packet test command that FAILS or TIMES OUT is run once more. A pass on the retry reads `tests=ok-after-retry` (never plain
// `ok`: gate-signal-integrity.md rule 1, item 3, a hidden flake masks a real failure) with the first failure's last 5 lines in the detail and a WARN on
// stderr; the verdict is still PASS. A retry that fails too keeps the first result. A missing test file or a command that cannot start is not retried.
// Function lookup (t/1153): by qualified name (Class.method) and start line; a name that still fits several functions is an ActionableError.
// String literals (t/1081): for TS/JS packets the MULTISET of string and template-literal text in the packet file must equal the one at
// HEAD of the worktree (`git show HEAD:<file>`), reported as `strings=ok|changed`; a refactor does not edit, add or drop a message. Known cost:
// moving a literal into a constant keeps the text and passes, but splitting or joining a literal fails (a false FAIL; the Refactorer reruns).
// Comments (t/1111): every comment line inside the original function must still appear in the refactored file (moved is fine, dropped,
// reworded or re-wrapped is `comments=missing`: FAIL, naming it). The doc comment directly above the function counts too. TS/JS and
// PowerShell (`#` and `<# #>`, read with the PowerShell parser); --baseline does not check it.
// PowerShell packets get no strings check (no field) until a PS version exists; --baseline does not check it.
//
// Scope (t/1095): for TS/JS packets the packet file's diff against HEAD may touch only the packet function's lines (HEAD's startLine..endLine)
// plus pure insertions at TOP LEVEL (a new helper; an ADDED import a helper needs is a pure insertion and passes). Editing or removing any other
// existing line (a blank line, an existing import) or inserting inside another declaration is `scope=outside`: FAIL. Reported as `scope=ok|outside`.
// Cost: the range is the PACKET's, so a packet whose startLine/endLine are stale false-FAILs; regenerate it. --baseline does not check it.
//
// Rules:
//  - cc must be <= the packet's targetCc.
//  - tests=ok needs the command to exit 0 AND to have run at least one test. Exit 0 with zero tests run is tests=none and FAIL.
//    A packet whose characterizationTest file does not exist is tests=none and FAIL too: the model was to write it first.
//  - A command that runs over the timeout is killed and reported as tests=timeout (lint=timeout).
//  - Lint is the pre-push's own: ESLint from taxonomy-editor for TS/JS, Test-PowerShellSyntax.ps1 for PowerShell.
//  - A function that cannot be found by name (renamed, split, deleted) is never a pass. When the name occurs more than once the
//    one nearest the packet's startLine is judged. An unnamed function (<anonymous@LINE>) is named after its ORIGINAL line, so
//    after a refactor it is looked up by that name and, failing that, reported not found.
// Never pushes, commits, comments or edits a file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMutation, DEFAULT_CAP_MIN } from './mutation.mjs';
import { actionableError, commentLines, diffStringLiterals, isPsFile, isTsFile, measureFile, stringLiterals, topLevelSpans } from './measure.mjs';
import { importsFile, namesPsFunction } from './packets.mjs';
import { withHeavyLock } from '../heavy-lock.mjs';
import { assertLinkedWorktree } from './worktree-guard.mjs';

export const DETAIL_MAX = 20;
export const DEFAULT_TIMEOUT_MIN = 10;

/**
 * PURE (t/1095 part 2). The hunks of a `git diff -U0` as { oldStart, oldCount, newStart, newCount } (counts default to 1, as git prints them).
 * For oldCount 0 the hunk is a pure insertion AFTER old line oldStart.
 */
export function parseHunks(diffText) {
  const out = [];
  for (const m of String(diffText).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    out.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return out;
}

/**
 * PURE (t/1095 part 2). The hunks that lie OUTSIDE the packet function. Line numbers are HEAD's (the packet's startLine..endLine are HEAD's
 * lines at packet time, so no shift mapping is needed). A hunk is allowed when
 *   - it touches old lines and ALL of them are inside [startLine, endLine] (an edit inside the function), or
 *   - it is a pure insertion (oldCount 0) inside the function (after a line from startLine to endLine - 1), or
 *   - it is a pure insertion at TOP LEVEL anywhere (after a line no top-level statement spans across): a new helper, or a new import a helper needs.
 * Everything else is outside: any edit, deletion (blank lines too) or replacement of an existing line outside the range, including an existing
 * import line; and an insertion inside another declaration. `topLevel` is [{ sl, el }]: HEAD's top-level statements.
 */
export function hunksOutsideFunction(hunks, { startLine, endLine }, topLevel) {
  const spansAcross = (after) => topLevel.some((s) => s.sl <= after && s.el > after);
  return hunks.filter((h) => {
    if (h.oldCount > 0) return !(h.oldStart >= startLine && h.oldStart + h.oldCount - 1 <= endLine);
    if (h.oldStart >= startLine && h.oldStart < endLine) return false; // inside the function body
    return spansAcross(h.oldStart);                                    // between top-level declarations is fine, inside another one is not
  });
}

/** cmd.exe (Node's default shell on Windows) refuses a command line over 8191 characters; stay under it with room for its own wrapper. */
export const WINDOWS_COMMAND_LIMIT = 8000;

/** The longest command line this machine's shell can take: the cmd.exe limit on Windows with Node's default shell, otherwise unbounded here. */
export function defaultMaxCommandChars(platform = process.platform, env = process.env) {
  return platform === 'win32' && !env.REFACTOR_SH ? WINDOWS_COMMAND_LIMIT : Infinity;
}

/**
 * t/1084. A command line too long for the shell would fail to start and be read as a test failure, which blames the model. Say what it is
 * instead: an actionable error (verify exits 2, the driver records ERROR) naming the packet and the length.
 */
export function assertCommandFits(command, packet, maxChars) {
  if (command.length <= maxChars) return;
  throw actionableError({
    goal: `Run the test command of packet ${packet.id}`,
    problem: `the command line is ${command.length} characters, over the ${maxChars} this shell takes (cmd.exe stops at 8191); it would fail to start and look like a test failure`,
    location: `packet ${packet.id} (${packet.file}), field testCommand`,
    nextSteps: ['Narrow the packet: regenerate it with fewer covering test files, or edit testCommand to a shorter command', 'Or run verify from a shell that has sh and set REFACTOR_SH (a POSIX shell takes a much longer line)'],
  });
}

const PACKET_FIELDS = ['id', 'file', 'function', 'startLine', 'cc', 'targetCc', 'testCommand', 'fileBaseline'];

/** Reads and checks a packet file. Throws an actionable error for anything unreadable. */
export function readPacket(file) {
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw actionableError({ goal: 'Read the work packet', problem: `${e.code === 'ENOENT' ? 'the file does not exist' : `it is not readable JSON (${e.message})`}`, location: file, nextSteps: ['Pass the path of a packet written by packets.mjs'] });
  }
  const missing = PACKET_FIELDS.filter((k) => p?.[k] === undefined || p[k] === null || p[k] === '');
  if (missing.length) {
    throw actionableError({ goal: 'Read the work packet', problem: `it lacks ${missing.join(', ')}`, location: file, nextSteps: ['Regenerate it with packets.mjs'] });
  }
  return p;
}

/**
 * PURE (t/1153). The measured function the packet means, by QUALIFIED name (Class.method, enclosing function, binding) when the packet and the
 * measurement both carry one, else by short name; a start-line match resolves what the name leaves open. null when nothing has the name. When
 * more than one function still fits, that is an ActionableError: picking the nearest one used to read the wrong (trivial) function's CC
 * (cc=1 for refactored functions, t/1124) and a CC gate that reads 1 passes any refactor.
 */
export function findFunction(measured, packet) {
  let same = measured.filter((f) => f.function === packet.function);
  if (same.length > 1 && packet.qname) {
    const q = same.filter((f) => f.qname === packet.qname);
    if (q.length) same = q;
  }
  if (!same.length) return null;
  if (same.length === 1) return same[0];
  const atLine = same.filter((f) => f.startLine === packet.startLine);
  if (atLine.length === 1) return atLine[0];
  // Two functions can start on the same line (an arrow callback and the function it wraps): the end line, which the packet records, tells them apart.
  if (atLine.length > 1 && Number.isInteger(packet.endLine)) {
    const span = atLine.filter((f) => f.endLine === packet.endLine);
    if (span.length === 1) return span[0];
  }
  throw actionableError({
    goal: `Find ${packet.qname ?? packet.function} in ${packet.file}`,
    problem: `${same.length} functions fit the name '${packet.qname ?? packet.function}' (${same.map((f) => `${f.qname ?? f.function} at line ${f.startLine}, cc ${f.cc}`).join('; ')}), so the complexity of the packet's function cannot be told from another's; verify does not pick one`,
    location: packet.file,
    nextSteps: ['Regenerate the packet with packets.mjs (it records the qualified name)', 'Or give the functions distinct names'],
  });
}

/**
 * PURE (t/1074 S1). Functions in the file that are over targetCc NOW but were not over it when the packet was made, judged against the
 * packet's fileBaseline: complexity moved into a new helper must fail, not pass because the one measured function got smaller. Named
 * functions are compared by name and count (a second function with a baseline name over the target is new); unnamed ones
 * (<anonymous@LINE>, whose name moves with the line) by count only.
 */
export function newOverLimit(measured, packet) {
  const target = packet.targetCc;
  const isAnon = (n) => /^<anonymous@/.test(n);
  const baseNamed = new Map();
  let baseAnon = 0;
  for (const b of packet.fileBaseline) { if (isAnon(b.function)) baseAnon++; else baseNamed.set(b.function, (baseNamed.get(b.function) ?? 0) + 1); }
  const seen = new Map();
  const out = [];
  const anon = [];
  for (const f of measured.filter((m) => m.cc > target).sort((a, b) => a.startLine - b.startLine)) {
    if (isAnon(f.function)) { anon.push(f); continue; }
    const n = (seen.get(f.function) ?? 0) + 1;
    seen.set(f.function, n);
    if (n > (baseNamed.get(f.function) ?? 0)) out.push(f);
  }
  if (anon.length > baseAnon) out.push(...anon.slice(baseAnon));
  return out;
}

/** PURE. { passed, failed } test counts from Vitest or Pester output, or null when neither summary is present. */
export function parseTestCounts(text) {
  const t = String(text).replace(/\x1b\[[0-9;]*m/g, '');
  const v = /^\s*Tests\s+(\d+\s+(?:failed|passed)[^\n]*)$/im.exec(t);
  if (v) {
    const failed = /(\d+)\s+failed/i.exec(v[1]);
    const passed = /(\d+)\s+passed/i.exec(v[1]);
    return { passed: passed ? Number(passed[1]) : 0, failed: failed ? Number(failed[1]) : 0 };
  }
  const p = /Tests Passed:\s*(\d+),\s*Failed:\s*(\d+)/i.exec(t);
  if (p) return { passed: Number(p[1]), failed: Number(p[2]) };
  return null;
}

/**
 * Runs a command line, bounded. Returns { status, out, timedOut }. t/1081: it must NOT depend on `sh` being on PATH (the driver's pwsh child
 * has none on Windows, so `spawn sh ENOENT` made every packet's final verify read tests=error lint=error). By default Node's own shell runs it:
 * cmd.exe (COMSPEC) on Windows, /bin/sh on POSIX; `&&`, quoted paths and `-File x -PathsFile "y"` all work in both. REFACTOR_SH (or `sh`) names an
 * explicit shell that is run as `<sh> -c <command>`.
 */
export function runShell(command, { cwd, timeoutMs, env = process.env, sh = process.env.REFACTOR_SH || '' }) {
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let settled = false;
    // detached on POSIX so the whole process group can be killed; on Windows taskkill /T takes the tree.
    const opts = { cwd, env, detached: process.platform !== 'win32', windowsHide: true };
    const child = sh ? spawn(sh, ['-c', command], opts) : spawn(command, { ...opts, shell: true });
    const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ out, timedOut, ...r }); };
    const killTree = () => {
      if (process.platform === 'win32') spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => done({ status: null, spawnError: e }));
    child.on('close', (status) => done({ status, spawnError: null }));
  });
}

export const ESLINT_CONFIG_NAMES = Object.freeze(['eslint.config.mjs', 'eslint.config.js', 'eslint.config.cjs', 'eslint.config.ts']);

/**
 * t/1656. The nearest ancestor folder of `file` (repo-relative, posix) that holds an eslint.config.*, walking up and stopping BEFORE the repo root; else null.
 * Read from the real repo, not a hard-coded package list: a package's own flat config (its complexity baseline path is relative to its own cwd) must lint its files.
 * Security (p/275#21): the config is discovered at HEAD (git cat-file -e HEAD:<dir>/<name>), NOT on the worktree where the model edits: a permissive config added in a
 * nearer folder must not decide the lint. `exists(repoRoot, relPosixPath)` is injectable for tests.
 */
export function existsAtHead(repoRoot, rel) {
  return spawnSync('git', ['-C', repoRoot, 'cat-file', '-e', `HEAD:${rel}`], { stdio: 'ignore' }).status === 0;
}

export function nearestEslintPackage(repoRoot, file, exists = existsAtHead) {
  let dir = path.posix.dirname(file.split(path.sep).join('/'));
  while (dir && dir !== '.' && dir !== '/') {
    if (ESLINT_CONFIG_NAMES.some((n) => exists(repoRoot, `${dir}/${n}`))) return dir;
    dir = path.posix.dirname(dir);
  }
  return null;
}

/** The packet file path reaches an unquoted shell command: only these characters are accepted. */
export const SAFE_LINT_PATH = /^[A-Za-z0-9._/-]+$/;

/**
 * Security (p/275#21). The package's eslint.config.* files that differ between the worktree and HEAD (names, repo-relative), after CRLF folding.
 * A lint run with a config the model changed proves nothing, so verifyPacket fails the lint line on any difference. `readHead(repoRoot, rel)` and
 * `readTree(abs)` return the text or null (absent); injectable for tests.
 */
export function eslintConfigDrift(repoRoot, pkg, { readHead = readAtHead, readTree = readTreeFile } = {}) {
  const fold = (t) => (t === null ? null : String(t).replace(/\r\n/g, '\n'));
  return ESLINT_CONFIG_NAMES.map((n) => `${pkg}/${n}`).filter((rel) => fold(readHead(repoRoot, rel)) !== fold(readTree(path.join(repoRoot, rel))));
}
function readAtHead(repoRoot, rel) {
  const r = spawnSync('git', ['-C', repoRoot, 'show', `HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}
function readTreeFile(abs) {
  try { return fs.readFileSync(abs, 'utf8'); } catch { return null; }
}

/**
 * The lint command for a file, run from the repo root, or null for an unknown type. A TS file is linted from its nearest package that has an eslint.config.*
 * (needs `repoRoot`); with none it keeps the taxonomy-editor route and says so with a WARN. Without `repoRoot` it is the taxonomy-editor route (the old behaviour).
 */
export function lintCommandFor(file, listFile, repoRoot = null, warn = console.warn, exists = existsAtHead) {
  if (isTsFile(file)) {
    const posixFile = file.split(path.sep).join('/');
    if (!SAFE_LINT_PATH.test(posixFile)) throw actionableError({ goal: `Lint ${posixFile.slice(0, 80)}`, problem: 'the packet file path has a character outside A-Za-z0-9._/- and reaches an unquoted shell command', location: 'verify.mjs lintCommandFor', nextSteps: ['Fix the packet file path'] });
    let pkg = 'taxonomy-editor';
    if (repoRoot) {
      const near = nearestEslintPackage(repoRoot, posixFile, exists);
      if (near) pkg = near;
      else warn(`WARN: verify: ${posixFile} is under no folder with an eslint.config.*; linting it with taxonomy-editor's config (the old route), which may not fit it.`);
    }
    const rel = path.posix.relative(pkg, posixFile);
    return `cd ${pkg} && pnpm exec eslint --no-warn-ignored ${rel}`;
  }
  if (isPsFile(file)) return `pwsh -NoProfile -NonInteractive -File operations/devops/Test-PowerShellSyntax.ps1 -PathsFile "${listFile}"`;
  return null;
}

/** t/1078 item 3. True when the characterization test (relative to repoRoot) imports the packet's TS/JS file, or names its PowerShell function. */
export function characterizationCoversFile(repoRoot, ctPath, packet) {
  const abs = path.resolve(repoRoot, ctPath);
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return false; }
  return isPsFile(packet.file) ? namesPsFunction(text, packet.function) : importsFile(abs, text, path.resolve(repoRoot, packet.file));
}

const lastLines = (text, n) => String(text).split(/\r?\n/).filter((l) => l.trim()).slice(-n);

/**
 * Verifies one packet. Returns { pass, line, detail[] } and never throws for a FAIL; throws an actionable error when verify
 * itself cannot run. `run` and `lint` are injectable for tests.
 */
export async function verifyPacket(packet, { repoRoot, timeoutMs = DEFAULT_TIMEOUT_MIN * 60000, run = runShell, lint = null, measure = measureFile, measureOpts = {}, baseline = false, checkStrings = true, checkComments = checkStrings, checkScope = true, maxCommandChars = defaultMaxCommandChars() }) {
  const abs = path.resolve(repoRoot, packet.file);
  // t/1078 item 4: a packet file that is GONE is what the model did to it (a verdict: FAIL), not a verify crash (which drive.ps1 reads as ERROR).
  if (!fs.existsSync(abs)) {
    return { pass: false, line: `FAIL file not found: ${packet.file}`, detail: ['The packet file does not exist in this worktree: the model deleted or moved it.'] };
  }
  if (!isTsFile(packet.file) && !isPsFile(packet.file)) {
    throw actionableError({ goal: `Verify ${packet.function} in ${packet.file}`, problem: 'the file type is not supported', location: packet.file, nextSteps: ['Only .ts .tsx .js .jsx .mjs .cjs .ps1 .psm1 files can be verified'] });
  }
  const measured = baseline ? [] : await measure(repoRoot, packet.file, measureOpts);
  const fn = baseline ? { cc: 0, startLine: 0, endLine: 0 } : findFunction(measured, packet);
  if (!fn) {
    const now = measured.slice().sort((a, b) => a.startLine - b.startLine).map((f) => `${f.function} (cc ${f.cc}, lines ${f.startLine}-${f.endLine})`);
    const detail = ['The function may have been renamed, split or deleted. The file now has:', ...now];
    if (detail.length > DETAIL_MAX) detail.splice(DETAIL_MAX - 1, detail.length, `... ${now.length - (DETAIL_MAX - 2)} more function(s) not shown`);
    return { pass: false, line: `FAIL function not found: ${packet.function} in ${packet.file}`, detail };
  }
  const detail = [];
  const target = packet.targetCc;
  const ccOk = baseline || fn.cc <= target;
  if (!ccOk) detail.push(`${packet.function} is at cc ${fn.cc}, the target is ${target} or less (lines ${fn.startLine}-${fn.endLine}).`);
  // t/1074 S1: no other function may now be over the target that was not over it when the packet was made.
  if (!baseline && !Array.isArray(packet.fileBaseline)) {
    throw actionableError({ goal: `Verify ${packet.function} in ${packet.file}`, problem: 'the packet has no fileBaseline list, so complexity moved into another function could not be detected', location: packet.id, nextSteps: ['Regenerate the packet with packets.mjs (it records fileBaseline)'] });
  }
  const added = baseline ? [] : newOverLimit(measured, packet);
  for (const f of added) detail.push(`${f.function} is now at cc ${f.cc} (lines ${f.startLine}-${f.endLine}), over the target ${target}, and was not over it when the packet was made: complexity moved, not removed.`);

  // Tests.
  let tests;
  let flakeDetail = [];   // t/1153: set only when the tests passed on the retry; shown even on a PASS
  const ct = packet.characterizationTest;
  if (baseline && ct && !fs.existsSync(path.resolve(repoRoot, ct.path))) {
    tests = 'skipped'; // t/1081: the characterization test is the model's first job; the tests part of the baseline does not apply
  } else if (ct && !fs.existsSync(path.resolve(repoRoot, ct.path))) {
    tests = 'none';
    detail.push(`The characterization test ${ct.path} was not written; it must exist and pass before the function is judged.`);
  } else if (ct && !characterizationCoversFile(repoRoot, ct.path, packet)) {
    // t/1078 item 3: a characterization test that never imports the packet's file characterizes nothing: it counts as not written.
    tests = 'none';
    detail.push(`The characterization test ${ct.path} exists but does not ${isPsFile(packet.file) ? `name ${packet.function}` : `import ${packet.file}`}, so it characterizes nothing; it must exercise the function before the function is judged.`);
  } else {
    assertCommandFits(packet.testCommand, packet, maxCommandChars);   // t/1084: before the run, in the baseline too (same runner)
    let r = await run(packet.testCommand, { cwd: repoRoot, timeoutMs });
    let retried = null;
    // t/1153 (low): a packet test command can flake under machine load. A FAILED or TIMED-OUT run (not a missing test file, not a command that
    // cannot start) is run ONCE more. A pass on the retry is NOT a plain ok (gate-signal-integrity.md rule 1, item 3: a hidden flake masks a real
    // failure): the verdict says tests=ok-after-retry in its first line, the FIRST failure's last lines are kept in the detail, and a WARN goes to stderr.
    if (r.timedOut || (!r.spawnError && r.status !== 0 && parseTestCounts(r.out)?.failed > 0)) {
      const first = r.timedOut ? 'timed out' : `failed (exit ${r.status})`;
      const firstLines = lastLines(r.out, 5);
      const again = await run(packet.testCommand, { cwd: repoRoot, timeoutMs });
      if (!again.timedOut && !again.spawnError && again.status === 0) {
        console.warn(`WARN: verify: the packet's test command ${first} once and passed on the single retry (${packet.id}); treating it as a flake: ${String(packet.testCommand).slice(0, 120)}`);
      } else console.warn(`WARN: verify: the packet's test command ${first} and the single retry did not pass either (${packet.id}); the first run's result stands.`);
      if (again.status === 0 && !again.timedOut && !again.spawnError) { r = again; retried = { first, lines: firstLines }; }
    }
    if (r.timedOut) { tests = 'timeout'; detail.push(`The test command ran over ${Math.round(timeoutMs / 1000)}s and was stopped.`, ...lastLines(r.out, 5)); }
    else if (r.spawnError) { tests = 'error'; detail.push(`The test command could not start: ${r.spawnError.message}`); }
    else {
      const counts = parseTestCounts(r.out);
      if (r.status === 0 && counts && counts.passed > 0 && counts.failed === 0) {
        tests = retried ? 'ok-after-retry' : 'ok';
        if (retried) { flakeDetail = [`The packet's test command ${retried.first} on the first run and passed on the single retry (tests=ok-after-retry). The first failure's last lines:`, ...retried.lines]; }
      }
      else if (/No test files found/i.test(r.out) && !(counts?.failed > 0)) { tests = 'none'; detail.push('No test file matched the command.', ...lastLines(r.out, 5)); }
      else if (r.status === 0 && (!counts || counts.passed === 0)) { tests = 'none'; detail.push('The test command exited 0 but ran no tests (no matching test file?).', ...lastLines(r.out, 5)); }
      else if (counts && counts.failed > 0) { tests = `${counts.failed} failed`; detail.push(...lastLines(r.out, 14)); }
      else { tests = `error (exit ${r.status})`; detail.push(...lastLines(r.out, 14)); }
    }
  }

  // Lint.
  let lintStatus;
  let listFile = null;
  try {
    let cmd = lint;
    if (cmd === null) {
      if (isPsFile(packet.file)) { listFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1069-')), 'paths.txt'); fs.writeFileSync(listFile, `${packet.file}\n`); }
      cmd = lintCommandFor(packet.file, listFile ? listFile.split(path.sep).join('/') : null, repoRoot);
    }
    // Security (p/275#21): a lint under a config the model changed proves nothing. For the routed TS lint, any eslint.config.* of the package that differs from HEAD fails the line.
    const drift = lint === null && isTsFile(packet.file) ? eslintConfigDrift(repoRoot, nearestEslintPackage(repoRoot, packet.file.split(path.sep).join('/')) ?? 'taxonomy-editor') : [];
    const r = drift.length ? { status: 1, out: `the lint config differs from HEAD (${drift.join(', ')}); lint=failed: a lint run under a changed config proves nothing. Revert it or land it on its own.` } : await run(cmd, { cwd: repoRoot, timeoutMs });
    if (r.timedOut) lintStatus = 'timeout';
    else if (r.spawnError) { lintStatus = 'error'; detail.push(`The lint command could not start: ${r.spawnError.message}`); }
    else if (r.status === 0) lintStatus = 'ok';
    else { lintStatus = 'failed'; detail.push(...lastLines(r.out, 8)); }
  } finally { if (listFile) fs.rmSync(path.dirname(listFile), { recursive: true, force: true }); }

  // t/1081 change 7: the multiset of string literals in the packet file must equal the one at HEAD (a behaviour-preserving refactor does not
  // edit, add or drop a message). TS/JS only; the baseline has nothing changed yet; `checkStrings: false` is for unit tests without a git repo.
  let strings = null;
  if (!baseline && checkStrings && isTsFile(packet.file)) {
    const head = spawnSync('git', ['-C', repoRoot, 'show', `HEAD:${packet.file.split(path.sep).join('/')}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (head.status !== 0) {
      throw actionableError({ goal: `Compare the string literals of ${packet.file}`, problem: `git could not read the file at HEAD: ${(head.stderr || head.error?.message || '').trim().slice(0, 200)}`, location: repoRoot, nextSteps: ['Run verify in the packet worktree (a git checkout that has the file at HEAD)'] });
    }
    const was = await stringLiterals(repoRoot, packet.file, head.stdout, measureOpts);
    const now = await stringLiterals(repoRoot, packet.file, fs.readFileSync(abs, 'utf8'), measureOpts);
    const changed = diffStringLiterals(was, now);
    strings = changed.length ? 'changed' : 'ok';
    const show = (t) => JSON.stringify(t.length > 60 ? `${t.slice(0, 57)}...` : t);
    for (const c of changed.slice(0, 5)) detail.push(`String literal ${show(c.text)}: ${c.before} at HEAD, ${c.after} now.`);
    if (changed.length > 5) detail.push(`... ${changed.length - 5} more changed literal(s) not shown`);
  }
  // t/1111: every comment LINE inside the original function (HEAD's startLine..endLine, plus the doc comment block directly above it) must still be somewhere in the refactored file (a
  // refactor may move a comment, not drop, reword or re-wrap it; t/1113: TS/JS and PowerShell). A set, not a count: a comment line that appeared twice needs to survive once.
  let comments = null;
  if (!baseline && checkComments) {
    if (!Number.isInteger(packet.startLine) || !Number.isInteger(packet.endLine)) {
      throw actionableError({ goal: `Compare the comments of ${packet.file}`, problem: 'the packet has no integer startLine and endLine', location: packet.id, nextSteps: ['Regenerate the packet with packets.mjs'] });
    }
    const headC = spawnSync('git', ['-C', repoRoot, 'show', `HEAD:${packet.file.split(path.sep).join('/')}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (headC.status !== 0) {
      throw actionableError({ goal: `Compare the comments of ${packet.file}`, problem: `git could not read the file at HEAD: ${(headC.stderr || headC.error?.message || '').trim().slice(0, 200)}`, location: repoRoot, nextSteps: ['Run verify in the packet worktree (a git checkout that has the file at HEAD)'] });
    }
    const was = await commentLines(repoRoot, packet.file, headC.stdout, measureOpts, { startLine: packet.startLine, endLine: packet.endLine });
    const nowSet = new Set((await commentLines(repoRoot, packet.file, fs.readFileSync(abs, 'utf8'), measureOpts)).map((c) => c.text));
    const lost = was.filter((c) => !nowSet.has(c.text));
    comments = lost.length ? 'missing' : 'ok';
    for (const c of lost.slice(0, 5)) detail.push(`Comment dropped, reworded or re-wrapped (HEAD line ${c.line}): ${JSON.stringify(c.text.length > 80 ? `${c.text.slice(0, 77)}...` : c.text)}`);
    if (lost.length > 5) detail.push(`... ${lost.length - 5} more comment line(s) dropped, reworded or re-wrapped, not shown`);
  }
  // t/1095 part 2: the packet file's diff against HEAD may touch only the packet function's lines (HEAD's startLine..endLine) plus pure
  // insertions at top level (a new helper, a new import it needs). A blank line deleted elsewhere, an existing line edited elsewhere, or an
  // insertion inside another declaration is `scope=outside`. Cost: the range is the PACKET's, so a packet with stale lines false-FAILs.
  let scope = null;
  if (!baseline && checkScope && isTsFile(packet.file)) {
    if (!Number.isInteger(packet.startLine) || !Number.isInteger(packet.endLine)) {
      throw actionableError({ goal: `Check the scope of the changes to ${packet.file}`, problem: 'the packet has no integer startLine and endLine', location: packet.id, nextSteps: ['Regenerate the packet with packets.mjs'] });
    }
    const rel = packet.file.split(path.sep).join('/');
    const headFile = spawnSync('git', ['-C', repoRoot, 'show', `HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const diff = spawnSync('git', ['-C', repoRoot, 'diff', '-U0', '--no-color', '--no-ext-diff', 'HEAD', '--', rel], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (headFile.status !== 0 || diff.status !== 0) {
      throw actionableError({ goal: `Check the scope of the changes to ${packet.file}`, problem: `git could not read the file or its diff at HEAD: ${(headFile.stderr || diff.stderr || '').trim().slice(0, 200)}`, location: repoRoot, nextSteps: ['Run verify in the packet worktree (a git checkout that has the file at HEAD)'] });
    }
    const hunks = parseHunks(diff.stdout);
    const outside = hunks.length ? hunksOutsideFunction(hunks, packet, await topLevelSpans(repoRoot, packet.file, headFile.stdout, measureOpts)) : [];
    scope = outside.length ? 'outside' : 'ok';
    for (const h of outside.slice(0, 5)) detail.push(`changes outside the function: ${h.oldCount ? `HEAD lines ${h.oldStart}-${h.oldStart + h.oldCount - 1} edited or removed` : `lines inserted after HEAD line ${h.oldStart}, inside another declaration`}; the function is HEAD lines ${packet.startLine}-${packet.endLine}.`);
    if (outside.length > 5) detail.push(`... ${outside.length - 5} more hunk(s) outside the function not shown`);
  }
  const pass = ccOk && added.length === 0 && (tests === 'ok' || tests === 'ok-after-retry' || (baseline && tests === 'skipped')) && lintStatus === 'ok' && strings !== 'changed' && comments !== 'missing' && scope !== 'outside';
  const cut = detail.length > DETAIL_MAX ? [...detail.slice(0, DETAIL_MAX - 1), `... ${detail.length - (DETAIL_MAX - 1)} more line(s) cut`] : detail;
  return { pass, line: `${pass ? 'PASS' : 'FAIL'} ${baseline ? 'baseline' : `cc=${fn.cc}/${target}`} tests=${tests} lint=${lintStatus}${strings ? ` strings=${strings}` : ''}${comments ? ` comments=${comments}` : ''}${scope ? ` scope=${scope}` : ''}${added.length ? ` new-over=${added.length}` : ''}`, detail: pass ? flakeDetail : cut };
}

export function parseArgs(argv) {
  const a = { packet: null, repo: null, timeoutMin: DEFAULT_TIMEOUT_MIN, baseline: false, mutation: false, mutationCapMin: null };   // null = the language's default (10 min TS, 15 min PowerShell, t/1304)
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--repo') a.repo = argv[++i];
    else if (k === '--baseline') a.baseline = true;
    else if (k === '--mutation') a.mutation = true;
    else if (k === '--mutation-cap-min') a.mutationCapMin = Number(argv[++i]);
    else if (k === '--timeout-min') a.timeoutMin = Number(argv[++i]);
    else if (k.startsWith('--')) throw actionableError({ goal: 'Read the arguments', problem: `unknown argument ${k}`, location: 'verify.mjs', nextSteps: ['See the usage at the top of verify.mjs'] });
    else if (!a.packet) a.packet = k;
    else throw actionableError({ goal: 'Read the arguments', problem: `a second packet path: ${k}`, location: 'verify.mjs', nextSteps: ['Verify one packet at a time'] });
  }
  if (!a.packet) throw actionableError({ goal: 'Read the arguments', problem: 'no packet path given', location: 'verify.mjs', nextSteps: ['node operations/devops/refactorer/verify.mjs <packet.json>'] });
  if (a.mutationCapMin !== null && (!Number.isFinite(a.mutationCapMin) || a.mutationCapMin <= 0)) throw actionableError({ goal: 'Read the arguments', problem: `--mutation-cap-min ${a.mutationCapMin} is not a positive number`, location: 'verify.mjs', nextSteps: ['Pass minutes, e.g. 10'] });
  if (!Number.isFinite(a.timeoutMin) || a.timeoutMin <= 0) throw actionableError({ goal: 'Read the arguments', problem: `--timeout-min ${a.timeoutMin} is not a positive number`, location: 'verify.mjs', nextSteps: ['Pass minutes, e.g. 10'] });
  return a;
}

export async function main(argv, { log = console.log, env = process.env, assertTree = assertLinkedWorktree } = {}) {
  const a = parseArgs(argv);
  const packet = readPacket(a.packet);
  const repoRoot = path.resolve(a.repo ?? spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim());
  const toolsRoot = env.REFACTOR_TOOLS_ROOT ? path.resolve(env.REFACTOR_TOOLS_ROOT) : repoRoot;
  if (a.mutation) {
    // t/2078: --mutation writes each mutant into the packet's file under repoRoot; refuse a main working tree (the shared checkout) or a stray path.
    assertTree(repoRoot, { env, step: 'the mutation gate (verify.mjs --mutation)' });
    const timeoutMs = a.timeoutMin * 60000;
    const m = await runMutation(packet, { repoRoot, run: runShell, timeoutMs, capMs: a.mutationCapMin === null ? undefined : a.mutationCapMin * 60000, measureOpts: { toolsRoot }, assertFits: (c) => assertCommandFits(c, packet, defaultMaxCommandChars()), safeWrite: { assertWorktree: (d, o) => assertTree(d, o) ?? path.resolve(d), env } });   // t/2362: the runner's own write guard uses the same worktree check (and env) as this entry
    log(m.line);
    for (const l of m.detail) log(l);
    return m.unknown ? 2 : m.pass ? 0 : 1;
  }
  const res = await verifyPacket(packet, { repoRoot, timeoutMs: a.timeoutMin * 60000, measureOpts: { toolsRoot }, baseline: a.baseline });
  log(res.line);
  for (const l of res.detail) log(l);
  return res.pass ? 0 : 1;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  // t/1896 (TL p/9#1582, Lead p/233#1021, owner-side ok TL p/9#1584): one heavy run at a time machine-wide. The CLI takes the heavy-run lock (waits with backoff, fails loudly
  // naming the owner after the bound); `main` itself does not, so callers and tests that import it are unaffected. --mutation goes through this same CLI, so it is covered too.
  const argv = process.argv.slice(2);
  withHeavyLock(() => main(argv), { agent: process.env.HEAVY_LOCK_AGENT || 'refactorer', command: `verify.mjs ${argv.join(' ')}` }, { log: (m) => { if (!/^heavy-lock: acquired(?!.* after \d+ s)/.test(m)) console.error(m); } })   // the drivers read verify's FIRST output line: a free lock stays silent (CI: RefactorDrive.Tests t/1081), a wait or a stale clear is still said
    .then((c) => process.exit(c), (e) => { console.error(`ERROR: ${e.message}`); process.exit(e && e.code === 'busy' ? 3 : 2); });
}
