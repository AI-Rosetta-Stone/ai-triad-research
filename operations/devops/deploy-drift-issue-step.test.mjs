// t/3278 gate: runs the REAL "Open / update / resolve drift issue" step of deploy-drift-check.yml against a stand-in gh, so that
// only a verdict that read production may close the alert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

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
