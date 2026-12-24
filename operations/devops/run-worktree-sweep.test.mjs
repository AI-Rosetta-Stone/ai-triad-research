// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/9: run-worktree-sweep.mjs, the scheduled wrapper. Every refusal path runs NOTHING (Security p/278#9
// condition 4); --report-only passes --dry-run; the summary counts what the sweep printed.
// Run: node --test operations/devops/run-worktree-sweep.test.mjs

import { test, mock } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as runner from './run-worktree-sweep.mjs';
import * as report from './remote-branch-report.mjs';
// Namespace imports, so a source that lacks a newer export still loads and each test fails on its own behaviour.
const { run, summarize, scriptCurrency, resolveSh, SELF, DONE_LINE, cliOptions, streamCommand, reportDeadline, WALK_HEADROOM_SECONDS } = runner;
const { remoteBranchPass, runCommand } = report;

const CURRENT = () => ({ ok: true, reason: 'current', mainSha: 'abc123', paths: [SELF] });
const quiet = (fn) => async () => {
  const restore = [mock.method(console, 'log', () => {}), mock.method(console, 'error', () => {}), mock.method(console, 'warn', () => {})];
  try { await fn(); } finally { restore.forEach((m) => m.mock.restore()); }
};

test('summarize counts removals, would-removes, skips and keeps WARN lines', () => {
  const s = summarize([
    'sweep-landed-worktrees: removed /a (a, PR MERGED at its head)',
    'sweep-landed-worktrees: WOULD remove /b (b, PR MERGED at its head)',
    'sweep-landed-worktrees: skip /c (c): PR OPEN, not merged',
    'sweep-landed-worktrees: WARN /d (d) has merged (PR MERGED at its head) but is not clean: 1 modified/staged, 0 untracked.',
    'sweep-landed-worktrees: deleted local branch a',
  ].join('\n'));
  assert.deepEqual({ ...s, warnings: s.warnings.length }, { removed: 1, wouldRemove: 1, skipped: 1, deferred: 0, warnings: 1 });
  assert.equal(summarize('sweep-landed-worktrees: skip /e (e): deferred to the next run: 901 s of the 1200 s budget are used').deferred, 1);
});

test('scriptCurrency: equal (CRLF-insensitive) passes; different, missing on main, or unreadable refuses', () => {
  assert.equal(scriptCurrency('a\r\nb\n', 'a\nb\n').ok, true);
  assert.equal(scriptCurrency('a\n', 'b\n').reason, 'differs');
  assert.equal(scriptCurrency('a\n', null).reason, 'missing_on_main');
  assert.equal(scriptCurrency(null, 'a\n').reason, 'read_failed');
});

test('a failed running-copy check runs NOTHING and exits 1', quiet(async () => {
  let swept = false;
  const code = await run({ reportOnly: false, currency: () => ({ ok: false, reason: 'differs', detail: SELF }), sweep: () => { swept = true; return { status: 0 }; } });
  assert.equal(code, 1);
  assert.equal(swept, false);
}));

test('a sweep script that differs from origin/main runs NOTHING and exits 1', quiet(async () => {
  let swept = false;
  const code = await run({ reportOnly: false, currency: CURRENT, gitFn: () => 'main copy\n', readLocal: () => 'edited copy\n', sweep: () => { swept = true; return { status: 0 }; } });
  assert.equal(code, 1);
  assert.equal(swept, false);
}));

test('a sweep script git cannot read from origin/main runs NOTHING (fail closed)', quiet(async () => {
  let swept = false;
  const code = await run({ reportOnly: true, currency: CURRENT, gitFn: () => { throw new Error('fatal'); }, readLocal: () => 'x\n', sweep: () => { swept = true; return { status: 0 }; } });
  assert.equal(code, 1);
  assert.equal(swept, false);
}));

test('current copy: runs the sweep, exits 0, and a failed sweep exits 1', quiet(async () => {
  const gitFn = (args) => (args[0] === 'show' ? 'same\n' : '.git');
  let calls = 0;
  const ok = await run({ reportOnly: true, currency: CURRENT, gitFn, readLocal: () => 'same\n', sweep: () => { calls += 1; return { status: 0, stdout: `sweep-landed-worktrees: WOULD remove /b (b, PR MERGED at its head)\n${DONE_LINE}\n`, stderr: '' }; } });
  assert.equal(ok, 0);
  assert.equal(calls, 1);
  const bad = await run({ reportOnly: true, currency: CURRENT, gitFn, readLocal: () => 'same\n', sweep: () => ({ status: 2, stdout: '', stderr: 'boom' }) });
  assert.equal(bad, 1);
}));

