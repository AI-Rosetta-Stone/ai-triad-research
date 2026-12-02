// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1003: .github/ci/check-workflow-yaml.py must fail on a workflow that does not parse (#5801 merged deploy-infra.yml
// with `run: echo "apply=false: ..."`, a plain scalar whose `: ` made it a mapping; GitHub refused the file and
// workflow-lint, which is text-only, said nothing). Every rule is two-armed: a fixture that must FAIL and its corrected
// twin that must PASS, plus the real tree. The CI job and the pre-push hook are pinned too.
// Needs python with PyYAML (ci.yml installs PyYAML==6.0.3 in the jobs that run this file). Without PyYAML the tests FAIL
// on purpose, like the check itself: a gate that cannot run is not a pass.
// Run: node --test operations/devops/check-workflow-yaml.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const SCRIPT = path.join(ROOT, '.github', 'ci', 'check-workflow-yaml.py');
const CHECKS = path.join(here, 'pre-push-checks.sh');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const PY = ['python3', 'python'].find((c) => spawnSync(c, ['-c', 'import sys'], { stdio: 'ignore' }).status === 0);
const SH = ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));

test('the environment has python with PyYAML (this suite and the CI check fail without it, by design)', () => {
  assert.ok(PY, 'no working python3/python on PATH');
  const r = spawnSync(PY, ['-I', '-c', 'import yaml'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `PyYAML is not importable by ${PY}: ${r.stderr}. Install it: pip install 'PyYAML==6.0.3'`);
});

function tmpRoot() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-'));
  fs.mkdirSync(path.join(d, '.github', 'workflows'), { recursive: true });
  return d;
}
/** Writes workflow fixtures into a scratch root and runs the real script against it (isolated, python -I). */
function run(files, { args = [], noSite = false, cwd } = {}) {
  const d = tmpRoot();
  for (const [name, text] of Object.entries(files)) {
    const p = path.join(d, '.github', 'workflows', name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  const pyArgs = [...(noSite ? ['-I', '-S'] : ['-I']), SCRIPT, '--root', d, ...args];
  const r = spawnSync(PY, pyArgs, { encoding: 'utf8', cwd: cwd ?? d });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, root: d };
}

const GOOD = 'name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n';
// The #5801 mistake: a plain scalar containing ": ".
const COLON = 'name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "apply=false: nothing"\n';
const COLON_FIXED = 'name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          echo "apply=false: nothing"\n';

test('the #5801 mistake (a colon-space inside a plain scalar) FAILS with file, line and column; its block-scalar twin passes', () => {
  const bad = run({ 'bad.yml': COLON });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /\.github\/workflows\/bad\.yml:8:\d+: error: YAML does not parse/, 'file:line:col is named');
  assert.match(bad.out, /::error file=\.github\/workflows\/bad\.yml,line=8,col=\d+::/, 'a GitHub annotation is written');
  const fixed = run({ 'bad.yml': COLON_FIXED });
  assert.equal(fixed.code, 0, fixed.out);
});

test('a missing `on:` trigger FAILS (the 422 was "no workflow_dispatch trigger"); an empty one fails; the real trigger shapes pass', () => {
  const noOn = run({ 'x.yml': 'name: x\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n' });
  assert.equal(noOn.code, 1, noOn.out);
  assert.match(noOn.out, /no `on:` trigger/);
  for (const empty of ['on:\n', 'on: []\n', 'on: {}\n', 'on: ""\n']) {
    const r = run({ 'x.yml': `name: x\n${empty}jobs: {}\n` });
    assert.equal(r.code, 1, `empty trigger ${JSON.stringify(empty)} passed: ${r.out}`);
    assert.match(r.out, /trigger is empty/);
  }
  for (const ok of ['on: push\n', 'on: [push, pull_request]\n', 'on:\n  push:\n    branches: [main]\n', 'on:\n  workflow_dispatch:\n']) {
    const r = run({ 'x.yml': `name: x\n${ok}jobs: {}\n` });
    assert.equal(r.code, 0, `trigger ${JSON.stringify(ok)} failed: ${r.out}`);
  }
});

test('a duplicate key FAILS (safe_load keeps the last one silently, GitHub refuses the file); the same file without it passes', () => {
  const dup = run({ 'x.yml': 'name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    runs-on: macos-latest\n    steps:\n      - run: echo ok\n' });
  assert.equal(dup.code, 1, dup.out);
  assert.match(dup.out, /duplicate key 'runs-on'/);
  assert.match(dup.out, /x\.yml:\d+:\d+/);
  assert.equal(run({ 'x.yml': GOOD }).code, 0);
});

