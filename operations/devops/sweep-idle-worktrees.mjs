// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1594 (t/1592 item 4, PI: stop running out of disk): the WIDER worktree sweep. sweep-landed-worktrees.sh removes only worktrees whose PR
// merged, so it misses detached, no-PR, closed-PR and out-of-tree ones (83 worktrees, 717 local branches on 2026-12-08). This script covers every
// entry of `git worktree list` and the local branches. IT DELETES DIRECTORIES, so it is built to refuse:
//
//   node operations/devops/sweep-idle-worktrees.mjs [--remove] [--notify] [--idle-days N]
//
//   REPORT-ONLY BY DEFAULT. Without --remove it removes nothing and logs `WOULD remove` lines. --remove is the explicit, logged live mode.
//   CONFIRM GATE (t/1847): every run prints `candidate list sha256: <hex>`; --remove and --prune-branches REFUSE (nothing deleted) unless `--confirm <hex>` equals the sha256
//   of the candidate list as it is NOW, so a live run can only delete a list a person read, and a changed list refuses.
//   A worktree is removed only when ALL hold (every read fails closed: an unreadable fact keeps the worktree, with a WARN):
//     - it is not the shared checkout, not on the protected list (the scheduled tasks' own worktrees), not locked, and its folder exists;
//     - it is IDLE over N days (default 3; SWEEP_IDLE_DAYS): the branch tip's commit time, the worktree's creation time (mtime of its .git file)
//       and every file's mtime (outside node_modules and .git) are all older than that;
//     - its tree is clean: no tracked change and no untracked file that is not ignored;
//     - its HEAD is on origin: a branch worktree needs origin/<branch> to contain HEAD (or HEAD in origin/main); a detached one needs HEAD in origin/main;
//     - removing it would delete nothing git status cannot see: no nested worktree or repo below it, no link/junction, no ignored file outside the
//       rebuildable-cache allowlist (the same rules as sweep-landed-worktrees.sh, SO p/44#123).
//   Never --force: `git worktree remove` (no force) is the only removal. Its local branch is deleted only when merged into origin/main or gone on origin.
//   An idle worktree that is dirty or unpushed is NOT removed: it is REPORTED to its owner (the recorded orca-owner id, worktree-owner-core) once per
//   state change, with --notify; without it the report is a log line.
//   REPORT ARM (t/1597, TL-approved): an agent (owner id) with more than 2 worktrees is reported to the owner and the TL. Nothing is deleted for that.
//   MAIN HOLDER (TL p/9#1501, t/1594#4): any worktree OTHER than the shared checkout whose branch is `main` is flagged (report only, a WARN): it stops the shared
//   checkout from holding main, which caused the stray-branch drift of 2026-12-08. Its owner AND the DevOps Lead are pinged once per state change (its HEAD),
//   with the commits it is ahead of origin/main. Nothing is changed.
//   BRANCH PRUNE: a local branch merged into origin/main, or whose upstream is gone and whose tip is idle over N days, is deleted; never one checked
//   out in any worktree, never main, never one ahead of its upstream or with no upstream and not merged (unpushed).
//   LANDED DETACHED (t/2409, TL p/9#2050): a DETACHED worktree is removable at ANY age when it is clean (the same checks as above), no stash is based on its HEAD, and either
//     rule 1: the PR whose head is exactly its HEAD is MERGED or CLOSED, or rule 2: its HEAD is an ancestor of origin/main. Branch worktrees keep the idle-days rule. WIP trees (branch
//     wip/*, folder tNNNN*) are never removed by this rule: they are LISTED with their owner. A live run removes at most --max-removals (25) per run; the rest wait for the next.
//   KEEP LIST (t/2409, TL p/9#2053): operations/devops/worktree-keep.json names the shared and reusable worktrees that are NEVER swept, whatever their idle time, by ANY rule (landed, idle-days). A
//     tree may also carry a `.keep-worktree` marker file in its root; EITHER keeps it. A kept tree logs `WARN kept: <path> (worktree-keep.json)`. A missing or invalid keep file REFUSES the whole run
//     (exit 1, nothing evaluated, nothing deleted): never 'keep nothing'.
//   RUNNING COPY: refuses unless this file equals origin/main's (running-copy-current.mjs), like run-worktree-sweep.mjs.
//
// Pure core: parseWorktrees, evaluateWorktree, groupOverTwo, planBranchPrune. Impure: gatherFacts, run (git, fs and notify injectable).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOwner } from './worktree-owner-core.mjs';
import { checkRunningCopy, currencyRefusalMessage, currencyOkLine, REPO_ROOT } from './running-copy-current.mjs';

export const SELF = 'operations/devops/sweep-idle-worktrees.mjs';
export const TAG = 'sweep-idle-worktrees:';
/** t/1807: a recovery line is only worth writing with a FULL object name. */
const FULL_SHA = /^[0-9a-f]{40}$/;
export const DONE_LINE = `${TAG} done`;
export const TECH_LEAD = 'ad4e628f-977f-474e-ae78-f0600f1b1066';
export const DEVOPS_LEAD = 'cad2074a-520d-414b-a665-d505a9d24de5';
export const SENDER = 'd6bbb177-724b-466d-8382-67dd16bb3bb9';
/** The scheduled tasks' own worktrees (Lead t/1594): never removed or reported. Matched on the folder name. */
export const PROTECTED_NAMES = Object.freeze(['budget-report', 'drift-check', 'installation-snapshot', 'stuck-pr-ping', 'pr-doctor', 'pr-doctor-watchdog', 'main-tools', 'lead-tools']);
/** Rebuildable output: an ignored path with one of these components does not block a removal. */
export const CACHE_NAMES = Object.freeze(['node_modules', 'dist', 'out', 'build', 'coverage', '.tsbuildinfo', '.pytest_cache', '__pycache__', '.gate-telemetry', 'release']);
export const MAX_PER_AGENT = 2;
export const DAY_MS = 86_400_000;
export const SCAN_BUDGET_MS = 120_000;
/** t/2409: the most worktrees one live run removes (the rest wait for the next run), so a first run cannot hammer the disk. */
export const MAX_REMOVALS = 25;
/**
 * t/2409 safety floor (Lead p/233#1719, kept): 'any age' in the TL ruling means a MERGED detached tree, not a reusable worktree that is clean at origin/main by construction (AGENTS.md says to keep
 * that one). The dry run on 2026-12-17 showed the rule would remove every freshly made detached-at-main worktree, so the landed rule leaves a worktree born or touched within this many hours.
 */
export const LANDED_MIN_AGE_HOURS = 24;
/** t/2409: a wip tree is listed with its owner, never removed by the landed-detached rule. */
export const isWipTree = (wt) => /^wip\//.test(wt.branch ?? '') || /^t\d+/i.test(baseName(wt.path));

