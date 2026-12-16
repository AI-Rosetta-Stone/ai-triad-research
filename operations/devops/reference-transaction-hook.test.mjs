// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1903: .githooks/reference-transaction. Every case runs real git from a node script (the process kind the text
// guard cannot see) in a scratch repo whose core.hooksPath holds a copy of the hook.
// Run: node --test operations/devops/reference-transaction-hook.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(here, '..', '..', '.githooks', 'reference-transaction');
const haveGit = spawnSync('git', ['--version']).status === 0;
// The caller lookup walks the WINDOWS process chain (ps -W, then PowerShell). Elsewhere (the Linux CI runner) neither exists: the hook
// then logs parent='?' and parent_cmd='?' by design, so the tests assert the names on Windows and the safe fallback elsewhere.
const WINDOWS = process.platform === 'win32';
function assertCallerNamed(l) {
  if (WINDOWS) {
    assert.match(l, /\tparent=[^\t]*node[^\t]*\t/i, `the caller (node) is named: ${l}`);
    assert.match(l, /\tparent_cmd=[^\t]*caller-script\.mjs/, `the caller's command line is logged: ${l}`);
  } else {
    assert.match(l, /\tparent=\?\t/, `no Windows chain here: parent is '?': ${l}`);
    assert.match(l, /\tparent_cmd=\?$/, `no Windows chain here: parent_cmd is '?': ${l}`);
  }
}
const opts = { skip: !haveGit && 'git not available' };

const run = (cwd, args, env = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '', ...env } });
const ok = (cwd, args, env) => { const r = run(cwd, args, env); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

function setup() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'reftx-'));
  const repo = path.join(tmp, 'shared');
  const wt = path.join(tmp, 'wt');
  mkdirSync(repo);
  ok(repo, ['init', '-q', '-b', 'main']);
  ok(repo, ['config', 'user.email', 't@t']);
  ok(repo, ['config', 'user.name', 't']);
  // Two commits and a side branch, made BEFORE the hook is installed.
  ok(repo, ['commit', '-q', '--allow-empty', '-m', 'one']);
  ok(repo, ['commit', '-q', '--allow-empty', '-m', 'two']);
  ok(repo, ['branch', 'side', 'HEAD~1']);
  ok(repo, ['switch', '-q', '-c', 'ahead']);
  ok(repo, ['commit', '-q', '--allow-empty', '-m', 'three']);
  ok(repo, ['switch', '-q', 'main']);
  const hooks = path.join(tmp, 'hooks');
  mkdirSync(hooks);
  copyFileSync(HOOK, path.join(hooks, 'reference-transaction'));
  copyFileSync(path.join(path.dirname(HOOK), 'read-workflow-mode.sh'), path.join(hooks, 'read-workflow-mode.sh'));
  chmodSync(path.join(hooks, 'reference-transaction'), 0o755);
  // t/2115: the hook finds the shared redactor at <hooks dir>/../operations/devops/redact-secrets.mjs (in the real repo: .githooks/ and operations/devops/)
  mkdirSync(path.join(tmp, 'operations', 'devops'), { recursive: true });
  copyFileSync(path.join(path.dirname(HOOK), '..', 'operations', 'devops', 'redact-secrets.mjs'), path.join(tmp, 'operations', 'devops', 'redact-secrets.mjs'));
  ok(repo, ['config', 'core.hooksPath', hooks.replace(/\\/g, '/')]);
  ok(repo, ['worktree', 'add', '-q', '-b', 'feat', wt]);
  return { tmp, repo, wt, log: path.join(repo, '.git', 'shared-checkout-guard.log'), head: ok(repo, ['rev-parse', 'main']) };
}