test('more than one document FAILS; a top-level list FAILS; a UTF-8 BOM is accepted; invalid UTF-8 FAILS', () => {
  assert.equal(run({ 'x.yml': `${GOOD}---\n${GOOD}` }).code, 1);
  const list = run({ 'x.yml': '- a\n- b\n' });
  assert.equal(list.code, 1, list.out);
  assert.match(list.out, /top level is not a mapping/);
  assert.equal(run({ 'x.yml': `\uFEFF${GOOD}` }).code, 0, 'a BOM must not fail a workflow GitHub accepts');
  const d = tmpRoot();
  fs.writeFileSync(path.join(d, '.github', 'workflows', 'x.yml'), Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));
  const r = spawnSync(PY, ['-I', SCRIPT, '--root', d], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /not valid UTF-8/);
});

test('.yaml files are checked as well as .yml; a bad file among good ones fails the whole run and names only the bad one', () => {
  const r = run({ 'a.yml': GOOD, 'b.yaml': COLON, 'c.yml': GOOD });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /b\.yaml:\d+:\d+: error/);
  assert.doesNotMatch(r.out, /a\.yml:\d+/);
  assert.doesNotMatch(r.out, /c\.yml:\d+/);
  assert.match(r.out, /1 problem\(s\) in 3 file\(s\)/);
  assert.equal(run({ 'a.yml': GOOD, 'b.yaml': GOOD, 'c.yml': GOOD }).code, 0);
});

test('FAIL CLOSED: a missing PyYAML exits 2 and says nothing was checked (never a pass)', () => {
  // -S drops site-packages, so `import yaml` fails exactly as on a machine without PyYAML.
  const r = run({ 'x.yml': GOOD }, { noSite: true });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /PyYAML is not importable/);
  assert.match(r.out, /NO workflow was checked/);
  assert.doesNotMatch(r.out, /parse and have a trigger/);
  // And with a BAD file it must not pass either.
  assert.equal(run({ 'x.yml': COLON }, { noSite: true }).code, 2);
});

test('FAIL CLOSED: no workflow files at all exits 2 (a check that looks at nothing must not pass); a missing folder too', () => {
  const empty = run({});
  assert.equal(empty.code, 2, empty.out);
  assert.match(empty.out, /no workflow files found/);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-nofolder-'));
  const r = spawnSync(PY, ['-I', SCRIPT, '--root', d], { encoding: 'utf8' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const unknown = spawnSync(PY, ['-I', SCRIPT, '--nope'], { encoding: 'utf8' });
  assert.equal(unknown.status, 2);
});

test('python -I isolation: a planted yaml.py in the working directory cannot fake a pass', () => {
  const planted = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-planted-'));
  fs.writeFileSync(path.join(planted, 'yaml.py'), 'import sys\nsys.stdout.write("planted yaml imported\\n")\nsys.exit(0)\n');
  const r = run({ 'x.yml': COLON }, { cwd: planted });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /planted yaml imported/);
});

test('explicit files: the pre-push mode checks exactly the named files', () => {
  const d = tmpRoot();
  fs.writeFileSync(path.join(d, '.github', 'workflows', 'good.yml'), GOOD);
  fs.writeFileSync(path.join(d, '.github', 'workflows', 'bad.yml'), COLON);
  const run2 = (...files) => spawnSync(PY, ['-I', SCRIPT, '--root', d, ...files], { encoding: 'utf8', cwd: d });
  assert.equal(run2('.github/workflows/good.yml').status, 0);
  const bad = run2('.github/workflows/good.yml', '.github/workflows/bad.yml');
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stdout, /\.github\/workflows\/bad\.yml:8:\d+/);
  const missing = run2('.github/workflows/nope.yml');
  assert.equal(missing.status, 1, 'an unreadable named file is a finding');
  assert.match(missing.stdout, /cannot read the file/);
});