export const KEEP_FILE = fileURLToPath(new URL('./worktree-keep.json', import.meta.url));
export const KEEP_MARKER = '.keep-worktree';
/** PURE-ish. Reads and validates the keep file: { paths: [absolute normalised path -> { why, owner }] } or { error }. Any problem is an error (the caller refuses the run). */
export function loadKeepList(file, mainRoot, { readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  let doc;
  try { doc = JSON.parse(readFile(file)); } catch (e) { return { error: `the keep file ${file} could not be read as JSON (${String(e.message).split(String.fromCharCode(10))[0]})` }; }
  if (!doc || doc.version !== 1 || !Array.isArray(doc.keep)) return { error: `the keep file ${file} must be { "version": 1, "keep": [ { "path", "why" } ] }` };
  const paths = new Map();
  for (const [i, k] of doc.keep.entries()) {
    if (!k || typeof k.path !== 'string' || !k.path.trim() || typeof k.why !== 'string' || !k.why.trim()) return { error: `the keep file ${file}: entry ${i} needs a non-empty "path" and "why"` };
    paths.set(norm(path.resolve(mainRoot, k.path)), { why: k.why, owner: k.owner ?? '' });
  }
  return { paths };
}

/** PURE. `git worktree list --porcelain` as [{ path, head, branch, detached, locked, bare }]. */
export function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  const push = () => { if (cur) out.push(cur); cur = null; };
  for (const line of String(porcelain ?? '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) { push(); cur = { path: line.slice(9), head: null, branch: null, detached: false, locked: false, bare: false }; }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('locked')) cur.locked = true;
    else if (line === 'bare') cur.bare = true;
  }
  push();
  return out;
}

const norm = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export const baseName = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop();
export const isProtected = (p) => PROTECTED_NAMES.includes(baseName(p).toLowerCase());

/** PURE. The ignored paths that are NOT rebuildable cache (those block a removal). */
export function ignoredOutsideCache(lines) {
  return (lines ?? []).filter((l) => l && !l.split('/').some((c) => CACHE_NAMES.includes(c) || /\.tsbuildinfo$/.test(c)));
}

const days = (ms) => (ms / DAY_MS).toFixed(1);

/**
 * PURE. What to do with one worktree. `f` is its facts; every field may be null when it could not be read (fail closed: keep).
 * t/2409 adds: landedRule (1 | 2 | null), landedWhy, stashed (count of stashes based on its HEAD, null = unreadable).
 * f: { isMain, locked, folderMissing, branch, detached, modified, untracked, pushed, tipMs, bornMs, newestMs, nested, links, ignoredOutside, scanPartial, scanError }
 * Returns { action: 'remove' | 'keep' | 'report', reason, report?: 'dirty' | 'unpushed' | 'blocked', warn?: true }.
 */
export function evaluateWorktree(f, { nowMs, idleDays = 3 }) {
  if (f.isMain) return { action: 'keep', reason: 'the shared checkout' };
  if (f.protectedName) return { action: 'keep', reason: 'on the protected list (a scheduled task\'s worktree)' };
  if (f.locked) return { action: 'keep', reason: 'locked', warn: true };
  if (f.folderMissing) return { action: 'keep', reason: 'folder missing (git worktree prune is a manual step)', warn: true };
  if (f.scanError) return { action: 'keep', reason: `the file scan failed (${f.scanError}); fail closed`, warn: true };
  if (f.scanPartial) return { action: 'keep', reason: 'the file scan hit its time budget; fail closed', warn: true };
  const landedFree = Boolean(f.landedRule) && f.detached === true;
  if (landedFree) {
    if (f.stashed === null || f.stashed === undefined) return { action: 'keep', reason: 'the stash list could not be read; fail closed', warn: true };
    if (f.stashed > 0) return { action: 'keep', reason: `${f.stashed} stash(es) are based on its HEAD; a person decides`, warn: true };
  }
  const unread = (name, v) => (v === null || v === undefined ? `${name} could not be read; fail closed` : null);
  for (const [n, v] of [['the branch tip time', f.tipMs], ['the creation time', f.bornMs], ['the newest file time', f.newestMs]]) {
    const u = unread(n, v);
    if (u) return { action: 'keep', reason: u, warn: true };
  }
  const idleMs = idleDays * DAY_MS;
  const lastMs = Math.max(f.tipMs, f.bornMs, f.newestMs);
  const age = nowMs - lastMs;
  if (age < idleMs && !landedFree) return { action: 'keep', reason: `active: last touched ${days(age)} days ago, under ${idleDays}` };
  for (const [n, v] of [['the tracked-change count', f.modified], ['the untracked-file count', f.untracked], ['whether HEAD is on origin', f.pushed]]) {
    const u = unread(n, v);
    if (u) return { action: 'keep', reason: u, warn: true };
  }
  if (f.modified > 0 || f.untracked > 0) {
    return { action: 'report', report: 'dirty', warn: true, reason: `idle ${days(age)} days but not clean: ${f.modified} modified/staged, ${f.untracked} untracked; left in place, commit and push or discard (never git stash)` };
  }
  if (!f.pushed) {
    return { action: 'report', report: 'unpushed', warn: true, reason: `idle ${days(age)} days but HEAD is not on origin${f.branch ? ` (origin/${f.branch} does not contain it)` : ' (detached, not in origin/main)'}; left in place, push it` };
  }
  if (f.nested?.length) return { action: 'report', report: 'blocked', warn: true, reason: `idle and pushed but contains another worktree or repo (${f.nested[0]}); removing it would delete that tree` };
  if (f.links?.length) return { action: 'report', report: 'blocked', warn: true, reason: `idle and pushed but contains a link or junction (${f.links[0]}); not removed (fail closed)` };
  if (f.ignoredOutside === null || f.ignoredOutside === undefined) return { action: 'keep', reason: 'the ignored-file list could not be read; fail closed', warn: true };
  if (f.ignoredOutside.length) return { action: 'report', report: 'blocked', warn: true, reason: `idle and pushed but holds ${f.ignoredOutside.length} ignored path(s) outside the cache allowlist (first: ${f.ignoredOutside[0]}); removing it would delete them` };
  if (landedFree) return { action: 'remove', reason: `rule ${f.landedRule}: ${f.landedWhy}; detached, clean, no stash (last touched ${days(age)} days ago)` };
  return { action: 'remove', reason: `clean, on origin, idle ${days(age)} days` };
}

/** PURE. Agents (owner ids) with more than MAX_PER_AGENT worktrees: [{ owner, paths }]. Entries without an owner are returned apart as `unowned`. */
export function groupOverTwo(entries) {
  const by = new Map();
  const unowned = [];
  for (const e of entries) {
    if (!e.owner) { unowned.push(e.path); continue; }
    if (!by.has(e.owner)) by.set(e.owner, []);
    by.get(e.owner).push(e.path);
  }
  return { over: [...by].filter(([, p]) => p.length > MAX_PER_AGENT).map(([owner, paths]) => ({ owner, paths })), unowned };
}

/**
 * PURE. Local branches to delete. `branches`: [{ name, sha, track, hasUpstream, tipMs, mergedIntoMain }] where track is git's `%(upstream:track)`
 * ('', '[ahead 2]', '[gone]', ...). `checkedOut`: Set of branch names held by any worktree. Returns { prune: [{ name, sha, why }], keep: [{ name, why }] }.
 * t/1594#7 (Security): a branch "merged into origin/main" by ancestry may simply be BRAND NEW at a main commit (no commits of its own yet). It is pruned only when the
 * branch itself is older than `idleDays` (`bornMs`, the oldest reflog entry); a younger one stays, and an unreadable age fails closed. `nowMs` is the clock.
 */
export function planBranchPrune(branches, { checkedOut, nowMs = Date.now(), idleDays = 3 }) {
  const prune = []; const keep = [];
  for (const b of branches) {
    if (b.name === 'main') { keep.push({ name: b.name, why: 'main' }); continue; }
    if (checkedOut.has(b.name)) { keep.push({ name: b.name, why: 'checked out in a worktree' }); continue; }
    if (/ahead/.test(b.track ?? '')) { keep.push({ name: b.name, why: `unpushed commits (${b.track})`, warn: true }); continue; }
    if (b.mergedIntoMain === null || b.mergedIntoMain === undefined) { keep.push({ name: b.name, why: 'merge state could not be read; fail closed', warn: true }); continue; }
    if (b.mergedIntoMain) {
      if (b.bornMs === null || b.bornMs === undefined) { keep.push({ name: b.name, why: "merged into origin/main, but the branch's age could not be read (no reflog); fail closed", warn: true }); continue; }
      if (nowMs - b.bornMs < idleDays * DAY_MS) { keep.push({ name: b.name, why: `merged into origin/main but the branch is younger than ${idleDays} days: a brand-new branch at a main commit has no commits of its own yet` }); continue; }
      prune.push({ name: b.name, sha: b.sha, why: 'merged into origin/main' }); continue;
    }
    if (/gone/.test(b.track ?? '')) {
      // t/1594#3 (Lead): deleted only when a PR whose head is this exact tip is MERGED. A closed-unmerged or never-PR'd branch may hold the only copy.
      if (b.prMergedAtTip === true) { prune.push({ name: b.name, sha: b.sha, why: 'upstream gone on origin and a PR at this exact tip is MERGED' }); continue; }
      if (b.prMergedAtTip === null || b.prMergedAtTip === undefined) { keep.push({ name: b.name, why: 'upstream gone, but the merged-PR check could not be read; fail closed', warn: true }); continue; }
      keep.push({ name: b.name, sha: b.sha, report: 'gone-unmerged', why: 'upstream gone on origin, not merged into origin/main and no merged PR at this tip: it may hold the only copy of the work' });
      continue;
    }
    keep.push({ name: b.name, why: b.hasUpstream ? 'on origin, not merged' : 'no upstream and not merged into origin/main: unpushed', warn: !b.hasUpstream });
  }
  return { prune, keep };
}

/** The worktree's git-admin folder name, from its `.git` file (`gitdir: <repo>/.git/worktrees/<name>`), or null. */
export function adminName(wtPath, readFile = (p) => fs.readFileSync(p, 'utf8')) {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFile(path.join(wtPath, '.git')));
    return m ? baseName(m[1]) : null;
  } catch { return null; }
}

