// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2362 (t/2355 B; Lead p/233#1608): the PR-diff entry point for REVIEW mutants (Quality). Give it a base ref and the PR's changed files (or let it ask git) and a test command: it runs
// the same mutation check as `verify.mjs --mutation` (runMutation: the sampled or exhaustive operators, scored, the file restored byte for byte) over the line ranges the PR CHANGED,
// one packet per changed range, so a review does not need a hand-made mutant script (t/2355: those overwrote the user-scope Pester.ps1).
//
//   node pr-diff-mutation.mjs --base <ref> --test "<test command>" [--repo <worktree>] [--files a.mjs,b.ps1] [--timeout-min N] [--mutation-cap-min N]
//
// The worktree must be a LINKED worktree under .worktrees/ at the PR's head (the files must equal HEAD). Every file must resolve INSIDE it (links followed), outside every PSModulePath entry and any
// node_modules, and must not be hard-linked: a file that does not is a REFUSAL of the whole run before any test runs, never a skip. Only TS/JS and PowerShell files are mutated; the others are listed as
// not mutated. Exit: 0 every range passes, 1 a range is UNDEFENDED, 2 a range ran out of time (UNKNOWN) or nothing could be mutated, 3 refused or could not run.

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { actionableError, isPsFile, isTsFile } from './measure.mjs';
import { runMutation } from './mutation.mjs';
import { assertSafeTarget } from './safe-mutant-write.mjs';
import { assertLinkedWorktree } from './worktree-guard.mjs';
import { DEFAULT_TIMEOUT_MIN, parseHunks, runShell } from './verify.mjs';
import { withHeavyLock } from '../heavy-lock.mjs';

const TEST_FILE_RE = /(?:\.(?:test|spec)\.[^/]+|\.Tests\.ps1)$/i;   // t/2374: the default file list leaves these out
const REF_RE = /^[A-Za-z0-9._\/-]{1,200}$/;   // a ref name, never an option or a shell fragment

/** PURE. The NEW-side line ranges of a `git diff -U0` as merged { startLine, endLine } (adjacent or overlapping ranges are joined). A pure deletion has no new lines and gives none. */
export function changedRangesOf(diffText) {
  const raw = parseHunks(diffText).filter((h) => h.newCount > 0).map((h) => [h.newStart, h.newStart + h.newCount - 1]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of raw) {
    const last = out[out.length - 1];
    if (last && s <= last.endLine + 1) last.endLine = Math.max(last.endLine, e); else out.push({ startLine: s, endLine: e });
  }
  return out;
}

/** PURE. One mutation packet per changed range of one file. */
export function packetsFor(file, ranges, testCommand) {
  return ranges.map((r) => ({ id: `pr-diff:${file}:${r.startLine}-${r.endLine}`, file, startLine: r.startLine, endLine: r.endLine, testCommand }));
}

const defaultGit = (root, args) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw actionableError({ goal: 'Read the PR diff', problem: `git ${args.slice(0, 3).join(' ')} failed: ${r.error?.message ?? String(r.stderr).trim().slice(0, 300)}`, location: 'operations/devops/refactorer/pr-diff-mutation.mjs', nextSteps: ['Check that --base names a ref this worktree has (git fetch origin <sha>), and that --repo is the PR head worktree'] });
  return r.stdout;
};

/**
 * Mutates the changed ranges of the PR's files. `files` (optional): the PR's changed files; without it git lists the added and modified files between `base...HEAD`.
 * `mutate` (default runMutation), `git`, `safeWrite`, `run` and `log` are injectable for tests. Returns { code, lines }.
 */
