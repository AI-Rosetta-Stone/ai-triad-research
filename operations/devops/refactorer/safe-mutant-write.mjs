// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2361 (t/2355 A; Lead spec t/2361#1; recurrence of t/2231, 2026-12-16 10:40 EST: a mutant script overwrote the user-scope Pester.ps1 because the path it
// restored was not the path it had mutated, `$p` shadowing). The ONE way a mutant runner writes a file. Every mutant write and its restore go through this
// module, which refuses (an ActionableError, NOTHING written) a target that:
//   - is not inside the REAL path of the worktree root (links, junctions and `..` are followed first: the check is on realpath, never on the text),
//   - lies under any PSModulePath entry (a user or system PowerShell module: Pester.ps1 was one), compared case-insensitively on Windows, or
//   - has a `node_modules` path segment (an installed dependency, never a repo source file).
// The root itself must be a LINKED worktree (worktree-guard.mjs assertLinkedWorktree), so the shared checkout is never mutated.
//
//   safeMutantWrite(root, target, text)            guard, then write `text` (no restore: the caller owns it; prefer withMutant)
//   withMutant(root, target, mutate, run)          read the ORIGINAL bytes, guard, write mutate(original), await run(realTarget), and ALWAYS restore the
//                                                  original bytes (also when run throws), through the same guard and to the SAME real path that was mutated
//   restoreOriginal(root, mutated, target, bytes)  the restore step on its own: refuses when `target` does not resolve to the path that was mutated
//
// t/2406: a KILLED run runs no `finally`, so before a mutant is written its original is JOURNALED in the worktree's git dir (mutant-journal.mjs) and removed after a successful restore; the next run in
// that worktree restores from it (recoverMutants, called by mutation.mjs). Where the platform runs them, SIGINT and SIGTERM handlers restore synchronously and exit.
//
// PURE of any state except the file it is asked to change: no environment is read except PSModulePath (injectable), no network.

import fs from 'node:fs';
import path from 'node:path';
import { assertLinkedWorktree } from './worktree-guard.mjs';
import { actionableError } from './measure.mjs';
import { journalDirOf, recordMutant, clearMutant } from './mutant-journal.mjs';

const LOCATION = 'operations/devops/refactorer/safe-mutant-write.mjs';
const WIN = process.platform === 'win32';
/** Compare paths the way the file system does: case-insensitively on Windows. */
const fold = (p) => (WIN ? p.toLowerCase() : p);