/** Walks a worktree (not node_modules, not .git, not links) for the newest file mtime, nested repos and links. Bounded by a deadline. */
export function scanTree(root, { deadlineMs = Date.now() + SCAN_BUDGET_MS, fsApi = fs } = {}) {
  let newestMs = 0; const nested = []; const links = []; let partial = false; let error = null;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    if (Date.now() > deadlineMs) { partial = true; break; }
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fsApi.readdirSync(dir, { withFileTypes: true }); } catch (err) { error = `${dir}: ${err.code ?? err.message}`; break; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.name === 'node_modules') continue;
      if (e.name === '.git') { if (depth > 0) nested.push(p); continue; }
      try {
        const st = fsApi.lstatSync(p);
        if (st.isSymbolicLink() || (e.isDirectory() && st.isDirectory() === false)) { links.push(p); continue; }
        if (e.isDirectory()) {
          // A Windows junction reports as a directory to Dirent but carries the reparse flag; realpath differing from the path marks it.
          let real = p; try { real = fsApi.realpathSync.native ? fsApi.realpathSync.native(p) : fsApi.realpathSync(p); } catch { real = null; }
          if (real === null || norm(real) !== norm(p)) { links.push(p); continue; }
          stack.push({ dir: p, depth: depth + 1 });
        } else if (st.mtimeMs > newestMs) newestMs = st.mtimeMs;
      } catch (err) { error = `${p}: ${err.code ?? err.message}`; break; }
    }
    if (error) break;
  }
  return { newestMs: error || partial ? null : newestMs, nested, links, partial, error };
}