test('t/727: a sweep that exits 0 without its completion line is NOT reported ok (SO t/727#3)', async () => {
  const gitFn = (args) => (args[0] === 'show' ? 'same\n' : '.git');
  const attempt = async (stdout, stderr = '') => {
    const logs = []; const errors = [];
    const restore = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'error', (l) => errors.push(String(l))), mock.method(console, 'warn', () => {})];
    try {
      const code = await run({ reportOnly: true, currency: CURRENT, gitFn, readLocal: () => 'same\n', sweep: () => ({ status: 0, stdout, stderr }) });
      return { code, last: JSON.parse(logs.at(-1)), errors: errors.join('\n') };
    } finally { restore.forEach((m) => m.mock.restore()); }
  };
  // A shell that ran nothing; the script's own early exit when gh is missing; a line that only resembles it.
  for (const [stdout, stderr] of [['', ''], ['', 'sweep-landed-worktrees: WARN gh not found; skipping sweep (no PR state available)\n'], ['sweep-landed-worktrees: done early\n', '']]) {
    const r = await attempt(stdout, stderr);
    assert.equal(r.code, 1, JSON.stringify([stdout, stderr]));
    assert.deepEqual({ ok: r.last.ok, failed: r.last.failed, reason: r.last.reason }, { ok: false, failed: true, reason: 'sweep_incomplete' });
    assert.match(r.errors, /did not complete/);
  }
  // The passing arm: nothing to do, but the walk finished.
  const clean = await attempt(`${DONE_LINE}\n`);
  assert.equal(clean.code, 0);
  assert.deepEqual({ ok: clean.last.ok, removed: clean.last.removed, wouldRemove: clean.last.wouldRemove }, { ok: true, removed: 0, wouldRemove: 0 });
});

