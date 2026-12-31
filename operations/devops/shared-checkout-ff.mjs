// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/604 (TL standing rule p/9#583, t/557#11): notice-then-fast-forward for the SAFE behind-only case.
//
// When the shared checkout is behind origin/main and ALL FIVE conditions hold:
//   1. on `main`;  2. no tracked modifications;  3. no file in the way of an incoming added path
//   (untracked OR ignored: a fast-forward silently overwrites an ignored file);  4. no `.git/*.lock`
//   (nor `.git/refs/heads/main.lock`);  5. fast-forwardable (HEAD is an ancestor of origin/main, 0 ahead)
// DevOps gives the agents with shared-tree writes in the last 2 h (plus the DevOps Lead) 5 minutes'
// notice, then runs `git merge --ff-only origin/main` unless one of them replied 'hold'. The five are
// re-checked immediately before the merge, and the before/after SHAs are posted on t/557.
// Every other case keeps the all-clear procedure (docs/shared-tree-divergence.md): this exits 2 and the
// caller pings the Lead as it does today.
//
// The merge runs with HOOKS OFF (`-c core.hooksPath=<empty temp dir>`), so .githooks/post-merge and its
// worktree sweep never run unattended from the just-landed tree; this script runs no sweep either.
// NEVER resets, stashes or cleans. The ONE file move it makes (t/1640): an UNTRACKED (not ignored) regular file that stands where an incoming path lands and is
// BYTE-IDENTICAL to origin/main's copy is moved aside, logged, to a quarantine folder just before the merge (a stray copy of a file that then landed on main). Any other
// collision (different bytes, an ignored file, a directory, a symlink, a file where a directory is needed) is refused exactly as before. Fails closed: an unreadable condition, a failed notice
// or a failed hold read means no fast-forward, and the Lead is pinged.
//
//   node operations/devops/shared-checkout-ff.mjs --repo <shared checkout> --sender <id> --lead <id>
//       [--notice-minutes 5] [--dry-run]
//   Exit 0 fast-forwarded | 2 safe case does not hold (caller alerts as today) | 3 stopped: a hold, a failed notice,
//   a failed re-check, or the dev app is running from the checkout (t/3401) | 1 error (the Lead was pinged if possible).
//   t/3572: --sender human is for the human's own shell (refused in an agent session); replies it reads are printed, since reading marks them read.
//
// t/2047 (TL ruling p/9#1676, incident t/557#73): the ONE state the tracked-modifications rule used to refuse that is safe to heal: a bare pull rewrote the index and tree to origin/main and the
// reference-transaction hook then refused the ref update, so HEAD lags with the target's whole tree staged. When branch=main, 0 ahead, HEAD is an ancestor, there are no locks, the WORKTREE equals the
// INDEX (`git diff --quiet`) AND the INDEX equals the TARGET's tree (`git diff --cached --quiet <target>`, every path), the merge is a ref-only fast-forward and is done after the usual notice and hold read,
// with a WARN (and the guard log's last ref-update refusal of the last hour, if any). ONE differing path (one changed character of one file) keeps the refusal: exit 2, the differing paths listed (first 20).
// EQUAL AS GIT SEES IT, not byte for byte (Quality p/233#1130): index == target EXACTLY (`git diff --cached` compares blob ids), worktree == index AFTER the repository's eol filters (`git diff --quiet`, the standard
// `git status` uses; a CRLF-only worktree copy of an LF index file counts as equal, 1,826 files here are like that by design, so a byte rule could never be met). The tool changes no file, only HEAD.
//
// t/3001 (TL ruling t/3001#2): the same state, after main has MOVED ON: the index and worktree equal an EARLIER landed commit X (first parent of HEAD..origin/main), exactly, by the same two
// comparisons. The run then fast-forwards to X (again only HEAD moves) and STOPS, reporting 'partial' with the re-read state: one run does one leg (t/3001#12).
// A second run, with its own notice naming its own scope, goes on to origin/main.
//
// t/3401 (TL, incident 2026-12-25: the PI's app screens reloaded mid-work while the shared checkout was updated under it):
// the dev app must not be running from the checkout while it moves. Before any notice, and again just before the merge,
// the run reads two signals: a listener on the dev app's page-server port (5173) and an Electron process whose command line
// names a path in the checkout outside `.worktrees/` (t/3731: agents' test copies run from worktrees and don't count). Either signal, or one that cannot be read, means REFUSE: exit 3, action 'app-open', nothing sent,
// nothing moved; close the app and run again. The probe is Windows-only (PowerShell); anywhere else both signals are
// 'unknown', which fails closed. Injectable as deps.appProbe (tests) and probeDevApp({ execFile, platform }).
//
// Pure core: safeCaseVerdict, appOpenVerdict, writersSince, findHolds. Impure shims (all injectable): collectFacts,
// recentWrites, probeDevApp, appRun (the local Interweave daemon), run.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { unfinishedRuns } from './pi-package-state.mjs';

export const NOTICE_MINUTES = 5;
export const WRITERS_WINDOW_MS = 2 * 60 * 60 * 1000;
export const TICKET = 't/557';
// t/1903: .githooks/reference-transaction (the TL's git-level layer, #6751) refuses any HEAD or refs/heads/main update in the shared checkout unless this variable is set;
// this tool's own fast-forward is the one legitimate update, so ONLY the merge call carries it (never the fetch or the status reads).
export const FF_ENV = Object.freeze({ AITRIAD_SHARED_CHECKOUT_FF: '1' });
export const NOTICE_TEXT = "DevOps fast-forwarding the shared checkout in 5 min (t/557); reply STOP to halt.";
/**
 * t/3572: the PI runs this from their own shell with `--sender human`. The apps name the human by ABSENCE: a call with no sender, member or author is the human's, and
 * any value there must be a collaborator id. Every call that identifies the caller goes through `as()`, so none is missed.
 */
export const HUMAN = 'human';
export const as = (field, sender) => (sender === HUMAN ? {} : { [field]: sender });
/** Agent-session markers. A shell that has any of these may not speak as the human. An agent that unsets them is not detected. */
export const AGENT_ENV = ['INTERWEAVE_COLLABORATOR', 'CLAUDECODE', 'AI_AGENT'];
export const HUMAN_NOTICE_SUFFIX = ' No reply is needed unless it is STOP.';
const DAEMON_MCP = 'http://127.0.0.1:7420/api/mcp';

/**
 * PURE. Whether the safe behind-only case holds. `facts`: { error?, branch, ahead, behind, trackedMods: [],
 * locks: [], collisions: [], identical: [] (collisions that are byte-identical untracked files), ffable: bool, healable?: bool (t/2047: worktree == index == the target's tree), differing?: [paths] }.
 * Returns { safe, reasons: [why not], quarantine: [paths to move aside], heal: bool }.
 */
export function safeCaseVerdict(facts) {
  if (!facts || facts.error) return { safe: false, reasons: [`cannot-verify: ${facts?.error ?? 'no reading'}`], quarantine: [], heal: false };
  const reasons = [];
  if (facts.branch !== 'main') reasons.push('not-on-main');
  if (!(facts.ahead === 0)) reasons.push('ahead-of-origin');
  if (!(facts.behind > 0)) reasons.push('not-behind');
  // t/2047: the healable state (worktree == index == the target's tree) is NOT a modification: every incoming path is already in the index with the target's content, so no collision can exist either.
  const heal = facts.healable === true && facts.trackedMods?.length > 0;
  if (facts.trackedMods?.length && !heal) {
    reasons.push('tracked-modifications');
    if (facts.differing?.length) reasons.push(`differs-from-target: ${facts.differing.slice(0, 20).join(', ')}${facts.differing.length > 20 ? ', ...' : ''}`);
  }
  // t/1640: a collision that is an untracked file byte-identical to origin/main's copy (facts.identical) is quarantined, not a reason to refuse.
  const blocking = heal ? [] : (facts.collisions ?? []).filter((p) => !(facts.identical ?? []).includes(p));
  if (blocking.length) reasons.push(`untracked-collision: ${blocking.slice(0, 5).join(', ')}`);
  if (facts.locks?.length) reasons.push(`git-lock: ${facts.locks.join(', ')}`);
  if (facts.ffable !== true) reasons.push('not-fast-forwardable');
  const quarantine = heal ? [] : (facts.collisions ?? []).filter((p) => (facts.identical ?? []).includes(p));
  return { safe: reasons.length === 0, reasons, quarantine, heal: heal && reasons.length === 0 };
}