/** The real path of `p` when it exists; else the real path of its nearest EXISTING parent plus the missing tail (a file about to be created). */
export function realPathOfPossiblyMissing(p, realpath = fs.realpathSync.native) {
  const abs = path.resolve(p);
  const tail = [];
  let cur = abs;
  for (;;) {
    try { return path.join(realpath(cur), ...tail.reverse()); }
    catch (e) {
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(cur);
      if (parent === cur) return abs;   // reached the filesystem root without finding anything: the plain path
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** PURE. Is `child` equal to or under `parent` (both absolute and already real)? */
export function isUnder(parent, child) {
  const rel = path.relative(fold(parent), fold(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const refuse = (problem, nextSteps, target) => actionableError({
  goal: 'Write a mutant only inside the linked worktree being tested',
  problem: `${problem} (target ${target}). Nothing was written`,
  location: LOCATION,
  nextSteps,
});

/** The PSModulePath entries, split and trimmed. `env` is injectable. */
export function psModuleRoots(env = process.env) {
  return String(env.PSModulePath ?? env.PSMODULEPATH ?? '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
}

/**
 * Refuses unless `target` (absolute, or relative to the worktree root) is safe to write. Returns { root, real }: the worktree top level (real) and the real
 * path of the target. `assertWorktree` and `env` are injectable for tests.
 */
export function assertSafeTarget(worktreeRoot, target, { assertWorktree = assertLinkedWorktree, env = process.env, worktreeEnv = env, realpath = fs.realpathSync.native } = {}) {
  const top = assertWorktree(worktreeRoot, { env: worktreeEnv, step: 'a mutant write' });
  const root = realpath(top);
  const wanted = path.resolve(root, String(target));
  const real = realPathOfPossiblyMissing(wanted, realpath);   // an unreadable TARGET is an error: fail closed
  if (!isUnder(root, real)) {
    throw refuse(`the target resolves to ${real}, which is outside the worktree ${root} (links, junctions and .. are followed)`, ['Mutate only a file of the worktree under test', 'If the path goes through a link, mutate the link target inside the worktree instead'], target);
  }
  for (const entry of psModuleRoots(env)) {
    // A PSModulePath entry this process may not read (the CI runner lists /root/.local/share/powershell/Modules, EACCES, in gate-self-health on #7692) cannot be resolved; the target
    // cannot be under a directory we cannot even stat, but the check must not crash the runner: compare the entry's plain absolute path instead (the other two comparisons below still apply).
    let realEntry;
    try { realEntry = realPathOfPossiblyMissing(entry, realpath); } catch (e) { if (e?.code !== 'EACCES' && e?.code !== 'EPERM') throw e; realEntry = path.resolve(entry); }
    if (isUnder(realEntry, real) || isUnder(path.resolve(entry), real) || isUnder(realEntry, path.resolve(wanted))) {
      throw refuse(`the target is under the PowerShell module path entry ${entry} (t/2231: a mutant script overwrote the user-scope Pester.ps1)`, ['Never mutate an installed module', 'Copy the module into the worktree and mutate the copy'], target);
    }
  }
  const segs = (p) => p.split(/[\\/]+/).map((s) => s.toLowerCase());
  if (segs(wanted).includes('node_modules') || segs(real).includes('node_modules')) {
    throw refuse('the target has a node_modules path segment (an installed dependency, not a source file)', ['Mutate the repo source file, not the installed copy'], target);
  }
  // A HARD LINK defeats the realpath check: its real path is inside the tree, but a write changes the inode it shares with a file elsewhere (Lead, #7668 read).
  let st = null;
  try { st = fs.statSync(real); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  if (st?.isFile() && st.nlink > 1) {
    throw refuse(`the target has ${st.nlink} hard links, so writing it would also change the other name(s) of the same file, which may be outside the worktree`, ['Copy the file into the worktree instead of linking it, then mutate the copy'], target);
  }
  return { root, real };
}

/** Guard, then write `text` to the target. Returns the real path written. The caller restores: prefer withMutant. */
export function safeMutantWrite(worktreeRoot, target, text, opts = {}) {
  const { real } = assertSafeTarget(worktreeRoot, target, opts);
  fs.writeFileSync(real, text);
  return real;
}

/**
 * The restore step. `mutated` is what assertSafeTarget returned when the mutant was written; `restoreTarget` is whatever path the caller now names for the
 * restore. They must resolve to the SAME real path (the `$p` shadowing case restored a different path than it mutated): otherwise it refuses and writes nothing.
 * `original` is the bytes read before the mutant (null: the file did not exist, so the restore removes it).
 */
export function restoreOriginal(worktreeRoot, mutated, restoreTarget, original, opts = {}) {
  const { real } = assertSafeTarget(worktreeRoot, restoreTarget, opts);
  if (fold(real) !== fold(mutated.real)) {
    throw refuse(`the restore target resolves to ${real} but the mutant was written to ${mutated.real}; restoring a different path would overwrite the wrong file`, [`The mutated file ${mutated.real} was NOT restored: restore it by hand (git checkout -- <file> in the worktree)`, 'Fix the runner so the restore uses the same variable as the mutation'], restoreTarget);
  }
  if (original === null) fs.rmSync(real, { force: true });
  else fs.writeFileSync(real, original);
}

/**
 * Mutate one file for the duration of `run`. Reads the original bytes BEFORE the write, writes `mutate(originalText)` (a string; it may be the same text),
 * awaits `run(realTarget)`, and ALWAYS restores the original bytes afterwards, even when `run` throws; the run's result is returned, its error rethrown
 * (after the restore). A guard refusal at the start writes nothing. A failed restore is thrown even if `run` also threw (the restore failure is the worse one).
 */
export async function withMutant(worktreeRoot, target, mutate, run, opts = {}) {
  const mutated = assertSafeTarget(worktreeRoot, target, opts);
  let original = null;
  try { original = fs.readFileSync(mutated.real); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  const text = mutate(original === null ? '' : original.toString('utf8'));
  if (typeof text !== 'string') throw refuse('mutate() must return the mutated text as a string', ['Return a string from mutate'], target);
  // t/2406: journal the original BEFORE the write. No git dir (or an unwritable journal) is a WARN and an unjournaled run, never a silent one and never a refusal of the mutation.
  const warn = opts.warn ?? ((l) => console.warn(l));
  const journalDir = opts.journalDir === undefined ? journalDirOf(mutated.root) : opts.journalDir;
  let journalId = null;
  if (journalDir) {
    try { journalId = recordMutant(journalDir, { real: mutated.real, original, mutant: Buffer.from(text) }); }
    catch (e) { warn(`WARN: mutant-journal: could not journal the original of ${mutated.real} (${String(e?.message ?? e).split('\n')[0]}); this run is NOT crash-safe`); }
  } else warn(`WARN: mutant-journal: no git dir for ${mutated.root}; this run is NOT crash-safe`);
  safeMutantWrite(worktreeRoot, target, text, opts);
  // SIGINT/SIGTERM (where the platform runs them): restore synchronously, then exit with the conventional code. A hard kill is what the journal is for.
  const sigTarget = opts.signalTarget ?? process;
  const exit = opts.exit ?? ((c) => process.exit(c));
  const onSignal = (name, code) => () => {
    try { restoreOriginal(worktreeRoot, mutated, target, original, opts); if (journalDir && journalId) clearMutant(journalDir, journalId); journalId = null; }
    catch (e) { warn(`WARN: mutant-journal: the restore on ${name} failed (${String(e?.message ?? e).split('\n')[0]}); the journal entry stays for the next run`); }
    exit(code);
  };
  const handlers = [['SIGINT', onSignal('SIGINT', 130)], ['SIGTERM', onSignal('SIGTERM', 143)]];
  for (const [n, h] of handlers) sigTarget.on?.(n, h);
  let outcome; let runError = null; let ranOk = false;
  try { outcome = await run(mutated.real); ranOk = true; } catch (e) { runError = e; }
  // The handlers go BEFORE the normal restore: a signal in that tiny window runs the default exit and leaves the journal entry, which the next start restores (Lead p/233#1714).
  for (const [n, h] of handlers) sigTarget.off?.(n, h);
  try { restoreOriginal(worktreeRoot, mutated, target, original, opts); if (journalDir && journalId) clearMutant(journalDir, journalId); }
  catch (restoreError) { if (runError) restoreError.message += `\n(the run had also failed: ${String(runError?.message ?? runError).split('\n')[0]})`; throw restoreError; }
  if (!ranOk) throw runError;
  return outcome;
}
