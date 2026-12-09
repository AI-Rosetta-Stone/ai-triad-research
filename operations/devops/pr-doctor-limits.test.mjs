// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1740: the PR doctor's time limits (60 s per gh call, 15 min per run), their validation, and what each does when it is hit.
// Run: node --test operations/devops/pr-doctor-limits.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  GH_CALL_TIMEOUT_S, GH_CALL_TIMEOUT_MIN_S, GH_CALL_TIMEOUT_MAX_S, RUN_BUDGET_MIN, RUN_BUDGET_MIN_MIN, RUN_BUDGET_MAX_MIN,
  validateGhCallTimeoutS, validateRunBudgetMin, ghLimitOptions, runDeadlineMs,
} from './pr-doctor-limits.mjs';
import { sweepFacts, whyOf } from './pr-facts.mjs';
import { load, stubGh, REPO } from './pr-facts-fixture-gh.mjs';
import { run, makeGh } from './pr-doctor-sweep.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BAD = [0, -1, 1.5, NaN, Infinity, -Infinity, '', ' 60', '60 ', '6e1', '0x3c', '1e3', 'unlimited', '+60', '-60', '60.5', '1234567', null, undefined, {}, [], true, 1n];

test('t/1740: the defaults are 60 s per call and 15 min per run, inside their ranges', () => {
  assert.equal(GH_CALL_TIMEOUT_S, 60);
  assert.equal(RUN_BUDGET_MIN, 15);
  assert.deepEqual([GH_CALL_TIMEOUT_MIN_S, GH_CALL_TIMEOUT_MAX_S], [5, 300]);
  assert.deepEqual([RUN_BUDGET_MIN_MIN, RUN_BUDGET_MAX_MIN], [1, 60]);
  assert.equal(validateGhCallTimeoutS(GH_CALL_TIMEOUT_S), 60);
  assert.equal(validateRunBudgetMin(RUN_BUDGET_MIN), 15);
});

test('t/1740: the per-call timeout accepts a whole number from 5 to 300 (a number or digits) and refuses everything else, with an ActionableError', () => {
  for (const ok of [5, 60, 300, '5', '60', '300', '060']) assert.equal(validateGhCallTimeoutS(ok), Number(ok));
  for (const bad of [...BAD, 4, 301, '4', '301', 1000]) {
    assert.throws(() => validateGhCallTimeoutS(bad), (e) => e.name === 'ActionableError' && /Goal:/.test(e.message) && /Problem:/.test(e.message) && /Location:/.test(e.message) && /Next Steps:/.test(e.message) && /not replaced by the default/.test(e.message), `must refuse ${String(typeof bad === 'bigint' ? bad + 'n' : JSON.stringify(bad))}`);
  }
});

test('t/1740: the run budget accepts a whole number from 1 to 60 minutes and refuses everything else', () => {
  for (const ok of [1, 15, 60, '1', '15', '60']) assert.equal(validateRunBudgetMin(ok), Number(ok));
  for (const bad of [...BAD, 61, '61', 100]) assert.throws(() => validateRunBudgetMin(bad), (e) => e.name === 'ActionableError', `must refuse ${String(typeof bad === 'bigint' ? bad + 'n' : JSON.stringify(bad))}`);
});

test('t/1740: ghLimitOptions carries the timeout in ms and a kill that cannot be ignored; a bad value is refused, not defaulted', () => {
  assert.deepEqual(ghLimitOptions(), { timeout: 60000, killSignal: 'SIGKILL' });
  assert.deepEqual(ghLimitOptions(5), { timeout: 5000, killSignal: 'SIGKILL' });
  assert.throws(() => ghLimitOptions(0), /ActionableError|Goal:/);
  assert.throws(() => ghLimitOptions('soon'), /Goal:/);
});

test('t/1740: runDeadlineMs is the start plus the budget; a bad budget is refused', () => {
  assert.equal(runDeadlineMs(1000), 1000 + 15 * 60000);
  assert.equal(runDeadlineMs(1000, 1), 1000 + 60000);
  assert.throws(() => runDeadlineMs(1000, 0), /Goal:/);
  assert.throws(() => runDeadlineMs(1000, 90), /Goal:/);
});

test('t/1740: a REAL process that runs past the limit is killed and the failure is NAMED (code ETIMEDOUT, signal SIGKILL), not a hang', () => {
  const t0 = Date.now();
  let err;
  try { execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...ghLimitOptions(5) }); } catch (e) { err = e; }
  assert.ok(err, 'the call must fail');
  assert.ok(Date.now() - t0 < 30000, 'it was cut near 5 s, not 120 s: ' + (Date.now() - t0) + ' ms');
  const w = whyOf(err);
  assert.match(w, /code ETIMEDOUT/);
  assert.match(w, /signal SIGKILL/);
});

