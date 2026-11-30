// t/892: action-pin-resolution (~50-190 GITHUB_TOKEN calls a run, 16 runs in the t/788#12 hour) runs only when a workflow,
// a composite action or its own checker changed; the nightly run (schedule: `changes` is skipped) still checks every pin
// and, unlike PR/push runs, goes RED on an unresolved pin so ci-nightly-alert.yml opens its issue (TL condition, t/892#1).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const CI = read('.github/workflows/ci.yml');

function jobText(yml, name) {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:\\n|(?![\\s\\S]))`, 'm').exec(yml.slice(yml.indexOf('\njobs:\n')));
  return m ? m[0] : null;
}

// the `action-pins` filter, read from the paths-filter block of the `changes` job
const FILTER = /^ {12}action-pins:\n((?: {14}- '.*'\n)+)/m.exec(CI);
const GLOBS = FILTER ? [...FILTER[1].matchAll(/- '(.*)'/g)].map((m) => m[1]) : [];
// minimal glob: `**` any path, `*` any run of characters
const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '.*').replace(/\u0000/g, '.*')}$`);
const matches = (file) => GLOBS.some((g) => globRe(g).test(file));

test('t/892: the action-pins filter matches a workflow change, a composite action and the checker, and not a docs-only or app change', () => {
  assert.ok(FILTER, 'an action-pins filter in the changes job');
  assert.match(CI, /^ {6}action-pins: \$\{\{ steps\.filter\.outputs\.action-pins \}\}$/m, 'exported as a changes output');
  for (const f of ['.github/workflows/ci.yml', '.github/workflows/new-guard.yml', '.github/actions/setup/action.yml', '.github/actions/deep/nested/action.yaml', 'operations/devops/check-action-pin-resolution.mjs', 'operations/devops/check-action-pin-resolution.test.mjs']) {
    assert.ok(matches(f), `${f} must run action-pin-resolution`);
  }
  for (const f of ['docs/guide.md', 'README.md', 'taxonomy-editor/src/app.ts', 'operations/devops/other.mjs', 'scripts/x.ps1']) {
    assert.ok(!matches(f), `${f} must NOT run action-pin-resolution`);
  }
});

test('t/892: the job condition: a PR/push runs it only on action-pins == true; schedule and dispatch (changes skipped) always run it; merge_group never; a failed changes runs it (fail-safe)', () => {
  const job = jobText(CI, 'action-pin-resolution');
  const cond = /^ {4}if: (.*)$/m.exec(job)[1];
  const evalIf = (event, result, out) =>
    new Function('ev', 'res', 'out', `return ${cond
      .replace(/always\(\)/g, 'true').replace(/!cancelled\(\)/g, 'true')
      .replace(/github\.event_name/g, 'ev').replace(/needs\.changes\.result/g, 'res').replace(/needs\.changes\.outputs\.action-pins/g, 'out')};`)(event, result, out);
  assert.equal(evalIf('pull_request', 'success', 'true'), true, 'a workflow change runs it');
  assert.equal(evalIf('pull_request', 'success', 'false'), false, 'a docs-only PR does not');
  assert.equal(evalIf('push', 'success', 'false'), false, 'a push that touches no workflow does not');
  assert.equal(evalIf('push', 'success', 'true'), true);
  assert.equal(evalIf('schedule', 'skipped', ''), true, 'the nightly run always checks every pin');
  assert.equal(evalIf('workflow_dispatch', 'skipped', ''), true);
  assert.equal(evalIf('merge_group', 'success', 'true'), false, 'never on the merge queue');
  assert.equal(evalIf('pull_request', 'failure', ''), true, 'a failed paths filter runs it rather than skipping it');
  assert.equal(evalIf('pull_request', 'cancelled', ''), false);
  assert.match(job, /^ {4}needs: \[changes\]$/m);
});

test('t/892: the nightly arm: on schedule the job is NOT continue-on-error (a bad pin turns the run red); PR, push and dispatch stay warn-only', () => {
  const job = jobText(CI, 'action-pin-resolution');
  const coe = /^ {4}continue-on-error: (.*)$/m.exec(job)[1];
  assert.equal(coe, "${{ github.event_name != 'schedule' }}");
  const value = (event) => new Function('ev', `return ${/\$\{\{ (.*) \}\}/.exec(coe)[1].replace(/github\.event_name/g, 'ev')};`)(event);
  assert.equal(value('schedule'), false, 'red on the nightly run');
  for (const e of ['pull_request', 'push', 'workflow_dispatch']) assert.equal(value(e), true, `${e} stays warn-only`);
  // the checker exits 1 on an unresolved pin and only then (an API error is a warning, not a red run)
  const script = read('operations/devops/check-action-pin-resolution.mjs');
  assert.match(script, /::error::[^\n]*does not resolve[\s\S]*?process\.exit\(1\)/);
  assert.match(script, /::warning::[^\n]*could not be checked/);
  // and the job still runs the checker, not only its test
  assert.match(job, /node operations\/devops\/check-action-pin-resolution\.mjs\n/);
});

test('t/892: ci-nightly-alert turns a red scheduled CI run into an issue (so the red nightly arm alerts), and a green one closes it', () => {
  const alert = read('.github/workflows/ci-nightly-alert.yml');
  assert.match(alert, /workflows: \[CI\]\n\s+types: \[completed\]\n\s+branches: \[main\]/);
  assert.match(alert, /if: github\.event\.workflow_run\.event == 'schedule'/);
  assert.match(alert, /gh issue create/);
  assert.match(alert, /if \[ "\$CONCLUSION" = success \]/);
  // action-pin-resolution must not be in ci-gate's needs (it stays outside the merge gate; only the nightly run reddens)
  const gate = /^ {2}ci-gate:\n {4}name: ci-gate\n {4}needs: \[([^\]]+)\]/m.exec(CI)[1];
  assert.ok(!gate.split(',').map((s) => s.trim()).includes('action-pin-resolution'));
});
