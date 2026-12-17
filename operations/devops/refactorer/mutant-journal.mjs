// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2406 (t/2355; RefactorerComplex p/387#67): a mutation run that is KILLED leaves its mutant in the source file. withMutant restores in a `finally`, which covers a throw but not a hard kill
// (TerminateProcess; on Windows SIGTERM runs no handler). So before a mutant is written its ORIGINAL is journaled, in a private folder of the worktree's GIT DIR (never in the tree, so git status
// stays clean and nothing is committed), and the entry is removed once the restore has succeeded. The next mutation run in that worktree calls recoverMutants() first.
//
//   <git dir>/aitriad-mutant-journal/<id>.json   { version, real, originalSha256|null, mutantSha256, originalCopy|null, pid, startedAt }
//   <git dir>/aitriad-mutant-journal/<id>.orig   a copy of the original bytes (absent when the file did not exist before the mutant)
//
// RECOVERY, per entry, by what the file holds NOW:
//   - the ORIGINAL bytes   -> nothing to undo: the entry is dropped (the killed run died between the restore and the clear).
//   - the recorded MUTANT  -> restore the original (or remove a file the mutant created), print ONE WARN line saying what was restored.
//   - anything else        -> somebody edited it since: it is NOT touched (a restore would destroy that edit); a WARN names the file and the saved original, and the entry is KEPT for a person.
//   - an entry whose pid is still ALIVE AND whose startedAt is younger than MAX_RUN_MS (6 h, longer than any mutation run is allowed) belongs to a run in progress: skipped. A pid can be REUSED by an
//     unrelated live process after a kill, so an alive pid with an OLD entry is treated as dead and the mutant is restored (the Lead's read, p/233#1712).
// Every path here is a real path that safe-mutant-write.mjs already guarded when the entry was made; recovery writes ONLY a real path recorded in an entry, and only inside the worktree root it is given.

// lint:mutant-write-ok writes only its own journal folder in the git dir, and on recovery ONLY a real path that an entry recorded after safe-mutant-write.mjs had guarded it, and only under the worktree root it is given (tested)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const JOURNAL_DIR_NAME = 'aitriad-mutant-journal';
/** The longest a mutation run may take: an alive pid with an entry older than this is a reused pid, not the run that wrote it. */
export const MAX_RUN_MS = 6 * 60 * 60 * 1000;
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The journal folder of a worktree: its own git dir (`.git/worktrees/<name>` for a linked worktree). null when git cannot say (the caller WARNs and runs unjournaled). */
export function journalDirOf(worktreeRoot, { run = spawnSync } = {}) {
  const r = run('git', ['-C', worktreeRoot, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const gd = String(r.stdout).trim();
  return gd ? path.join(gd, JOURNAL_DIR_NAME) : null;
}

/** Writes the entry (the original copy first, then the json by rename, so a half-written entry is never read as a whole one). Returns the id. */
export function recordMutant(dir, { real, original, mutant, pid = process.pid, now = Date.now }) {
  fs.mkdirSync(dir, { recursive: true });
  const id = `${now()}-${pid}-${crypto.randomBytes(4).toString('hex')}`;
  const copy = original === null ? null : `${id}.orig`;
  if (copy) fs.writeFileSync(path.join(dir, copy), original);
  const entry = { version: 1, real, originalSha256: original === null ? null : sha256(original), mutantSha256: sha256(mutant), originalCopy: copy, pid, startedAt: new Date(now()).toISOString() };
  const tmp = path.join(dir, `${id}.json.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(entry));
  fs.renameSync(tmp, path.join(dir, `${id}.json`));
  return id;
}

/** Removes an entry and its copy (idempotent). */
export function clearMutant(dir, id) {
  fs.rmSync(path.join(dir, `${id}.json`), { force: true });
  fs.rmSync(path.join(dir, `${id}.orig`), { force: true });
}

export const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

function readEntries(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const id = n.slice(0, -5);
    try { out.push({ id, ...JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) }); } catch { out.push({ id, broken: true }); }
  }
  return out;
}

const isUnder = (root, p) => { const rel = path.relative(root, p); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };

/**
 * Restores what a killed run left. `root` is the worktree's REAL root: an entry whose path is not under it is never written (a journal copied from another tree must not redirect a write).
 * Returns [{ id, real, action }] with action one of 'clean' | 'restored' | 'removed' | 'edited' | 'running' | 'broken' | 'outside'. Prints one WARN line per action that matters.
 */
export function recoverMutants(dir, root, { warn = (l) => console.warn(l), alive = pidAlive, self = process.pid, now = Date.now } = {}) {
  // `root` may be a junction or a link to the worktree: compare REAL paths (the entries hold real paths), so a linked root does not read as 'outside'.
  try { root = fs.realpathSync.native(root); } catch { /* a root that does not exist cannot contain anything: every entry is then 'outside' */ }
  const done = [];
  for (const e of readEntries(dir)) {
    if (e.broken) { warn(`WARN: mutant-journal: ${e.id}.json in ${dir} is unreadable; left for a person`); done.push({ id: e.id, real: null, action: 'broken' }); continue; }
    const age = now() - Date.parse(e.startedAt ?? '');
    const stale = !Number.isFinite(age) || age > MAX_RUN_MS;   // an unparsable start time cannot show the run is young: treated as old
    if (e.pid !== self && !stale && alive(e.pid)) { done.push({ id: e.id, real: e.real, action: 'running' }); continue; }
    if (!isUnder(root, e.real)) { warn(`WARN: mutant-journal: ${e.id} names ${e.real}, which is outside ${root}; NOT touched, entry kept`); done.push({ id: e.id, real: e.real, action: 'outside' }); continue; }
    let current = null; try { current = fs.readFileSync(e.real); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
    const nowSha = current === null ? null : sha256(current);
    const copyPath = e.originalCopy ? path.join(dir, e.originalCopy) : null;
    if (nowSha === e.originalSha256) { clearMutant(dir, e.id); done.push({ id: e.id, real: e.real, action: 'clean' }); continue; }
    if (nowSha === e.mutantSha256) {
      if (e.originalSha256 === null) { fs.rmSync(e.real, { force: true }); warn(`WARN: mutant-journal: a killed mutation run left a file it had created; removed ${e.real} (pid ${e.pid}, started ${e.startedAt})`); clearMutant(dir, e.id); done.push({ id: e.id, real: e.real, action: 'removed' }); continue; }
      const orig = fs.readFileSync(copyPath);
      if (sha256(orig) !== e.originalSha256) { warn(`WARN: mutant-journal: the saved original ${copyPath} does not match its recorded hash; ${e.real} NOT restored, entry kept`); done.push({ id: e.id, real: e.real, action: 'edited' }); continue; }
      fs.writeFileSync(e.real, orig);
      warn(`WARN: mutant-journal: a killed mutation run (pid ${e.pid}, started ${e.startedAt}) left its mutant in ${e.real}; restored the original (${e.originalSha256.slice(0, 12)})`);
      clearMutant(dir, e.id); done.push({ id: e.id, real: e.real, action: 'restored' }); continue;
    }
    warn(`WARN: mutant-journal: ${e.real} is neither the original nor the recorded mutant (edited since a killed run, pid ${e.pid}); NOT touched. The original is saved at ${copyPath ?? '(none: the file did not exist)'}; entry kept`);
    done.push({ id: e.id, real: e.real, action: 'edited' });
  }
  return done;
}
