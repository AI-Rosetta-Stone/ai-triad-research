// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4058 — both arms of the scheduled-workflow verdict, plus the list-completeness lint that keeps
// the declared list honest (an unlisted `schedule:` workflow would be silently unmonitored).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scheduledWorkflowVerdict, problemFingerprint, scheduledWorkflowFiles, invalidWorkflowFileVerdict } from './scheduled-workflow-health.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const NOW = Date.parse('2026-10-07T12:00:00Z');
const at = (h) => new Date(NOW - h * 3_600_000).toISOString();
const run = (conclusion, hAgo) => ({ conclusion, createdAt: at(hAgo) });

test('ok: recent successful scheduled runs', () => {
  const v = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('success', 1), run('success', 4)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(v.status, 'ok');
});

test('one failure is tolerated (transient), two consecutive is FAILING', () => {
  const one = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('failure', 1), run('success', 4)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(one.status, 'ok');
  const two = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('failure', 1), run('failure', 4), run('success', 7)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(two.status, 'failing');
  assert.equal(two.streak, 2);
});

test('t/3905 replay: 7 consecutive failures (exit 141) is FAILING even though runs are recent', () => {
  const runs = Array.from({ length: 7 }, (_, i) => run('failure', 1 + i * 3));
  const v = scheduledWorkflowVerdict({ file: 'deploy-drift-check.yml', runs, maxSilentHours: 18, nowMs: NOW });
  assert.equal(v.status, 'failing');
  assert.equal(v.streak, 7);
});

test('timed_out and startup_failure count as failure-like; cancelled breaks the streak', () => {
  const v = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('timed_out', 1), run('startup_failure', 2)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(v.status, 'failing');
  const c = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('failure', 1), run('cancelled', 2), run('failure', 3)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(c.status, 'ok');
});

test('an in-progress newest run (conclusion null) is skipped, not counted as a break', () => {
  const v = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run(null, 0.1), run('failure', 3), run('failure', 6)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(v.status, 'failing');
});

test('SILENT: newest scheduled run older than the budget (schedule throttled / auto-disabled)', () => {
  const v = scheduledWorkflowVerdict({ file: 'x.yml', runs: [run('success', 19)], maxSilentHours: 18, nowMs: NOW });
  assert.equal(v.status, 'silent');
  assert.match(v.reason, /budget 18h/);
});

test('FAIL-SAFE: no scheduled run on record is SILENT, never ok', () => {
  const v = scheduledWorkflowVerdict({ file: 'x.yml', runs: [], maxSilentHours: 60, nowMs: NOW });
  assert.equal(v.status, 'silent');
});

test('fingerprint changes only when the problem set changes', () => {
  const a = [{ file: 'a.yml', status: 'failing' }, { file: 'b.yml', status: 'ok' }];
  const b = [{ file: 'b.yml', status: 'ok' }, { file: 'a.yml', status: 'failing' }];
  const c = [{ file: 'a.yml', status: 'silent' }];
  assert.equal(problemFingerprint(a), problemFingerprint(b));
  assert.notEqual(problemFingerprint(a), problemFingerprint(c));
  assert.equal(problemFingerprint([{ file: 'a.yml', status: 'ok' }]), '');
});

test('scheduledWorkflowFiles detects a `schedule:` trigger and ignores mentions elsewhere', () => {
  const files = [
    { name: 'a.yml', text: 'on:\n  schedule:\n    - cron: "0 1 * * *"\n' },
    { name: 'b.yml', text: 'on:\n  push:\n# a comment about schedule: here\n' },
  ];
  assert.deepEqual(scheduledWorkflowFiles(files), ['a.yml']);
});

// t/4780 SO condition C2: the whole-file bare-line regex this replaced had both a false-positive
// and a false-negative gap -- these three cases pin the fix.
test('scheduledWorkflowFiles: a workflow_dispatch input literally named `schedule` is NOT flagged (false-positive shape)', () => {
  const files = [{
    name: 'c.yml',
    text: 'on:\n  workflow_dispatch:\n    inputs:\n      schedule:\n        description: "not a cron trigger"\n        required: false\n',
  }];
  assert.deepEqual(scheduledWorkflowFiles(files), []);
});

test('scheduledWorkflowFiles: flow-style `schedule: [...]` IS flagged (the prior regex missed this -- no bare `schedule:` line)', () => {
  const files = [{ name: 'd.yml', text: 'on:\n  schedule: [{cron: "*/10 * * * *"}]\n  workflow_dispatch:\n' }];
  assert.deepEqual(scheduledWorkflowFiles(files), ['d.yml']);
});

test('scheduledWorkflowFiles: single-line flow mapping `on: { schedule: [...], ... }` IS flagged', () => {
  const files = [{ name: 'e.yml', text: 'on: { schedule: [{cron: "0 * * * *"}], workflow_dispatch: {} }\n' }];
  assert.deepEqual(scheduledWorkflowFiles(files), ['e.yml']);
});

test('scheduledWorkflowFiles: a single bare trigger (`on: pull_request`) is NOT flagged', () => {
  const files = [{ name: 'f.yml', text: 'on: pull_request\n' }];
  assert.deepEqual(scheduledWorkflowFiles(files), []);
});