test('the shared checkout: reset --hard, switch, checkout, pull, merge, rebase and branch -f are refused from a script, and main does not move', opts, () => {
  const s = setup();
  for (const args of [['reset', '--hard', 'HEAD~1'], ['reset', '--soft', 'HEAD~1'], ['switch', '-c', 'x'], ['checkout', 'side'], ['checkout', '--detach'], ['merge', '--ff-only', 'ahead'],
    ['rebase', 'ahead'], ['branch', '-f', 'main', 'side'], ['pull', '--ff-only', '.', 'ahead'], ['commit', '--allow-empty', '-m', 'direct']]) {
    const r = run(s.repo, args);
    assert.notEqual(r.status, 0, `git ${args.join(' ')} should be refused`);
    assert.match(r.stderr, /BLOCKED \(t\/1903|cannot force update the branch/, args.join(' '));  // git itself also refuses branch -f on the checked-out branch
  }
  assert.equal(ok(s.repo, ['rev-parse', 'main']), s.head, 'main did not move');
  assert.equal(ok(s.repo, ['symbolic-ref', '--short', 'HEAD']), 'main', 'HEAD did not move');
  const log = readFileSync(s.log, 'utf8');
  assert.match(log, /\tclass=ref-update\tref=/);
});

test('the approved tool path: with AITRIAD_SHARED_CHECKOUT_FF=1 a fast-forward of main succeeds', opts, () => {
  const s = setup();
  ok(s.repo, ['reset', '--hard', 'side'], { AITRIAD_SHARED_CHECKOUT_FF: '1' });         // step back (the token allows any update)
  const behind = ok(s.repo, ['rev-parse', 'main']);
  assert.notEqual(behind, s.head);
  ok(s.repo, ['merge', '--ff-only', s.head], { AITRIAD_SHARED_CHECKOUT_FF: '1' });
  assert.equal(ok(s.repo, ['rev-parse', 'main']), s.head);
  assert.notEqual(run(s.repo, ['reset', '--hard', 'HEAD~1']).status, 0, 'the token is per-process: without it the next reset is refused again');
});

test('other refs in the shared checkout are untouched: a new branch, a tag, a side-branch update and a fetch pass', opts, () => {
  const s = setup();
  ok(s.repo, ['branch', 'other']);
  ok(s.repo, ['tag', 'v1']);
  ok(s.repo, ['branch', '-f', 'side', 'main']);
  ok(s.repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
  ok(s.repo, ['stash', 'list']);
});

test('a linked worktree is NOT affected: its commits, reset --hard, switch and branch updates pass, and the shared main stays put', opts, () => {
  const s = setup();
  ok(s.wt, ['commit', '-q', '--allow-empty', '-m', 'in worktree']);
  ok(s.wt, ['reset', '--hard', 'HEAD~1']);
  ok(s.wt, ['switch', '-q', '-c', 'feat2']);
  ok(s.wt, ['switch', '-q', 'feat']);
  ok(s.wt, ['checkout', '-q', '--detach', 'main']);
  assert.equal(ok(s.repo, ['rev-parse', 'main']), s.head);
  assert.equal(existsSync(s.log) ? readFileSync(s.log, 'utf8') : '', '', 'no refusal was logged for worktree work');
});

test('TL review of 1439185ef (1): when the git dirs cannot be resolved, a HEAD or main update is REFUSED, and an unrelated ref is not judged', opts, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'reftx-none-'));
  const env = { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '', GIT_DIR: path.join(tmp, 'nope') };
  for (const ref of ['HEAD', 'refs/heads/main']) {
    const r = spawnSync('sh', [HOOK, 'prepared'], { cwd: tmp, input: `${'a'.repeat(40)} ${'b'.repeat(40)} ${ref}\n`, encoding: 'utf8', env });
    assert.equal(r.status, 1, ref);
    assert.match(r.stderr, /could not resolve the git dirs/);
  }
  const other = spawnSync('sh', [HOOK, 'prepared'], { cwd: tmp, input: '0 1 refs/heads/feat\n', encoding: 'utf8', env });
  assert.equal(other.status, 0, 'a transaction that touches neither HEAD nor main is never judged');
  const withToken = spawnSync('sh', [HOOK, 'prepared'], { cwd: tmp, input: '0 1 HEAD\n', encoding: 'utf8', env: { ...env, AITRIAD_SHARED_CHECKOUT_FF: '1' } });
  assert.equal(withToken.status, 0);
});