const gitDefault = (cwd) => (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
const tryGit = (git, args) => { try { return git(args); } catch { return null; } };

/** Reads one worktree's facts. `git` runs in the MAIN checkout; per-worktree reads use `git -C <path>`. Every failed read is null. */
export function gatherFacts(wt, { git, mainRoot, scan = scanTree }) {
  const f = {
    isMain: norm(wt.path) === norm(mainRoot), protectedName: isProtected(wt.path), locked: wt.locked, folderMissing: !fs.existsSync(wt.path),
    branch: wt.branch, detached: wt.detached, modified: null, untracked: null, pushed: null, tipMs: null, bornMs: null, newestMs: null,
    nested: [], links: [], ignoredOutside: null, scanPartial: false, scanError: null,
  };
  if (f.isMain || f.protectedName || f.locked || f.folderMissing) return f;
  const c = (args) => git(['-C', wt.path, ...args]);
  const tip = tryGit(git, ['-C', wt.path, 'log', '-1', '--format=%ct', 'HEAD']);
  if (tip && /^\d+$/.test(tip.trim())) f.tipMs = Number(tip.trim()) * 1000;
  try { f.bornMs = fs.statSync(path.join(wt.path, '.git')).mtimeMs; } catch { f.bornMs = null; }
  // The scan budget is PER WORKTREE: counted from now, not from the start of the sweep (a shared deadline skipped every later worktree on the first real run).
  const s = scan(wt.path, { deadlineMs: Date.now() + SCAN_BUDGET_MS });
  f.newestMs = s.newestMs; f.nested = s.nested; f.links = s.links; f.scanPartial = s.partial; f.scanError = s.error;
  const st = tryGit(git, ['-C', wt.path, 'status', '--porcelain', '--untracked-files=no']);
  const ut = tryGit(git, ['-C', wt.path, 'ls-files', '--others', '--exclude-standard']);
  if (st !== null) f.modified = st.split('\n').filter(Boolean).length;
  if (ut !== null) f.untracked = ut.split('\n').filter(Boolean).length;
  const ign = tryGit(git, ['-C', wt.path, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory']);
  if (ign !== null) f.ignoredOutside = ignoredOutsideCache(ign.split('\n').filter(Boolean));
  // On origin: origin/<branch> contains HEAD, or HEAD is in origin/main. A failed read is null (fail closed), a clean "no" is false.
  const head = (wt.head ?? '').trim();
  if (/^[0-9a-f]{40}$/.test(head)) {
    const inMain = (() => { try { git(['merge-base', '--is-ancestor', head, 'origin/main']); return true; } catch (e) { return e.status === 1 ? false : null; } })();
    if (inMain === true) f.pushed = true;
    else if (wt.branch) {
      const rb = (() => { try { git(['merge-base', '--is-ancestor', head, `refs/remotes/origin/${wt.branch}`]); return true; } catch (e) { return e.status === 1 ? false : (e.status === 128 ? false : null); } })();
      f.pushed = rb;
    } else f.pushed = inMain;
  }
  void c;
  return f;
}

/**
 * t/1807. The recovery writer a live run uses: a NEW file (never overwritten) next to the sweep's log, `idle-<time>-recovery.txt`, with one tab-separated line per planned
 * deletion (`worktree<TAB>path<TAB>branch<TAB>head-sha` and `branch<TAB>name<TAB>sha`), written, fsync-flushed, then read back and compared line for line. Throws on any failure.
 * Restore: `git branch <name> <sha>`; `git worktree add <path> <sha>` (a worktree's UNCOMMITTED work is not in git: only clean ones are ever removed).
 */
/**
 * t/1847 (TL p/9#1573, Lead p/233#990): the CONFIRM gate. A live run (--remove or --prune-branches) deletes only what a person read: the candidate list's sha256 that a
 * report-only run prints must be passed back as --confirm. The list is every deletion the sweep would make NOW (worktrees and branches, in the recovery-list line form,
 * sorted), so a candidate that appeared, vanished or moved since the read changes the hash and the live run refuses.
 */
export const worktreeEntry = (wt) => `worktree\t${wt.path}\t${wt.branch || '(detached)'}\t${(wt.head ?? '').trim()}`;
export const branchEntry = (p) => `branch\t${p.name}\t${p.sha}`;
export function candidateListSha(entries) { return createHash('sha256').update([...entries].sort().join('\n')).digest('hex'); }

export function makeRecoveryWriter({ commonDir, nowMs, fsx = fs }) {
  return (entries) => {
    const dir = path.join(commonDir, 'worktree-sweep');
    fsx.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `idle-${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}-recovery.txt`);
    const text = `# t/1807 recovery list, written BEFORE any deletion. branch lines: git branch <name> <sha>. worktree lines: git worktree add <path> <sha>.\n${entries.join('\n')}\n`;
    // CodeQL js/file-system-race (#6594): the read-back goes through the SAME descriptor that wrote the file (opened 'wx+': new file only, readable), never through the path
    // again, so a file swapped in at the path between the write and the read cannot be what is verified.
    const fd = fsx.openSync(p, 'wx+');
    let readBack;
    try {
      fsx.writeSync(fd, text); fsx.fsyncSync(fd);
      const size = fsx.fstatSync(fd).size;
      const buf = Buffer.alloc(size);
      const n = fsx.readSync(fd, buf, 0, size, 0);
      readBack = buf.subarray(0, n).toString('utf8');
    } finally { fsx.closeSync(fd); }
    const back = readBack.split('\n').filter((l) => l && !l.startsWith('#'));
    if (back.length !== entries.length || back.some((l, i) => l !== entries[i])) throw new Error(`the recovery list read back with ${back.length} line(s), expected ${entries.length}, or different text`);
    return p;
  };
}


/**
 * t/1904 (TL p/9#1586; Lead p/233#1023): a worktree removal must leave NO directory behind inside the shared tree. A shell standing in a leftover resolves git to the PARENT
 * repo (the shared checkout), so a destructive git command there hits the shared tree (seen: .worktrees/rc-q1128 half-removed, node_modules junctions and 7,895 files left).
 * 'Leftover' = the folder still exists but is no longer a worktree (its .git entry is gone): a folder that still has its .git is a worktree git REFUSED to remove (dirty or
 * unpushed) and is never touched here.
 */
/** PURE. Is p exactly <anything>/.worktrees/<name> inside mainRoot (a direct child of a directory called .worktrees under the shared tree)? Refuses everything else, including .. escapes. */
export function isUnderWorktreesDir(p, mainRoot) {
  const abs = path.resolve(p); const rootAbs = path.resolve(mainRoot);
  const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  if (!norm(abs).startsWith(norm(rootAbs) + path.sep)) return false;
  return path.basename(path.dirname(abs)) === '.worktrees' && path.basename(abs) !== '.worktrees';
}

/**
 * Removes a directory tree WITHOUT ever following a link: a symlink or junction (lstat says link) is unlinked itself, never entered; only real directories are recursed; a read-only
 * file gets one chmod retry. Returns the number of entries removed. Throws on the first thing it cannot remove (the caller reports it).
 */
export function removeTreeNoFollow(p, fsx = fs) {
  let n = 0;
  const st = fsx.lstatSync(p);
  if (st.isSymbolicLink()) { try { fsx.unlinkSync(p); } catch { fsx.rmdirSync(p); } return 1; }   // a junction/dir link: removes the LINK only, the target is untouched
  if (st.isDirectory()) {
    for (const name of fsx.readdirSync(p)) n += removeTreeNoFollow(path.join(p, name), fsx);
    fsx.rmdirSync(p);
    return n + 1;
  }
  try { fsx.unlinkSync(p); } catch (e) { fsx.chmodSync(p, 0o666); fsx.unlinkSync(p); }
  return 1;
}

/**
 * After a removal attempt: is the folder gone? { state: 'gone' | 'still_a_worktree' | 'cleaned' | 'refused' | 'failed', why, removedEntries }.
 * A leftover outside .worktrees/ is REFUSED (reported, not touched); a leftover that cannot be removed FAILS (reported, whatever is left stays).
 */
export function settleRemoval(dirPath, { mainRoot, fsx = fs, remover = removeTreeNoFollow } = {}) {
  let st;
  try { st = fsx.lstatSync(dirPath); } catch (e) { return e && e.code === 'ENOENT' ? { state: 'gone' } : { state: 'failed', why: `cannot look at ${dirPath} (${e.message})` }; }
  if (st.isSymbolicLink()) return { state: 'refused', why: `${dirPath} is a link, not a worktree folder; not touched` };
  // Security p/275#131 (2): lstat, not exists: a DANGLING link named .git reads as 'no .git' through existsSync, but it is still a worktree's marker. Anything but ENOENT on the lookup is also 'still a worktree' (never delete on doubt).
  try { fsx.lstatSync(path.join(dirPath, '.git')); return { state: 'still_a_worktree' }; } catch (e) { if (!e || e.code !== 'ENOENT') return { state: 'still_a_worktree' }; }
  if (!isUnderWorktreesDir(dirPath, mainRoot)) return { state: 'refused', why: `${dirPath} was left behind but is outside <shared tree>/.worktrees/, so this tool does not delete it; remove it by hand` };
  // Security p/275#131 (1): the PARENT must really be a .worktrees folder inside the REAL shared tree. If .worktrees (or a folder above it) is a junction or symlink, a path under it is deleted at the
  // junction's TARGET, so resolve both with realpath and refuse unless the real parent is <real shared tree>/.../.worktrees. A parent that cannot be resolved is refused too.
  try {
    const realParent = fsx.realpathSync(path.dirname(dirPath)); const realRoot = fsx.realpathSync(mainRoot);
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    if (!(norm(realParent).startsWith(norm(realRoot) + path.sep) && path.basename(realParent) === '.worktrees')) return { state: 'refused', why: `${dirPath} is under a link: its parent resolves to ${realParent}, outside the real shared tree's .worktrees/; not touched, remove it by hand` };
  } catch (e) { return { state: 'refused', why: `${dirPath}: its parent folder cannot be resolved (${String(e.message).split('\n')[0]}); not touched` }; }
  try {
    const n = remover(dirPath, fsx);
    if (fsx.existsSync(dirPath)) return { state: 'failed', why: `${dirPath} still exists after removing ${n} entries` };
    return { state: 'cleaned', removedEntries: n };
  } catch (e) { return { state: 'failed', why: `could not remove the remainder of ${dirPath} (${String(e.message).split('\n')[0]}); what is left stays` }; }
}

/** Direct children of <mainRoot>/.worktrees that are directories but not in the worktree list (report only; never deleted by this tool). */
export function strayWorktreeDirs(mainRoot, listedPaths, fsx = fs) {
  const base = path.join(mainRoot, '.worktrees');
  let names;
  try { names = fsx.readdirSync(base); } catch { return []; }
  // git prints a Windows path in its own slash style and case; the file system there ignores case, so only Windows folds it. On a case-sensitive file system `Listed` and `listed` are two folders.
  const norm = (x) => { const s = path.resolve(x).replace(/\\/g, '/'); return process.platform === 'win32' ? s.toLowerCase() : s; };
  const listed = new Set(listedPaths.map(norm));
  const out = [];
  for (const name of names.sort()) {
    const p = path.join(base, name);
    let st; try { st = fsx.lstatSync(p); } catch { continue; }
    if (!st.isDirectory() && !st.isSymbolicLink()) continue;
    if (!listed.has(norm(p))) out.push({ path: p.replace(/\\/g, '/'), isLink: st.isSymbolicLink() });
  }
  return out;
}

function stateFile(commonDir) { return path.join(commonDir, 'worktree-sweep', 'idle-state.json'); }

/**
 * Runs the sweep. Injectable: git, notify(to, body) -> boolean, now, owner(wt) -> id, facts(wt) -> facts, state (read/write).
 * Returns { lines, counts, removed: [], wouldRemove: [], reports: [], over: [], pruned: [] }.
 */
export async function sweep({ settleFs = fs, confirm = null, remove = false, pruneBranches = false, mergedAtTip = null, prAtHead = null, stashParents = null, maxRemovals = MAX_REMOVALS, landedMinAgeHours = LANDED_MIN_AGE_HOURS, onlyLanded = false, keep = { paths: new Map() }, markerExists = (p) => fs.existsSync(path.join(p, KEEP_MARKER)), notify = null, idleDays = 3, git, mainRoot, commonDir, nowMs = Date.now(), ownerOf, factsOf, readState, writeState, writeRecovery = null, log = () => {} } = {}) {
  const lines = []; const say = (l) => { lines.push(l); log(l); };
  const out = { lines, removed: [], wouldRemove: [], reports: [], over: [], pruned: [], wouldPrune: [], mainHolders: [], warns: 0, kept: 0, keptPaths: [], refused: null, recovery: null, leftovers: [], strays: [] };
  // t/1807 (Security, t/1594): in a LIVE run nothing is deleted until the recovery list (what will be deleted, with full shas) is written, flushed and read back.
  const pendingRemovals = []; const pendingPrunes = []; const candidates = []; let branchSummary = null;
  const warn = (l) => { out.warns++; say(`${TAG} WARN ${l}`); };
  say(`${TAG} worktrees=${remove ? 'LIVE (--remove)' : 'report-only'} branches=${pruneBranches ? 'LIVE (--prune-branches)' : 'report-only'} idle-days=${idleDays} at ${new Date(nowMs).toISOString()}`);
  const wts = parseWorktrees(git(['worktree', 'list', '--porcelain'])).filter((w) => !w.bare);
  const state = (() => { try { return readState(); } catch { return {}; } })() ?? {};
  const nextState = { ...state };
  const owned = [];
  let stashes;   // t/2409: first parents of every stash, read once and only when a landed rule needs it
  const removable = []; const rules = { 1: 0, 2: 0 };
  for (const wt of wts) {
    const f = factsOf ? factsOf(wt) : gatherFacts(wt, { git, mainRoot });
    // t/1594#3: a squash-merged branch's HEAD is not on origin. A MERGED PR whose head is exactly this HEAD means it landed: pushed. A failed read is fail closed (unread).
    let landed = false;
    if (f.pushed === false && wt.branch && mergedAtTip && /^[0-9a-f]{40}$/.test((wt.head ?? '').trim())) {
      let m = null;
      try { m = await mergedAtTip(wt.branch, wt.head.trim()); } catch { m = null; }
      if (m === true) { f.pushed = true; landed = true; } else if (m === null || m === undefined) f.pushed = null;
    }
    const owner = f.isMain || f.protectedName ? '' : ownerOf(wt);
    if (!f.isMain && !f.protectedName) owned.push({ path: wt.path, owner });
    // A worktree other than the shared checkout that holds `main`: reported, never changed (the owner decides how to move it).
    if (!f.isMain && wt.branch === 'main') {
      let ahead = null;
      try { const n = git(['rev-list', '--count', `origin/main..${(wt.head ?? '').trim() || 'HEAD'}`]).trim(); if (/^\d+$/.test(n)) ahead = Number(n); } catch { ahead = null; }
      out.mainHolders.push({ path: wt.path, owner, ahead });
      const aheadText = ahead === null ? 'its commits ahead of origin/main could not be read' : `${ahead} commit(s) ahead of origin/main`;
      warn(`${wt.path} holds the branch main but is not the shared checkout (${aheadText}). The shared checkout can then never hold main (the 2026-12-08 stray-branch drift). Move it off main: git switch --detach origin/main, after saving any commits ahead.`);
      const key = `mainholder:${wt.path}`;
      const stamp = `${(wt.head ?? '').trim()}:${ahead}`;
      if (notify && state[key] !== stamp) {
        const text = `Worktree sweep (t/1594): ${wt.path} holds the branch MAIN but is not the shared checkout (${aheadText}). That keeps the shared checkout off main (the 2026-12-08 drift). Move it off: git switch --detach origin/main (save any commits ahead first). Nothing was changed.`;
        let ok = true;
        for (const to of [...new Set([owner, DEVOPS_LEAD].filter(Boolean))]) {
          try { ok = (await notify(to, text)) && ok; } catch (err) { ok = false; warn(`notify ${to} about the main holder failed: ${err.message}`); }
        }
        if (ok) nextState[key] = stamp; else warn(`the main-holder report for ${wt.path} was not confirmed; will retry next run`);
      }
    } else if (!f.isMain) delete nextState[`mainholder:${wt.path}`];
    // t/2409: the landed-detached rule. Rule 2 (HEAD in origin/main) needs no PR read; rule 1 asks for the PR whose head is this HEAD (a failed read keeps it, fail closed).
    // Only worktrees inside <shared tree>/.worktrees (never another agent's temp worktree elsewhere) and not touched within the floor.
    const landedYoung = Number.isFinite(f.bornMs) && Number.isFinite(f.newestMs) ? nowMs - Math.max(f.bornMs, f.newestMs) < landedMinAgeHours * 3_600_000 : true;
    if (wt.detached && !isWipTree(wt) && !keep.paths.has(norm(wt.path)) && !markerExists(wt.path) && isUnderWorktreesDir(wt.path, mainRoot) && !landedYoung && !f.isMain && !f.protectedName && !f.locked && !f.folderMissing && /^[0-9a-f]{40}$/.test((wt.head ?? '').trim())) {
      const head = wt.head.trim();
      if (f.pushed === true) { f.landedRule = 2; f.landedWhy = 'HEAD is in origin/main'; }
      else if (f.pushed === false && prAtHead) {
        let pr = null;
        try { pr = await prAtHead(head); } catch { pr = null; }
        if (pr === null || pr === undefined) warn(`${wt.path}: the PR at its HEAD could not be read; rule 1 not applied (fail closed)`);
        else if (pr.closed === true) { f.landedRule = 1; f.landedWhy = `PR #${pr.number} at its HEAD is ${pr.merged ? 'MERGED' : 'CLOSED'}`; f.pushed = true; }
      }
      if (f.landedRule) {
        if (stashes === undefined) { try { stashes = new Set(String(stashParents ? await stashParents() : git(['stash', 'list', '--format=%P'])).split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean)); } catch { stashes = null; } }
        f.stashed = stashes === null ? null : (stashes.has(head) ? 1 : 0);
      }
    }
    // t/2409 (TL p/9#2053): the keep list and the marker: skipped by EVERY rule. Checked before the landed rule so a kept tree is never a candidate.
    const keptBy = !f.isMain && (keep.paths.has(norm(wt.path)) ? 'worktree-keep.json' : (markerExists(wt.path) ? KEEP_MARKER : null));
    if (keptBy) { out.kept++; out.keptPaths.push(wt.path); warn(`kept: ${wt.path} (${keptBy})`); continue; }
    const ev = evaluateWorktree(f, { nowMs, idleDays });
    const label = `${wt.path}${wt.branch ? ` (${wt.branch})` : wt.detached ? ' (detached)' : ''}`;
    if (ev.action === 'remove') {
      removable.push({ wt, label, why: `${ev.reason}${landed ? ' (a PR at its HEAD is MERGED)' : ''}`, rule: f.landedRule ?? 0 });   // capped and decided below
    } else if (ev.action === 'report') {
      const key = `${ev.report}`;
      out.reports.push({ path: wt.path, owner, kind: ev.report, reason: ev.reason });
      warn(`${label}: ${ev.reason}`);
      if (notify && state[wt.path] !== key) {
        if (!owner) warn(`${label} has no recorded owner, so nothing was sent (${ev.report})`);
        else {
          let ok = false;
          try { ok = await notify(owner, `Worktree sweep (t/1594): ${label} is ${ev.report}. ${ev.reason}`); } catch (err) { warn(`notify ${owner} failed: ${err.message}`); }
          if (ok) nextState[wt.path] = key; else warn(`notify ${owner} not confirmed; will retry next run`);
        }
      } else if (!notify) say(`${TAG} (report only: no --notify, owner ${owner || 'unknown'} not pinged)`);
    } else {
      out.kept++;
      if (ev.warn) warn(`skip ${label}: ${ev.reason}`); else say(`${TAG} skip ${label}: ${ev.reason}`);
      if (!ev.warn) delete nextState[wt.path];
    }
  }
  // t/2409: the per-run cap. Sorted by path so the same list is picked on the dry run and on the live run (the confirm hash covers exactly the capped list).
  removable.sort((a, b) => (a.wt.path < b.wt.path ? -1 : 1));
  // t/2409 (Lead p/233#1719): --only-landed is the narrow first live run: the idle-days removals and the branch prune belong to other agents and are neither candidates nor hashed.
  if (onlyLanded) {
    for (const r of removable.filter((x) => !x.rule)) say(`${TAG} skip ${r.label}: --only-landed (the idle-days rule is not applied in this run)`);
    removable.splice(0, removable.length, ...removable.filter((x) => x.rule));
  }
  for (const [i, r] of removable.entries()) {
    if (i >= maxRemovals) { say(`${TAG} DEFERRED ${r.label}: over the cap of ${maxRemovals} removal(s) per run; the next run takes it`); continue; }
    if (r.rule) rules[r.rule]++;
    candidates.push(worktreeEntry(r.wt));
    if (!remove) { out.wouldRemove.push(r.wt.path); say(`${TAG} WOULD remove ${r.label}: ${r.why}`); continue; }
    pendingRemovals.push({ wt: r.wt, label: r.label, why: r.why });   // t/1807: removed below, AFTER the recovery list is on disk
  }
  out.deferred = Math.max(0, removable.length - maxRemovals); out.rules = rules;
  if (removable.length) say(`${TAG} removals by rule: landed rule 1 (PR merged/closed) ${rules[1]}, landed rule 2 (HEAD in origin/main) ${rules[2]}, idle-days rule ${removable.length - out.deferred - rules[1] - rules[2]}, deferred by the cap ${out.deferred}`);
  // t/2409: wip trees are never removed by the landed rule: listed with their owner (the recorded one, else the last committer).
  const removedPaths = new Set(removable.slice(0, maxRemovals).map((r) => r.wt.path));
  out.wip = [];
  for (const wt of wts) {
    if (!isWipTree(wt) || removedPaths.has(wt.path) || norm(wt.path) === norm(mainRoot)) continue;
    const o = owned.find((x) => x.path === wt.path)?.owner || '';
    let who = o;
    if (!who) { try { who = `last committer ${git(['-C', wt.path, 'log', '-1', '--format=%an', 'HEAD']).trim()}`; } catch { who = 'unknown'; } }
    out.wip.push({ path: wt.path, branch: wt.branch, owner: who });
    say(`${TAG} WIP ${wt.path}${wt.branch ? ` (${wt.branch})` : ' (detached)'}: owner ${who}; not removed by the landed rule`);
  }
  // Report arm (t/1597): an agent over two worktrees.
  const g = groupOverTwo(owned);
  if (g.unowned.length) {
    const names = g.unowned.map(baseName).sort();
    say(`${TAG} ${names.length} worktree(s) have no recorded owner, so they are not counted against anyone (no owner is guessed from a folder name): ${names.join(', ')}`);
    const key = names.join(',');
    if (notify && state.unowned !== key) {
      let ok = false;
      try { ok = await notify(TECH_LEAD, `Worktree sweep (t/1594): ${names.length} worktree(s) have NO recorded owner, so the over-${MAX_PER_AGENT}-worktrees report cannot count them: ${names.join(', ')}. The owner is recorded by the post-checkout hook at worktree creation; these predate it or were made without it.`); } catch (err) { warn(`notify the TL about unowned worktrees failed: ${err.message}`); }
      if (ok) nextState.unowned = key; else warn('the unowned-worktree report to the TL was not confirmed; will retry next run');
    }
  } else delete nextState.unowned;
  for (const o of g.over) {
    out.over.push(o);
    const msg = `${o.paths.length} worktrees (limit ${MAX_PER_AGENT}): ${o.paths.join('; ')}`;
    warn(`agent ${o.owner} has more than ${MAX_PER_AGENT} worktrees: ${msg}`);
    const key = `over:${o.paths.length}`;
    if (notify && state[`agent:${o.owner}`] !== key) {
      let ok = true;
      for (const to of [...new Set([o.owner, TECH_LEAD])]) {
        try { ok = (await notify(to, `Worktree sweep (t/1594, t/1597): agent ${o.owner} has more than ${MAX_PER_AGENT} worktrees: ${msg}. Nothing is deleted for this; remove the extras you no longer need.`)) && ok; } catch (err) { ok = false; warn(`notify ${to} failed: ${err.message}`); }
      }
      if (ok) nextState[`agent:${o.owner}`] = key; else warn(`over-limit report for ${o.owner} not confirmed; will retry next run`);
    }
  }
  for (const k of Object.keys(nextState)) if (k.startsWith('agent:') && !g.over.some((o) => `agent:${o.owner}` === k)) delete nextState[k];
  // Branch prune.
  try {
    const fmt = '%(refname:short)\t%(objectname)\t%(upstream:track)\t%(upstream)\t%(committerdate:unix)';
    const rows = git(['for-each-ref', `--format=${fmt}`, 'refs/heads']).split('\n').filter(Boolean).map((l) => l.split('\t'));
    const merged = new Set(git(['for-each-ref', '--format=%(refname:short)', '--merged', 'origin/main', 'refs/heads']).split('\n').filter(Boolean));
    const branches = [];
    for (const [name, sha, track, upstream, ct] of rows) {
      const b = { name, sha, track, hasUpstream: Boolean(upstream), tipMs: /^\d+$/.test(ct) ? Number(ct) * 1000 : null, mergedIntoMain: merged.has(name), prMergedAtTip: undefined, bornMs: null };
      if (b.mergedIntoMain && name !== 'main') b.bornMs = branchBornMs(git, name);
      if (/gone/.test(track ?? '') && !b.mergedIntoMain) {
        try { b.prMergedAtTip = mergedAtTip ? await mergedAtTip(name, sha) : null; } catch { b.prMergedAtTip = null; }
      }
      branches.push(b);
    }
    const checkedOut = new Set(wts.map((w) => w.branch).filter(Boolean));
    const plan = planBranchPrune(branches, { checkedOut, nowMs, idleDays });
    for (const k of plan.keep.filter((x) => x.warn)) warn(`branch ${k.name} kept: ${k.why}`);
    // A gone-upstream branch with no merged PR is reported ONCE per state (the branch name and tip sha), to the log and, with --notify, to the TL.
    const goneNew = [];
    for (const k of plan.keep.filter((x) => x.report === 'gone-unmerged')) {
      const key = `branch:${k.name}`;
      if (state[key] === k.sha) { nextState[key] = k.sha; say(`${TAG} branch ${k.name} kept (reported earlier): ${k.why}`); continue; }
      warn(`branch ${k.name} (${k.sha}) kept: ${k.why}`);
      goneNew.push(k);
    }
    for (const k of Object.keys(nextState)) if (k.startsWith('branch:') && !plan.keep.some((x) => x.report === 'gone-unmerged' && `branch:${x.name}` === k)) delete nextState[k];
    if (goneNew.length) {
      if (notify) {
        let ok = false;
        try { ok = await notify(TECH_LEAD, `Worktree sweep (t/1594): ${goneNew.length} local branch(es) lost their upstream but are NOT merged into origin/main and have no merged PR at their tip, so they are kept (they may hold the only copy of the work): ${goneNew.map((k) => k.name).join(', ')}`); } catch (err) { warn(`notify the TL about gone branches failed: ${err.message}`); }
        if (ok) for (const k of goneNew) nextState[`branch:${k.name}`] = k.sha; else warn('the gone-branch report to the TL was not confirmed; will retry next run');
      } else say(`${TAG} (report only: no --notify, the TL was not pinged about ${goneNew.length} gone unmerged branch(es))`);
    }
    if (onlyLanded) say(`${TAG} branch prune skipped: --only-landed (${plan.prune.length} branch(es) would have been candidates)`);
    for (const p of onlyLanded ? [] : plan.prune) {
      candidates.push(branchEntry(p));
      if (!pruneBranches) { out.wouldPrune.push(p.name); say(`${TAG} WOULD delete local branch ${p.name} (${p.sha}): ${p.why}`); continue; }
      pendingPrunes.push(p);   // t/1807: deleted below, AFTER the recovery list is on disk
    }
    branchSummary = onlyLanded ? 'skipped (--only-landed)' : `${plan.prune.length} ${pruneBranches ? 'pruned' : 'would be pruned'}, ${plan.keep.length} kept of ${branches.length}`;
    if (!pruneBranches) { say(`${TAG} branches: ${branchSummary}`); branchSummary = null; }
  } catch (err) {
    warn(`the branch pass could not run (${String(err.stderr || err.message).trim().split('\n')[0]}); no branch was touched`);
  }
  // t/1807: write-ahead. The list of everything this live run will delete, one line each with the FULL sha, is written, flushed and read back FIRST. If that cannot be
  // done (or there is no writer), NOTHING is deleted and the run ends refused (non-zero): a deletion that cannot be undone from a recovery list is never started.
  // t/1847: the candidate list and its sha256 are printed in EVERY mode; a live run is refused unless --confirm equals it (nothing is deleted, no recovery file is written).
  const listSha = candidateListSha(candidates);
  out.listSha = listSha; out.candidates = candidates.length;
  say(`${TAG} candidate list sha256: ${listSha} (${candidates.length} deletion(s); a live run needs --confirm <this value>)`);
  let confirmRefusal = null;
  if (remove || pruneBranches) {
    if (confirm === null && candidates.length > 0) confirmRefusal = 'confirm_missing';
    else if (confirm !== null && confirm !== listSha) confirmRefusal = 'confirm_mismatch';
  }
  if (confirmRefusal) {
    out.refused = confirmRefusal;
    warn(`REFUSED (${confirmRefusal}): a live run needs --confirm equal to the candidate list's sha256 (now ${listSha}, ${candidates.length} deletion(s)); ${confirm === null ? 'none was given' : `got ${confirm}`}; NOTHING was deleted`);
  }
  let go = !confirmRefusal;
  if (go && pendingRemovals.length + pendingPrunes.length > 0) {
    const entries = [
      ...pendingRemovals.map(({ wt }) => worktreeEntry(wt)),
      ...pendingPrunes.map((p) => branchEntry(p)),
    ];
    // A recovery line without a FULL sha restores nothing: when any planned deletion lacks one, the WHOLE run is refused and nothing is deleted (Lead, #6594).
    const noSha = [
      ...pendingRemovals.filter(({ wt }) => !FULL_SHA.test((wt.head ?? '').trim())).map(({ wt }) => `worktree ${wt.path}`),
      ...pendingPrunes.filter((p) => !FULL_SHA.test(String(p.sha ?? ''))).map((p) => `branch ${p.name}`),
    ];
    try {
      if (noSha.length) throw new Error(`${noSha.length} planned deletion(s) have no full 40-hex sha, so a recovery line could not restore them: ${noSha.slice(0, 5).join('; ')}${noSha.length > 5 ? '; ...' : ''}`);
      if (!writeRecovery) throw new Error('no recovery writer was given');
      out.recovery = writeRecovery(entries);
      if (!out.recovery) throw new Error('the recovery writer returned no path');
      say(`${TAG} recovery list written before any deletion: ${out.recovery} (${pendingRemovals.length} worktree(s), ${pendingPrunes.length} branch(es))`);
    } catch (err) {
      go = false;
      out.refused = `${noSha.length ? 'recovery_list_incomplete' : 'recovery_list_failed'}: ${String(err.message).split('\n')[0]}`;
      warn(`REFUSED: the recovery list could not be written and read back (${String(err.message).split('\n')[0]}); NOTHING was deleted (${pendingRemovals.length} worktree(s) and ${pendingPrunes.length} branch(es) were planned)`);
    }
  }
  if (go) {
    for (const { wt, label, why } of pendingRemovals) {
      try {
        git(['worktree', 'remove', wt.path]);   // never --force
        out.removed.push(wt.path); say(`${TAG} removed ${label}: ${why}`);
      } catch (err) {
        warn(`could not remove ${label} (${String(err.stderr || err.message).trim().split('\n')[0]}); left in place`);
      }
      // t/1904: verify the folder is GONE. A folder that is no longer a worktree (git removed it only in part) is cleaned without following links, inside .worktrees/ only.
      const settled = settleRemoval(wt.path, { mainRoot, fsx: settleFs });
      if (settled.state === 'cleaned') say(`${TAG} cleaned the remainder git left of ${label}: ${settled.removedEntries} entries removed, links not followed`);
      else if (settled.state === 'refused' || settled.state === 'failed') { out.leftovers.push({ path: wt.path, state: settled.state, why: settled.why }); warn(`LEFTOVER ${settled.state}: ${settled.why}`); }
      delete nextState[wt.path];
    }
    for (const p of pendingPrunes) {
      try { git(['branch', '-D', p.name]); out.pruned.push(p.name); say(`${TAG} deleted local branch ${p.name} (was ${p.sha}): ${p.why}`); }
      catch (err) { warn(`could not delete branch ${p.name} (${String(err.stderr || err.message).trim().split('\n')[0]})`); }
    }
  }
  if (branchSummary) say(`${TAG} branches: ${go ? branchSummary : `0 pruned (REFUSED: ${pendingPrunes.length} planned), ${branchSummary.replace(/^\d+ pruned, /, '')}`}`);
  try { writeState(nextState); } catch (err) { warn(`could not write the state file (${err.message}); reports may repeat`); }
  // t/1904: report-only in EVERY mode: directories under <shared tree>/.worktrees/ that git does not list. A shell standing in one resolves git to the shared checkout. Never deleted here.
  out.strays = strayWorktreeDirs(mainRoot, wts.map((w) => w.path), settleFs);
  for (const st of out.strays) warn(`STRAY directory under .worktrees/ that is not in git worktree list: ${st.path}${st.isLink ? ' (a link)' : ''}; not deleted by this tool; remove it by hand, never following links`);
  say(`${TAG} worktrees: ${wts.length} listed, ${remove ? `${out.removed.length} removed` : `${out.wouldRemove.length} would be removed`}, ${out.reports.length} reported, ${out.kept} kept, ${out.over.length} agent(s) over the limit`);
  say(DONE_LINE);
  void commonDir;
  return out;
}

/**
 * Impure (git injectable). When the branch ref itself was created: the OLDEST reflog entry's time (ms), or null when there is no readable reflog (fail closed).
 * A reflog entry is written when `git branch` creates the ref, so a branch made today at an old main commit still reads as born today.
 */
export function branchBornMs(git, name) {
  try {
    // %gd with --date=unix is `<ref>@{<unix time of the reflog ENTRY>}`; %ct would be the COMMIT's time (a branch made today at an old commit would read as old).
    const times = String(git(['reflog', 'show', '--date=unix', '--format=%gd', `refs/heads/${name}`])).split('\n').map((l) => /@\{(\d+)\}$/.exec(l.trim())?.[1]).filter(Boolean).map(Number);
    return times.length ? Math.min(...times) * 1000 : null;
  } catch { return null; }
}

async function sendChat(to, body) {
  const a = { sender: SENDER, to, body };
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_run', arguments: { app: 'chat', command: 'send', args: [JSON.stringify(a)] } } };
  const r = await fetch('http://127.0.0.1:7420/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(rpc) });
  const j = await r.json();
  return /"ping"/.test(String(j?.result?.structuredContent?.result?.stdout ?? ''));
}

/**
 * Is a PR whose head is exactly `sha` on `branch` MERGED? true | false | null (the gh read failed: fail closed). Cached per branch and sha.
 * gh runs from the repo root (its default repository); the call is read-only.
 */
export function mergedAtTipFn(_git, { ghRun = (args) => execFileSync('gh', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }) } = {}) {
  const cache = new Map();
  return (branch, sha) => {
    const k = `${branch}@${sha}`;
    if (cache.has(k)) return cache.get(k);
    let v;
    try {
      const rows = JSON.parse(ghRun(['pr', 'list', '--head', branch, '--state', 'merged', '--limit', '30', '--json', 'headRefOid']));
      v = Array.isArray(rows) ? rows.some((p) => p.headRefOid === sha) : null;
    } catch { v = null; }
    cache.set(k, v);
    return v;
  };
}

/**
 * t/2409 rule 1. The PR whose head is exactly `sha`: { closed: true, number, merged } when one is MERGED or CLOSED and none is OPEN; { closed: false } otherwise (no PR, or an open one);
 * null when the gh read failed (fail closed). `gh api` of the commit's pulls, read-only, from the repo root.
 */
export function prAtHeadFn({ ghRun = (args) => execFileSync('gh', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }) } = {}) {
  const cache = new Map();
  return (sha) => {
    if (cache.has(sha)) return cache.get(sha);
    let v;
    try {
      const rows = JSON.parse(ghRun(['api', `repos/{owner}/{repo}/commits/${sha}/pulls`, '--paginate', '--jq', '[.[] | {number, state, merged: (.merged_at != null), sha: .head.sha}]']));
      const at = Array.isArray(rows) ? rows.filter((p) => p.sha === sha) : null;
      if (at === null) v = null;
      else if (at.some((p) => p.state === 'open')) v = { closed: false };
      else v = at.length ? { closed: true, number: at[0].number, merged: at.some((p) => p.merged) } : { closed: false };
    } catch { v = null; }
    cache.set(sha, v);
    return v;
  };
}

