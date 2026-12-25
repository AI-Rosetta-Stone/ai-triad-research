// t/3301: runs the topic workflow's own check script, taken from topic-check.yml, against made-up topics.
// Needs pwsh. Run: node --test operations/devops/topic-pack/topic-check.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..', '..');
const yml = fs.readFileSync(path.join(here, 'topic-check.yml'), 'utf8').replace(/\r\n/g, '\n');
const script = yml.split(/\n {8}run: \|\n/)[1].replace(/^ {10}/gm, '');

function makePack(change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3301-'));
  fs.cpSync(path.join(repo, 'lib', 'topic', '__fixtures__', 'two-pack', 'pack-a'), dir, { recursive: true });
  change(dir);
  return dir;
}

function check(dir, platform = repo) {
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 't3301-script-'));
  const file = path.join(holder, 'check.ps1');
  fs.writeFileSync(file, script);
  try {
    const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', file], { cwd: dir, encoding: 'utf8', env: { ...process.env, PLATFORM_DIR: platform } });
    assert.equal(r.error, undefined, 'pwsh must run');
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally { fs.rmSync(holder, { recursive: true, force: true }); }
}

/** The lines the runner would read as workflow commands: those outside a stop-commands block. */
function commands(out) {
  const lines = out.split(/\r?\n/);
  const found = [];
  let stop = null;
  for (const l of lines) {
    if (stop) { if (l === `::${stop}::`) stop = null; continue; }
    const s = /^::stop-commands::(.+)$/.exec(l);
    if (s) stop = s[1]; else if (l.startsWith('::')) found.push(l);
  }
  return found;
}

const withPack = (change, run) => { const dir = makePack(change); try { run(check(dir), dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

test('a good topic passes, and its hooks and scripts are never run', () => {
  const marker = path.join(os.tmpdir(), `t3301-ran-${process.pid}`);
  fs.rmSync(marker, { force: true });
  const planted = `Set-Content -LiteralPath '${marker}' -Value ran\n`;
  withPack((dir) => {
    for (const f of [['.git', 'hooks', 'pre-commit'], ['setup', 'planted.ps1'], ['profile.ps1']]) {
      fs.mkdirSync(path.join(dir, ...f.slice(0, -1)), { recursive: true });
      fs.writeFileSync(path.join(dir, ...f), planted);
    }
  }, (r) => {
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /topic-check: 0 error\(s\)/);
    assert.equal(fs.existsSync(marker), false, 'nothing in the topic ran');
  });
});

test('a bad topic.json fails with an error on that file', () => {
  withPack((dir) => fs.writeFileSync(path.join(dir, 'topic.json'), '{ not json'), (r) => {
    assert.equal(r.code, 1, r.out);
    assert.ok(commands(r.out).some((l) => l.startsWith('::error file=topic.json,title=manifest_json::')), r.out);
  });
});

test('a planted key fails, and the value is not printed', () => {
  const key = `AIza${'A1b2C3d4E5'.repeat(4).slice(0, 35)}`;
  withPack((dir) => fs.writeFileSync(path.join(dir, 'notes.md'), `my key: ${key}\n`), (r) => {
    assert.equal(r.code, 1, r.out);
    assert.ok(commands(r.out).some((l) => l.startsWith('::error file=notes.md,line=1,')), r.out);
    assert.equal(r.out.includes(key), false);
  });
});

test('text from the topic cannot write a workflow command', () => {
  withPack((dir) => {
    const file = path.join(dir, 'taxonomy', 'data', 'situations.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.nodes[0].id = 'x\n::error::planted';
    data.nodes[0].interpretations = null;
    fs.writeFileSync(file, JSON.stringify(data));
  }, (r) => {
    assert.equal(commands(r.out).some((l) => l.startsWith('::error::planted')), false, r.out);
    assert.ok(commands(r.out).some((l) => l.includes('x%0A::error::planted')), 'the id is still reported, escaped');
  });
});

test('a checker that crashes fails the job, and its message is only printed while commands are off', () => {
  const platform = fs.mkdtempSync(path.join(os.tmpdir(), 't3301-broken-'));
  const mod = path.join(platform, 'scripts', 'RosettaStone');
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(path.join(mod, 'RosettaStone.psd1'), "@{ RootModule = 'RosettaStone.psm1'; ModuleVersion = '1.0' }\n");
  fs.writeFileSync(path.join(mod, 'RosettaStone.psm1'), 'throw "boom`n::error::planted ##[error]planted"\n');
  const dir = makePack();
  try {
    const r = check(dir, platform);
    assert.equal(r.code, 1, r.out);
    const outside = [];
    let stop = null;
    for (const l of r.out.split(/\r?\n/)) {
      if (stop) { if (l === `::${stop}::`) stop = null; continue; }
      const s = /^::stop-commands::(.+)$/.exec(l);
      if (s) stop = s[1]; else outside.push(l);
    }
    assert.equal(outside.join('\n').includes('planted'), false, r.out);
    assert.ok(commands(r.out).some((l) => l.startsWith('::error title=checker_failed::')), r.out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(platform, { recursive: true, force: true });
  }
});

test('the workflow pins the checker to a full commit, keeps the job name, and asks for no credential', () => {
  assert.match(yml, /\non:\n {2}push:\n {4}branches: \[main\][^\n]*\n {2}pull_request:\n/, 'push is main only, so a pull request branch is checked once');
  assert.match(yml, /ref: [0-9a-f]{40} /);
  assert.match(yml, /\njobs:\n(?: {2}#.*\n)? {2}topic-check:\n/);
  assert.doesNotMatch(yml, /secrets\./);
  assert.equal(yml.match(/persist-credentials: false/g).length, 2);
});