test('TL review of 1439185ef (2): refs/heads/main is shared, so a LINKED worktree cannot move it either (HEAD stays per worktree)', opts, () => {
  const s = setup();
  for (const args of [['branch', '-f', 'main', 'ahead'], ['update-ref', 'refs/heads/main', 'ahead'], ['push', '.', 'ahead:main']]) {
    const r = run(s.wt, args);
    assert.notEqual(r.status, 0, `git ${args.join(' ')} from a worktree should be refused`);
  }
  assert.equal(ok(s.repo, ['rev-parse', 'main']), s.head, 'main did not move');
  assert.match(readFileSync(s.log, 'utf8'), /ref=refs\/heads\/main/);
  ok(s.wt, ['update-ref', 'refs/heads/main', 'ahead'], { AITRIAD_SHARED_CHECKOUT_FF: '1' });
  assert.notEqual(ok(s.repo, ['rev-parse', 'main']), s.head, 'with the token it moves');
});

test('TL review of e5f5a1263 (a): ref maintenance sends old == new lines, which are not a move: pack-refs --all and gc pass in the shared repo and in a worktree, main unmoved', opts, () => {
  const s = setup();
  for (const cwd of [s.repo, s.wt]) {
    ok(cwd, ['pack-refs', '--all']);
    ok(cwd, ['gc', '--quiet']);
    ok(cwd, ['reflog', 'expire', '--expire=now', '--all']);
  }
  assert.equal(ok(s.repo, ['rev-parse', 'main']), s.head, 'main did not move');
  const env = { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '' };
  const same = spawnSync('sh', [HOOK, 'prepared'], { cwd: s.repo, input: `${s.head} ${s.head} refs/heads/main\n${s.head} ${s.head} HEAD\n`, encoding: 'utf8', env });
  assert.equal(same.status, 0, 'old == new lines pass');
  const moved = spawnSync('sh', [HOOK, 'prepared'], { cwd: s.repo, input: `${s.head} ${'1'.repeat(40)} refs/heads/main\n`, encoding: 'utf8', env });
  assert.equal(moved.status, 1, 'a real move still refuses');
  assert.match(moved.stderr, /To update the shared checkout yourself: node operations\/devops\/shared-checkout-ff\.mjs/);
});

test('CI #6751: the first commit of a new repository (a CREATION of main) passes, so scratch repos that copy .githooks still work', opts, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'reftx-new-'));
  const hooks = path.join(tmp, 'hooks');
  mkdirSync(hooks);
  copyFileSync(HOOK, path.join(hooks, 'reference-transaction'));
  copyFileSync(path.join(path.dirname(HOOK), 'read-workflow-mode.sh'), path.join(hooks, 'read-workflow-mode.sh'));
  const repo = path.join(tmp, 'r');
  mkdirSync(repo);
  ok(repo, ['init', '-q', '-b', 'main']);
  ok(repo, ['config', 'user.email', 't@t']);
  ok(repo, ['config', 'user.name', 't']);
  ok(repo, ['config', 'core.hooksPath', hooks.replace(/\\/g, '/')]);
  ok(repo, ['commit', '-q', '--allow-empty', '-m', 'first']);
  ok(repo, ['worktree', 'add', '-q', '--detach', path.join(tmp, 'w'), 'HEAD']);
  assert.notEqual(run(repo, ['commit', '-q', '--allow-empty', '-m', 'second']).status, 0, 'the second commit on main is a move: refused');
});

