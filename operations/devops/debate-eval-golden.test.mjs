// t/1085: ci.yml debate-eval. The Tier-2 golden step needs the data repo (it died with "Data root ... does not exist"), and because it is
// continue-on-error a dead golden step reads "success": the follow-up step must make the failure, and WHY, visible (TL p/9#1190).
// Text-based (the convention of the workflow tests here). The warning step's shell is extracted from ci.yml and RUN, in the failing
// case and the succeeding case. CI_YML overrides the file (used to prove the red arm against a ci.yml without the fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ciYml = process.env.CI_YML ?? path.join(root, '.github', 'workflows', 'ci.yml');
const text = readFileSync(ciYml, 'utf8').replace(/\r\n/g, '\n');

/** The debate-eval job's text: from its 2-space key to the next 2-space key. */
function jobText() {
  const start = text.indexOf('\n  debate-eval:\n');
  assert.ok(start >= 0, 'ci.yml has a debate-eval job');
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z0-9_-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The job's steps, each as its raw text (a step starts at `      - `). */
function steps() {
  const body = jobText().split('\n    steps:\n')[1] ?? '';
  return body.split(/\n(?=      - )/).filter((s) => s.trim().startsWith('- ') || s.trim().startsWith('#') === false).map((s) => s.trimEnd());
}
const stepNamed = (re) => steps().find((s) => re.test(s));

/** The `run: |` script of a step, dedented. */
function runScript(step) {
  const m = /\n        run: \|\n((?: {10}.*\n?|\n)+)/.exec(`${step}\n`);
  assert.ok(m, 'the step has a run: | block');
  return m[1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
}

test('the data repo is checked out, with the shared composite, before the golden step; the checkout is annotation-only too', () => {
  const all = steps();
  const checkout = all.findIndex((s) => /uses: \.\/\.github\/actions\/checkout-ai-triad-data/.test(s));
  const golden = all.findIndex((s) => /Run golden debate evals \(Tier 2\)/.test(s));
  assert.ok(checkout >= 0, 'debate-eval has the ai-triad-data checkout step');
  assert.ok(golden >= 0, 'debate-eval has the golden step');
  assert.ok(checkout < golden, 'the data checkout precedes the golden step');
  assert.match(all[checkout], /continue-on-error: true/, 'every step in this job is annotation-only');
});

test('the golden step keeps continue-on-error, has an id, and tees its output to a file for the warning step', () => {
  const g = stepNamed(/Run golden debate evals \(Tier 2\)/);
  assert.ok(g, 'golden step exists');
  assert.match(g, /id: golden/);
  assert.match(g, /continue-on-error: true/, 'annotation-only by decision');
  assert.match(g, /tee "\$RUNNER_TEMP\/golden\.log"/);
  assert.match(g, /set -o pipefail/, 'tee must not hide the CLI\'s failure');
});

test('the warning step reads steps.golden.outcome (the failure case), and carries the reason as an annotation and a summary line', () => {
  const w = stepNamed(/Say why the golden step failed/);
  assert.ok(w, 'a step after the golden step reports its failure');
  assert.match(w, /if: always\(\) && \(steps\.golden\.outcome == 'failure' \|\| steps\.golden\.outcome == 'cancelled'\)/, 't/1356: a timeout (cancelled) is reported as well as a failure');
  assert.match(w, /GOLDEN_OUTCOME: \$\{\{ steps\.golden\.outcome \}\}/);
  assert.ok(steps().indexOf(w) > steps().findIndex((s) => /id: golden/.test(s)), 'it comes after the golden step');
});

function runWarning({ outcome, log }) {
  const w = stepNamed(/Say why the golden step failed/);
  assert.ok(w, 'the warning step exists (red arm: a ci.yml without the fix has none)');
  const dir = mkdtempSync(path.join(os.tmpdir(), 't1085-'));
  try {
    const logFile = path.join(dir, 'golden.log');
    const summary = path.join(dir, 'summary.md');
    if (log !== null) writeFileSync(logFile, log);
    const sh = process.env.BASH_BIN || 'bash';
    const r = spawnSync(sh, ['-c', runScript(w)], { encoding: 'utf8', env: { ...process.env, GOLDEN_OUTCOME: outcome, GOLDEN_LOG: logFile, GITHUB_STEP_SUMMARY: summary } });
    return { code: r.status, out: r.stdout, err: r.stderr, summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('FAILING case: outcome failure + the FATAL line in the output -> ::warning:: and a summary line carry that reason', () => {
  const fatal = "[debate-cli] FATAL: Goal: Resolve data repository root; Error: Data root '/home/runner/work/x/ai-triad-data' (from .aitriad.json data_root: '../ai-triad-data') does not exist";
  const r = runWarning({ outcome: 'failure', log: `> pnpm exec tsx\nstarting\n${fatal}\n##[error]Process completed with exit code 1\n` });
  assert.equal(r.code, 0, r.err);
  const expected = `debate-eval Tier 2 (golden) FAILED: ${fatal}; the job stays green by decision (annotation-only), this line is the signal`;
  assert.ok(r.out.includes(`::warning::${expected}`), `annotation carries the reason: ${r.out}`);
  assert.equal(r.summary.trim(), expected, 'the job summary carries the same line');
});

test('FAILING case with no FATAL/Error: line still says it failed, and says it found no reason', () => {
  const r = runWarning({ outcome: 'failure', log: 'all quiet\n' });
  assert.match(r.out, /::warning::debate-eval Tier 2 \(golden\) FAILED: no FATAL or Error: line/);
  assert.match(r.summary, /FAILED: no FATAL or Error: line/);
  const missing = runWarning({ outcome: 'failure', log: null });
  assert.match(missing.out, /::warning::.*FAILED: no FATAL or Error: line/, 'a missing log file is not a crash');
});

test('SUCCESS case: outcome success prints nothing and writes no summary', () => {
  const r = runWarning({ outcome: 'success', log: "FATAL: stale line from some earlier run\n" });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.equal(r.summary, '');
});

// t/1356: the golden step timed out (10 min, cancelled) on main and the warning step stayed silent, because it ran only on 'failure'.
test('CANCELLED case (t/1356): a timeout prints a ::warning:: and a summary line that say CANCELLED, with the reason line from the output', () => {
  const r = runWarning({ outcome: 'cancelled', log: '[debate-cli] Running fixture: 002\nError: API error 429\n' });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /::warning::debate-eval Tier 2 \(golden\) CANCELLED \(a timeout or a cancelled run, not a pass\): Error: API error 429; the job stays green by decision/);
  assert.match(r.summary, /CANCELLED \(a timeout or a cancelled run, not a pass\)/);
  const none = runWarning({ outcome: 'cancelled', log: null });
  assert.match(none.out, /::warning::.*CANCELLED.*no FATAL or Error: line/, 'a missing log is not a crash');
});

test('an outcome that is neither failure nor cancelled (skipped, success) stays silent', () => {
  for (const outcome of ['skipped', 'success']) {
    const r = runWarning({ outcome, log: 'Error: stale\n' });
    assert.equal(r.out, '', outcome);
    assert.equal(r.summary, '', outcome);
  }
});

// Setup that has no timeout of its own (checkout, pnpm, node, Tier 1, the data checkout): allowance in minutes (TL p/9#1428).
const SETUP_ALLOWANCE_MIN = 3;

test("the job timeout covers every earlier step's own timeout plus the golden step's plus a setup allowance, so the golden step times out first and the warning step can still run (t/1356)", () => {
  const jobMin = Number(/\n    timeout-minutes: (\d+)/.exec(jobText())?.[1]);
  const all = steps();
  const goldenAt = all.findIndex((s) => /Run golden debate evals \(Tier 2\)/.test(s));
  const stepMin = (s) => Number(/\n        timeout-minutes: (\d+)/.exec(`\n${s}`)?.[1] ?? 0);
  const goldenMin = stepMin(all[goldenAt]);
  const before = all.slice(0, goldenAt).reduce((n, s) => n + stepMin(s), 0);
  assert.ok(goldenMin > 0, 'the golden step has its own timeout-minutes');
  assert.ok(before >= 8, `the Tier 2 install step's own cap (8) is counted among the earlier steps, got ${before}`);
  assert.ok(Number.isFinite(jobMin), 'the job has timeout-minutes');
  assert.ok(jobMin >= before + goldenMin + SETUP_ALLOWANCE_MIN, `job timeout ${jobMin} must be at least ${before} (earlier steps) + ${goldenMin} (golden) + ${SETUP_ALLOWANCE_MIN} (setup) = ${before + goldenMin + SETUP_ALLOWANCE_MIN}`);
});