test('t/727: the real sweep script ends with the completion line the wrapper requires', () => {
  const sh = readFileSync(new URL('./sweep-landed-worktrees.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(sh, new RegExp(`\\necho "${DONE_LINE}"\\nexit 0\\n?$`), 'the last two lines print DONE_LINE and exit 0');
  assert.equal(sh.split(`echo "${DONE_LINE}"`).length, 2, 'printed in exactly one place, so no early exit can print it');
});

test('resolveSh: a relative PATH entry is ignored (it would resolve against the repo root)', () => {
  const r = resolveSh({ platform: 'linux', env: { PATH: 'bin:.:/usr/bin' }, exists: (f) => f === 'bin/sh' || f === 'sh' || f === '/usr/bin/sh' });
  assert.deepEqual(r, { sh: '/usr/bin/sh', how: 'path', searched: ['/usr/bin/sh'] });
  const w = resolveSh({ platform: 'win32', env: { PATH: 'tools;C:\\Git\\bin' }, exists: () => true, gitExecPath: () => '' });
  assert.equal(w.sh, 'C:\\Git\\bin\\sh.exe');
});

// ── t/727: finding sh (the scheduled task's PATH has Git\cmd but not Git\bin) ─────────────────────
const GIT = 'C:\\Program Files\\Git';
const has = (...files) => (f) => files.includes(f);

test('resolveSh: sh on PATH is used as found, with no fallback', () => {
  const r = resolveSh({ platform: 'win32', env: { PATH: `C:\\Windows;${GIT}\\bin` }, exists: has(`${GIT}\\bin\\sh.exe`), gitExecPath: () => { throw new Error('must not be asked'); } });
  assert.deepEqual({ sh: r.sh, how: r.how }, { sh: `${GIT}\\bin\\sh.exe`, how: 'path' });
  const posix = resolveSh({ platform: 'linux', env: { PATH: '/usr/local/bin:/bin' }, exists: has('/bin/sh') });
  assert.deepEqual({ sh: posix.sh, how: posix.how }, { sh: '/bin/sh', how: 'path' });
});

test('resolveSh: the task\'s PATH (Git\\cmd only) falls back to Git for Windows\' own sh, from git --exec-path', () => {
  const r = resolveSh({ platform: 'win32', env: { PATH: `C:\\Windows;${GIT}\\cmd` }, exists: has(`${GIT}\\bin\\sh.exe`), gitExecPath: () => 'C:/Program Files/Git/mingw64/libexec/git-core\n' });
  assert.deepEqual({ sh: r.sh, how: r.how }, { sh: `${GIT}\\bin\\sh.exe`, how: 'git-install' });
  // git cannot say where it lives: the usual install folders are still tried.
  const viaEnv = resolveSh({ platform: 'win32', env: { PATH: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' }, exists: has(`${GIT}\\usr\\bin\\sh.exe`), gitExecPath: () => '' });
  assert.deepEqual({ sh: viaEnv.sh, how: viaEnv.how }, { sh: `${GIT}\\usr\\bin\\sh.exe`, how: 'git-install' });
});

test('resolveSh: no sh anywhere returns null and names every place it looked; it never guesses', () => {
  const r = resolveSh({ platform: 'win32', env: { PATH: `C:\\Windows;${GIT}\\cmd`, ProgramFiles: 'C:\\Program Files' }, exists: () => false, gitExecPath: () => 'C:/Program Files/Git/mingw64/libexec/git-core' });
  assert.equal(r.sh, null);
  for (const p of ['C:\\Windows\\sh.exe', `${GIT}\\cmd\\sh.exe`, `${GIT}\\bin\\sh.exe`, `${GIT}\\usr\\bin\\sh.exe`]) assert.ok(r.searched.includes(p), `searched ${p}`);
  const posix = resolveSh({ platform: 'linux', env: { PATH: '/opt/x' }, exists: () => false });
  assert.deepEqual(posix, { sh: null, searched: ['/opt/x/sh'] });
  assert.deepEqual(resolveSh({ platform: 'linux', env: {}, exists: () => false }), { sh: null, searched: [] });
});

test('run: with no sh the sweep is reported as NOT run (exit 1, an error naming where it looked), never as clean', async () => {
  const errors = []; const logs = [];
  const restore = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'error', (l) => errors.push(String(l))), mock.method(console, 'warn', () => {})];
  let code;
  try {
    code = await run({ reportOnly: true, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : '.git'), readLocal: () => 'same\n', findSh: () => ({ sh: null, searched: ['C:\\Windows\\sh.exe'] }) });
  } finally { restore.forEach((m) => m.mock.restore()); }
  assert.equal(code, 1);
  assert.match(errors.join('\n'), /Problem: no sh was found/);
  assert.match(errors.join('\n'), /C:\\Windows\\sh\.exe/);
  assert.match(errors.join('\n'), /Next steps:/);
  const last = JSON.parse(logs.at(-1));
  assert.deepEqual({ ok: last.ok, failed: last.failed, reason: last.reason }, { ok: false, failed: true, reason: 'sh_not_found' });
});

test('run: a fallback sh is used, and the WARN saying so is printed', async () => {
  const warns = [];
  const restore = [mock.method(console, 'log', () => {}), mock.method(console, 'error', () => {}), mock.method(console, 'warn', (l) => warns.push(String(l)))];
  let code;
  try {
    // node itself stands in for the found sh: it exists, and it fails on the .sh file, which is all this
    // test needs (the spawn used the path it was given, and the WARN was logged before it).
    code = await run({ reportOnly: true, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : '.git'), readLocal: () => 'same\n', findSh: () => ({ sh: process.execPath, how: 'git-install', searched: [] }) });
  } finally { restore.forEach((m) => m.mock.restore()); }
  assert.equal(code, 1, 'node cannot run the shell script, so the sweep is reported as failed');
  assert.ok(warns.some((w) => /sh is not on PATH; using Git for Windows' own at /.test(w) && w.includes(process.execPath)));
});

// ── t/718 step 1: the remote-branch pass (report only) ──

async function runWithRemote(remotePass) {
  const logs = [];
  const restore = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'error', () => {}), mock.method(console, 'warn', () => {})];
  let code;
  try {
    code = await run({
      reportOnly: true, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : '.git'), readLocal: () => 'same\n',
      sweep: () => ({ status: 0, stdout: `sweep-landed-worktrees: skip /c (c): PR OPEN, not merged\n${DONE_LINE}\n`, stderr: '' }), remotePass,
    });
  } finally { restore.forEach((m) => m.mock.restore()); }
  return { code, logs, json: JSON.parse(logs.filter((l) => l.startsWith('{')).pop()) };
}