test('CI #6751: workflow mode `direct` (.orca/workflow-mode line 1, t/3638) lets people commit on the shared main; worktree mode and a missing file refuse', opts, () => {
  const s = setup();
  mkdirSync(path.join(s.repo, '.orca'));
  const mode = path.join(s.repo, '.orca', 'workflow-mode');
  writeFileSync(mode, 'worktree\n');
  assert.notEqual(run(s.repo, ['commit', '-q', '--allow-empty', '-m', 'x']).status, 0, 'worktree mode refuses');
  writeFileSync(mode, 'banana\n');
  assert.notEqual(run(s.repo, ['commit', '-q', '--allow-empty', '-m', 'x']).status, 0, 'garbage refuses');
  writeFileSync(mode, 'direct\n');
  ok(s.repo, ['commit', '-q', '--allow-empty', '-m', 'direct mode commit']);
  assert.notEqual(ok(s.repo, ['rev-parse', 'main']), s.head, 'direct mode: main moved');
  // TL review of 769acdb4f: direct means commits, not rewinds or sideways moves.
  const afterCommit = ok(s.repo, ['rev-parse', 'main']);
  assert.notEqual(run(s.repo, ['reset', '--hard', 'HEAD~1']).status, 0, 'direct mode: reset --hard HEAD~1 is refused');
  assert.notEqual(run(s.repo, ['reset', '--soft', 'HEAD~1']).status, 0, 'direct mode: reset --soft HEAD~1 is refused');
  assert.notEqual(run(s.repo, ['update-ref', 'refs/heads/main', 'side']).status, 0, 'direct mode: a sideways move is refused');
  assert.equal(ok(s.repo, ['rev-parse', 'main']), afterCommit, 'main is where the commit left it');
  ok(s.repo, ['commit', '-q', '--allow-empty', '-m', 'forward again']);                                   // a forward move still passes
  assert.notEqual(ok(s.repo, ['rev-parse', 'main']), afterCommit);
});

test('t/557 (TL p/7#695): a refusal with INTERWEAVE_COLLABORATOR unset logs the OS user and the caller process; with it set, only the id; never the environment', opts, () => {
  const s = setup();
  const SECRET = 'sk-test-DO-NOT-LOG-12345';
  const runner = path.join(s.tmp, 'caller-script.mjs');
  writeFileSync(runner, `import { spawnSync } from 'node:child_process'; spawnSync('git', ['reset', '--soft', 'HEAD~1'], { cwd: ${JSON.stringify(s.repo)}, env: process.env })\n`);
  const env = { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '', SECRET_TOKEN: SECRET };
  delete env.INTERWEAVE_COLLABORATOR;
  spawnSync(process.execPath, [runner], { env });
  const lines = readFileSync(s.log, 'utf8').trim().split('\n');
  const l = lines[lines.length - 1];
  assert.match(l, /\tcollaborator=unknown\t/);
  assert.match(l, /\tos_user=[^\t]+\t/, l);
  assertCallerNamed(l);
  assert.ok(!l.includes(SECRET) && !/SECRET_TOKEN/.test(l), 'no environment in the log');
  assert.ok(l.split('\t').pop().length < 400);
  spawnSync(process.execPath, [runner], { env: { ...env, INTERWEAVE_COLLABORATOR: 'collab-9' } });
  const l2 = readFileSync(s.log, 'utf8').trim().split('\n').pop();
  assert.match(l2, /\tcollaborator=collab-9\t/);
  assert.ok(!/os_user=|parent=/.test(l2), 'a named session logs no extra fields');
});

test('TL review of #6797: secrets on the caller command line are redacted before they reach the log, and the rest of the line stays', opts, () => {
  const s = setup();
  const runner = path.join(s.tmp, 'caller-script.mjs');
  writeFileSync(runner, `import { spawnSync } from 'node:child_process'; spawnSync('git', ['reset', '--soft', 'HEAD~1'], { cwd: ${JSON.stringify(s.repo)}, env: process.env })\n`);
  const fakes = ['ghp_FAKEfake1234567890FAKE', 'github_pat_11FAKE_fake99', 'FakeBearerValue.abc.def', 'hunter2fake', 'ghs_FAKEinurl', 'urlpassfake', 'apikeyfake123'];
  const args = [`--token=${fakes[0]}`, `--auth=${fakes[1]}`, 'Authorization:', 'Bearer', fakes[2], `password=${fakes[3]}`, `https://x-access-token:${fakes[4]}@github.com/o/r`, `https://user:${fakes[5]}@host/x`, `api_key=${fakes[6]}`, 'visible-marker'];
  const env = { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '' };
  delete env.INTERWEAVE_COLLABORATOR;
  spawnSync(process.execPath, [runner, ...args], { env });
  const l = readFileSync(s.log, 'utf8').trim().split('\n').pop();
  if (WINDOWS) assert.match(l, /\tparent_cmd=[^\t]*caller-script\.mjs/, l);
  else assert.match(l, /\tos_user=[^\t]+\tparent=\?\tparent_cmd=\?$/, l);
  for (const f of fakes) assert.ok(!l.includes(f), `${f} must not be in the log line: ${l}`);
  if (WINDOWS) assert.match(l, /<redacted>/); // elsewhere the caller is never looked up (parent_cmd is ?), so there is nothing to redact
  assert.match(l, /collaborator=unknown/);
});