test('t/1740: all three gh wrappers carry the limit: makeGh passes timeout and killSignal to the exec; pr-facts defaultGh and the writer\'s defaultGh are built with ghLimitOptions()', () => {
  const seen = [];
  const gh = makeGh(null, {}, (cmd, args, opts) => { seen.push({ cmd, opts }); return ''; });
  gh(['api', 'x']);
  assert.equal(seen[0].opts.timeout, 60000);
  assert.equal(seen[0].opts.killSignal, 'SIGKILL');
  for (const f of ['pr-facts.mjs', 'pr-doctor-gh-write.mjs']) {
    const src = fs.readFileSync(path.join(here, f), 'utf8');
    const line = src.split('\n').find((l) => /execFileSync\('gh'/.test(l));
    assert.ok(line, f + ' has its execFileSync gh line');
    assert.match(line, /\.\.\.ghLimitOptions\(\)/, f + ': the gh call carries the limit');
  }
});

// A clock that moves 10 s on every gh call, so a 1 min budget is spent after a few calls.
function clocked() {
  const fx = [load('pr-6196-approved-green-dropped-from-queue'), load('pr-consult-hold-aged')];
  const s = stubGh(fx);
  let t = Date.parse('2026-12-07T06:27:30Z');
  const gh = (args) => { t += 10_000; return s.gh(args); };
  return { gh, now: () => t, calls: s.calls, numbers: fx.map((f) => f.meta.pr) };
}

test('t/1740: sweepFacts stops reading when the run budget is spent: the PRs it did read are classified, the rest are listed as unread, none is guessed', async () => {
  const c = clocked();
  const r = await sweepFacts(REPO, { gh: c.gh, now: c.now, sleep: async () => {}, runBudgetMin: 1 });
  assert.equal(r.results.length, 1, 'one PR was read');
  assert.equal(r.results[0].number, c.numbers[0]);
  assert.deepEqual(r.unread, [c.numbers[1]]);
  assert.ok(!c.calls.some((x) => x.includes(`pulls/${c.numbers[1]}`)), 'no call was made for the unread PR');
});

test('t/1740: with room in the budget every PR is read and unread is empty; a refused budget stops the sweep before any call', async () => {
  const c = clocked();
  const r = await sweepFacts(REPO, { gh: c.gh, now: c.now, sleep: async () => {}, runBudgetMin: 60 });
  assert.equal(r.results.length, 2);
  assert.deepEqual(r.unread, []);
  const c2 = clocked();
  await assert.rejects(() => sweepFacts(REPO, { gh: c2.gh, now: c2.now, runBudgetMin: 0 }), /Goal:/);
  assert.equal(c2.calls.length, 0, 'refused before any gh call');
});

test('t/1740: run() with the budget spent exits 4, ACTS ON NOTHING (no write, no ping, no ledger file) and logs which PRs were not read', async () => {
  const c = clocked();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prdoc-1740-'));
  try {
    const ledger = path.join(dir, 'ledger.json'); const log = path.join(dir, 'log.txt');
    const lines = []; const writes = []; const pings = [];
    const code = await run(
      { repo: REPO, ledger, log, dryRun: false, sendPings: true, actClasses: new Set(['rerun']), initLedger: true, appTokenEnv: 'X', daemon: 'http://127.0.0.1:1' },
      {
        out: (l) => lines.push(l), writer: { write: (call) => { writes.push(call); return { ok: true }; }, tokens: { reads: 'user', comment: 'user', rerun: 'user' } },
        appRun: async (...a) => { pings.push(a); return { ping: 'p/1#1' }; },
        ghApp: Object.assign(c.gh, { usesApp: false }), ghUser: c.gh, ghRead: c.gh, now: c.now, budget: async () => {}, runBudgetMin: 1,
        infraOf: () => false, ownerOf: async () => ({ to: 'owner', why: 't' }),
      },
    );
    assert.equal(code, 4);
    assert.deepEqual(writes, [], 'no write');
    assert.deepEqual(pings, [], 'no ping');
    assert.ok(!fs.existsSync(ledger), 'the ledger was not written');
    const warn = lines.find((l) => /run budget was spent/.test(l));
    assert.ok(warn, 'a WARN names the spent budget');
    assert.match(warn, /1 PR\(s\) read, 1 NOT read \(#6205\)/);
    assert.match(warn, /nothing was acted on this run/);
    assert.ok(lines.some((l) => /BUDGET-SPENT/.test(l)), 'the summary line says BUDGET-SPENT');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('t/1740: a clock reading EXACTLY the deadline counts as spent (the boundary: nothing is read at start + budget)', async () => {
  const fx = [load('pr-6196-approved-green-dropped-from-queue')];
  const s = stubGh(fx);
  const start = Date.parse('2026-12-07T06:27:30Z');
  let reads = 0;
  const now = () => (reads++ === 0 ? start : start + 60_000);   // the first read sets the deadline (start + 1 min); every later read is exactly that
  const r = await sweepFacts(REPO, { gh: s.gh, now, sleep: async () => {}, runBudgetMin: 1 });
  assert.deepEqual(r.results, []);
  assert.deepEqual(r.unread, [fx[0].meta.pr]);
  assert.ok(!s.calls.some((c) => c.includes('pulls/' + fx[0].meta.pr)), 'no read at the deadline');
});