// t/3401: the dev app's page server (vite) listens here while the app runs from the checkout.
export const DEV_APP_PORT = 5173;

/**
 * PURE (t/3401). Whether the dev app is running from the shared checkout, from the two probe signals:
 * `signals`: { port: 'listening'|'free'|'unknown', electron: 'found'|'none'|'unknown' }. Strict: only 'free'+'none'
 * allows the move; every other reading — a missing one included — refuses, because the ticket's rule is
 * "if it can't tell, say so and don't move". Returns { appOpen, reasons: [why not] }.
 */
export function appOpenVerdict(signals) {
  const reasons = [];
  const port = signals?.port;
  const electron = signals?.electron;
  if (port === 'listening') reasons.push(`the page server is listening on port ${DEV_APP_PORT}`);
  else if (port !== 'free') reasons.push(`the port check could not be read (${String(port)})`);
  if (electron === 'found') reasons.push('an Electron process is running from the checkout');
  else if (electron !== 'none') reasons.push(`the process check could not be read (${String(electron)})`);
  return { appOpen: reasons.length > 0, reasons };
}

/**
 * PURE (t/3731). Whether one Electron command line runs from the checkout itself: true when it names a path under `root`
 * that is not under `root\.worktrees\` (an agent's test copy). A command line that climbs with `..` can leave a
 * worktree again, so any mention of the checkout in it counts. Either slash, any case.
 */