test('t/718: the remote-branch pass summary is printed, its counts go in the JSON line, and it adds no WARN', async () => {
  const counts = { withoutPr: 3, ancestor: 1, patchEquivalent: 1, unmerged: 1, protected: 4 };
  const r = await runWithRemote(() => ({ evaluated: true, lines: ['remote-branch: ancestor feat/t1-a tip=aaaaaaaaa pushed=2026-11-26 ticket=t/1'], summary: 'remote branches: 3 without a PR; 1 ancestor, 1 patch-equivalent, 1 unmerged; 4 protected (report only, nothing deleted)', counts }));
  assert.equal(r.code, 0);
  assert.ok(r.logs.some((l) => l.startsWith('run-worktree-sweep: remote branches: 3 without a PR;')));
  assert.deepEqual(r.json.remoteBranches, { evaluated: true, ...counts });
  assert.deepEqual(r.json.warnings, [], 'the pass raises no WARN, so the wrapper does not ping daily');
});

test('t/718: a remote pass that cannot evaluate, or that throws, never fails the sweep and says so', async () => {
  const cannot = await runWithRemote(() => ({ evaluated: false, lines: [], summary: 'remote branches: could not evaluate (open PR list: rate limit); nothing listed as merged', counts: null }));
  assert.equal(cannot.code, 0);
  assert.equal(cannot.json.remoteBranches.evaluated, false);
  assert.ok(cannot.logs.some((l) => /could not evaluate \(open PR list: rate limit\)/.test(l)));
  const threw = await runWithRemote(() => { throw new Error('boom'); });
  assert.equal(threw.code, 0, 'a crash in the pass is not a sweep failure');
  assert.equal(threw.json.remoteBranches.evaluated, false);
  assert.ok(threw.logs.some((l) => /could not evaluate \(boom\)/.test(l)));
});

test('t/718: without a remotePass (a test run) nothing remote is read; the CLI wires the real pass', async () => {
  const none = await runWithRemote(null);
  assert.equal(none.json.remoteBranches, null);
  const src = readFileSync(new URL('./run-worktree-sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /const opts = cliOptions\(args\);/);
  assert.match(src, /run\(\{ reportOnly: opts\.reportOnly, remotePass: \(o\) => remoteBranchPass\(\{ \.\.\.o, deleteMerged: opts\.deleteMerged \}\) \}\)/);
  assert.match(src, /usage: node operations\/devops\/run-worktree-sweep\.mjs \[--report-only\] \[--delete-remote-merged\]/);
});

test('#5689 Security: --report-only wins over --delete-remote-merged (nothing deleted, a WARN says so)', () => {
  assert.deepEqual(cliOptions([]), { reportOnly: false, deleteMerged: false, warn: null });
  assert.deepEqual(cliOptions(['--report-only']), { reportOnly: true, deleteMerged: false, warn: null });
  assert.deepEqual(cliOptions(['--delete-remote-merged']), { reportOnly: false, deleteMerged: true, warn: null });
  for (const args of [['--report-only', '--delete-remote-merged'], ['--delete-remote-merged', '--report-only']]) {
    const o = cliOptions(args);
    assert.equal(o.reportOnly, true);
    assert.equal(o.deleteMerged, false, `${args.join(' ')}: must not delete`);
    assert.match(o.warn, /^WARN run-worktree-sweep: --delete-remote-merged ignored because --report-only is set/);
  }
});

test('t/2986: streamCommand hands over each line while the command is still running', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stream-'));
  const seen = path.join(dir, 'seen');
  // the child exits 0 only if the parent reacted to its first line while it was still alive
  const script = path.join(dir, 'child.mjs');
  writeFileSync(script, `import { existsSync } from 'node:fs';
console.log('first');
const t = setInterval(() => { if (existsSync(${JSON.stringify(seen)})) { clearInterval(t); process.stdout.write('last-no-newline'); } }, 20);
setTimeout(() => process.exit(3), 10000).unref();`);
  const lines = [];
  const r = await streamCommand(process.execPath, [script], { onLine: (l) => { lines.push(l); if (l === 'first') writeFileSync(seen, ''); } });
  assert.equal(r.status, 0);
  assert.deepEqual(lines, ['first', 'last-no-newline']);
});

test('t/2986: run() has each sweep line in the log file before the sweep ends', quiet(async () => {
  const common = mkdtempSync(path.join(os.tmpdir(), 'sweeplog-'));
  const now = new Date('2026-12-23T09:30:00Z');
  const file = path.join(common, 'worktree-sweep', '2026-12-23.log');
  let during = '';
  const sweep = async (onLine) => {
    onLine('sweep-landed-worktrees: removing /a (a)');
    during = readFileSync(file, 'utf8');
    return { status: null, stdout: '', stderr: '' };
  };
  const code = await run({ reportOnly: false, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : common), readLocal: () => 'same\n', sweep, now });
  assert.equal(code, 1);
  assert.match(during, /removing \/a \(a\)/);
}));

