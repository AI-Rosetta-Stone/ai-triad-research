// t/2132 (TL gate-signal rule 1): the 'Validate schemas' step in ci.yml turns the validator's exit code (0 ok, 1 ratchet rose, 2 could not run, other = crash) into distinct ::error:: annotations
// and exits with the script's own code. The step body is run here UNDER `bash -e -o pipefail` (what GitHub runs) with a stub `pnpm`, for every code, with and without a RATCHET: line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const skip = spawnSync('bash', ['-c', 'true']).status === 0 ? false : 'bash is not available';

function stepBody() {
  const i = CI.indexOf('        run: |\n          set +e\n          pnpm exec tsx scripts/validate-schemas.mjs');
  assert.ok(i > 0, 'the Validate schemas step body is in ci.yml');
  const lines = CI.slice(i + '        run: |\n'.length).split('\n');
  const out = [];
  for (const l of lines) { if (l !== '' && !l.startsWith('          ')) break; out.push(l.slice(10)); }
  return out.join('\n').replace(/\s+$/, '\n');
}
const toBashPath = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`) : p);

function runStep(rc, ratchetLine) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2132-'));
  try {
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'pnpm'), ['#!/usr/bin/env bash', 'echo "validating..."', ratchetLine ? `echo "${ratchetLine}"` : 'echo "no ratchet verdict here"', `exit ${rc}`].join('\n') + '\n', { mode: 0o755 });
    const summary = path.join(dir, 'summary.md'); fs.writeFileSync(summary, '');
    const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', stepBody()], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${toBashPath(bin)}:${process.env.PATH}`, RUNNER_TEMP: toBashPath(dir), GITHUB_STEP_SUMMARY: toBashPath(summary) },
    });
    return { code: r.status, out: r.stdout, err: r.stderr, summary: fs.readFileSync(summary, 'utf8') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const LINE = 'RATCHET: 3 files rose, baseline ref abc vs this run def';
const ERR = { 1: 'title=Schema violation count rose', 2: 'title=Schema validator could not run', 3: 'title=Schema validator crashed' };

for (const rc of [0, 1, 2, 3, 7]) {
  for (const withLine of [true, false]) {
    test(`Validate schemas step under bash -e -o pipefail: validator exit ${rc}, ${withLine ? 'WITH' : 'WITHOUT'} a RATCHET line: the step exits ${rc}, with ${rc === 0 ? 'no annotation' : 'exactly one right annotation'} and the summary line`, { skip }, () => {
      const r = runStep(rc, withLine ? LINE : null);
      assert.equal(r.code, rc, `exit code (stdout: ${r.out} stderr: ${r.err})`);
      const annotations = r.out.split('\n').filter((l) => l.startsWith('::error'));
      if (rc === 0) { assert.deepEqual(annotations, []); assert.equal(r.summary, ''); return; }
      assert.equal(annotations.length, 1, r.out);
      const want = rc === 1 ? ERR[1] : rc === 2 ? ERR[2] : ERR[3];
      assert.ok(annotations[0].includes(want), annotations[0]);
      if (rc >= 3) assert.ok(annotations[0].includes(`exited ${rc}`), annotations[0]);
      if (withLine) { assert.ok(annotations[0].includes(LINE) && r.summary.includes(LINE), `${annotations[0]} | ${r.summary}`); }
      else {
        // the ${last:-...} fallback runs: the no-line wording, never an empty message and never a silent exit 1
        assert.ok(/no RATCHET line printed|a violation count rose \(no RATCHET line printed\)/.test(annotations[0]), annotations[0]);
        assert.ok(/no RATCHET line printed/.test(r.summary), r.summary);
      }
      if (rc === 2) assert.ok(annotations[0].includes('NOT a rise, NOT a pass'), annotations[0]);
    });
  }
}

test('the grep that reads the RATCHET line cannot abort the step when there is no match (|| true inside the pipeline)', () => {
  assert.match(CI, /last=\$\(\{ grep -E '\^RATCHET:' "\$RUNNER_TEMP\/validate-schemas\.log" \|\| true; \} \| tail -n 1/);
});
