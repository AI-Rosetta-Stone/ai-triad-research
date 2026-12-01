// t/937 (t/891 defect): the rerun job's 'Minimum interval gate' step must EXIT 0 and write the right `due=` for
// every marker state. Its last line used to be `[ -z "$last" ] && echo ...`, which returns 1 whenever a marker exists,
// so under `bash -e` the step failed exactly when it said `due=true` (marker older than the interval), and the
// t/882 re-run step was skipped on every workflow_run. The old test read only the workflow's text; this one RUNS the
// real `run:` block, the way the runner does (bash -e), and asserts BOTH the exit status and the outputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const wfPath = path.join(root, '.github', 'workflows', 'enqueue-sweep.yml');

function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();

/** PURE. The `run:` script of the step named `stepName` in a workflow's text (de-indented), or null. */
export function stepScript(yml, stepName) {
  const lines = yml.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((l) => l.includes(`- name: ${stepName}`));
  if (at < 0) return null;
  const nameIndent = /^\s*/.exec(lines[at])[0].length;
  let run = -1;
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && /^\s*/.exec(lines[i])[0].length <= nameIndent) break; // next step
    if (/^\s*run: \|\s*$/.test(lines[i])) { run = i; break; }
  }
  if (run < 0) return null;
  const runIndent = /^\s*/.exec(lines[run])[0].length;
  const body = [];
  for (let i = run + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && /^\s*/.exec(lines[i])[0].length <= runIndent) break;
    body.push(lines[i]);
  }
  const bodyIndent = Math.min(...body.filter((l) => l.trim() !== '').map((l) => /^\s*/.exec(l)[0].length));
  return body.map((l) => l.slice(bodyIndent)).join('\n');
}

const GATE = 'Minimum interval gate (t/891)';

/** Runs the gate script under `bash -e` and returns { status, due, now, stdout }. `nowEpoch` is injected with a PATH shim for `date`. */
function runGate(script, { matched = '', event = 'workflow_run', nowEpoch = 1_800_000_000, interval = '600' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 't937-'));
  try {
    const out = path.join(dir, 'github_output');
    // The script calls `date +%s`; shadow it so the age is exact. Everything else is the real script.
    const body = `date() { if [ "$1" = "+%s" ]; then echo ${nowEpoch}; else command date "$@"; fi; }\n${script}`;
    const r = spawnSync(BASH, ['-e', '-c', body], {
      encoding: 'utf8',
      env: { ...process.env, MATCHED: matched, EVENT: event, MIN_INTERVAL_SECONDS: interval, GITHUB_OUTPUT: out },
    });
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    const kv = Object.fromEntries(text.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    return { status: r.status, due: kv.due ?? null, now: kv.now ?? null, stdout: r.stdout, stderr: r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const yml = readFileSync(wfPath, 'utf8');
const script = stepScript(yml, GATE);
const NOW = 1_800_000_000;

test('t/937: the real gate script is found and bash is available', () => {
  assert.ok(BASH, 'bash is required to run the gate script');
  assert.ok(script && script.includes('MIN_INTERVAL_SECONDS'), 'the Minimum interval gate run: block was extracted');
});

/** The four cases from the ticket (+ a garbage marker). Each asserts the EXIT STATUS and the due= output. */
export function cases(run) {
  return [
    ['marker OLDER than the interval: due=true, exit 0', run({ matched: `rerun-marker-${NOW - 700}` }), { status: 0, due: 'true' }],
    ['marker FRESH (< interval): due=false, exit 0', run({ matched: `rerun-marker-${NOW - 100}` }), { status: 0, due: 'false' }],
    ['NO marker (first run or evicted): due=true, exit 0, with a warning', run({ matched: '' }), { status: 0, due: 'true', warns: true }],
    ['non-workflow_run event (schedule/dispatch): due=true, exit 0, gate skipped', run({ matched: `rerun-marker-${NOW - 100}`, event: 'schedule' }), { status: 0, due: 'true' }],
    ['a marker key that is not a number: due=true, exit 0', run({ matched: 'rerun-marker-abc' }), { status: 0, due: 'true' }],
  ];
}

test('t/937: the gate exits 0 and writes the right due= in every marker state (run under bash -e)', () => {
  for (const [name, got, want] of cases((o) => runGate(script, { nowEpoch: NOW, ...o }))) {
    assert.equal(got.status, want.status, `${name}: exit status (stderr: ${got.stderr})`);
    assert.equal(got.due, want.due, `${name}: due=`);
    if (want.due === 'true') assert.equal(got.now, String(NOW), `${name}: now= written for the marker step`);
    if (want.warns) assert.match(got.stdout, /::warning::t\/891: no sweep marker found/, `${name}: warning`);
    if (want.due === 'false') assert.match(got.stdout, /::notice::t\/891: last rerun sweep was 100s ago/, `${name}: notice`);
  }
});

test('t/937 red arm: the OLD last line (`[ -z "$last" ] && echo ...`) exits 1 on an old marker, which is the bug', () => {
  // On a tree that still has the old line, use it as is; on a fixed tree, restore it by mutation. Comment lines are
  // ignored (the fix's own comment quotes the old line).
  const code = script.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const old = /\[ -z "\$last" \] && echo/.test(code)
    ? code
    : code.replace(/if \[ -z "\$last" \]; then\n\s*(echo "::warning::[^\n]*")\n\s*fi/, '[ -z "$last" ] && $1');
  assert.match(old, /\[ -z "\$last" \] && echo/, 'the old last line is under test');
  const r = runGate(old, { nowEpoch: NOW, matched: `rerun-marker-${NOW - 700}` });
  assert.equal(r.due, 'true', 'the old script still wrote due=true');
  assert.equal(r.status, 1, 'and exited 1, failing the step exactly when it says due');
  // the other three cases were fine on the old script, so the old bug is only the old-marker arm
  assert.equal(runGate(old, { nowEpoch: NOW, matched: `rerun-marker-${NOW - 100}` }).status, 0);
  assert.equal(runGate(old, { nowEpoch: NOW, matched: '' }).status, 0);
});

test('t/937: the step still sits where the rest of the job expects it (writes marker, saves it, then checks out and re-runs)', () => {
  const names = [...yml.replace(/\r\n/g, '\n').slice(yml.indexOf('\n  rerun:')).matchAll(/^      - (?:name: (.*)|uses: .*)$/gm)].map((m) => m[1] ?? '(uses)');
  const i = names.indexOf(GATE);
  assert.ok(i > 0);
  assert.deepEqual(names.slice(i, i + 4), [GATE, 'Write the marker (t/891)', 'Save the marker (t/891)', '(uses)']);
  assert.ok(names.includes('Re-run guards that crashed RATE-LIMITED (t/882)'));
});
