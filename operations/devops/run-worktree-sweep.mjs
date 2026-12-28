// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/9: the daily scheduled worktree sweep (PI rule p/4#32; TL p/12#244; Security p/278#9; DevOps Lead
// owns the scheduled task, p/173#29). Run from .worktrees/main-tools, re-detached at origin/main.
//
//   node operations/devops/run-worktree-sweep.mjs [--report-only]
//
// 1. Refuses unless the running copy is origin/main's (Security condition 4, #5517's principle): this
//    file and every local module it imports are compared with origin/main by running-copy-current.mjs
//    (the check enqueue-pr uses), and sweep-landed-worktrees.sh, which is not imported, is compared here.
//    Any difference, a failed fetch or a failed read runs NOTHING and exits 1.
// 2. Runs sweep-landed-worktrees.sh, with --dry-run when --report-only (the first 3 days, TL p/12#244).
//    The sweep removes only worktrees whose PR merged (HEAD at or behind the PR head), that are clean, and
//    that had no file modified in 2 hours; never --force, never the shared checkout, never a remote branch.
// 2b. t/718 (report; deletes only with --delete-remote-merged, see remote-branch-report.mjs): the remote-branch pass (remote-branch-report.mjs). One log line per origin branch with no open PR, saying
//    whether all its commits are on origin/main, and one summary line. It deletes a remote branch only when the CLI gets --delete-remote-merged (off by default; t/718#9 guards) and raises no WARN of the sweep's own kind. It
//    runs only from the CLI (the injected `remotePass` of a test run is skipped otherwise), and if it cannot be evaluated it says so.
// 3. Writes every line (removals, WARNs, skips with reasons) to <git common dir>/worktree-sweep/<date>.log
//    and prints a summary and, last, one JSON line for the scheduled task (counts, WARN lines, log path).
//
//
// sh (t/727): the sweep script needs sh. It is taken from PATH, or on Windows from Git for Windows' own
// folder with a WARN; when neither has one the run exits 1 naming where it looked. It never reports a
// sweep that did not run as a clean one.
//
// Exit: 0 = ran (WARNs included; the task pings them); 1 = refused or the sweep could not run.

import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRunningCopy, currencyRefusalMessage, currencyOkLine, REPO_ROOT } from './running-copy-current.mjs';
// t/3549: run by sweep-landed-worktrees.sh, not by this file; imported so the running-copy check compares it (and the keep-list reader it uses) with origin/main.
import './worktree-keep.mjs';
import './worktree-links.mjs'; // t/3544: the same, for the link clearing
import { remoteBranchPass } from './remote-branch-report.mjs';

export const SELF = 'operations/devops/run-worktree-sweep.mjs';
export const SWEEP_SCRIPT = 'operations/devops/sweep-landed-worktrees.sh';
/** The line sweep-landed-worktrees.sh prints last, only when it walked the worktrees to the end. */
export const DONE_LINE = 'sweep-landed-worktrees: done';

/**
 * t/2986: runs a command and hands each output line to onLine AS IT ARRIVES, so a run that is killed part-way has already recorded what it did.
 * Resolves { status, error?, stdout, stderr } like spawnSync.
 */
export function streamCommand(file, args, { cwd, onLine = () => {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { stdout: '', stderr: '' };
    const partial = { stdout: '', stderr: '' };
    for (const k of ['stdout', 'stderr']) {
      child[k].setEncoding('utf8');
      child[k].on('data', (d) => {
        got[k] += d;
        const lines = (partial[k] + d).split(/\r?\n/);
        partial[k] = lines.pop();
        for (const l of lines) if (l) onLine(l);
      });
    }
    let error;
    child.on('error', (err) => { error = err; });
    child.on('close', (status) => {
      for (const k of ['stdout', 'stderr']) if (partial[k]) onLine(partial[k]);
      resolve({ status, error, ...got });
    });
  });
}