test('waitForGo releases only on "go" (t/2986#14): end of input, other text and an error all leave the sweep unstarted', async () => {
  const { waitForGo } = await import('./run-worktree-sweep.mjs');
  const { PassThrough } = await import('node:stream');
  const feed = (write) => { const s = new PassThrough(); const r = waitForGo(s); write(s); return r; };
  assert.equal(await feed((s) => s.write('go\n')), true);
  assert.equal(await feed((s) => s.end('go')), true);
  assert.equal(await feed((s) => s.end()), false);
  assert.equal(await feed((s) => s.end('stop\n')), false);
  assert.equal(await feed((s) => s.destroy(new Error('broken pipe'))), false);
});

test('with --wait-for-go and no "go", the CLI exits 1 before it does anything (t/2986#14)', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./run-worktree-sweep.mjs', import.meta.url)), '--wait-for-go', '--report-only'], { input: '', encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not released/);
  assert.equal(r.stdout, '');
});

// ── t/2986: the walk's result comes first, the report is bounded by the stage and leaves a cursor ──
test('t/2986: the deadline is the stage limit (walk budget + 300 s) less the margin; no budget, no deadline', () => {
  assert.equal(reportDeadline({ SWEEP_BUDGET_SECONDS: '1200' }, 1000), 1000 + 1410 * 1000);
  assert.equal(reportDeadline({}, 1000), null);
  assert.equal(reportDeadline({ SWEEP_BUDGET_SECONDS: 'x' }, 1000), null);
});

test('t/2986: the wrapper still sets the walk budget to the stage limit less the headroom the runner adds back', () => {
  const ps = readFileSync(new URL('./scheduled/worktree-sweep.ps1', import.meta.url), 'utf8');
  assert.ok(ps.includes(`$env:SWEEP_BUDGET_SECONDS = [string][Math]::Min(1200, $TimeoutSeconds - ${WALK_HEADROOM_SECONDS})`));
  assert.ok(ps.includes('$script:NodeBudgetSeconds = 1500'));   // Min(1200, ...) does not cut the budget below limit - headroom
});

async function runBounded({ remotePass, dir }) {
  const logs = [];
  const restore = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'error', () => {}), mock.method(console, 'warn', () => {})];
  let code;
  try {
    code = await run({
      reportOnly: false, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : dir), readLocal: () => 'same\n',
      env: { SWEEP_BUDGET_SECONDS: '1200' }, clock: () => 5000,
      sweep: () => ({ status: 0, stdout: `sweep-landed-worktrees: removed /a (a, PR MERGED at its head)\n${DONE_LINE}\n`, stderr: '' }), remotePass,
    });
  } finally { restore.forEach((m) => m.mock.restore()); }
  return { code, logs };
}

test('t/2986: the removal summary and result are printed before the report, and the report gets the deadline, the cursor and a line writer', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rws-cursor-'));
  const given = [];
  let printedBefore = null;
  const logsSoFar = [];
  const pass = (cursor) => (o) => {
    given.push({ deadline: o.deadline, resumeAfter: o.resumeAfter });
    printedBefore = logsSoFar.length;
    o.onLine('remote-branch: ancestor feat/t1-a');
    return { evaluated: true, partial: cursor !== null, cursor, lines: ['remote-branch: ancestor feat/t1-a'], summary: 'remote branches: partial: 1 of 2', counts: {} };
  };
  const first = await runBounded({ remotePass: pass('feat/t1-a'), dir });
  assert.equal(first.code, 0);
  const walk = first.logs.findIndex((l) => l.startsWith('{') && JSON.parse(l).phase === 'walk');
  const report = first.logs.findIndex((l) => l.startsWith('run-worktree-sweep: remote branches: partial'));
  assert.ok(walk >= 0 && walk < report);
  assert.match(first.logs.slice(0, report).join('\n'), /run-worktree-sweep: live: 1 removed/);
  assert.equal(JSON.parse(first.logs.at(-1)).remoteBranches.partial, true);
  await runBounded({ remotePass: pass(null), dir });
  await runBounded({ remotePass: pass(null), dir });
  assert.deepEqual(given.map((g) => g.resumeAfter), [null, 'feat/t1-a', null]);
  assert.equal(given[0].deadline, 5000 + 1410 * 1000);
  const logFile = path.join(dir, 'worktree-sweep', readdirSync(path.join(dir, 'worktree-sweep')).find((f) => f.endsWith('.log')));
  assert.equal(readFileSync(logFile, 'utf8').split('\n').filter((l) => l === 'remote-branch: ancestor feat/t1-a').length, 3);   // once per run, not twice
});