// Quality's mutants on #6797 (p/56#81): each case below runs the real hook with ONE argument that exactly one rule can match, so deleting that
// rule (or the flatten, or the cut) fails a test. A rule shared with another rule in one test would stay green when removed.
function refusedLogLines(s, args) {
  const runner = path.join(s.tmp, 'caller-script.mjs');
  writeFileSync(runner, `import { spawnSync } from 'node:child_process'; spawnSync('git', ['reset', '--soft', 'HEAD~1'], { cwd: ${JSON.stringify(s.repo)}, env: process.env })\n`);
  const env = { ...process.env };
  env['AITRIAD_SHARED' + '_CHECKOUT_FF'] = '';
  delete env.INTERWEAVE_COLLABORATOR;
  const before = existsSync(s.log) ? readFileSync(s.log, 'utf8').split('\n').filter(Boolean).length : 0;
  spawnSync(process.execPath, [runner, ...args], { env });
  const all = readFileSync(s.log, 'utf8').split('\n').filter(Boolean);
  return { fresh: all.slice(before), all };
}

const RULES = [
  ['ghp token (bare)', 'ghp_BAREonlyfake1234567890', 'ghp_BAREonlyfake1234567890'],
  ['github_pat token (bare)', 'github_pat_11BAREonly_fake99', 'github_pat_11BAREonly_fake99'],
  ['Bearer header (no =)', 'Authorization: Bearer BearerOnlyFakeValue', 'BearerOnlyFakeValue'],
  ['x-access-token:value@ (no scheme)', 'x-access-token:XatOnlyFake123@host', 'XatOnlyFake123'],
  ['https://user:pass@host', 'https://someuser:UrlPassOnlyFake@host/x', 'UrlPassOnlyFake'],
  ['--password=value', '--password=PwOnlyFake123', 'PwOnlyFake123'],
  // Quality's CHANGES_REQUESTED on #7634 (p/262#257): a QUOTED value was left in the log. Windows puts double quotes around an argument that contains a space; a single-quoted value arrives with its quotes.
  ['--password "two words" (the OS quotes the arg)', ['--password', 'TwoWordPwFake x'], 'TwoWordPwFake'],
  ["--password 'single' (quotes in the value)", ['--password', "'SingleQuotedPwFake'"], 'SingleQuotedPwFake'],
  ['--token "two words"', ['--token', 'TokTwoWordFake y'], 'TokTwoWordFake'],
];
for (const [name, arg, secret] of RULES) {
  test(`t/557 redaction rule on its own: ${name}`, opts, () => {
    const s = setup();
    const { fresh } = refusedLogLines(s, [...(Array.isArray(arg) ? arg : [arg]), 'visible-marker']);
    assert.equal(fresh.length, 1, `one new log line: ${fresh.join(' | ')}`);
    assert.ok(!fresh[0].includes(secret), `${secret} must not be in the log line: ${fresh[0]}`);
    if (WINDOWS) {
      assert.match(fresh[0], /<redacted>/, fresh[0]);
      assert.match(fresh[0], /visible-marker/, 'the rest of the command line stays');
    }
  });
}

test('t/557 flatten: a newline, a tab and a fake collaborator= field in the caller command line cannot forge a log line or field', opts, () => {
  const s = setup();
  const { fresh } = refusedLogLines(s, ['first\nsecond\tcollaborator=forged\tpid=1', 'visible-marker']);
  assert.equal(fresh.length, 1, `exactly one new log line, not a forged second one: ${JSON.stringify(fresh)}`);
  assert.equal(fresh[0].split('\t').filter((x) => x.startsWith('collaborator=')).length, 1, `exactly one collaborator= field (the forged text stays inside parent_cmd): ${fresh[0]}`);
  assert.equal(fresh[0].split('\t').length, 8, `the fixed 8 tab-separated fields (no extra from the caller): ${JSON.stringify(fresh[0])}`);
});