export async function mutatePrDiff({ repoRoot, base, testCommand, files = null, timeoutMs = DEFAULT_TIMEOUT_MIN * 60000, capMs, mutate = runMutation, git = defaultGit, run = runShell, safeWrite = {}, measureOpts = {}, log = () => {} }) {
  const here = 'Mutate the changed ranges of a PR';
  const location = 'operations/devops/refactorer/pr-diff-mutation.mjs';
  if (!REF_RE.test(String(base ?? '')) || String(base).startsWith('-')) throw actionableError({ goal: here, problem: `--base ${JSON.stringify(base)} is not a ref name`, location, nextSteps: ['Pass a branch, tag or sha, e.g. --base origin/main'] });
  if (!testCommand || typeof testCommand !== 'string') throw actionableError({ goal: here, problem: '--test "<command>" is required', location, nextSteps: ['Pass the command that runs the tests that defend the changed code'] });
  const root = (safeWrite.assertWorktree ?? assertLinkedWorktree)(repoRoot, { env: safeWrite.env ?? process.env, step: 'the PR-diff mutation check' }) ?? path.resolve(repoRoot);
  // t/2374: when git lists the files, the PR's own TEST files are left out (a test mutated against itself is noise); a test file NAMED in --files is still mutated.
  const gitList = files ? null : git(root, ['diff', '--name-only', '--diff-filter=AM', `${base}...HEAD`]).split('\n').map((s) => s.trim()).filter(Boolean);
  const skippedTests = gitList ? gitList.filter((f) => TEST_FILE_RE.test(f.replace(/\\/g, '/'))) : [];
  const list = gitList ? gitList.filter((f) => !skippedTests.includes(f)) : files;
  // Refuse the WHOLE run when any file is unsafe, before a single test runs.
  const targets = [...new Set(list)].map((f) => { assertSafeTarget(root, f, safeWrite); return f; });
  const lines = skippedTests.map((f) => `SKIP ${f}: a test file is not mutated by default (name it in --files to mutate it)`); let fail = false; let unknown = false; let ran = 0;
  for (const file of targets) {
    if (!isTsFile(file) && !isPsFile(file)) { lines.push(`SKIP ${file}: not TS/JS or PowerShell, not mutated`); continue; }
    const ranges = changedRangesOf(git(root, ['diff', '-U0', `${base}...HEAD`, '--', file]));
    if (!ranges.length) { lines.push(`SKIP ${file}: no added or changed lines between ${base} and HEAD`); continue; }
    for (const packet of packetsFor(file, ranges, testCommand)) {
      const r = await mutate(packet, { repoRoot: root, run, timeoutMs, capMs, measureOpts, safeWrite, log });
      ran += 1;
      lines.push(`${file} lines ${packet.startLine}-${packet.endLine}: ${r.line}`);
      for (const d of r.detail ?? []) lines.push(`  ${d}`);
      if (r.unknown) unknown = true; else if (!r.pass) fail = true;
    }
  }
  for (const l of lines) log(l);
  if (!ran) { const l = 'nothing was mutated: no changed TS/JS or PowerShell lines'; lines.push(l); log(l); return { code: 2, lines }; }
  return { code: fail ? 1 : unknown ? 2 : 0, lines };
}

export function parseArgs(argv) {
  const o = { base: null, test: null, repo: null, files: null, timeoutMin: DEFAULT_TIMEOUT_MIN, mutationCapMin: null };
  const bad = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    if (k === '--base') { o.base = v; i++; } else if (k === '--test') { o.test = v; i++; } else if (k === '--repo') { o.repo = v; i++; }
    else if (k === '--files') { o.files = String(v).split(',').map((s) => s.trim()).filter(Boolean); i++; }
    else if (k === '--timeout-min') { o.timeoutMin = Number(v); i++; } else if (k === '--mutation-cap-min') { o.mutationCapMin = Number(v); i++; }
    else bad.push(`unknown argument ${JSON.stringify(k)}`);
  }
  if (!(o.timeoutMin > 0)) bad.push('--timeout-min must be a positive number');
  if (o.mutationCapMin !== null && !(o.mutationCapMin > 0)) bad.push('--mutation-cap-min must be a positive number');
  return { o, bad };
}

export async function main(argv, { log = console.log, ...deps } = {}) {
  const { o, bad } = parseArgs(argv);
  if (bad.length) { console.error(`pr-diff-mutation: ${bad.join('; ')}`); return 3; }
  const repoRoot = path.resolve(o.repo ?? spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim());
  try {
    const r = await mutatePrDiff({ repoRoot, base: o.base, testCommand: o.test, files: o.files, timeoutMs: o.timeoutMin * 60000, capMs: o.mutationCapMin === null ? undefined : o.mutationCapMin * 60000, measureOpts: { toolsRoot: process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : repoRoot }, log, ...deps });
    return r.code;
  } catch (e) { console.error(`REFUSED\n${e.message}`); return 3; }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  // One heavy run at a time machine-wide (t/1896), as verify.mjs does.
  withHeavyLock(() => main(argv), { agent: process.env.HEAVY_LOCK_AGENT || 'quality-review', command: `pr-diff-mutation.mjs ${argv.join(' ')}` }, { log: (m) => { if (!/^heavy-lock: acquired(?!.* after \d+ s)/.test(m)) console.error(m); } })
    .then((c) => process.exit(c), (e) => { console.error(`ERROR: ${e.message}`); process.exit(e && e.code === 'busy' ? 3 : 2); });
}