// t/4784 (SO follow-up to t/4780): a quoted `"on":`/`'on':` key is valid YAML and would otherwise
// be silently missed -- the exact class this gate exists to catch.
test('scheduledWorkflowFiles: a quoted `"on":` key with a schedule child IS flagged', () => {
  const files = [{ name: 'g.yml', text: '"on":\n  schedule:\n    - cron: "0 2 * * *"\n' }];
  assert.deepEqual(scheduledWorkflowFiles(files), ['g.yml']);
});

test("scheduledWorkflowFiles: a single-quoted 'on': key with a schedule child IS flagged", () => {
  const files = [{ name: 'h.yml', text: "'on':\n  schedule:\n    - cron: \"0 2 * * *\"\n" }];
  assert.deepEqual(scheduledWorkflowFiles(files), ['h.yml']);
});

// ── t/4347: a zero-job push-failure run means GitHub rejected the file structurally ──────────────
test('invalidWorkflowFileVerdict: 0 jobs + conclusion failure is INVALID (t/4347, PR #3527 / run 39478983829)', () => {
  const v = invalidWorkflowFileVerdict({ file: 'environment-branch-policy-check.yml', runs: [{ conclusion: 'failure', jobCount: 0, runId: 39478983829 }] });
  assert.equal(v.invalid, true);
  assert.equal(v.runId, 39478983829);
});

test('invalidWorkflowFileVerdict: a job inside the workflow failing (jobCount > 0) is NOT structurally invalid', () => {
  const v = invalidWorkflowFileVerdict({ file: 'ci.yml', runs: [{ conclusion: 'failure', jobCount: 12, runId: 1 }] });
  assert.equal(v.invalid, false);
});

test('invalidWorkflowFileVerdict: a successful run with 0 jobs (e.g. every job skipped by if:) is NOT flagged', () => {
  const v = invalidWorkflowFileVerdict({ file: 'x.yml', runs: [{ conclusion: 'success', jobCount: 0, runId: 1 }] });
  assert.equal(v.invalid, false);
});

test('invalidWorkflowFileVerdict: no run on record is NOT flagged (e.g. a workflow that has never run)', () => {
  const v = invalidWorkflowFileVerdict({ file: 'x.yml', runs: [] });
  assert.equal(v.invalid, false);
});

test('invalidWorkflowFileVerdict: only the NEWEST run matters -- a fixed file with an old 0-job failure is not re-flagged', () => {
  const v = invalidWorkflowFileVerdict({ file: 'x.yml', runs: [{ conclusion: 'success', jobCount: 3, runId: 2 }, { conclusion: 'failure', jobCount: 0, runId: 1 }] });
  assert.equal(v.invalid, false);
});

// ── t/4508: the real recurrence -- a schedule/dispatch-triggered workflow's only PUSH run is
// months-old and will never be superseded by a new push, even though every schedule/dispatch run
// in the meantime proves the file is fine. 6 occurrences (#3821/#3828/#3843/#3863/#3896) all cited
// the SAME ancient push failure as "current" because the caller fetched push-event runs only. The
// fix is at the call site (fetch the newest run of ANY event type), but this proves the pure
// function itself was never the problem: given the broader, correct feed -- the newest run overall,
// regardless of event -- it already classifies correctly.
test('invalidWorkflowFileVerdict: t/4508 -- a recent successful schedule-event run clears an old push-event structural failure', () => {
  const v = invalidWorkflowFileVerdict({
    file: 'deploy-azure.yml',
    runs: [{ conclusion: 'success', jobCount: 5, runId: 2, event: 'schedule' }],
  });
  assert.equal(v.invalid, false);
});

test('invalidWorkflowFileVerdict: reason text names the actual trigger event, not always "push-event" (t/4508)', () => {
  const v = invalidWorkflowFileVerdict({
    file: 'x.yml',
    runs: [{ conclusion: 'failure', jobCount: 0, runId: 1, event: 'workflow_dispatch' }],
  });
  assert.equal(v.invalid, true);
  assert.match(v.reason, /^workflow_dispatch-event run has 0 jobs/);
});

// ── LINT: the declared list must cover EVERY scheduled workflow in the repo, and only real files ──
const listPath = join(here, 'scheduled-workflows.json');
const declared = JSON.parse(readFileSync(listPath, 'utf8')).workflows;
const wfDir = join(repoRoot, '.github', 'workflows');
const actual = scheduledWorkflowFiles(readdirSync(wfDir).filter(n => /\.ya?ml$/.test(n))
  .map(n => ({ name: n, text: readFileSync(join(wfDir, n), 'utf8') })));

test('LINT: every workflow with a `schedule:` trigger is in scheduled-workflows.json (t/4058)', () => {
  const listed = new Set(declared.map(w => w.file));
  const missing = actual.filter(f => !listed.has(f));
  assert.deepEqual(missing, [], `scheduled workflows NOT monitored — add them to operations/devops/scheduled-workflows.json: ${missing.join(', ')}`);
});