export function namesCheckoutOutsideWorktrees(commandLine, root) {
  const norm = (s) => String(s).replace(/\//g, '\\').toLowerCase();
  const line = norm(commandLine);
  const base = norm(root).replace(/\\+$/, '');
  const climbs = /(^|[\\"' =])\.\.($|[\\"' ])/.test(line);
  for (let i = line.indexOf(base); i >= 0; i = line.indexOf(base, i + 1)) {
    if (climbs || !line.startsWith('\\.worktrees\\', i + base.length)) return true;
  }
  return false;
}

/**
 * Impure (t/3401). The real "is the dev app running from this checkout?" probe, on two independent signals, each
 * 'unknown' when it cannot be read (appOpenVerdict then fails closed). Windows-only: the checks are PowerShell
 * (Get-NetTCPConnection for the port, Get-CimInstance Win32_Process for the command line); on any other platform both
 * signals are 'unknown' and the FF refuses — the shared checkout only exists on the PI's Windows machine, and a refusal
 * is the safe default. Never throws. The process signal reads the command lines of processes NAMED electron only, so
 * unrelated tooling that mentions the folder does not trigger it; namesCheckoutOutsideWorktrees judges them (t/3731).
 */
export function probeDevApp(root, { execFile = execFileSync, port = DEV_APP_PORT, platform = process.platform, timeoutMs = 30000 } = {}) {
  if (platform !== 'win32') return { port: 'unknown', electron: 'unknown', why: `the process probe is Windows-only (platform: ${platform})` };
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
    "$port = 'unknown'",
    // t/3401 (Quality, p/262#396): Get-NetTCPConnection -LocalPort throws when nothing listens on the port -- the common
    // case, the app closed -- and that throw read as 'unknown' refused EVERY fast-forward. Query all listeners, filter instead.
    `try { $n = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -eq ${port} }).Count; if ($n -gt 0) { $port = 'listening' } else { $port = 'free' } } catch { $port = 'unknown' }`,
    "$el = 'unknown'",
    '$lines = @()',
    "try { $lines = @(Get-CimInstance Win32_Process -Filter \"Name like '%electron%'\" -ErrorAction Stop | Where-Object { $_.CommandLine } | ForEach-Object { [string]$_.CommandLine }); $el = 'read' } catch { $el = 'unknown' }",
    '[pscustomobject]@{ port = $port; electron = $el; lines = @($lines) } | ConvertTo-Json -Compress',
  ].join('; ');
  try {
    const stdout = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(stdout).trim());
    if (!parsed || typeof parsed !== 'object') throw new Error('the probe output was not an object');
    // Anything but a list that was read is 'unknown', which refuses.
    const read = parsed.electron === 'read' && Array.isArray(parsed.lines) && parsed.lines.every((l) => typeof l === 'string');
    const electron = !read ? 'unknown' : parsed.lines.some((l) => namesCheckoutOutsideWorktrees(l, path.resolve(root))) ? 'found' : 'none';
    return { port: parsed.port, electron, why: parsed.why };
  } catch (err) {
    return { port: 'unknown', electron: 'unknown', why: String(err?.message ?? err).split('\n')[0].slice(0, 200) };
  }
}

/**
 * Impure (git injectable). t/1640: true only when `p` (relative path) is an UNTRACKED, not ignored, regular non-link file whose bytes equal origin/main's blob.
 * Raw bytes: `git hash-object --no-filters` against `<target>:<p>` (the SHA the facts were read at, not the moving `origin/main`), so a CRLF copy of an LF blob is NOT identical
 * (refused). `p` is a PATH, not a pathspec: ls-files runs with --literal-pathspecs so a name with glob characters is matched as itself. Any read failure is "not identical".
 */
export function isIdenticalUntrackedFile(root, p, st, { git, target = 'origin/main' }) {
  try {
    if (!st || st.isDirectory() || st.isSymbolicLink?.() || st.isFile?.() === false) return false;
    const untracked = String(git(['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', p])).split('\0').filter(Boolean).includes(p);
    if (!untracked) return false;   // tracked (impossible here) or IGNORED: an ignored file stays a collision
    const blob = String(git(['rev-parse', `${target}:${p}`])).trim();
    const disk = String(git(['hash-object', '--no-filters', '--', p])).trim();
    return blob.length > 0 && blob === disk;
  } catch { return false; }
}

/**
 * Impure (git, fsx injectable). Reads the five conditions. Never throws: a failure returns { error }.
 * `git(args) -> stdout` runs in the shared checkout and throws on a non-zero exit; `fsx` is
 * { lstat(p) -> stat|null, readdir(p) -> [names] }. t/3857: `pin` (a full commit id already on origin/main) moves to that commit instead of to origin/main's tip.
 */
export function collectFacts(root, { git, fsx, pin }) {
  try {
    git(['fetch', '-q', 'origin']);
    if (pin !== undefined) {
      if (!/^[0-9a-f]{40}$/.test(pin)) throw new Error('the pinned target is not a full commit id');
      git(['merge-base', '--is-ancestor', pin, 'origin/main']);   // a commit that never landed is refused
    }
    const ref = pin ?? 'origin/main';
    const branch = String(git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    const head = String(git(['rev-parse', 'HEAD'])).trim();
    const target = String(git(['rev-parse', ref])).trim();
    const m = /^(\d+)\s+(\d+)$/.exec(String(git(['rev-list', '--left-right', '--count', `HEAD...${ref}`])).trim());
    if (!m) throw new Error('unexpected rev-list output');
    const [ahead, behind] = [Number(m[1]), Number(m[2])];
    const trackedMods = String(git(['status', '--porcelain', '--untracked-files=no'])).split('\n').filter((l) => l.trim()).map((l) => l.slice(3));
    // t/2047: only when something is modified, prove or refute 'worktree == index == the target's tree'. `git diff --quiet` exits 1 on a difference (anything else is unreadable and throws).
    let healable = false; let healAt = null; let differing = [];
    if (trackedMods.length) {
      const same = (args) => { try { git(args); return true; } catch (err) { if (err?.status === 1) return false; throw err; } };
      const worktreeEqIndex = same(['diff', '--quiet']);
      const indexEqTarget = same(['diff', '--cached', '--quiet', target]);
      if (worktreeEqIndex) {
        // t/3001: main may have moved since the refused pull. Look back along main's own line (newest first) for the commit the index equals EXACTLY.
        if (indexEqTarget) healAt = target;
        else healAt = String(git(['rev-list', '--first-parent', `HEAD..${target}`])).split('\n').map((c) => c.trim())
          .filter((c) => /^[0-9a-f]{7,64}$/.test(c) && c !== target).find((c) => same(['diff', '--cached', '--quiet', c])) ?? null;
      }
      healable = healAt !== null;
      if (!healable) {
        const names = (args) => String(git(args)).split('\0').filter(Boolean);
        differing = [...new Set([...names(['diff', '--name-only', '-z']), ...names(['diff', '--cached', '--name-only', '-z', target])])].sort().slice(0, 21);
      }
    }
    let ffable = false;
    try { git(['merge-base', '--is-ancestor', 'HEAD', ref]); ffable = true; } catch (err) {
      if (err?.status !== 1) throw err; // 1 = not an ancestor; anything else is unreadable
    }
    // Paths the fast-forward ADDS. Anything already on disk there (untracked, or ignored, which git would
    // overwrite without asking), or a file where an incoming path needs a directory, is a collision.
    const added = String(git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD', ref])).split('\0').filter(Boolean);
    const collisions = [];
    const identical = [];
    for (const p of added) {
      const onDisk = fsx.lstat(path.join(root, p));
      if (onDisk) {
        collisions.push(p);
        if (isIdenticalUntrackedFile(root, p, onDisk, { git, target })) identical.push(p);
        continue;
      }
      const parts = p.split('/');
      for (let i = 1; i < parts.length; i++) {
        const st = fsx.lstat(path.join(root, ...parts.slice(0, i)));
        if (st && !st.isDirectory()) { collisions.push(p); break; }
      }
    }
    const gitDir = path.join(root, '.git');
    const locks = fsx.readdir(gitDir).filter((n) => n.endsWith('.lock')).map((n) => `.git/${n}`);
    if (fsx.lstat(path.join(gitDir, 'refs', 'heads', 'main.lock'))) locks.push('.git/refs/heads/main.lock');
    return { branch, head, target, ahead, behind, trackedMods, ffable, collisions, identical, locks, healable, healAt, differing };
  } catch (err) {
    return { error: String(err?.stderr || err?.message || err).trim().split('\n')[0] };
  }
}

/**
 * Impure (fs injectable). t/1640 follow-up (Quality p/262#63): move one file aside, EXCLUSIVELY and without a check-then-act on the destination (no existsSync then rename: a
 * rename overwrites, and the gap between the check and the rename is a file-system race, CodeQL js/file-system-race): mkdir -p the destination folder, then link(2) the file
 * to its new name, which the OS refuses with EEXIST when the destination exists, then unlink the original. Across drives (EXDEV) copy with COPYFILE_EXCL (also exclusive),
 * compare the bytes of the copy with the original, and only then unlink the original. Every other error (a missing source, a file system without hard links, a permission)
 * is rethrown unchanged: fail closed, the caller stops before the merge.
 */
export function moveAside(from, to, fsApi = fs) {
  const exists = () => new Error('the quarantine destination already exists');
  fsApi.mkdirSync(path.dirname(to), { recursive: true });
  try { fsApi.linkSync(from, to); } catch (err) {
    if (err?.code === 'EEXIST') throw exists();
    if (err?.code !== 'EXDEV') throw err;
    try { fsApi.copyFileSync(from, to, fsApi.constants.COPYFILE_EXCL); } catch (e2) { throw e2?.code === 'EEXIST' ? exists() : e2; }
    if (!fsApi.readFileSync(from).equals(fsApi.readFileSync(to))) throw new Error('the copy differs from the original; the original was left in place');
    fsApi.unlinkSync(from);
    return;
  }
  try { fsApi.unlinkSync(from); } catch (err) { throw new Error(`the file was linked into quarantine at ${to} but the original could not be removed (${err.message}); both copies are intact`); }
}

/** Impure. The real filesystem shim the CLI hands to run(); exported so its wiring (the quarantine mover is moveAside above, not a bare rename) is tested. */
export function realFsx(fsApi = fs) {
  return {
    lstat: (p) => { try { return fsApi.lstatSync(p); } catch { return null; } },
    readdir: (p) => fsApi.readdirSync(p),
    // t/1640: move one file aside (mkdir -p, rename; across drives copy then unlink). Refuses to overwrite an existing destination.
    moveAside: (from, to) => moveAside(from, to, fsApi),
  };
}

/** PURE. The directories holding writes newer than `sinceMs`. `writes`: [{ path, mtimeMs }]. */
export function writersSince(writes, sinceMs) {
  return [...new Set(writes.filter((w) => w.mtimeMs > sinceMs).map((w) => path.dirname(w.path)))].sort();
}

/** Impure. Untracked (not ignored) and modified files under the shared checkout, with mtimes. */
export function recentWrites(root, { git, fsx }) {
  const out = String(git(['ls-files', '--others', '--modified', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  return out.map((p) => {
    const st = fsx.lstat(path.join(root, p));
    return st ? { path: path.join(root, p), mtimeMs: st.mtimeMs } : null;
  }).filter(Boolean);
}

/**
 * PURE. Holds among the replies: a ping from one of `recipients` (ids) whose body says 'hold'.
 * `replies`: [{ sender: { id }, body }].
 * t/2147: a NOTICE is not a reply. The notice text used to contain the word 'hold' ('reply hold to stop'), so a notice sent by a recipient (the 12-13 ~21:00 EST case: the Worker announced
 * its own ff while the Lead's 5-minute wait ran) read as a hold and stopped the run; since t/2457 the notice asks for STOP ('reply STOP to halt').
 * Any ping whose body starts with the notice sentence is skipped, whoever sent it. A real stop is a LATER ping that IS a stop word (the reader asks only for pings after our notice, `after: n.seq`).
 */
export const NOTICE_START = /^\s*DevOps fast-forwarding the shared checkout\b/i;
/**
 * Security p/131#420: a ping that merely STARTS with the notice sentence is not always a notice: a real hold can open by pasting it ('<notice text> hold, I am mid-edit'). So a ping is a notice only when,
 * after removing the notice's own phrase 'reply hold to stop', no whole word 'hold' is left in it. The strip is kept because notices sent before t/2457 still carry that phrase.
 * t/2457 (TL p/9#2110) made the hold rule strict (only a standalone stop word counts), which supersedes the p/131#420 fail-closed containment: a pasted-notice body is a clearance under isStopReply either way.
 */
export const isNotice = (body) => NOTICE_START.test(String(body ?? '')) && !/\bhold\b/i.test(String(body ?? '').replace(/reply hold to stop/gi, ''));
/**
 * t/2457 (TL p/9#2110): a stop is counted only when the reply IS a stop word - trimmed, case-insensitive, optionally followed by a reason after a colon
 * ("hold", "hold: mid-commit", "STOP", "stop: reason"). Any other reply - a negation ("no hold", "no h-o-l-d, go ahead"), an approval ("go", "proceed", "ok"),
 * or a sentence that merely contains a stop word - is a clearance. This is fail-OPEN toward running: only a deliberate, standalone stop word halts the run, so a
 * chatty "no hold"/"go ahead" can never again wedge the loop (t/2457). Stop words: 'hold' (the historical signal) and 'stop' (what the notice now asks for).
 */
const STOP_WORDS = ['hold', 'stop'];
const isStopReply = (body) => {
  const norm = String(body ?? '').trim().toLowerCase().replace(/[\s.,;:!?]+$/, '');
  return STOP_WORDS.some((w) => norm === w || norm.startsWith(w + ':'));
};
export function findHolds(replies, recipients) {
  const ids = new Set(recipients);
  return replies.filter((p) => ids.has(p?.sender?.id) && !isNotice(p?.body) && isStopReply(p?.body));
}

/**
 * t/2147: ONE ff run at a time per shared checkout. A lock file (owner pid, start time) is created exclusively ('wx'); a second run finds it and REFUSES with 'another ff run is waiting' instead of
 * sending a second notice (two notices in one conversation read as holds of each other, and two runs would race on the merge). It is stale, and taken over with a WARN, when its owner pid is not
 * running or it is older than ttlMs (15 min: the notice wait is 5). Lives in the aitriad folder, NOT under .git: a *.lock file in .git is itself one of the five safe-case conditions.
 * Returns { ok: true } or { ok: false, owner, ageMs }. Any unexpected error is thrown: a lock that cannot be taken is no reason to run.
 */
export const FF_LOCK_TTL_MS = 15 * 60 * 1000;
export const FF_CLOCK_SKEW_MS = 2000;   // a lock time up to this far in the FUTURE is the same clock read a moment apart (a file's time has finer resolution than Date.now()), not a moved clock
export const FF_MERGE_ALLOWANCE_MS = 5 * 60 * 1000;   // the re-check, quarantine, hooks-off merge and ticket post after the notice wait
/**
 * Security p/131#420 (2): the lock lives in %LOCALAPPDATA%\aitriad ONLY. The os.tmpdir() fallback is refused: TMP can point at the shared, world-writable C:/tmp, where anyone could pre-create or replace the lock.
 * Returns the path, or throws an error with Goal / Problem / Location / Next Steps (docs/error-handling.md).
 */
export function ffLockFile(env = process.env) {
  const base = env.LOCALAPPDATA;
  if (!base || !path.isAbsolute(base)) {
    throw new Error(['Goal: take the one-ff-run-at-a-time lock (t/2147).', 'Problem: LOCALAPPDATA is not set (or is not an absolute path); the lock is never put in a temp directory, which may be the shared C:/tmp.', 'Location: ffLockFile (operations/devops/shared-checkout-ff.mjs).', 'Next Steps: run this as the user whose %LOCALAPPDATA% holds the aitriad folder (or set LOCALAPPDATA to it); nothing was sent or moved.'].join('\n'));
  }
  return path.join(base, 'aitriad', 'shared-checkout-ff.lock');
}
export function acquireFfLock(file, { fsApi = fs, now = Date.now, pid = process.pid, isAlive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e?.code === 'EPERM'; } }, ttlMs = FF_LOCK_TTL_MS, warn = (m) => console.warn(m) } = {}) {
  fsApi.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ pid, at: new Date(now()).toISOString() });
  for (let attempt = 0; attempt < 3; attempt += 1) {   // 3: a judged-then-replaced lock costs one pass, and a takeover needs one more pass to write our own
    try { fsApi.writeFileSync(file, body, { flag: 'wx' }); return { ok: true }; } catch (e) { if (e?.code !== 'EEXIST') throw e; }
    let owner = null; let ageMs = Infinity; let raw = null;
    try { raw = fsApi.readFileSync(file, 'utf8'); owner = JSON.parse(raw); } catch { owner = null; }
    try { ageMs = now() - fsApi.statSync(file).mtimeMs; } catch { ageMs = Infinity; }
    const dead = Number.isInteger(owner?.pid) && !isAlive(owner.pid);
    // Security p/131#420 (3): a NEGATIVE age (a modification time in the future: the clock was set back) is stale, not 'very young'; a lock must not outlive a clock change forever.
    if (!dead && ageMs >= -FF_CLOCK_SKEW_MS && ageMs < ttlMs) return { ok: false, owner, ageMs };
    // Security p/131#420 (4): between the judgement above and the unlink another run may have replaced the lock with a LIVE one. Re-read it and unlink only if it is still exactly the stale body judged;
    // otherwise leave it and judge again (the next attempt refuses if it is live and young).
    let again = null;
    try { again = fsApi.readFileSync(file, 'utf8'); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    if (again !== raw) continue;
    warn(`WARN: taking over a stale ff lock (${dead ? `owner pid ${owner.pid} is not running` : ageMs < -FF_CLOCK_SKEW_MS ? 'its time is in the future (the clock moved)' : `${Math.round(ageMs / 60000)} min old, ttl ${Math.round(ttlMs / 60000)} min`}): ${file}`);
    try { fsApi.unlinkSync(file); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  }
  return { ok: false, owner: null, ageMs: 0 };   // lost the race for the second time: somebody else holds it now
}
export function releaseFfLock(file, { fsApi = fs, pid = process.pid } = {}) {
  try {
    const owner = JSON.parse(fsApi.readFileSync(file, 'utf8'));
    if (owner?.pid === pid) fsApi.unlinkSync(file);   // only our own lock
  } catch { /* gone or not ours: nothing to release */ }
}

/**
 * PURE. A fetch failure as one line a person can act on. Node's fetch says only "fetch failed" and keeps the real reason in `.cause` (a code such as ECONNRESET
 * or UND_ERR_SOCKET, and its message): without it, "could not post this on t/557: fetch failed" cannot be told from a refused, reset or timed-out connection.
 * `ms` is how long the call ran before it failed (an instant failure is a refused or reset connection, a long one a stall).
 */
export function describeFetchFailure(err, ms) {
  const c = err?.cause;
  const cause = c ? ` (cause: ${[c.code, c.message].filter(Boolean).join(' ') || String(c)})` : '';
  return `${err?.message ?? err}${cause} after ${ms} ms, calling ${DAEMON_MCP}`;
}

/** Impure. One app command through the local daemon's MCP endpoint, as the wrapper does. Throws on a refusal. */
export async function appRun(app, command, input, { fetchFn = fetch, nowFn = Date.now, url = DAEMON_MCP } = {}) {
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app_run', arguments: { app, command, args: [JSON.stringify(input)] } } };
  const t0 = nowFn();
  let res;
  try {
    // t/1798: a FRESH connection for every call (connection: close). Node's fetch pools keep-alive sockets, and one the daemon closed while it sat idle through the 5-minute notice
    // wait is reused and reset ('ECONNRESET after 4 ms', 12-10 04:06Z); a retry of a POST is not safe, so the call never reuses a socket (daemon-connection.test.mjs reproduces it).
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', connection: 'close' }, body: JSON.stringify(rpc) });
  } catch (err) {
    throw Object.assign(new Error(`${app} ${command}: ${describeFetchFailure(err, nowFn() - t0)}`), { cause: err });
  }
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data:'))?.slice(5) ?? '{}');
  const stdout = json?.result?.structuredContent?.result?.stdout;
  const out = stdout ? JSON.parse(stdout) : null;
  if (!out || out.error) throw new Error(`${app} ${command}: ${out?.error?.message ?? `no answer (${text.slice(0, 200)})`}`);
  return out;
}

const short = (sha) => String(sha ?? '').slice(0, 9);

/**
 * Impure (t/2022, CodeQL alert 6938). Writes the full moved list as `moved-<stamp>.txt` and returns its path. The folder is `baseDir` (created 0700, recursive) or, when there is none (no LOCALAPPDATA, no --quarantine-dir),
 * a fresh private directory made by mkdtemp inside the temp dir: never a fixed name in the shared temp folder. The file is created EXCLUSIVELY (flag wx: an existing file or a planted link is refused, never followed or overwritten) with mode 0600.
 */
export function writeMovedList(baseDir, lines, stamp, fsApi = fs, tmp = os.tmpdir()) {
  const dir = baseDir ?? fsApi.mkdtempSync(path.join(tmp, 'aitriad-ff-moved-'));
  fsApi.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `moved-${stamp}.txt`);
  fsApi.writeFileSync(f, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  return f;
}

/** PURE (t/2022). At most `max` items of a list for a chat or ticket body, then the count of the rest: a body never grows with the number of moved files (a long list in one message is what failed with ENAMETOOLONG). */
export function capList(items, max = 10) {
  const a = [...items];
  return a.length <= max ? a.join(', ') : `${a.slice(0, max).join(', ')} and ${a.length - max} more (${a.length} in all)`;
}

export const REFUSAL_UNPARSABLE = 'a refusal line could not be parsed';
const REFUSAL_FIELDS = ['collaborator', 'pid', 'class', 'ref'];   // the ALLOWLIST: every other field (os_user, parent, parent_cmd, a command line, anything unknown) is dropped before the line is quoted anywhere
const SAFE_VALUE = /^[A-Za-z0-9_.:/@-]{1,120}$/;

/**
 * PURE (t/2047, Security p/131#342). The last `class=ref-update` line of the shared-checkout guard log that is not older than `windowMs` (default 1 h), as a SAFE quotation, or null.
 * A guard-log line can carry the caller's command line (parent_cmd=...), and the heal WARN is printed on the console AND posted in a permanent ticket comment, so only the time and the ALLOWLISTED fields
 * (collaborator, pid, class, ref) are kept, each value limited to a plain character set (anything else becomes '?'); every other field is dropped, known or not. A matching line whose time cannot be
 * read is quoted as REFUSAL_UNPARSABLE, never raw.
 */
export function lastRefusalLine(text, nowMs, windowMs = 60 * 60 * 1000) {
  const lines = String(text ?? '').split('\n').filter((l) => /\tclass=ref-update(\t|$)/.test(l));
  for (let i = lines.length - 1; i >= 0; i--) {
    const fields = lines[i].trim().split('\t');
    const t = Date.parse(fields[0]);
    if (!Number.isFinite(t) || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(fields[0])) return REFUSAL_UNPARSABLE;
    if (!(nowMs - t <= windowMs && nowMs - t >= -60 * 1000)) continue;
    const kept = new Map();
    for (const f of fields.slice(1)) {
      const eq = f.indexOf('=');
      if (eq <= 0) continue;
      const key = f.slice(0, eq);
      if (REFUSAL_FIELDS.includes(key) && !kept.has(key)) kept.set(key, SAFE_VALUE.test(f.slice(eq + 1)) ? f.slice(eq + 1) : '?');
    }
    if (kept.get('class') !== 'ref-update') return REFUSAL_UNPARSABLE;
    return [fields[0], ...REFUSAL_FIELDS.filter((k2) => kept.has(k2)).map((k2) => `${k2}=${kept.get(k2)}`)].join('\t');
  }
  return null;
}

/**
 * t/1903 (Quality p/119#274): the REAL git shim as a factory so a test can reach it. A call WITH `env` gets the whole process environment plus those variables (the child keeps
 * PATH); a call without one passes no `env` option at all (it inherits). `execFile` is injectable for tests.
 */
export const GIT_MAX_BUFFER = 64 * 1024 * 1024;   // t/3001: Node's default is 1 MiB; `ls-files --others` here is over 1.3 MB. Output over THIS limit still stops the run.
export function makeGit(root, execFile = execFileSync, maxBuffer = GIT_MAX_BUFFER) {
  return (args, env) => {
    try {
      return execFile('git', args, { cwd: root, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) });
    } catch (err) {
      if (err?.code === 'ENOBUFS') err.message = `git ${args.join(' ')}: output over the ${maxBuffer}-byte limit (ENOBUFS)`;
      throw err;
    }
  };
}

/**
 * Impure (git injectable). t/3001#7: what the checkout is NOW, read after a refused or partial move: a failed merge can leave the index and tree updated with the ref behind (the
 * very incident this tool repairs), so nothing about cleanliness follows from how far a run got. Every part is read on its own; one that cannot be read says so. Never throws.
 */
export function describeState(git) {
  const read = (fn) => { try { return fn(); } catch (err) { return `COULD NOT BE READ (${String(err?.stderr || err?.message || err).trim().split('\n')[0].slice(0, 160)})`; } };
  const compare = (args, same, differs) => read(() => { try { git(args); return same; } catch (err) { if (err?.status === 1) return differs; throw err; } });
  return `HEAD: ${read(() => short(String(git(['rev-parse', 'HEAD'])).trim()))}; index: ${compare(['diff', '--cached', '--quiet', 'HEAD'], 'matches HEAD', 'DIFFERS from HEAD')}; ` +
    `working tree: ${compare(['diff', '--quiet'], 'matches the index', 'DIFFERS from the index')}`;
}

/** t/3740: files whose change means the folder also needs a package install after it moves. */
export const INSTALL_FILE = /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-workspace\.yaml|\.npmrc)$/;

/** t/3802: the `scripts` entries an install runs, so a change to one of them still needs one. */
export const INSTALL_SCRIPTS = Object.freeze(['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare', 'prepublish', 'pnpm:devPreinstall']);

/** t/3802: an install script that runs another script (`npm run x`), so a change to ANY script may change what an install does. */
const RUNS_A_SCRIPT = /\b(npm|pnpm|yarn|run-s|run-p|npm-run-all)\b|--run\b/;

/** PURE. t/3802: do two package.json texts differ only in `scripts` entries an install doesn't run? Throws on text that isn't a JSON object with an object (or no) `scripts`. */
export function onlyScriptLinesChanged(before, after) {
  const read = (text) => {
    const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const pkg = JSON.parse(text);
    if (!plain(pkg)) throw new Error('package.json is not an object');
    const { scripts = {}, ...rest } = pkg;
    if (!plain(scripts)) throw new Error('package.json `scripts` is not an object');
    const run = INSTALL_SCRIPTS.map((n) => scripts[n] ?? null);
    return { rest, run, scripts, chains: run.some((c) => c !== null && RUNS_A_SCRIPT.test(String(c))) };
  };
  const a = read(before);
  const b = read(after);
  const same = (key) => isDeepStrictEqual(a[key], b[key]);
  return same('rest') && same(a.chains || b.chains ? 'scripts' : 'run');
}

/** PURE. The fast-forward's argv: hooks disabled via an empty core.hooksPath, merge to the exact SHA. */
export function ffArgv(hooksDir, target) {
  return ['-c', `core.hooksPath=${hooksDir}`, 'merge', '--ff-only', '-q', target];
}

/**
 * One run. `deps`: { git, fsx, app (appRun-shaped), sleep(ms), now() }. Returns { exit, action, ... }.
 */
export async function run(opts) {
  // t/2147: one run at a time. A dry run takes no lock (it sends and moves nothing). deps.lock = { file, pid?, isAlive?, ttlMs?, fsApi? }: when absent (old callers), no lock.
  const { deps, dryRun } = opts;
  // t/3572: a dry run sends and moves nothing, so it is allowed; anything else as the human from an agent session is refused before a single call.
  const marker = !dryRun && opts.sender === HUMAN && AGENT_ENV.find((k) => (deps.env ?? process.env)[k]);
  if (marker) {
    console.log(`REFUSED: --sender human is for the human's own shell, and this is an agent session (${marker} is set). Use your collaborator id. Nothing was sent or moved.`);
    return { exit: 2, action: 'refused', reasons: ['human-sender-in-agent-session'] };
  }
  if (dryRun || !deps.lock) return runUnlocked(opts);
  // Security p/131#420 (5): the lock must outlive the whole run, or a second run could judge a LIVE one stale and take it over. REFUSED (not clamped: a clamp would silently shorten the notice the owners were promised):
  // the notice wait plus FF_MERGE_ALLOWANCE_MS for the re-check, quarantine and merge must stay under the ttl.
  const ttl = deps.lock.ttlMs ?? FF_LOCK_TTL_MS;
  const noticeMs = (opts.noticeMinutes ?? NOTICE_MINUTES) * 60 * 1000;
  if (!(noticeMs + FF_MERGE_ALLOWANCE_MS < ttl)) {
    console.log(`REFUSED: a ${opts.noticeMinutes ?? NOTICE_MINUTES}-minute notice plus ${FF_MERGE_ALLOWANCE_MS / 60000} minutes for the merge is not under the lock's ${Math.round(ttl / 60000)}-minute expiry, so a second run could take over this one's live lock; use a notice of under ${Math.floor((ttl - FF_MERGE_ALLOWANCE_MS) / 60000)} minutes. Nothing was sent or moved.`);
    return { exit: 2, action: 'refused', reasons: ['notice-longer-than-lock-ttl'] };
  }
  const got = acquireFfLock(deps.lock.file, { ...deps.lock, now: deps.lock.now ?? deps.now });   // the lock's age is about REAL file times: a test with a fake deps.now passes lock.now
  if (!got.ok) {
    console.log(`another ff run is waiting (lock ${deps.lock.file}, owner pid ${got.owner?.pid ?? '?'}, ${Math.round((got.ageMs === Infinity ? 0 : got.ageMs) / 1000)} s old); this run sent no notice and moved nothing`);
    return { exit: 3, action: 'busy', owner: got.owner ?? null };
  }
  try { return await runUnlocked(opts); } finally { releaseFfLock(deps.lock.file, deps.lock); }
}

async function runUnlocked({ root, sender, lead, noticeMinutes = NOTICE_MINUTES, dryRun = false, refuseInstallChanges = false, pin, ownRun, deps }) {
  const targetName = pin === undefined ? 'origin/main' : 'the pinned commit';
  const { git, fsx, app, sleep, now, hooks } = deps;
  const log = (m) => console.log(m);
  // t/2022: the FULL moved list never goes into a message (a chat call with 147 long paths failed with spawn ENAMETOOLONG); it goes to a file next to the quarantine folder and the file's path is quoted.
  const saveMovedList = (list) => { try { return deps.saveList ? deps.saveList(list.map((m) => `${m.path}\t${m.dest}`)) : '(not saved: no list writer)'; } catch (e) { return `(could not be saved: ${e.message})`; } };
  const pingLead = async (body) => {
    // t/2457 (TL p/9#2110): when the sender IS the lead, every lead ping is a send-to-self, which the chat app refuses
    // ("to is the sender; there is no conversation with yourself"). Skip it instead of logging a spurious WARN.
    if (sender === lead) return;
    // t/3572: a dry run sends nothing, errors included: as the human, a send from an agent session would read as the human's own.
    if (dryRun) { log(`dry run, not sent to the Lead: ${body}`); return; }
    try { await app('chat', 'send', { ...as('sender', sender), to: lead, body }); } catch (err) { console.warn(`WARN: could not ping the Lead: ${err.message}`); }
  };
  // t/3401: "is the dev app running from the checkout?" A probe that throws is read as 'unknown' (fail closed);
  // no probe wired means the check is off (old callers keep the behaviour they had).
  const appOpen = () => {
    if (!deps.appProbe) return { appOpen: false, reasons: [] };
    let signals;
    try { signals = deps.appProbe(); } catch (err) { signals = { port: 'unknown', electron: 'unknown', why: String(err?.message ?? err) }; }
    return appOpenVerdict(signals);
  };

  // t/3740: the unattended caller doesn't move the folder when that would also need an install. Null: nothing stops it.
  const needsInstall = (from, to) => {
    if (!refuseInstallChanges) return null;
    let files;
    try {
      files = String(git(['diff-tree', '-r', '--name-only', '--no-renames', '-z', from, to])).split('\0').filter((p) => INSTALL_FILE.test(p));
    } catch (err) {
      console.warn(`WARN: shared-checkout-ff: the incoming files could not be read, so the folder is not moved: ${err.message}`);
      return ['needs-install: the incoming files could not be read'];
    }
    // t/3802: a package.json present on both sides with only script lines changed needs no install. Anything that can't be compared counts.
    files = files.filter((p) => {
      if (path.posix.basename(p) !== 'package.json') return true;
      try {
        return !onlyScriptLinesChanged(String(git(['cat-file', 'blob', `${from}:${p}`])), String(git(['cat-file', 'blob', `${to}:${p}`])));
      } catch (err) {
        console.warn(`WARN: shared-checkout-ff: ${p} could not be compared (added, deleted or unreadable), so it counts as needing an install: ${String(err.message).split('\n')[0]}`);
        return true;
      }
    });
    return files.length ? [`needs-install: ${capList(files, 8)}`] : null;
  };

  // t/3857: a package install that has not finished owns the folder; moving it would leave that run unable to go back. Only the run's own move (ownRun) passes.
  const openInstall = () => {
    if (!deps.unfinished) return null;
    try {
      const open = deps.unfinished().filter((run) => run !== ownRun);
      return open.length ? [`install-unfinished: ${capList(open, 3)} (finish it with pi-package-install.mjs --resume-back)`] : null;
    } catch (err) {
      return [`install-unfinished: the install tool's run records could not be read: ${String(err?.message ?? err).split('\n')[0]}`];
    }
  };
  const install0 = openInstall();
  if (install0) {
    log(`REFUSED: ${install0[0]}. This run sent no notice and moved nothing.`);
    return { exit: 3, action: 'install-unfinished', reasons: install0 };
  }

  const facts = collectFacts(root, { git, fsx, pin });
  const v = safeCaseVerdict(facts);
  if (!v.safe) return { exit: 2, action: 'not-safe', reasons: v.reasons };
  const install1 = needsInstall(facts.head, facts.target);
  if (install1) {
    log(`REFUSED: ${install1[0]}. This run sent no notice and moved nothing; move the folder by hand, with the install.`);
    return { exit: 3, action: 'needs-install', reasons: install1 };
  }

  // t/3401 (check 1 of 2): refuse while the dev app runs from the checkout, BEFORE any notice: the PI's app
  // screens must not reload mid-work (the incident). Nothing is sent and nothing moves; close the app, run again.
  const open1 = appOpen();
  if (open1.appOpen) {
    log(`REFUSED: the dev app is running from the checkout (${open1.reasons.join('; ')}); this run sent no notice and moved nothing. Close the app, then run again.`);
    return { exit: 3, action: 'app-open', reasons: open1.reasons };
  }

  // Who wrote to the shared tree in the last 2 h, by owner.
  let recipients;
  let writerDirs;
  try {
    writerDirs = writersSince(recentWrites(root, { git, fsx }), now() - WRITERS_WINDOW_MS);
    const owners = [];
    for (const d of writerDirs) owners.push((await app('org-chart', 'resolve-owner', { path: d })).collaborator.id);
    recipients = [...new Set([lead, ...owners])].filter((id) => id !== sender);
  } catch (err) {
    await pingLead(`Shared-checkout fast-forward (t/604) NOT started: could not work out whom to notify (${err.message}). Sync per docs/shared-tree-divergence.md.`);
    return { exit: 3, action: 'stopped', reasons: [`writers-unreadable: ${err.message}`] };
  }
  if (dryRun) return { exit: 0, action: 'dry-run', recipients, writerDirs, head: facts.head, target: facts.target, quarantine: v.quarantine };

  // The notice. A failed send means someone wasn't told: fail closed.
  const notices = [];
  for (const to of recipients) {
    try {
      const r = await app('chat', 'send', { ...as('sender', sender), to, body: `${NOTICE_TEXT}${sender === HUMAN ? HUMAN_NOTICE_SUFFIX : ''} Shared checkout ${short(facts.head)} → ${targetName} ${short(facts.target)} (${facts.behind} behind).${v.quarantine.length ? ` Untracked files byte-identical to origin/main's copy will be moved aside first (quarantine, kept): ${capList(v.quarantine, 8)}.` : ''}${v.heal ? ` The index and tree already equal ${facts.healAt === facts.target ? 'the target' : short(facts.healAt)} (an earlier pull was refused at the ref update): only HEAD moves, to that commit.${facts.healAt !== facts.target ? ` ${targetName} is newer: reaching it takes a second run, with its own notice.` : ''}` : ''}` });
      notices.push({ to, ping: r.ping, seq: Number(String(r.ping).split('#')[1]) });
    } catch (err) {
      await pingLead(`Shared-checkout fast-forward (t/604) STOPPED: the notice to ${to} failed (${err.message}). Notified so far: ${notices.map((n) => n.ping).join(', ') || 'none'}. Not fast-forwarding.`);
      return { exit: 3, action: 'stopped', reasons: [`notice-failed: ${to}`], notices };
    }
  }
  log(`noticed ${notices.map((n) => `${n.to} (${n.ping})`).join(', ')}; waiting ${noticeMinutes} min`);
  await sleep(noticeMinutes * 60 * 1000);

  // Any hold since the notice? An unreadable conversation counts as a hold (fail closed).
  const holds = [];
  for (const n of notices) {
    try {
      const r = await app('chat', 'read', { ...as('member', sender), with: n.to, after: n.seq });
      if (!Array.isArray(r?.pings)) throw new Error('chat read: no list of pings in the answer'); // t/3572: an unexpected shape is not "no reply"
      // t/3572: reading as the human marks these read in their chat, so every one is shown here.
      if (sender === HUMAN) for (const p of r.pings) log(`REPLY ${p?.ref} from ${p?.sender?.id}: ${p?.body}`);
      holds.push(...findHolds(r.pings, [n.to]).map((p) => p.ref));
    } catch (err) {
      holds.push(`unreadable:${n.to}`);
    }
  }
  if (holds.length) {
    await pingLead(`Shared-checkout fast-forward (t/604) HELD: ${holds.join(', ')}. Not fast-forwarding; the all-clear procedure applies.`);
    return { exit: 3, action: 'held', holds, notices };
  }

  // Re-check all five immediately before, then fast-forward.
  const again = collectFacts(root, { git, fsx, pin });
  const v2 = safeCaseVerdict(again);
  if (!v2.safe) {
    await pingLead(`Shared-checkout fast-forward (t/604) STOPPED at the re-check: ${v2.reasons.join('; ')}. Not fast-forwarding.`);
    return { exit: 3, action: 'stopped', reasons: v2.reasons, notices };
  }
  // t/2047: v2 is the SAME verdict over fresh facts, so a tree that stopped equalling a landed commit is 'tracked-modifications' and stops above.
  // t/3001: a run noticed as a repair ('only HEAD moves, to that commit') must still BE that repair. If the tree was restored or pulled during the wait, v2 is the plain safe case, which would
  // fast-forward to the newest main under the narrower notice; the reverse (a pull refused during a plain run's wait) changes what was noticed too: stop either way.
  // A changed index that equals ANOTHER landed commit stops as well; main merely moving changes none of this.
  const headMoved = again.head !== facts.head; // t/3001#17: the notice named the starting HEAD too, even when the heal target is unchanged
  if (headMoved || v.heal !== v2.heal || (v.heal && again.healAt !== facts.healAt)) {
    const why = headMoved ? `head-changed: ${short(facts.head)} → ${short(again.head)} during the wait; run again` : v.heal && !v2.heal ? 'repair-no-longer-needed: the checkout changed during the wait; run again'
      : !v.heal ? 'repair-now-needed: the checkout changed during the wait; run again' : `heal-target-changed: ${short(facts.healAt)} → ${short(again.healAt)}`;
    await pingLead(`Shared-checkout fast-forward (t/604) STOPPED at the re-check: ${why}. The notice described ${v.heal ? 'a repair only' : 'a plain fast-forward'}. Not fast-forwarding.`);
    return { exit: 3, action: 'stopped', reasons: [why], notices };
  }

  // t/3857: an install may have started during the wait.
  const install3 = openInstall();
  if (install3) {
    await pingLead(`Shared-checkout fast-forward (t/3857) STOPPED at the re-check: ${install3[0]}. Not fast-forwarding.`);
    return { exit: 3, action: 'install-unfinished', reasons: install3, notices };
  }

  // t/3740: origin/main may have moved during the wait.
  const install2 = needsInstall(again.head, again.target);
  if (install2) {
    await pingLead(`Shared-checkout fast-forward (t/3740) STOPPED at the re-check: ${install2[0]}. Not fast-forwarding; move the folder by hand, with the install.`);
    return { exit: 3, action: 'needs-install', reasons: install2, notices };
  }

  // t/3401 (check 2 of 2): again just before the merge; the app may have opened during the notice wait.
  const open2 = appOpen();
  if (open2.appOpen) {
    await pingLead(`Shared-checkout fast-forward (t/3401) STOPPED at the re-check: the dev app is running from the checkout (${open2.reasons.join('; ')}). Not fast-forwarding; close the app and run again.`);
    return { exit: 3, action: 'app-open', reasons: open2.reasons, notices };
  }

  const moved = [];
  // Quarantine the identical collisions, then merge to exactly `to` with hooks off. Returns null, or the result that ends the run.
  const step = async (stepFacts, quarantine, to) => {
    const movedNow = [];
    // t/1640: move the byte-identical untracked collisions aside, each re-proved byte-identical at this moment; a failed or no-longer-identical one STOPS the run.
    for (const p of quarantine) {
      const st = fsx.lstat(path.join(root, p));
      if (!isIdenticalUntrackedFile(root, p, st, { git, target: stepFacts.target })) {
        await pingLead(`Shared-checkout fast-forward (t/1640) STOPPED: ${p} stopped being a byte-identical untracked copy of origin/main's just before it was to be moved aside. Moved so far: ${capList(moved.map((m) => m.dest)) || 'none'}${moved.length > 10 ? ` (full list: ${saveMovedList(moved)})` : ''}. Not fast-forwarding.`);
        return { exit: 3, action: 'stopped', reasons: [`quarantine-changed: ${p}`], notices, moved };
      }
      const dest = path.join(deps.quarantineDir, deps.stamp(), ...p.split('/'));
      try { fsx.moveAside(path.join(root, p), dest); } catch (err) {
        await pingLead(`Shared-checkout fast-forward (t/1640) STOPPED: could not move ${p} aside to ${dest} (${err.message}). Moved so far: ${capList(moved.map((m) => m.dest)) || 'none'}${moved.length > 10 ? ` (full list: ${saveMovedList(moved)})` : ''}. Not fast-forwarding.`);
        return { exit: 3, action: 'stopped', reasons: [`quarantine-failed: ${p}`], notices, moved };
      }
      log(`QUARANTINE: moved ${p} (byte-identical to origin/main's copy, untracked) to ${dest}`);
      moved.push({ path: p, dest });
      movedNow.push({ path: p, dest });
    }
    // Hooks OFF (Security on #5517, Lead p/233#144): a merge fires .githooks/post-merge, which would run
    // sweep-landed-worktrees.sh from the just-landed tree, unattended. Point core.hooksPath at an empty
    // temp dir (Windows git rejects /dev/null). No hooks dir means no merge: fail closed.
    let hooksDir;
    try {
      hooksDir = hooks.make();
    } catch (err) {
      await pingLead(`Shared-checkout fast-forward (t/604) STOPPED: could not make an empty hooks dir (${err.message}), and the merge never runs with hooks on. Not fast-forwarding.`);
      return { exit: 3, action: 'stopped', reasons: [`no-hooks-dir: ${err.message}`], notices };
    }
    try {
      git(ffArgv(hooksDir, to), FF_ENV);
    } catch (err) {
      const why = String(err?.stderr || err?.message || err).trim().split('\n')[0];
      // Security p/275#36 (b): put the moved files back, newest first, so the tree is exactly as it was. A restore that fails leaves the file in quarantine and says so.
      const restored = [];
      const stuck = [];
      for (const m of [...movedNow].reverse()) {
        try { fsx.moveAside(m.dest, path.join(root, m.path)); restored.push(m); log(`RESTORED: moved ${m.path} back from ${m.dest} (the merge was refused)`); } catch (e2) { stuck.push({ ...m, why: e2.message }); }
      }
      await pingLead(`Shared-checkout fast-forward (t/604) FAILED: \`git merge --ff-only\` refused (${why}). ` +
        (restored.length ? `Moved back to where they were: ${capList(restored.map((m) => m.path))}. ` : '') +
        (stuck.length ? `COULD NOT move back (still in quarantine, byte-identical to origin/main's): ${capList(stuck.map((m) => `${m.path} -> ${m.dest} (${m.why})`))}${stuck.length > 10 ? ` (full list: ${saveMovedList(stuck)})` : ''}. ` : '') +
        `State now, re-read: ${describeState(git)}. No git reset or restore was run.`);
      return { exit: 3, action: 'stopped', reasons: [`ff-failed: ${why}`], notices, moved: stuck, restored };
    } finally {
      try { hooks.remove(hooksDir); } catch { console.warn(`WARN: could not remove the empty hooks dir ${hooksDir}; harmless, left in the temp folder.`); }
    }
    return null;
  };

  const first = v2.heal ? again.healAt : again.target;
  const stopped = await step(again, v2.quarantine, first);
  if (stopped) return stopped;

  // t/3001#12: one run, one leg. A repair that ends short of the fetched origin/main stops here; a second run, with its own notice, goes on.
  let partial = v2.heal && first !== again.target ? [`repaired to the earlier landed commit ${short(first)}; ${targetName} is ${short(again.target)}: run again to reach it`] : null;
  let after = null;
  try { after = String(git(['rev-parse', 'HEAD'])).trim(); } catch (err) { partial = [...(partial ?? []), `head-unreadable: ${String(err?.message ?? err).split('\n')[0]}`]; }
  const state = partial ? describeState(git) : null;
  // t/2047: the heal is a WARN on the console and in the ticket, naming the guard's last ref-update refusal of the last hour when there is one.
  let healWarn = '';
  if (v2.heal) {
    let refusal = null;
    try { refusal = deps.lastRefusal ? await deps.lastRefusal(now()) : null; } catch { refusal = null; }
    healWarn = `WARN: the shared checkout's index and tree already equalled ${short(first)}${first !== again.target ? ` (an earlier landed commit; ${targetName} was ${short(again.target)})` : ''} (an earlier pull was refused at the ref update; HEAD lagged): healed by a ref-only fast-forward${refusal ? `; the guard log's last ref-update refusal: ${refusal}` : '; no ref-update refusal line in the guard log in the last hour'}`;
    console.warn(healWarn);
  }
  const reached = partial ? `${short(again.head)} → ${after ? short(after) : '(HEAD unreadable)'}, ${after ? 'NOT at' : 'NOT confirmed at'} ${targetName} (${partial.join('; ')}). State now, re-read: ${state}` : `${short(again.head)} → ${short(after)} = ${targetName} (${again.behind} commits)`;
  const body = `**Shared checkout fast-forwarded (t/604, TL standing rule p/9#583).** ${reached}. ` +
    `Notice ${noticeMinutes} min: ${notices.map((n) => n.ping).join(', ')}; no hold. ` +
    (v2.heal ? `${healWarn}. Re-checked just before: on main, 0 ahead, worktree == index == that commit's tree, no locks.` : 'Re-checked just before: on main, 0 ahead, no tracked mods, no collisions, no locks.') +
    (moved.length ? ` Moved aside first, untracked and byte-identical to origin/main's copy (kept in quarantine): ${capList(moved.map((m) => `${m.path} -> ${m.dest}`), 10)}${moved.length > 10 ? ` (full list: ${saveMovedList(moved)})` : ''}.` : '') +
    (writerDirs.length ? ` Recent shared-tree writes: ${writerDirs.map((d) => path.relative(root, d) || '.').slice(0, 8).join(', ')}.` : '');
  try { await app('tickets', 'comment', { ...as('author', sender), id: TICKET, body }); } catch (err) {
    await pingLead(`${body}\n\n(WARN: could not post this on ${TICKET}: ${err.message})`);
  }
  if (partial) {
    await pingLead(`Shared-checkout fast-forward (t/3001) PARTIAL: ${reached}. See ${TICKET}.`);
    return { exit: 3, action: 'partial', reasons: partial, state, before: again.head, after, notices, moved };
  }
  return { exit: 0, action: 'fast-forwarded', before: again.head, after, notices, moved };
}

/** Impure (app injectable). The last-resort ping when a run throws. A dry run prints it instead (t/3572: it sends nothing, whoever the sender). Never throws. */
export async function reportCrash({ app, sender, lead, err, dryRun }) {
  const body = `Shared-checkout fast-forward (t/604) ERROR: ${err?.message ?? err}. Not fast-forwarded unless the log says so.`;
  if (dryRun) { console.log(`dry run, not sent to the Lead: ${body}`); return; }
  try { await app('chat', 'send', { ...as('sender', sender), to: lead, body }); } catch { /* best effort */ }
}

/**
 * Impure. The real shims a run needs, for this file's command line and for pi-package-install.mjs (t/3857), which moves the folder with run().
 * `lockFile` defaults to the one lock all runs share; null means no lock (a dry run).
 */
export function realDeps(root, { quarantineDir, lockFile = ffLockFile() } = {}) {
  return {
    git: makeGit(root),
    fsx: realFsx(),
    quarantineDir: quarantineDir ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'aitriad', 'ff-quarantine'),
    stamp: () => new Date().toISOString().replace(/[:.]/g, '-'),
    app: (a, c, i) => appRun(a, c, i),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    // t/2022: the full moved list, one 'path<TAB>quarantine path' per line, next to the quarantine folders (never a fixed name in the shared temp dir: CodeQL js/insecure-temporary-file, alert 6938).
    saveList: (lines) => writeMovedList(quarantineDir ?? (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'aitriad', 'ff-quarantine') : null), lines, new Date().toISOString().replace(/[:.]/g, '-')),
    // t/2047: the guard log lives in the common git dir of the shared checkout.
    lastRefusal: (nowMs) => { try { return lastRefusalLine(fs.readFileSync(path.join(root, '.git', 'shared-checkout-guard.log'), 'utf8'), nowMs); } catch { return null; } },
    // t/3401: refuse while the dev app runs from the checkout (the PI's app screens reloading mid-move).
    appProbe: () => probeDevApp(root),
    unfinished: () => unfinishedRuns(root),   // t/3857
    ...(lockFile ? { lock: { file: lockFile } } : {}),   // t/2147: one ff run at a time; no temp-dir fallback (Security p/131#420 (2))
    hooks: {
      make: () => fs.mkdtempSync(path.join(os.tmpdir(), 'aitriad-nohooks-')),
      remove: (d) => fs.rmdirSync(d), // rmdir, not rm -r: it is empty, and stays a no-op if anything appeared in it
    },
  };
}

const isCliEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCliEntry) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const root = opt('--repo');
  const sender = opt('--sender');
  const lead = opt('--lead');
  if (!root || !sender || !lead) {
    console.error('usage: shared-checkout-ff.mjs --repo <shared checkout> --sender <id> --lead <id> [--notice-minutes N] [--dry-run] [--refuse-install-changes] [--quarantine-dir <dir>]');
    process.exit(1);
  }
  let lockFile = null;
  if (!args.includes('--dry-run')) {
    try { lockFile = ffLockFile(); } catch (e) { console.log(JSON.stringify({ exit: 1, action: 'error', error: String(e.message) })); process.exit(1); }
  }
  const deps = realDeps(root, { quarantineDir: opt('--quarantine-dir'), lockFile });
  const noticeMinutes = Number(opt('--notice-minutes') ?? NOTICE_MINUTES);
  run({ root, sender, lead, noticeMinutes, dryRun: args.includes('--dry-run'), refuseInstallChanges: args.includes('--refuse-install-changes'), deps })
    .then((out) => { console.log(JSON.stringify(out)); process.exit(out.exit); })
    .catch(async (err) => {
      console.log(JSON.stringify({ exit: 1, action: 'error', error: String(err?.message ?? err) }));
      await reportCrash({ app: appRun, sender, lead, err, dryRun: args.includes('--dry-run') });
      process.exit(1);
    });
}
