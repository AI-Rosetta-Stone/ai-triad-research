// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2029: pins the exact options each script below passes when it starts `gh` (reply size limit, stdio, windowsHide),
// so moving them to one shared helper can't change a limit or what reaches the console.
// Each script runs in a child process whose child_process functions are replaced before it loads: nothing is started
// and nothing reaches GitHub.
// Run: node --test operations/devops/gh-cli.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gh } from './gh-cli.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIB = 1024 * 1024;
const CAPTURED = ['ignore', 'pipe', 'pipe'];

// Loaded with --import, before the script: records every `gh` start, then refuses it, and refuses any other process.
const RECORDER = `data:text/javascript,${encodeURIComponent(`
import cp from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const refuse = (how) => (file, args, options) => {
  if (file === 'gh') appendFileSync(process.env.GH_RECORD_FILE, JSON.stringify({ how, args, options }) + '\\n');
  throw new Error('refused by the test: ' + file);
};
for (const how of ['execFileSync', 'execFile', 'spawnSync', 'spawn', 'execSync', 'exec']) cp[how] = refuse(how);
syncBuiltinESMExports();
`)}`;

/** Runs node with `argv` under the recorder; returns the `gh` starts it recorded. */
function ghStarts(argv) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gh-cli-test-'));
  try {
    const file = path.join(dir, 'starts.jsonl');
    const r = spawnSync(process.execPath, ['--import', RECORDER, ...argv], { encoding: 'utf8', timeout: 60000, env: { ...process.env, GH_RECORD_FILE: file } });
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { assert.fail(`no gh start was recorded; exit ${r.status}\n${r.stdout}\n${r.stderr}`); }
    return text.trim().split('\n').map((l) => JSON.parse(l));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const asCli = (script, ...args) => [path.join(here, script), ...args];
const calling = (script, expr) => ['--input-type=module', '-e',
  `const m = await import(${JSON.stringify(pathToFileURL(path.join(here, script)).href)}); try { await (${expr}); } catch {}`];

const PINS = [
  { name: 'pr-volume-metric', argv: asCli('pr-volume-metric.mjs', 'o/r'), options: { encoding: 'utf8', maxBuffer: 256 * MIB, stdio: CAPTURED } },
  { name: 'quality-wait-report fetchPrs', argv: calling('quality-wait-report.mjs', "m.fetchPrs('o/r', '2026-12-09')"), options: { encoding: 'utf8', maxBuffer: 256 * MIB } },
  { name: 'quality-wait-report main', argv: calling('quality-wait-report.mjs', "m.main(['--repo', 'o/r'])"), options: { encoding: 'utf8', maxBuffer: 256 * MIB } },
  { name: 'fleet-delivery-report', argv: asCli('fleet-delivery-report.mjs', '--repo', 'o/r'), options: { encoding: 'utf8', maxBuffer: 64 * MIB } },
  { name: 'ci-make-room', argv: calling('ci-make-room.mjs', "m.makeRoom({ repo: 'o/r', log() {} })"), options: { encoding: 'utf8', maxBuffer: 64 * MIB, windowsHide: true } },
  { name: 'stuck-pr-ping', argv: calling('stuck-pr-ping.mjs', "m.readPrFacts('o/r', [1])"), options: { encoding: 'utf8', maxBuffer: 64 * MIB, stdio: CAPTURED } },
  { name: 'rate-limit-spend', argv: asCli('rate-limit-spend.mjs', '--repo', 'o/r'), options: { encoding: 'utf8', maxBuffer: 256 * MIB } },
];

for (const pin of PINS) {
  test(`${pin.name}: starts gh with exactly today's options`, () => {
    const starts = ghStarts(pin.argv);
    for (const s of starts) {
      assert.equal(s.how, 'execFileSync');
      assert.ok(Array.isArray(s.args) && s.args.length > 0, 'gh gets its arguments as a list');
      assert.deepEqual(s.options, pin.options);
    }
  });
}

test('gh(): text output and a 64 MiB limit by default; an option the caller passes wins; the error is not wrapped', () => {
  const seen = [];
  const fake = (file, args, options) => { seen.push({ file, args, options }); return 'reply'; };
  assert.equal(gh(['api', 'x'], undefined, fake), 'reply');
  assert.deepEqual(seen[0], { file: 'gh', args: ['api', 'x'], options: { encoding: 'utf8', maxBuffer: 64 * MIB } });
  gh(['api', 'x'], { maxBuffer: 5, timeout: 7, encoding: 'latin1' }, fake);
  assert.deepEqual(seen[1].options, { encoding: 'latin1', maxBuffer: 5, timeout: 7 });
  const boom = Object.assign(new Error('gh failed'), { status: 1, stderr: 'HTTP 404' });
  assert.throws(() => gh(['api', 'x'], {}, () => { throw boom; }), (e) => e === boom);
});
