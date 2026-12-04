// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 review fixes: B1 (collect aborts on an environment failure, WARNs on a file that does not parse) and the size state as of `until`.
// Run: node --test operations/devops/cohesion/test/review-fixes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collect, sizeStates } from '../collect.mjs';
import { loadConfig, makeWarn } from '../util.mjs';

const { config, configSha } = loadConfig();
const T0 = Date.parse('2026-06-01T12:00:00Z');
const DAY = 86400000;

function repoWith(commits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cohesion-rf-'));
  const g = (day, ...args) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=d@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: new Date(T0 + day * DAY).toISOString(), GIT_COMMITTER_DATE: new Date(T0 + day * DAY).toISOString() },
  });
  g(0, 'init', '-q', '-b', 'main');
  for (const { day, msg, files } of commits) {
    for (const [p, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); }
    g(day, 'add', '-A'); g(day, 'commit', '-q', '-m', msg);
  }
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const lines = (n) => `${Array.from({ length: n }, (_, i) => `// line ${i}`).join('\n')}\n`;
const bigPs = `${Array.from({ length: 900 }, (_, i) => `# line ${i}`).join('\n')}\nfunction Get-One { 1 }\n`;

test('B1: an environment failure from an extractor aborts collect; it is not a skipped file', async () => {
  const r = repoWith([{ day: 1, msg: 't/1: seed', files: { 'scripts/big.ps1': bigPs } }]);
  try {
    const env = Object.assign(new Error('pwsh failed: not found'), { actionable: true });
    await assert.rejects(collect({ repo: r.dir, config, configSha, toolsRoot: r.dir, warn: makeWarn([], true), deps: { extractors: { '.ps1': () => { throw env; } } } }), /pwsh failed/);
  } finally { r.done(); }
});

test('B1: pwsh genuinely missing aborts the collect run (real measure.mjs, AITRIAD_PWSH points nowhere)', async () => {
  const r = repoWith([{ day: 1, msg: 't/1: seed', files: { 'scripts/big.ps1': bigPs } }]);
  const saved = process.env.AITRIAD_PWSH;
  process.env.AITRIAD_PWSH = path.join(r.dir, 'no-such-pwsh');
  try {
    await assert.rejects(collect({ repo: r.dir, config, configSha, toolsRoot: r.dir, warn: makeWarn([], true) }), (e) => /pwsh failed/.test(e.message));
  } finally { if (saved === undefined) delete process.env.AITRIAD_PWSH; else process.env.AITRIAD_PWSH = saved; r.done(); }
});

test('B1: a file that does not parse (kind parse) is a WARN naming file and commit, and collect goes on', async () => {
  const r = repoWith([{ day: 1, msg: 't/1: seed', files: { 'scripts/big.ps1': bigPs } }]);
  try {
    const parse = Object.assign(new Error('the file does not parse: Missing closing brace'), { actionable: true, kind: 'parse' });
    const warn = makeWarn([], true);
    const s = await collect({ repo: r.dir, config, configSha, toolsRoot: r.dir, warn, deps: { extractors: { '.ps1': () => { throw parse; } } } });
    assert.equal(s.files['scripts/big.ps1'].skipped, 'unparsable');
    assert.ok(s.warnings.some((w) => /^skipped scripts\/big\.ps1: unparsable at [0-9a-f]{10} \(the file does not parse/.test(w)), s.warnings.join('\n'));
  } finally { r.done(); }
});

const sizeCfg = { ceilings: { source: 100, nearFraction: 0.03, exemptions: { 'src/exempt.ts': 80 } } };
const filesOf = (dir, list) => Object.fromEntries(list.map((f) => [f, { lines: fs.readFileSync(path.join(dir, f), 'utf8').split('\n').length - 1 }]));

test('size state is as of `until`: lines and nearDays never use commits after it', () => {
  const r = repoWith([
    { day: 1, msg: 'a', files: { 'src/grew.ts': lines(50), 'src/steady.ts': lines(99), 'src/exempt.ts': lines(80) } },
    { day: 20, msg: 'b', files: { 'src/grew.ts': lines(99), 'src/steady.ts': lines(150), 'src/exempt.ts': lines(120) } },
    { day: 21, msg: 'c', files: { 'src/new.ts': lines(99) } },
  ]);
  try {
    const list = ['src/grew.ts', 'src/steady.ts', 'src/exempt.ts', 'src/new.ts'];
    const files = filesOf(r.dir, list);
    const until = new Date(T0 + 10 * DAY).toISOString();
    const s = sizeStates(r.dir, sizeCfg, list, files, until, () => {});
    assert.equal(s['src/grew.ts'], undefined, 'it was 50 lines at until; the 99 lines at HEAD are the future');
    assert.equal(s['src/new.ts'], undefined, 'it did not exist at until');
    assert.deepEqual(s['src/steady.ts'], { ceiling: 100, exempt: false, lines: 99, nearDays: 9, growth: null });
    assert.deepEqual(s['src/exempt.ts'], { ceiling: 80, exempt: true, lines: 80, nearDays: 9, growth: 0 });
    // with until at the newest commit, HEAD is the state
    const head = sizeStates(r.dir, sizeCfg, list, files, new Date(T0 + 21 * DAY).toISOString(), () => {});
    assert.equal(head['src/grew.ts'].lines, 99);
    assert.equal(head['src/exempt.ts'].growth, 0.5);
    assert.equal(head['src/new.ts'].lines, 99);
  } finally { r.done(); }
});