/** PURE. Counts and WARN lines from the sweep's output. */
export function summarize(output) {
  const lines = String(output ?? '').split(/\r?\n/).filter(Boolean);
  const pick = (re) => lines.filter((l) => re.test(l));
  return {
    removed: pick(/^sweep-landed-worktrees: removed /).length,
    wouldRemove: pick(/^sweep-landed-worktrees: WOULD remove /).length,
    skipped: pick(/^sweep-landed-worktrees: skip /).length,
    deferred: pick(/^sweep-landed-worktrees: skip .*: deferred to the next run/).length,
    warnings: pick(/^sweep-landed-worktrees: WARN /),
  };
}

/** PURE. The script blob must equal origin/main's. Returns { ok, reason?, detail? }. */
export function scriptCurrency(localText, mainText) {
  if (mainText === null) return { ok: false, reason: 'missing_on_main', detail: SWEEP_SCRIPT };
  if (localText === null) return { ok: false, reason: 'read_failed', detail: SWEEP_SCRIPT };
  const norm = (s) => s.replace(/\r\n/g, '\n');
  return norm(localText) === norm(mainText) ? { ok: true } : { ok: false, reason: 'differs', detail: SWEEP_SCRIPT };
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * t/727: finds the `sh` that runs the sweep script. The scheduled task starts from a plain pwsh PATH that
 * has Git\cmd but not Git\bin, where a bare `sh` is ENOENT (DevOps Lead p/173#45). Order: PATH first; then,
 * on Windows, Git for Windows' own sh, located from `git --exec-path` and the usual install folders.
 * Returns { sh, how: 'path' | 'git-install', searched } or { sh: null, searched }. Never guesses: a
 * candidate counts only if the file exists.
 */
export function resolveSh({ env = process.env, platform = process.platform, exists = existsSync, gitExecPath } = {}) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const name = win ? 'sh.exe' : 'sh';
  const searched = [];
  const firstExisting = (candidates) => {
    for (const c of candidates) {
      if (searched.includes(c)) continue;
      searched.push(c);
      if (exists(c)) return c;
    }
    return null;
  };
  const pathVar = env.PATH ?? env.Path ?? '';
  // Absolute entries only: a relative PATH entry would resolve against the spawn's cwd (the repo root).
  const onPath = firstExisting(pathVar.split(p.delimiter).filter((d) => d && p.isAbsolute(d)).map((d) => p.join(d, name)));
  if (onPath) return { sh: onPath, how: 'path', searched };
  if (!win) return { sh: null, searched };

  const roots = [];
  try {
    // e.g. C:/Program Files/Git/mingw64/libexec/git-core -> C:\Program Files\Git
    const execPath = (gitExecPath ?? (() => git(['--exec-path'])))().trim();
    if (execPath) roots.push(p.resolve(execPath.replace(/\//g, '\\'), '..', '..', '..'));
  } catch (err) {
    console.warn(`WARN run-worktree-sweep: could not ask git for its install folder (${err.message}); trying the usual install folders.`);
  }
  for (const v of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    if (env[v]) roots.push(v === 'LOCALAPPDATA' ? p.join(env[v], 'Programs', 'Git') : p.join(env[v], 'Git'));
  }
  const fromGit = firstExisting(roots.flatMap((r) => [p.join(r, 'bin', name), p.join(r, 'usr', 'bin', name)]));
  return fromGit ? { sh: fromGit, how: 'git-install', searched } : { sh: null, searched };
}

/**
 * PURE (t/2986). When the remote-branch report must stop, from the time left in the scheduled stage. The wrapper (scheduled/worktree-sweep.ps1)
 * sets SWEEP_BUDGET_SECONDS to the stage limit less WALK_HEADROOM_SECONDS, so the limit is that sum. REPORT_MARGIN_SECONDS covers the last
 * branch in flight, writing the record and exiting. Without the variable (a hand run) there is no deadline.
 */
export const WALK_HEADROOM_SECONDS = 300;
export const REPORT_MARGIN_SECONDS = 90;
export function reportDeadline(env, startedAt) {
  const budget = Number(env?.SWEEP_BUDGET_SECONDS);
  return Number.isFinite(budget) && budget > 0 ? startedAt + (budget + WALK_HEADROOM_SECONDS - REPORT_MARGIN_SECONDS) * 1000 : null;
}

const REMOTE_CURSOR_FILE = 'remote-cursor.json';
function readCursor(file) {
  if (!file || !existsSync(file)) return null;
  try {
    const after = JSON.parse(readFileSync(file, 'utf8')).after;
    return typeof after === 'string' && after ? after : null;
  } catch (err) {
    console.warn(`WARN run-worktree-sweep: could not read ${file} (${err.message}); the remote-branch report starts from the beginning.`);
    return null;
  }
}
function writeCursor(file, after) {
  if (!file) return;
  try { writeFileSync(file, JSON.stringify({ after })); } catch (err) {
    console.warn(`WARN run-worktree-sweep: could not write ${file} (${err.message}); the next remote-branch report repeats from the same place.`);
  }
}

export async function run({ reportOnly, currency = checkRunningCopy, gitFn = git, readLocal, sweep, findSh = resolveSh, now = new Date(), remotePass = null, env = process.env, clock = Date.now } = {}) {
  const deadline = reportDeadline(env, clock());
  const read = readLocal ?? ((p) => { try { return readFileSync(path.join(REPO_ROOT, p), 'utf8'); } catch { return null; } });
  // t/2986: the per-run log is written LINE BY LINE; before, it was written once at the end and a killed run left nothing.
  let logPath = null;
  let pending = [];
  let logFailed = false;
  const record = (l) => {
    pending.push(l);
    if (!logPath) return;
    try {
      appendFileSync(logPath, `${pending.join('\n')}\n`);
      pending = [];
    } catch (err) {
      if (!logFailed) console.warn(`WARN run-worktree-sweep: could not write the log file (${err.message}); this output is the only record, and a killed run shows only its "removing" lines.`);
      logFailed = true;
      logPath = null;
    }
  };
  const openLog = () => {
    try {
      const common = path.resolve(REPO_ROOT, gitFn(['rev-parse', '--git-common-dir']).trim());
      const dir = path.join(common, 'worktree-sweep');
      mkdirSync(dir, { recursive: true });
      logPath = path.join(dir, `${now.toISOString().slice(0, 10)}.log`);
    } catch (err) {
      console.warn(`WARN run-worktree-sweep: could not write the log file (${err.message}); this output is the only record, and a killed run shows only its "removing" lines.`);
    }
  };
  const log = (l) => { record(l); console.log(l); };

  // 1. Running-copy check (fail closed).
  const cur = currency({ entries: [SELF] });
  if (!cur?.ok) {
    console.error(currencyRefusalMessage(cur ?? { reason: 'no_result', detail: 'the check returned nothing' }));
    console.log(JSON.stringify({ ok: false, refused: cur?.reason ?? 'no_result' }));
    return 1;
  }
  let mainText = null;
  try { mainText = gitFn(['show', `${cur.mainSha}:${SWEEP_SCRIPT}`]); } catch { mainText = null; }
  const sc = scriptCurrency(read(SWEEP_SCRIPT), mainText);
  if (!sc.ok) {
    console.error(`run-worktree-sweep: refusing -- ${SWEEP_SCRIPT} ${sc.reason} vs origin/main ${cur.mainSha}. Nothing runs. Re-detach main-tools at origin/main and retry.`);
    console.log(JSON.stringify({ ok: false, refused: `script_${sc.reason}` }));
    return 1;
  }
  openLog();
  log(currencyOkLine(cur));
  log(`run-worktree-sweep: ${SWEEP_SCRIPT} matches origin/main ${cur.mainSha}`);

  // 2. The sweep.
  const mode = reportOnly ? 'report-only' : 'live';
  log(`run-worktree-sweep: mode=${mode} at ${now.toISOString()}`);
  let doSweep = sweep;
  if (!doSweep) {
    const found = findSh();
    if (!found.sh) {
      console.error([
        'run-worktree-sweep: the sweep did not run.',
        `  Goal: run ${SWEEP_SCRIPT} with sh.`,
        '  Problem: no sh was found, so nothing was swept and nothing was removed.',
        `  Location: looked for it at ${found.searched.length ? found.searched.join('; ') : '(PATH is empty)'}.`,
        '  Next steps: add Git for Windows\' bin folder (for example C:\\Program Files\\Git\\bin) to the PATH of the task that runs this, or install Git for Windows.',
      ].join('\n'));
      console.log(JSON.stringify({ ok: false, mode, failed: true, reason: 'sh_not_found' }));
      return 1;
    }
    if (found.how !== 'path') {
      const warn = `WARN run-worktree-sweep: sh is not on PATH; using Git for Windows' own at ${found.sh} (t/727). Add its folder to the task's PATH to stop this warning.`;
      record(warn);
      console.warn(warn);
    }
    doSweep = (onLine) => streamCommand(found.sh, [SWEEP_SCRIPT, ...(reportOnly ? ['--dry-run'] : [])], { cwd: REPO_ROOT, onLine });
  }
  let streamed = 0;
  // The "removing" line also goes to stdout AT ONCE: it does not depend on the log file, so the wrapper's captured output names the worktree
  // even when the log cannot be written and the run is killed (t/2986#8).
  const r = await doSweep((l) => { streamed++; record(l); if (/^sweep-landed-worktrees: removing /.test(l)) console.log(l); });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (!streamed) for (const l of text.split(/\r?\n/).filter(Boolean)) record(l);
  if (r.status !== 0 || r.error) {
    console.error(`run-worktree-sweep: the sweep did not run cleanly (status ${r.status}${r.error ? `, ${r.error.message}` : ''}).`);
    console.log(JSON.stringify({ ok: false, mode, failed: true }));
    return 1;
  }
  // t/727 (SO t/727#3): exit 0 is not enough. The script prints DONE_LINE only after walking every
  // worktree; without it (no gh, not a repo, a shell that ran nothing) the sweep did not happen.
  if (!text.split(/\r?\n/).includes(DONE_LINE)) {
    console.error([
      'run-worktree-sweep: the sweep did not complete.',
      `  Goal: run ${SWEEP_SCRIPT} over every worktree.`,
      `  Problem: it exited 0 without printing its completion line ("${DONE_LINE}"), so nothing can be said about what it did.`,
      `  Location: ${SWEEP_SCRIPT}; its output was: ${text.trim() ? text.trim().split(/\r?\n/).slice(-3).join(' | ') : '(empty)'}`,
      '  Next steps: run the script by hand from the repo root with --dry-run; check that gh is on PATH and signed in.',
    ].join('\n'));
    console.log(JSON.stringify({ ok: false, mode, failed: true, reason: 'sweep_incomplete' }));
    return 1;
  }
  const s = summarize(text);

  // 3. The walk's summary and result, BEFORE the remote-branch pass (t/2986): a run stopped during that pass still has them.
  const counted = `${mode}: ${reportOnly ? `${s.wouldRemove} would be removed` : `${s.removed} removed`}, ${s.warnings.length} WARN, ${s.skipped} skipped (${s.deferred} deferred)${logPath ? `; log ${logPath}` : ''}`;
  const result = { ok: true, mode, mainSha: cur.mainSha, removed: s.removed, wouldRemove: s.wouldRemove, skipped: s.skipped, deferred: s.deferred, warnings: s.warnings, log: logPath };
  for (const w of s.warnings) console.log(w);
  console.log(`run-worktree-sweep: ${counted}`);
  record(`run-worktree-sweep: ${counted}`);
  if (remotePass) console.log(JSON.stringify({ ...result, phase: 'walk' }));

  // 3b. The remote-branch pass (t/718, report only). A crash in it must never fail the sweep. Its lines are written as they are judged, and a
  // partial report leaves a cursor for the next run.
  let remote = null;
  const remoteWarnings = [];
  if (remotePass) {
    const cursorPath = logPath ? path.join(path.dirname(logPath), REMOTE_CURSOR_FILE) : null;
    const written = new Set();
    // A line the log did not take is printed instead (the wrapper captures stdout), and the cursor then stays where it was. A WARN is always
    // printed: the wrapper finds warnings in what it captures, not in the log file.
    const keep = (l) => { written.add(l); record(l); if (/^WARN /.test(l)) remoteWarnings.push(l); if (!logPath || /^WARN /.test(l)) console.log(l); };
    try {
      remote = await remotePass({ deadline, resumeAfter: readCursor(cursorPath), onLine: keep });
    } catch (err) {
      remote = { evaluated: false, lines: [], summary: `remote branches: could not evaluate (${String(err?.message ?? err).split('\n')[0].slice(0, 120)}); nothing listed as merged`, counts: null };
    }
    for (const l of remote.lines) if (!written.has(l)) keep(l);
    record(remote.summary);
    if (remote.evaluated && logPath) writeCursor(cursorPath, remote.cursor ?? null);
    else if (remote.evaluated) console.warn('WARN run-worktree-sweep: the log did not take every line, so the remote-branch cursor was not advanced; the next run repeats this stretch.');
    console.log(`run-worktree-sweep: ${remote.summary}`);
  }

  // 4. The last line: the whole result.
  console.log(JSON.stringify({ ...result, warnings: [...s.warnings, ...remoteWarnings], remoteBranches: remote ? { evaluated: remote.evaluated, ...(remote.partial ? { partial: true } : {}), ...(remote.counts ?? {}) } : null }));
  return 0;
}

/**
 * t/2986#14: resolves true only when "go" arrives on the stream. The scheduled wrapper starts this runner with --wait-for-go and writes it after
 * the process is in its job object, so nothing is spawned before containment is in place. End of input without "go" is false: nothing runs.
 */
export function waitForGo(stream = process.stdin) {
  return new Promise((resolve) => {
    let text = '';
    const done = (v) => { stream.removeAllListeners('data'); stream.removeAllListeners('end'); stream.removeAllListeners('error'); stream.pause?.(); resolve(v); };
    stream.on('data', (d) => { text += d; const nl = text.indexOf('\n'); if (nl >= 0) done(text.slice(0, nl).trim() === 'go'); });
    stream.on('end', () => done(text.trim() === 'go'));
    stream.on('error', () => done(false));
  });
}

/**
 * PURE. The CLI flags as run options. --report-only WINS over --delete-remote-merged (Security, #5689): report-only means nothing is
 * deleted, remote branches included; the combination is reported with a WARN line and runs as report-only.
 */
export function cliOptions(args) {
  const reportOnly = args.includes('--report-only');
  const deleteAsked = args.includes('--delete-remote-merged');
  const warn = reportOnly && deleteAsked
    ? 'WARN run-worktree-sweep: --delete-remote-merged ignored because --report-only is set (report-only deletes nothing, remote branches included).'
    : null;
  return { reportOnly, deleteMerged: deleteAsked && !reportOnly, warn };
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--report-only' && a !== '--delete-remote-merged' && a !== '--wait-for-go');
  if (unknown.length) { console.error('usage: node operations/devops/run-worktree-sweep.mjs [--report-only] [--delete-remote-merged]'); process.exit(1); }
  const opts = cliOptions(args);
  if (opts.warn) console.error(opts.warn);
  if (args.includes('--wait-for-go') && !(await waitForGo())) {
    console.error('run-worktree-sweep: not released (no "go" on stdin); the sweep did not run and nothing was removed.');
    process.exit(1);
  }
  run({ reportOnly: opts.reportOnly, remotePass: (o) => remoteBranchPass({ ...o, deleteMerged: opts.deleteMerged }) }).then((code) => process.exit(code), (err) => { console.error(err?.stack ?? err); process.exit(1); });
}
