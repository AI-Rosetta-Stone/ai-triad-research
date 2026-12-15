// t/2264 (t/2261): .githooks/pre-push refuses pushing refs/heads/archive/* and refs/heads/backup/* (the repo is public: backup and archive work is never pushed); a DELETE of one stays allowed;
// no env override (AITRIAD_PREPUSH=skip, AITRIAD_LANDING_VEHICLE=skip) lifts it. The real hook is run in a throwaway repo with git's pre-push stdin lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.githooks', 'pre-push');
const ZERO = '0'.repeat(40);
const shOk = spawnSync('sh', ['-c', 'true']).status === 0;
const skip = shOk ? false : 'sh is not available';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2264-'));
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'one');
  fs.mkdirSync(path.join(dir, '.githooks'));
  fs.copyFileSync(HOOK, path.join(dir, '.githooks', 'pre-push'));
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  return { dir, sha, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function push(r, lines, env = {}) {
  const input = lines.map(([localRef, localSha, remoteRef, remoteSha]) => `${localRef} ${localSha} ${remoteRef} ${remoteSha}`).join('\n') + '\n';
  const res = spawnSync('sh', ['.githooks/pre-push', 'origin', 'https://example.invalid/r.git'], { cwd: r.dir, input, encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: res.status, err: res.stderr };
}
const withRepo = (fn) => () => { const r = repo(); try { fn(r); } finally { r.done(); } };

test('t/2264: a push of archive/x is REFUSED (exit 1) with an ActionableError that names the ref, the rule, the bundle command and the delete exception', { skip }, withRepo((r) => {
  const out = push(r, [['refs/heads/archive/x', r.sha, 'refs/heads/archive/x', ZERO]]);
  assert.equal(out.code, 1, out.err);
  assert.match(out.err, /pre-push: REFUSED: archive\/x is an archive\/backup branch name/);
  for (const k of ['Goal:', 'Problem:', 'Location:', 'Next Steps:']) assert.ok(out.err.includes(k), k);
  assert.match(out.err, /git bundle create C:\/tmp\/c\/worktree-archive\/NAME\.bundle BRANCH \^origin\/main/);
  assert.match(out.err, /Deleting such a remote branch is still allowed/);
}));

test('t/2264: backup/a/b (a nested name) is refused too; the REMOTE name decides, not the local one', { skip }, withRepo((r) => {
  assert.equal(push(r, [['refs/heads/backup/a/b', r.sha, 'refs/heads/backup/a/b', ZERO]]).code, 1);
  assert.equal(push(r, [['refs/heads/innocent', r.sha, 'refs/heads/backup/y', ZERO]]).code, 1, 'pushing a local branch TO a backup/ name');
}));

test('t/2264: a DELETE of archive/x or backup/y (local sha all zeros) stays ALLOWED (cleanup)', { skip }, withRepo((r) => {
  const out = push(r, [['(delete)', ZERO, 'refs/heads/archive/x', r.sha], ['(delete)', ZERO, 'refs/heads/backup/y', r.sha]]);
  assert.equal(out.code, 0, out.err);
  assert.ok(!/REFUSED/.test(out.err));
}));

test('t/2264: wip/x, train/devops-20261215z and a tag named archive/x are NOT affected', { skip }, withRepo((r) => {
  for (const ref of ['refs/heads/wip/x', 'refs/heads/train/devops-20261215z', 'refs/tags/archive/x', 'refs/heads/archives-notes', 'refs/heads/myarchive/x']) {
    const out = push(r, [[ref, r.sha, ref, ZERO]]);
    assert.ok(!/REFUSED: .*archive\/backup/.test(out.err), `${ref}: ${out.err}`);
    assert.equal(out.code, 0, `${ref}: ${out.err}`);
  }
}));

test('t/2264: NO env override lifts it: AITRIAD_PREPUSH=skip, AITRIAD_LANDING_VEHICLE=skip, AITRIAD_CONTROLCHARS=skip still refuse', { skip }, withRepo((r) => {
  for (const env of [{ AITRIAD_PREPUSH: 'skip' }, { AITRIAD_LANDING_VEHICLE: 'skip' }, { AITRIAD_CONTROLCHARS: 'skip' }, { AITRIAD_PREPUSH: 'skip', AITRIAD_LANDING_VEHICLE: 'skip', AITRIAD_CONTROLCHARS: 'skip' }]) {
    assert.equal(push(r, [['refs/heads/archive/x', r.sha, 'refs/heads/archive/x', ZERO]], env).code, 1, JSON.stringify(env));
  }
}));

test('t/2264: a push of several refs is refused as a whole when ONE is archive/backup, and the refusal needs no node (it is a plain name check)', { skip }, withRepo((r) => {
  const out = push(r, [['refs/heads/wip/x', r.sha, 'refs/heads/wip/x', ZERO], ['refs/heads/backup/z', r.sha, 'refs/heads/backup/z', ZERO]]);
  assert.equal(out.code, 1, out.err);
  const hook = fs.readFileSync(HOOK, 'utf8');
  const block = hook.slice(hook.indexOf('refs/heads/archive/*|refs/heads/backup/*)'), hook.indexOf('continue ;;', hook.indexOf('refs/heads/archive/*|refs/heads/backup/*)')));
  assert.ok(block.length > 100 && !/\bnode\b|\.mjs/.test(block), 'the refusal block calls no node and no script');
  const earlier = hook.slice(0, hook.indexOf('refs/heads/archive/*|refs/heads/backup/*)'));
  assert.ok(earlier.indexOf('[ "$local_sha" = "$ZERO" ] && continue') > 0, 'the delete exception comes before the refusal');
}));