// ── t/2986: the runner and the real report together, over external git and gh processes that are slow or hang (DevOps Lead on #8496) ──
// The stub is a real program: it answers the pass's git and gh calls, sleeps where told, and on `hang` starts a child that holds its pipes.
const STUB = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const [cfgFile, ...args] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
appendFileSync(cfgFile + '.calls', args[0] + '\\n');
const sha = (n) => n.at(-1).repeat(40);
const name = args[0] === 'cherry' ? cfg.names.find((n) => sha(n) === args[2]) : null;
const key = name ?? args[0];
if (cfg.hang === key) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  writeFileSync(cfgFile + '.pids', JSON.stringify([process.pid, child.pid]));
  setInterval(() => {}, 1000);
} else {
  await new Promise((r) => setTimeout(r, cfg.delayMs && name ? cfg.delayMs : 0));
  if (args[0] === 'for-each-ref') console.log(cfg.names.map((n) => 'refs/remotes/origin/' + n + '\\t' + sha(n) + '\\t2026-12-01T00:00:00Z').join('\\n'));
  if (args[0] === 'cherry') console.log('+ 1');
  process.exit(args[0] === 'merge-base' ? 1 : 0);
}
`;
const BRANCHES = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `feat/x-${x}`);
function stubWorld(cfg) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rws-stub-'));
  const stub = path.join(dir, 'stub.mjs');
  const cfgFile = path.join(dir, 'cfg.json');
  writeFileSync(stub, STUB);
  const set = (c) => writeFileSync(cfgFile, JSON.stringify({ names: BRANCHES, ...c }));
  set(cfg);
  const external = (args, o) => runCommand(process.execPath, [stub, cfgFile, ...args], o);
  const calls = () => (existsSync(`${cfgFile}.calls`) ? readFileSync(`${cfgFile}.calls`, 'utf8').split('\n').filter(Boolean) : []);
  const pids = () => JSON.parse(readFileSync(`${cfgFile}.pids`, 'utf8'));
  return { dir, set, external, calls, pids };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const logOf = (dir) => path.join(dir, 'worktree-sweep', `${NOW.toISOString().slice(0, 10)}.log`);
const NOW = new Date('2026-12-24T09:30:00Z');

/** The real runner and the real report, with `leftMs` to go before the report's deadline. */
async function boundedRun(world, { leftMs, branchCallMs, kill, hook = () => {} }) {
  const logs = [];
  const restore = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'error', () => {}), mock.method(console, 'warn', () => {})];
  const started = Date.now();
  let code;
  try {
    code = await run({
      reportOnly: false, currency: CURRENT, gitFn: (args) => (args[0] === 'show' ? 'same\n' : world.dir), readLocal: () => 'same\n', now: NOW,
      sweep: () => ({ status: 0, stdout: `${DONE_LINE}\n`, stderr: '' }),
      // the runner's own formula, run backwards: a budget of 10 s is a stage of 310 s, whose report deadline is 220 s after its start
      env: { SWEEP_BUDGET_SECONDS: '10' }, clock: () => Date.now() - 220_000 + leftMs,
      remotePass: (o) => remoteBranchPass({ ...o, gitFn: (args, opts) => { hook(args); return world.external(args, kill ? { ...opts, kill, closeWaitMs: 1000 } : opts); }, ghFn: (args, opts) => world.external(['gh', ...args], opts), repoSlug: 'o/r', fetch: true, branchCallMs }),
    });
  } finally { restore.forEach((m) => m.mock.restore()); }
  const cursorFile = path.join(world.dir, 'worktree-sweep', 'remote-cursor.json');
  return { code, logs, ms: Date.now() - started, result: JSON.parse(logs.at(-1)), cursor: existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, 'utf8')).after : undefined };
}
const judgedIn = (logs) => logs.filter((l) => l.startsWith('remote-branch: ')).map((l) => /(feat\/x-\w)/.exec(l)[1]);
const recorded = (dir) => readFileSync(logOf(dir), 'utf8').split('\n').filter((l) => l.startsWith('remote-branch: ')).map((l) => /(feat\/x-\w)/.exec(l)[1]);

test('t/2986 real processes: slow git stops at the deadline as partial, then the next run resumes over a changed branch list', async () => {
  const world = stubWorld({ delayMs: 900 });
  const first = await boundedRun(world, { leftMs: 5000 });
  assert.equal(first.code, 0);
  assert.equal(first.result.remoteBranches.partial, true);
  assert.ok(first.ms < 8000, `${first.ms} ms`);
  const done = recorded(world.dir);
  assert.ok(done.length >= 1 && done.length < BRANCHES.length, done.join());
  assert.equal(first.cursor, done.at(-1));
  world.set({ names: BRANCHES.filter((n) => n !== first.cursor) });
  const second = await boundedRun(world, { leftMs: 60_000 });
  assert.equal(second.cursor, null);
  const next = recorded(world.dir).slice(done.length);
  assert.equal(next[0], BRANCHES[BRANCHES.indexOf(first.cursor) + 1]);
  assert.equal(next.length, BRANCHES.length - 1);
});

test('t/2986 real processes: a hung git is killed with its child at the deadline, and the run still ends with its record', async () => {
  const world = stubWorld({ hang: 'feat/x-b' });
  const r = await boundedRun(world, { leftMs: 4000 });
  assert.equal(r.code, 0);
  assert.ok(r.ms < 9000, `${r.ms} ms`);
  assert.deepEqual(recorded(world.dir), ['feat/x-a']);
  assert.equal(r.cursor, 'feat/x-a');
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(world.pids().map(alive), [false, false]);
});

test('t/2986 real processes: one branch over its own limit is said and passed, not stalled on', async () => {
  const world = stubWorld({ hang: 'feat/x-b' });
  const r = await boundedRun(world, { leftMs: 60_000, branchCallMs: 1500 });
  assert.match(readFileSync(logOf(world.dir), 'utf8'), /WARN remote-branch: not judged: feat\/x-b .*timed out/);
  assert.equal(recorded(world.dir).length, BRANCHES.length - 1);
  assert.equal(r.cursor, null);
  // the run is not reported as whole, and the wrapper sees the warning in what it captures (its own test for a WARN line)
  assert.match(r.logs.join('\n'), /remote branches: incomplete: 1 not judged \(git timed out\); 5 without a PR/);
  assert.equal(r.logs.filter((l) => /^(\S+: WARN\b|WARN\b)/.test(l) && l.includes('feat/x-b')).length, 1);
  assert.equal(r.result.remoteBranches.notJudged, 1);
  assert.equal(r.result.warnings.length, 1);
});

// A kill is claimed only when it happened (review 6494871405). `orphan`: the command exits and leaves a child holding its pipes.
for (const [name, orphan, kill] of [
  ['the tree kill fails and a child survives', false, (child) => { child.kill('SIGKILL'); return false; }],
  ['the command already exited and left a child holding its pipes', true, undefined],
]) {
  test(`t/2986 real processes: ${name}`, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'rws-orphan-'));
    const pidFile = path.join(dir, 'pid');
    const script = path.join(dir, 'parent.mjs');
    writeFileSync(script, `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