/** PURE. CLI args to options, or { error }. */
export function cliOptions(args, env = process.env) {
  const o = { remove: false, pruneBranches: false, onlyLanded: false, notify: false, confirm: null, maxRemovals: MAX_REMOVALS, idleDays: Number(env.SWEEP_IDLE_DAYS) > 0 ? Math.floor(Number(env.SWEEP_IDLE_DAYS)) : 3 };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--remove') o.remove = true;
    else if (a === '--prune-branches') o.pruneBranches = true;
    else if (a === '--notify') o.notify = true;
    else if (a === '--only-landed') o.onlyLanded = true;
    else if (a === '--confirm') { const h = String(args[++i] ?? ''); if (!/^[0-9a-f]{64}$/.test(h)) return { error: '--confirm needs the 64-hex sha256 that a report-only run printed as the candidate list sha256' }; o.confirm = h; }
    else if (a === '--max-removals') { const n = Number(args[++i]); if (!(n >= 1) || !Number.isInteger(n)) return { error: '--max-removals needs a whole number, 1 or more' }; o.maxRemovals = n; }
    else if (a === '--idle-days') { const n = Number(args[++i]); if (!(n >= 1) || !Number.isInteger(n)) return { error: '--idle-days needs a whole number of days, 1 or more' }; o.idleDays = n; }
    else return { error: `unknown argument ${a}` };
  }
  if (o.onlyLanded && o.pruneBranches) return { error: '--only-landed and --prune-branches cannot be combined: the narrow run deletes no branch' };
  return o;
}