test('the REAL tree: every workflow on this branch parses and has a trigger', () => {
  const r = spawnSync(PY, ['-I', SCRIPT], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}\n(if deploy-infra.yml is the only finding it is the #5801 bug itself, fixed by #5804; this check is the guard working)`);
  assert.match(r.stdout, /\d+ workflow file\(s\) parse and have a trigger/);
});

// ───── wiring: ci.yml ─────
const CI = read('.github/workflows/ci.yml');
const jobText = (name) => {
  const m = CI.match(new RegExp(`^  ${name}:\\n[\\s\\S]*?(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, 'm'));
  return m ? m[0] : null;
};

test('ci.yml: the workflow-lint job parses every workflow FIRST, with python -I, after a pinned PyYAML install, with no continue-on-error', () => {
  const job = jobText('workflow-lint');
  assert.ok(job, 'workflow-lint job not found');
  const iSetup = job.indexOf('actions/setup-python@');
  const iInstall = job.indexOf("'PyYAML==");
  const iParse = job.indexOf('python -I .github/ci/check-workflow-yaml.py');
  const iLint = job.indexOf('python3 .github/ci/workflow-lint.py');
  assert.ok(iSetup > 0 && iSetup < iInstall && iInstall < iParse && iParse < iLint, 'order: setup-python, install PyYAML, parse, then workflow-lint');
  assert.match(job, /--only-binary=:all: 'PyYAML==\d+\.\d+\.\d+'/, 'PyYAML is installed pinned, binary only');
  assert.match(job, /pip install PyYAML failed after \$i attempts[\s\S]*?exit 1/, 'a failed install fails the step');
  assert.doesNotMatch(job.slice(iSetup, iLint), /continue-on-error/, 'nothing between setup and the parse may swallow a failure');
  assert.doesNotMatch(job.slice(iParse, iParse + 80), /\|\|/, 'the parse command has no `|| true`');
});

test('ci.yml: the workflow-lint job is in ci-gate needs, so the check is REQUIRED through ci-gate', () => {
  const gate = jobText('ci-gate');
  const needs = (gate.match(/^    needs: \[([^\]]*)\]/m) ?? [])[1] ?? '';
  assert.ok(needs.split(',').map((s) => s.trim()).includes('workflow-lint'), 'workflow-lint must be in ci-gate needs');
});

test('ci.yml: the job that runs this test file installs the same pinned PyYAML', () => {
  const lint = jobText('workflow-lint');
  const gsh = jobText('gate-self-health');
  const pin = (t) => (t.match(/'PyYAML==(\d+\.\d+\.\d+)'/) ?? [])[1];
  assert.ok(pin(lint), 'workflow-lint has a PyYAML pin');
  assert.equal(pin(gsh), pin(lint), 'gate-self-health pins the same PyYAML as workflow-lint');
  assert.match(gsh, /node --test operations\/devops\/\*\.test\.mjs/, 'gate-self-health still runs the whole devops suite (which includes this file)');
});

test('ci.yml red arm: the old workflow-lint job (no parse step) and an unpinned or non-failing install are all caught', () => {
  const violations = (job) => {
    const out = [];
    if (!/python -I \.github\/ci\/check-workflow-yaml\.py/.test(job)) out.push('no parse step');
    if (!/'PyYAML==\d+\.\d+\.\d+'/.test(job)) out.push('PyYAML not pinned');
    if (!/pip install PyYAML failed after \$i attempts[\s\S]*?exit 1/.test(job)) out.push('install failure does not fail');
    return out;
  };
  const real = jobText('workflow-lint');
  assert.deepEqual(violations(real), []);
  assert.ok(violations(real.replace('python -I .github/ci/check-workflow-yaml.py', 'true')).includes('no parse step'));
  assert.ok(violations(real.split("'PyYAML==6.0.3'").join('PyYAML')).includes('PyYAML not pinned'));
  assert.ok(violations(real.replace(/exit 1\n(\s*)fi\n(\s*)done/, 'true\n$1fi\n$2done')).includes('install failure does not fail'));
});

// ───── wiring: the pre-push hook ─────
function plan(...paths) {
  return execFileSync(SH, [CHECKS, '--plan', ...paths], { encoding: 'utf8', env: cleanEnv }).trim().split('\n').filter(Boolean);
}
test('pre-push plan: changed workflow files get a workflow-parse check; nothing else does', { skip: !SH && 'needs sh' }, () => {
  assert.deepEqual(plan('.github/workflows/a.yml', '.github/workflows/b.yaml', 'README.md'), ['yaml|workflow-parse|\t.github/workflows/a.yml\t.github/workflows/b.yaml']);
  for (const p of ['.github/workflows/sub/x.yml', '.github/actions/foo/action.yml', '.github/ci/workflow-lint.py', 'docs/x.yml', '.github/workflows/readme.md']) {
    assert.deepEqual(plan(p).filter((l) => l.startsWith('yaml|')), [], `${p} must not plan a YAML parse`);
  }
});

function scratch() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-hook-'));
  const git = (...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', env: cleanEnv });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false'); git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't');
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  fs.mkdirSync(path.join(r, 'operations', 'devops'), { recursive: true });
  fs.copyFileSync(CHECKS, path.join(r, 'operations', 'devops', 'pre-push-checks.sh'));
  fs.mkdirSync(path.join(r, '.github', 'ci'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(r, '.github', 'ci', 'check-workflow-yaml.py'));
  put('.github/workflows/ok.yml', GOOD);
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  return { r, git, put, base };
}
const hook = (r, base, extraEnv = {}) => {
  const head = execFileSync('git', ['-C', r, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: cleanEnv }).trim();
  const res = spawnSync(SH, [path.join(r, 'operations', 'devops', 'pre-push-checks.sh'), base, head], { encoding: 'utf8', cwd: r, env: { ...cleanEnv, ...extraEnv } });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
};

test('pre-push hook: pushing an unparseable workflow BLOCKS (exit 1, names file:line); the fixed twin passes', { skip: !SH && 'needs sh' }, () => {
  const { r, git, put, base } = scratch();
  put('.github/workflows/new.yml', COLON);
  git('add', '-A'); git('commit', '-q', '-m', 'bad');
  const bad = hook(r, base);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /new\.yml:8:\d+: error: YAML does not parse/);
  assert.match(bad.out, /FAIL {2}workflow YAML parse/);
  put('.github/workflows/new.yml', COLON_FIXED);
  git('add', '-A'); git('commit', '-q', '-m', 'fixed');
  const ok = hook(r, base);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /ok {4}workflow YAML parse \(1 file/);
});

test('pre-push hook: a push that changes no workflow does not run the parse (fast path)', { skip: !SH && 'needs sh' }, () => {
  const { r, git, put, base } = scratch();
  put('notes.txt', 'x\n'); git('add', '-A'); git('commit', '-q', '-m', 'n');
  const res = hook(r, base);
  assert.equal(res.code, 0, res.out);
  assert.doesNotMatch(res.out, /workflow YAML parse/);
});

test('pre-push hook: it checks the PUSHED blob, not the working tree', { skip: !SH && 'needs sh' }, () => {
  const { r, git, put, base } = scratch();
  put('.github/workflows/new.yml', COLON); git('add', '-A'); git('commit', '-q', '-m', 'bad');
  put('.github/workflows/new.yml', COLON_FIXED); // fixed in the working tree only, never committed
  assert.equal(hook(r, base).code, 1, 'the committed (bad) blob is what is pushed');
});

test('pre-push hook FAIL CLOSED: a missing check script BLOCKS; a missing python BLOCKS (neither skips)', { skip: !SH && 'needs sh' }, () => {
  const a = scratch();
  a.put('.github/workflows/new.yml', GOOD); a.git('add', '-A'); a.git('commit', '-q', '-m', 'w');
  fs.rmSync(path.join(a.r, '.github', 'ci', 'check-workflow-yaml.py'));
  const noScript = hook(a.r, a.base);
  assert.equal(noScript.code, 1, noScript.out);
  assert.match(noScript.out, /BLOCKED .*check-workflow-yaml\.py is missing/);

  const b = scratch();
  b.put('.github/workflows/new.yml', GOOD); b.git('add', '-A'); b.git('commit', '-q', '-m', 'w');
  // python3/python stubs that fail the probe, first on PATH, so find_python finds none.
  const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-nopy-'));
  for (const n of ['python3', 'python']) { fs.writeFileSync(path.join(stubs, n), '#!/bin/sh\nexit 9\n'); fs.chmodSync(path.join(stubs, n), 0o755); }
  const noPy = hook(b.r, b.base, { PATH: `${stubs}${path.delimiter}${process.env.PATH}` });
  assert.equal(noPy.code, 1, noPy.out);
  assert.match(noPy.out, /BLOCKED python not found/);
});

test('pre-push hook red arm: main\'s plan_for has no workflow-parse kind (the check is what this change adds)', () => {
  const text = read('operations/devops/pre-push-checks.sh');
  assert.match(text, /yaml\|workflow-parse\|/);
  assert.match(text, /yaml\\\|\*/, 'the TypeScript-precondition filter must skip the yaml kind, or a workflow-only push would demand pnpm');
});