child.unref();
${orphan ? 'process.exit(0);' : 'setInterval(() => {}, 1000);'}
`);
    const warn = mock.method(console, 'warn', () => {});
    let error;
    try { await runCommand(process.execPath, [script], { timeoutMs: 2000, closeWaitMs: 1000, ...(kill ? { kill } : {}) }); } catch (err) { error = err; } finally { warn.mock.restore(); }
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((done) => setTimeout(done, 300));
    const survived = alive(pid);
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    assert.equal(error.timedOut, true);
    // Whatever the platform managed, the claim matches what happened.
    if (survived) assert.equal(error.unconfirmed, true);
    if (!error.unconfirmed) assert.equal(survived, false);
    if (process.platform === 'win32' || kill) assert.match(error.message, /NOT verified/);
  });
}

test('t/2986 real processes: an unverified kill stops the report, warns the wrapper and starts nothing more', async () => {
  const world = stubWorld({ hang: 'feat/x-b' });
  const survivor = (child) => { child.kill('SIGKILL'); return false; };
  const r = await boundedRun(world, { leftMs: 60_000, branchCallMs: 1500, kill: survivor });
  const callsAtEnd = world.calls().length;
  for (const pid of world.pids()) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  assert.equal(r.code, 0);
  assert.ok(r.logs.some((l) => /^WARN remote-branch: not judged: feat\/x-b .*NOT verified/.test(l)));
  assert.equal(r.result.remoteBranches.partial, true);
  assert.equal(r.cursor, 'feat/x-b');   // over its own limit, so passed
  assert.equal(world.calls().filter((c) => c === 'cherry').length, 2);
  assert.equal(world.calls().length, callsAtEnd);
});

test('t/2986 real processes: a hung fetch, and a hung PR list, end by the deadline as could not evaluate', async () => {
  for (const hang of ['fetch', 'gh']) {
    const world = stubWorld({ hang });
    const r = await boundedRun(world, { leftMs: 3000 });
    assert.equal(r.code, 0);
    assert.ok(r.ms < 8000, `${hang}: ${r.ms} ms`);
    assert.equal(r.result.remoteBranches.evaluated, false);
    assert.match(r.logs.join('\n'), /could not evaluate \(.*timed out/);
    assert.equal(r.cursor, undefined);
  }
});

test('t/2986 real processes: with the budget already spent, no git or gh is started', async () => {
  const world = stubWorld({});
  const r = await boundedRun(world, { leftMs: -1 });
  assert.deepEqual(world.calls(), []);
  assert.match(r.logs.join('\n'), /partial: no time left/);
  assert.equal(r.cursor, undefined);
});

test('t/2986: a log that stops taking writes mid-report prints the remaining lines, keeps the cursor, and the next run repeats them', async () => {
  const world = stubWorld({ delayMs: 900 });
  await boundedRun(world, { leftMs: 4000 });
  const before = JSON.parse(readFileSync(path.join(world.dir, 'worktree-sweep', 'remote-cursor.json'), 'utf8')).after;
  let cherries = 0;
  world.set({});
  const broken = await boundedRun(world, { leftMs: 60_000, hook: (args) => { if (args[0] === 'cherry' && ++cherries === 3) { rmSync(logOf(world.dir)); mkdirSync(logOf(world.dir)); } } });
  assert.equal(broken.code, 0);
  assert.equal(broken.cursor, before);
  assert.equal(judgedIn(broken.logs).length, BRANCHES.length - 2);   // the two written before the failure are in the log, the rest are printed
  rmSync(logOf(world.dir), { recursive: true });
  await boundedRun(world, { leftMs: 60_000 });
  assert.equal(recorded(world.dir)[0], BRANCHES[BRANCHES.indexOf(before) + 1]);
});

test('t/2986: an unverified kill AT the deadline warns and does not move past that branch', async () => {
  const lines = [];
  const unverified = () => { throw Object.assign(new Error('timed out after 5 s, the end of its processes was NOT verified: git cherry'), { timedOut: true, unconfirmed: true }); };
  const r = await remoteBranchPass({
    gitFn: (args) => {
      if (args[0] === 'for-each-ref') return BRANCHES.map((n) => `refs/remotes/origin/${n}\t${n.at(-1).repeat(40)}\t2026-12-01T00:00:00Z`).join('\n');
      if (args[0] === 'cherry' && args[2] === 'b'.repeat(40)) return unverified();
      if (args[0] === 'merge-base') throw Object.assign(new Error('no'), { status: 1 });
      return args[0] === 'cherry' ? '+ 1' : '';
    },
    ghFn: () => '', repoSlug: 'o/r', fetch: false, deadline: 5000, clock: () => 0, branchCallMs: 60_000, onLine: (l) => lines.push(l),
  });
  assert.equal(r.partial, true);
  assert.equal(r.cursor, 'feat/x-a');
  assert.match(lines.at(-1), /^WARN remote-branch: not judged: feat\/x-b .*NOT verified/);
  assert.equal(r.counts.notJudged, 1);
});