export async function main(args, { sweepFn = sweep, currency = checkRunningCopy, makeGit = gitDefault, notifyFn = sendChat, log = console.log, errLog = console.error, now = Date.now(), keepFile = KEEP_FILE } = {}) {
  const o = cliOptions(args);
  if (o.error) { errLog(`${TAG} ${o.error}\nusage: node ${SELF} [--remove] [--prune-branches --confirm <sha256>] [--notify] [--idle-days N] [--max-removals N] [--only-landed]`); return 1; }
  const cur = currency({ entries: [SELF] });
  if (!cur?.ok) { errLog(currencyRefusalMessage(cur ?? { reason: 'no_result', detail: 'the check returned nothing' })); log(JSON.stringify({ ok: false, refused: cur?.reason ?? 'no_result' })); return 1; }
  log(currencyOkLine(cur));
  const git = makeGit(REPO_ROOT);
  let commonDir;
  try {
    git(['fetch', '--quiet', '--prune', 'origin']);
    commonDir = path.resolve(REPO_ROOT, git(['rev-parse', '--git-common-dir']).trim());
  } catch (err) {
    errLog(`${TAG} the fetch of origin failed (${String(err.stderr || err.message).trim().split('\n')[0]}); nothing was swept and nothing was removed (fail closed).`);
    log(JSON.stringify({ ok: false, failed: true, reason: 'fetch_failed' }));
    return 1;
  }
  const mainRoot = path.resolve(commonDir, '..');
  const keepRead = loadKeepList(keepFile, mainRoot);
  if (keepRead.error) {
    errLog(`${TAG} REFUSED (keep_list_invalid): ${keepRead.error}. Nothing was evaluated or deleted: a missing or invalid keep file is never read as 'keep nothing'.`);
    log(JSON.stringify({ ok: false, refused: 'keep_list_invalid' }));
    return 1;
  }
  const sf = stateFile(commonDir);
  const res = await sweepFn({
    confirm: o.confirm, remove: o.remove, pruneBranches: o.pruneBranches, mergedAtTip: mergedAtTipFn(git), prAtHead: prAtHeadFn(), maxRemovals: o.maxRemovals, onlyLanded: o.onlyLanded, keep: keepRead, notify: o.notify ? notifyFn : null, idleDays: o.idleDays, git, mainRoot, commonDir, nowMs: now, log,
    ownerOf: (wt) => { const n = adminName(wt.path); return n ? readOwner(mainRoot, n) : ''; },
    readState: () => (fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}),
    writeState: (s) => { fs.mkdirSync(path.dirname(sf), { recursive: true }); fs.writeFileSync(sf, JSON.stringify(s)); },
    writeRecovery: makeRecoveryWriter({ commonDir, nowMs: now }),
  });
  try {
    const dir = path.join(commonDir, 'worktree-sweep'); fs.mkdirSync(dir, { recursive: true });
    const lp = path.join(dir, `idle-${new Date(now).toISOString().slice(0, 10)}.log`);
    fs.appendFileSync(lp, `${res.lines.join('\n')}\n`);
    log(`${TAG} log ${lp}`);
  } catch (err) { errLog(`${TAG} WARN could not write the log file (${err.message}); the output above is the record.`); }
  log(JSON.stringify({ ok: true, mode: { worktrees: o.remove ? 'live' : 'report-only', branches: o.pruneBranches ? 'live' : 'report-only' }, removed: res.removed.length, wouldRemove: res.wouldRemove.length, reports: res.reports.length, over: res.over.length, mainHolders: res.mainHolders.length, pruned: res.pruned.length, wouldPrune: res.wouldPrune.length, warns: res.warns }));
  if (res.leftovers.length) { errLog(`${TAG} ${res.leftovers.length} LEFTOVER folder(s) could not be removed or are outside .worktrees/: ${res.leftovers.map((l) => l.path).join(', ')}; see the LEFTOVER lines`); return 1; }
  if (res.refused) { errLog(`${TAG} REFUSED (${res.refused}); nothing was deleted.`); return 1; }
  return 0;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e?.stack ?? e); process.exit(1); });
