// t/2834: fail-closed discovery guard for the runner webhook regression tests
// (deploy/azure/runner/function/github-webhook.test.mjs), run from the ci.yml
// gate-self-health job.
//
// Rule 1 (docs/CodeReview/gate-signal-integrity.md): a gate whose failure mode was
// never triggered is assumed. This predicate is the gate's decision site; one fault
// per condition is proven by runner-webhook-guard.test.mjs in the same PR. Fail
// closed: any count that is missing, unparseable, or outside its expected value is
// a problem; the verdict is ok only when all six conditions hold.
//
// Conditions (each a decision site, named in the tests):
//   C1 tests missing or < 14     (the file defines 14 tests; fewer means discovery broke)
//   C2 pass  missing or < 14     (every test must actually run and pass)
//   C3 fail  missing or != 0     (a failing test must fail the step)
//   C4 cancelled missing or != 0 (a cancelled test must fail the step)
//   C5 skipped missing or != 0   (a skipped test must fail the step)
//   C6 todo    missing or != 0   (a todo test must fail the step)

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const FIELDS = Object.freeze(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']);
// t/2925, t/3021: the webhook test file defines 14 tests (4 original + 6 job-id refusal + 4 webhook-secret refusal cases); EXPECTED follows the file.
export const EXPECTED = Object.freeze({ tests: 14, pass: 14, fail: 0, cancelled: 0, skipped: 0, todo: 0 });

/** PURE. Parse a node --test TAP/summary text into counts; every field is a number or null when absent/unparseable. */
export function parseSummary(text) {
  const counts = {};
  for (const f of FIELDS) counts[f] = null;
  const re = /^#\s*(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\b/gim;
  let m;
  while ((m = re.exec(String(text ?? ''))) !== null) {
    const key = String(m[1]).toLowerCase();
    if (counts[key] === null) counts[key] = Number(m[2]); // first occurrence wins
  }
  return counts;
}

/** PURE. The six fail-closed conditions. Returns { ok, problems: [{ site, field, value, expected }] }. */
export function guardVerdict(counts) {
  const c = counts ?? {};
  const problems = [];
  const check = (field, ok) => {
    if (!ok) problems.push({ site: `guardVerdict:${field}`, field, value: c[field] ?? null, expected: EXPECTED[field] });
  };
  check('tests', Number.isInteger(c.tests) && c.tests >= EXPECTED.tests);
  check('pass', Number.isInteger(c.pass) && c.pass >= EXPECTED.pass);
  check('fail', Number.isInteger(c.fail) && c.fail === EXPECTED.fail);
  check('cancelled', Number.isInteger(c.cancelled) && c.cancelled === EXPECTED.cancelled);
  check('skipped', Number.isInteger(c.skipped) && c.skipped === EXPECTED.skipped);
  check('todo', Number.isInteger(c.todo) && c.todo === EXPECTED.todo);
  return { ok: problems.length === 0, problems };
}

// CLI: node runner-webhook-guard.mjs [file] — reads node --test output (file or stdin),
// prints the summary line and the verdict, exits 0 (ok) or 1 (problems). Used by ci.yml.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv[2];
  let text;
  try {
    text = arg ? readFileSync(arg, 'utf8') : readFileSync(0, 'utf8');
  } catch (e) {
    // t/2834#12 (DevOps Lead; TL concurs p/9#2380): a read failure is reported as it is —
    // ::error:: naming the input path and the original error — and exits 1 directly. It is
    // never substituted with empty input (silent diagnostic degradation, docs/error-handling.md).
    const source = arg ?? 'stdin (fd 0)';
    console.log(`::error::runner-webhook-guard: cannot read node --test output from ${source}: ${e?.message ?? String(e)} — fail closed; next: fix the webhook-test step's capture input and re-run`);
    process.exit(1);
  }
  const counts = parseSummary(text);
  const summary = FIELDS.map((f) => `${f}=${counts[f] === null ? '?' : counts[f]}`).join(' ');
  console.log(`summary: ${summary}`);
  const v = guardVerdict(counts);
  if (v.ok) {
    console.log('guard: ok');
    process.exit(0);
  }
  for (const p of v.problems) {
    console.log(`::error::runner webhook tests: ${p.field}=${p.value} (expected ${p.expected}) — next: inspect the webhook-test step's raw node --test output above; the t/2834 guard fails closed on any missing or unexpected count`);
  }
  process.exit(1);
}