// t/932 (t/227): ci.yml's contrast-check job runs the px font-size check (self-test, then --max 0) so a new px
// font size fails the PR. Placement is the point: the two steps come AFTER the 'Alert - contrast-check RED on
// main' and 'Auto-close contrast-alert issue' steps. The alert step is `if: failure() && push`, so a px failure
// ahead of it would open a 'contrast-check RED on main' issue, which would be wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ci = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');

/** PURE. The steps of job `job` in a workflow's text: [{ name, text }] in order, comment-only lines left out. */
export function stepsOf(yml, job) {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => l === `  ${job}:`);
  if (start < 0) return [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i])) { end = i; break; }
  const body = lines.slice(start + 1, end);
  const stepsAt = body.findIndex((l) => /^    steps:\s*$/.test(l));
  if (stepsAt < 0) return [];
  const steps = [];
  let cur = null;
  for (const l of body.slice(stepsAt + 1)) {
    const m = /^      - (?:name|uses): (.*)$/.exec(l);
    if (m) { cur = { name: m[1].replace(/^['"]|['"]$/g, ''), text: '' }; steps.push(cur); }
    if (cur && !/^\s*#/.test(l)) cur.text += `${l}\n`; // comment-only lines (the next step's header comment) are not this step's
  }
  return steps;
}

const ALERT = /^Alert . contrast-check RED on main/;
const AUTOCLOSE = /^Auto-close contrast-alert issue/;
const SELF_TEST = /^px font-size check, self-test/;
const CHECK = /^px font-size check, no new px/;

/** PURE. Problems with the px steps in a workflow's contrast-check job; [] when it is right. */
export function pxProblems(yml) {
  const steps = stepsOf(yml, 'contrast-check');
  const at = (re) => steps.findIndex((s) => re.test(s.name));
  const [alert, close, self, chk] = [at(ALERT), at(AUTOCLOSE), at(SELF_TEST), at(CHECK)];
  const p = [];
  if (steps.length === 0) return ['no contrast-check job'];
  if (alert < 0) p.push('the alert step is missing');
  if (close < 0) p.push('the auto-close step is missing');
  if (self < 0) p.push('the px self-test step is missing');
  if (chk < 0) p.push('the px --max 0 step is missing');
  if (p.length) return p;
  if (!(self > alert && self > close)) p.push('the px self-test comes before the alert/auto-close steps');
  if (!(chk > self)) p.push('the px --max 0 step comes before the self-test');
  if (!/working-directory: taxonomy-editor\b/.test(steps[self].text)) p.push('the self-test does not run in taxonomy-editor');
  if (!/run: node --test scripts\/check-px-font-size\.test\.mjs\s*$/m.test(steps[self].text)) p.push('the self-test command is wrong');
  if (!/working-directory: taxonomy-editor\b/.test(steps[chk].text)) p.push('the --max 0 step does not run in taxonomy-editor');
  if (!/run: node scripts\/check-px-font-size\.mjs --max 0\s*$/m.test(steps[chk].text)) p.push('the --max 0 command is wrong (it must be exactly --max 0)');
  for (const s of [steps[self], steps[chk]]) {
    if (/^\s+if:/m.test(s.text)) p.push(`step '${s.name}' has an if: (it should run on the job's own success path)`);
    if (/continue-on-error/.test(s.text)) p.push(`step '${s.name}' has continue-on-error (a px failure must turn the job red)`);
    if (/secrets\.|GH_TOKEN|github\.token/.test(s.text)) p.push(`step '${s.name}' touches a token (it needs none)`);
  }
  // No px logic in the alert text.
  if (/px font/i.test(steps[alert].text)) p.push('px text was added to the alert step');
  return p;
}

test('t/932: contrast-check runs the px self-test then --max 0, after the alert and auto-close steps', () => {
  assert.deepEqual(pxProblems(ci), []);
});

test('t/932: the px steps are the last two before the t/314 snapshot, so the job still ends on the snapshot', () => {
  const names = stepsOf(ci, 'contrast-check').map((s) => s.name);
  const i = names.findIndex((n) => SELF_TEST.test(n));
  assert.ok(i > 0);
  assert.match(names[i + 1], /^px font-size check, no new px/);
  assert.match(names[i + 2] ?? '', /^Rate-limit snapshot \(t\/314\)/);
});

test('t/932 red arm: main\'s ci.yml (no px steps) fails the check', () => {
  const noPx = ci.replace(/\n      # t\/932 \(t\/227[\s\S]*?--max 0\n/, '\n');
  assert.notEqual(noPx, ci, 'the mutation removed the steps');
  assert.deepEqual(pxProblems(noPx), ['the px self-test step is missing', 'the px --max 0 step is missing']);
});

test('t/932 red arm: px steps placed BEFORE the alert step fail the check (they would raise the RED alert)', () => {
  const block = /      - name: px font-size check, self-test \(t\/932\)\n[\s\S]*?--max 0\n\n/.exec(ci)?.[0];
  assert.ok(block);
  const moved = ci.replace(block, '').replace('      - name: Alert — contrast-check RED on main (t/2818)\n', `${block}      - name: Alert — contrast-check RED on main (t/2818)\n`);
  assert.notEqual(moved, ci);
  assert.ok(pxProblems(moved).includes('the px self-test comes before the alert/auto-close steps'), pxProblems(moved).join('; '));
});

test('t/932 red arm: a wrong threshold, a missing working-directory, continue-on-error and an if: are each caught', () => {
  const bad = (from, to) => { const y = ci.replace(from, to); assert.notEqual(y, ci); return pxProblems(y); };
  assert.ok(bad('check-px-font-size.mjs --max 0', 'check-px-font-size.mjs --max 5').some((x) => /--max 0 command is wrong/.test(x)));
  assert.ok(bad('px font-size check, no new px (t/932)\n        working-directory: taxonomy-editor\n', 'px font-size check, no new px (t/932)\n').some((x) => /does not run in taxonomy-editor/.test(x)));
  assert.ok(bad('px font-size check, self-test (t/932)\n', 'px font-size check, self-test (t/932)\n        continue-on-error: true\n').some((x) => /continue-on-error/.test(x)));
  assert.ok(bad('px font-size check, self-test (t/932)\n', 'px font-size check, self-test (t/932)\n        if: always()\n').some((x) => /has an if:/.test(x)));
});

test('t/932: the splitter keeps the other steps of the job intact (alert, auto-close and the snapshots are still there)', () => {
  const names = stepsOf(ci, 'contrast-check').map((s) => s.name);
  for (const re of [/^Rate-limit snapshot at job start \(t\/563\)/, /^Static token-contrast check/, ALERT, AUTOCLOSE, /^Rate-limit snapshot \(t\/314\)/]) {
    assert.ok(names.some((n) => re.test(n)), `step ${re} present`);
  }
});