test('t/557 cut: a 400-character command line is logged as at most 160 characters; os_user is the real user', opts, () => {
  const s = setup();
  const { fresh } = refusedLogLines(s, ['x'.repeat(400)]);
  assert.equal(fresh.length, 1);
  const cmd = fresh[0].split('\t').pop().replace(/^parent_cmd=/, '');
  assert.ok(cmd.length <= 160, `parent_cmd is ${cmd.length} characters: ${cmd}`);
  if (WINDOWS) assert.ok(cmd.length >= 150, `the line is cut, not dropped (${cmd.length})`);
  const user = /\tos_user=([^\t]+)\t/.exec(fresh[0])?.[1];
  assert.equal(user?.toLowerCase(), os.userInfo().username.toLowerCase(), `os_user is the OS user: ${fresh[0]}`);
});

test('Security p/306#30: space-separated secrets, token <40 hex>, bare sk-ant- and AKIA keys are redacted, and redaction runs on the FULL line before the cut (a secret past 160 chars never leaks as a fragment)', opts, () => {
  const s = setup();
  const runner = path.join(s.tmp, 'caller-script.mjs');
  writeFileSync(runner, `import { spawnSync } from 'node:child_process'; spawnSync('git', ['reset', '--soft', 'HEAD~1'], { cwd: ${JSON.stringify(s.repo)}, env: process.env })\n`);
  const fakes = ['hunterfake2', 'pfake3', 'userfake:pwfake4', 'azfake5', '0123456789abcdef0123456789abcdef01234567', 'sk-ant-api03-FAKEkey_123', 'AKIAFAKEFAKEFAKE1234', 'tokfake6', 'keyfake7'];
  const args = ['--password', fakes[0], '-p', fakes[1], '-u', fakes[2], '-p', fakes[3], 'Authorization:', 'token', fakes[4], fakes[5], fakes[6], '--token', fakes[7], '--api-key', fakes[8], 'ok-marker'];
  const env = { ...process.env, AITRIAD_SHARED_CHECKOUT_FF: '' };
  delete env.INTERWEAVE_COLLABORATOR;
  spawnSync(process.execPath, [runner, ...args], { env });
  const l = readFileSync(s.log, 'utf8').trim().split('\n').pop();
  assertCallerNamed(l);
  for (const f of fakes.flatMap((x) => x.split(':'))) assert.ok(!l.includes(f), `${f} must not be in the log line: ${l}`);
  // a long line: padding pushes a secret across the 160-char cut; no fragment of it may survive.
  const pad = ['--flag-' + 'x'.repeat(120)];
  const secret = 'ghp_LONGLINEFAKE1234567890abcdef';
  spawnSync(process.execPath, [runner, ...pad, `https://x-access-token:${secret}@github.com/o/r`], { env });
  const l2 = readFileSync(s.log, 'utf8').trim().split('\n').pop();
  assert.ok(!l2.includes('LONGLINEFAKE') && !l2.includes('ghp_') && !l2.includes('x-access-token:ghp'), l2);
  assert.ok(l2.split('\t').pop().length <= 175, 'still cut after redaction');
});

test('t/2115 (Security p/275#195): the hook FAILS CLOSED: with the shared redactor missing, the caller command line is logged as a fixed placeholder, never raw', opts, () => {
  const s = setup();
  rmSync(path.join(s.tmp, 'operations'), { recursive: true, force: true });
  const { fresh } = refusedLogLines(s, ['GH_TOKEN=NeverLogMeRaw123', 'visible-marker']);
  assert.equal(fresh.length, 1, fresh.join(' | '));
  assert.ok(!fresh[0].includes('NeverLogMeRaw123'), fresh[0]);
  if (WINDOWS) assert.match(fresh[0], /parent_cmd=<redacted: the redactor was unavailable>/, fresh[0]);
});
