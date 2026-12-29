// t/3278 gate: runs the REAL "Open / update / resolve drift issue" step of deploy-drift-check.yml against a stand-in gh, so that
// only a verdict that read production may close the alert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const yml = readFileSync(new URL('../../.github/workflows/deploy-drift-check.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const bash = process.platform === 'win32' && existsSync('C:/Program Files/Git/bin/bash.exe') ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';

function stepScript() {
  const lines = yml.slice(yml.indexOf('- name: Open / update / resolve drift issue')).split('\n');
  const start = lines.findIndex((l) => l.trim() === 'run: |');
  assert.ok(start > 0, 'run block not found');
  const body = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && !l.startsWith('          ')) break;
    body.push(l.slice(10));
  }
  return body.join('\n');
}

// gh stand-in: answers the issue lookup with OPEN_ISSUE and records every other call.
const FAKE_GH = `gh() { if [ "$1 $2" = 'issue list' ]; then echo "$OPEN_ISSUE"; else echo "GH:$1 $2"; fi; }\n`;

function run({ fire = 'false', reason, open = '8895', drill = '' }) {
  const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', '-s'], {
    input: FAKE_GH + stepScript(),
    encoding: 'utf8',
    env: { ...process.env, FIRE: fire, REASON: reason, RUNNING_SHA: '', MAIN_SHA: 'abc', AGE_HOURS: '0', OPEN_ISSUE: open, DRIFT_LABEL: 'deploy-drift', PROD_URL: 'https://example.invalid', DRILL: drill },
  });
  assert.equal(r.error, undefined);
  return { status: r.status, out: r.stdout + r.stderr };
}

for (const reason of ['current', 'within-threshold']) {
  test(`'${reason}' closes the open alert`, () => {
    const r = run({ reason });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /GH:issue close/);
  });
}

for (const reason of ['unreachable', '', 'something-new']) {
  test(`'${reason || '(no reason)'}' leaves the alert open, opens none and fails the run`, () => {
    for (const open of ['8895', '']) {
      const r = run({ reason, open });
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /CANNOT BE EVALUATED/);
      assert.doesNotMatch(r.out, /GH:issue/);
    }
  });
}

test('a stale verdict still updates the open alert and fails', () => {
  const r = run({ fire: 'true', reason: 'stale:90h>=24h' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /GH:issue comment/);
  assert.doesNotMatch(r.out, /GH:issue close/);
});

for (const [fire, reason, status] of [['false', 'current', 0], ['false', 'within-threshold', 0], ['true', 'stale:90h>=24h', 1], ['false', 'unreachable', 1], ['', '', 1]]) {
  test(`trial run with verdict '${reason || '(none)'}' exits ${status} and never calls gh`, () => {
    for (const open of ['8895', '']) {
      const r = run({ fire, reason, open, drill: 'https://example.invalid' });
      assert.equal(r.status, status, r.out);
      assert.match(r.out, /Trial run/);
      assert.doesNotMatch(r.out, /GH:/);
    }
  });
}

test('the workflow marks a run as a trial when either dispatch input is supplied', () => {
  assert.match(yml, /DRILL: \$\{\{ github\.event\.inputs\.prod_url \}\}\$\{\{ github\.event\.inputs\.threshold_hours \}\}\n/);
});

// t/3669: the REAL "Compute drift inputs" step with stand-ins for curl, git, jq and sleep. `answersOn` is the attempt that gets a reply (0 = never).
function inputs(answersOn) {
  const lines = yml.slice(yml.indexOf('- name: Compute drift inputs')).split('\n');
  const body = [];
  for (const l of lines.slice(lines.findIndex((x) => x.trim() === 'run: |') + 1)) {
    if (l.trim() !== '' && !l.startsWith('          ')) break;
    body.push(l.slice(10));
  }
  const fakes = `curl() { echo x >> calls.txt; if [ "$(wc -l < calls.txt)" -eq "$ANSWERS_ON" ]; then echo '{"buildSha":"abc"}'; else return 28; fi; }
git() { if [ "$1" = rev-parse ]; then echo abc; fi; }
jq() { sed -n 's/.*"buildSha":"\\([^"]*\\)".*/\\1/p'; }
sleep() { echo "SLEPT:$1"; }
`;
  const dir = mkdtempSync(join(tmpdir(), 'drift-inputs-'));
  try {
    const r = spawnSync(bash, ['--noprofile', '--norc', '-eo', 'pipefail', '-s'], {
      cwd: dir, input: fakes + body.join('\n'), encoding: 'utf8', env: { ...process.env, ANSWERS_ON: String(answersOn), PROD_URL: 'https://example.invalid', GITHUB_OUTPUT: 'out.txt' },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return { out: r.stdout, sha: /^running_sha=(.*)$/m.exec(readFileSync(join(dir, 'out.txt'), 'utf8'))[1], calls: readFileSync(join(dir, 'calls.txt'), 'utf8').trim().split('\n').length };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('t/3669: a site that answers only after waking is read, not reported unreachable', () => {
  for (const n of [1, 2, 3]) {
    const r = inputs(n);
    assert.deepEqual([r.sha, r.calls], ['abc', n], r.out);
  }
});

test('t/3669: a site that is down gets three tries of 45 s and ends with no running SHA (CANNOT BE EVALUATED)', () => {
  const r = inputs(0);
  assert.deepEqual([r.sha, r.calls], ['', 3], r.out);
  assert.equal(r.out.match(/SLEPT:10/g).length, 2);
  assert.match(r.out, /treating as unreachable/);
  assert.match(yml, /curl -fsS --max-time 45 /);
});