test('LINT: every declared entry is a real scheduled workflow with a positive silence budget', () => {
  assert.ok(actual.length >= 15, `population floor: expected >=15 scheduled workflows, found ${actual.length} (a broken detector would pass the lint vacuously)`);
  for (const w of declared) {
    assert.ok(existsSync(join(wfDir, w.file)), `${w.file} is declared but does not exist`);
    assert.ok(actual.includes(w.file), `${w.file} is declared but has no schedule: trigger`);
    // Floor lowered 12->10 (t/4501#8, PR #3835, TL-approved): health-monitor.yml/
    // main-ci-monitor.yml/sources-index.yml deliberately set to 10h (2x measured p95 gap).
    assert.ok(Number.isFinite(w.maxSilentHours) && w.maxSilentHours >= 10, `${w.file}: maxSilentHours must be >= 10`);
  }
});

// ── LINT: a job gated on one cron must name a cron the workflow actually declares (t/707, SO t/707#14) ──
// A job with `if: github.event.schedule == '<cron>'` runs only on that firing. If the string drifts from
// `on.schedule` (one edited, the other not), the job silently never runs and nothing goes red. Returns the
// gated cron strings that are not declared; comment lines are ignored on both sides.
function undeclaredScheduleGates(text) {
  const lines = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l));
  const declaredCrons = lines.flatMap((l) => [...l.matchAll(/\bcron:\s*(['"])(.+?)\1/g)].map((m) => m[2]));
  const gated = lines.flatMap((l) => [...l.matchAll(/github\.event\.schedule\s*[!=]=\s*(['"])(.+?)\1/g)].map((m) => m[2]));
  return gated.filter((c) => !declaredCrons.includes(c));
}

test('undeclaredScheduleGates: a gate naming a declared cron passes; a drifted or commented-out cron is reported', () => {
  const wf = (cron, gate) => `on:\n  schedule:\n    - cron: '7 * * * *'\n${cron}\njobs:\n  daily:\n    if: github.event_name == 'workflow_dispatch' || github.event.schedule == '${gate}'\n`;
  assert.deepEqual(undeclaredScheduleGates(wf("    - cron: '43 5 * * *'", '43 5 * * *')), []);
  assert.deepEqual(undeclaredScheduleGates(wf('    - cron: "43 5 * * *"', '43 5 * * *')), [], 'quote style does not matter');
  assert.deepEqual(undeclaredScheduleGates(wf("    - cron: '43 6 * * *'", '43 5 * * *')), ['43 5 * * *'], 'the cron was edited, the gate was not');
  assert.deepEqual(undeclaredScheduleGates(wf("    # - cron: '43 5 * * *'", '43 5 * * *')), ['43 5 * * *'], 'a commented-out cron is not declared');
  assert.deepEqual(undeclaredScheduleGates(wf("    - cron: '43 5 * * *'", '43  5 * * *')), ['43  5 * * *'], 'the match is exact, as GitHub compares strings');
});

test('LINT: every job gated on github.event.schedule names a cron its workflow declares (t/707)', () => {
  const problems = [];
  let gatedWorkflows = 0;
  for (const n of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(join(wfDir, n), 'utf8');
    if (/^[^#\n]*github\.event\.schedule\s*[!=]=/m.test(text)) gatedWorkflows += 1;
    for (const c of undeclaredScheduleGates(text)) problems.push(`${n}: a job is gated on cron '${c}', which is not in on.schedule, so it would never run on a schedule`);
  }
  assert.deepEqual(problems, []);
  // Not vacuous: health-monitor.yml's staging-role-drift job is gated this way, and its cron is declared.
  const hm = readFileSync(join(wfDir, 'health-monitor.yml'), 'utf8');
  assert.match(hm, /^\s*if:.*github\.event\.schedule == '43 5 \* \* \*'/m, "health-monitor.yml's staging-role-drift gate is the population this lint must see");
  assert.ok(gatedWorkflows >= 1, 'no workflow gates a job on github.event.schedule: the detector found nothing to check');
});

test("t/2979: real sbom.yml monthly budget stays quiet through 744h plus 15h and alarms after a missed month", () => {
  const list = JSON.parse(readFileSync(listPath, "utf8")).workflows;
  const sbom = list.find((w) => w.file === "sbom.yml");
  assert.ok(sbom, "sbom.yml must remain listed");
  assert.equal(sbom.maxSilentHours, 792);
  const now = Date.parse("2027-01-01T00:00:00Z");
  const monthlyGapPlusThrottle = 744 + 15;
  assert.equal(
    scheduledWorkflowVerdict({
      file: "sbom.yml",
      runs: [{ conclusion: "success", createdAt: new Date(now - monthlyGapPlusThrottle * 3600000).toISOString() }],
      maxSilentHours: sbom.maxSilentHours,
      nowMs: now,
    }).status,
    "ok",
  );
  assert.equal(
    scheduledWorkflowVerdict({
      file: "sbom.yml",
      runs: [{ conclusion: "success", createdAt: new Date(now - 793 * 3600000).toISOString() }],
      maxSilentHours: sbom.maxSilentHours,
      nowMs: now,
    }).status,
    "silent",
  );
});
