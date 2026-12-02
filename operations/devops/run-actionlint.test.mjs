// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1003 (TL p/9#1082): .github/ci/run-actionlint.sh installs a PINNED actionlint (exact version, sha256 verified against the
// pin AND the release's checksums file) and runs it over the workflows; check-workflow-yaml.py also refuses an empty
// expression marker inside a value (#5807). PyYAML parses #5807's file fine; GitHub refuses it at dispatch.
//
// This file tests the SCRIPT'S LOGIC with a fake release (a tarball holding a fake `actionlint`, served over file://), so no
// network is needed and every failure arm is reachable. It does NOT run the real actionlint: set ACTIONLINT_REAL_BIN to a real
// pinned binary to run the real-binary arms below (they are skipped otherwise, loudly). In CI the authoritative real-binary
// check is ci.yml's workflow-lint job: it installs the pinned release and runs `run-actionlint.sh --self-test` (the two-armed
// fixtures) and then the real tree.
// Run: node --test operations/devops/run-actionlint.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const SCRIPT = path.join(ROOT, '.github', 'ci', 'run-actionlint.sh');
const CHECK_YAML = path.join(ROOT, '.github', 'ci', 'check-workflow-yaml.py');
const FIXTURES = path.join(ROOT, '.github', 'ci', 'actionlint-fixtures');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const BASH = ['bash', 'C:\\Program Files\\Git\\bin\\bash.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
const PY = ['python3', 'python'].find((c) => spawnSync(c, ['-c', 'import sys'], { stdio: 'ignore' }).status === 0);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const VERSION = '1.7.12';
const TGZ = `actionlint_${VERSION}_linux_amd64.tar.gz`;
const SUMS = `actionlint_${VERSION}_checksums.txt`;

// A fake `actionlint`: -version prints the version; otherwise it records its arguments and exits 1 when any file named holds
// an empty expression marker, and prints an [expression] line for it (so the self-test's second check is exercised).
function fakeBinary({ version = VERSION, mode = 'real-ish' } = {}) {
  return `#!/bin/sh
if [ "$1" = "-version" ]; then echo "${version}"; echo "fake build"; exit 0; fi
echo "$*" >> "$FAKE_ARGS_LOG"
rc=0
for a in "$@"; do
  case "$a" in -*) continue ;; esac
  case "${mode}" in
    accept-all) ;;
    reject-all) echo "$a:1:1: nope [syntax-check]"; rc=1 ;;
    wrong-class) if grep -q '\\$[{][{] *[}][}]' "$a" 2>/dev/null; then echo "$a:1:1: some other finding [syntax-check]"; rc=1; fi ;;
    *) if grep -q '\\$[{][{] *[}][}]' "$a" 2>/dev/null; then echo "$a:14:92: unexpected end of input [expression]"; rc=1; fi ;;
  esac
done
exit $rc
`;
}

/** Builds a fake release dir (tarball + checksums) and returns { base, sha, dir }. */
function release({ binary = fakeBinary(), sumsLine, tarballName = TGZ } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-rel-'));
  const stage = path.join(d, 'stage');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'actionlint'), binary, { mode: 0o755 });
  // cwd + relative paths: GNU tar reads a "C:\..." path as a remote host.
  execFileSync('tar', ['-czf', `../${tarballName}`, 'actionlint'], { cwd: stage });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(d, tarballName))).digest('hex');
  fs.writeFileSync(path.join(d, SUMS), `${sumsLine ?? `${sha}  ${TGZ}`}\n`);
  return { dir: d, sha, base: pathToFileURL(d).href };
}

function run(args, { rel, env = {}, cwd = ROOT, pin = {} } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-run-'));
  const argsLog = path.join(work, 'args.log');
  const binDir = path.join(work, 'bin');
  const e = {
    ...cleanEnv,
    ACTIONLINT_VERSION: VERSION,
    ACTIONLINT_SHA256: rel?.sha ?? 'a'.repeat(64),
    ACTIONLINT_BASE_URL: rel?.base ?? pathToFileURL(path.join(work, 'nowhere')).href,
    ACTIONLINT_DIR: binDir,
    ACTIONLINT_RETRY_SLEEP: '0',
    FAKE_ARGS_LOG: argsLog,
    ...pin,
    ...env,
  };
  const r = spawnSync(BASH, [SCRIPT, ...args], { encoding: 'utf8', cwd, env: e });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, binDir, argsLog, args: fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8') : '' };
}

test('environment: bash, tar and python are available', () => {
  assert.ok(BASH, 'no bash'); assert.ok(PY, 'no python');
});

test('--install: a good release installs, and the binary reports the pinned version', { skip: !BASH && 'needs bash' }, () => {
  const rel = release();
  const r = run(['--install'], { rel });
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(r.binDir, 'actionlint')));
  assert.match(r.out, new RegExp(`installed actionlint ${VERSION} \\(sha256 ${rel.sha}\\)`));
});

test('--install FAIL CLOSED: a tarball whose sha256 is not the pin is refused and nothing is installed', { skip: !BASH && 'needs bash' }, () => {
  const rel = release();
  const r = run(['--install'], { rel, pin: { ACTIONLINT_SHA256: 'b'.repeat(64) } });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is [0-9a-f]{64} but the pin is b{64}/);
  assert.ok(!fs.existsSync(path.join(r.binDir, 'actionlint')), 'a refused download must install nothing');
});

test('--install FAIL CLOSED: the release checksums file must list the pinned hash for the tarball (a pin the release disagrees with is refused)', { skip: !BASH && 'needs bash' }, () => {
  const wrongLine = release({ sumsLine: `${'c'.repeat(64)}  ${TGZ}` });
  const r1 = run(['--install'], { rel: wrongLine });
  assert.equal(r1.code, 1, r1.out);
  assert.match(r1.out, /does not list/);
  const otherFile = release({ sumsLine: `PLACEHOLDER  actionlint_${VERSION}_linux_arm64.tar.gz` });
  fs.writeFileSync(path.join(otherFile.dir, SUMS), `${otherFile.sha}  actionlint_${VERSION}_linux_arm64.tar.gz\n`);
  const r2 = run(['--install'], { rel: otherFile });
  assert.equal(r2.code, 1, 'a hash listed for a DIFFERENT file must not satisfy the check');
  assert.ok(!fs.existsSync(path.join(r2.binDir, 'actionlint')));
});

test('--install FAIL CLOSED: a failed download fails after three tries (no binary, no pass)', { skip: !BASH && 'needs bash' }, () => {
  const r = run(['--install'], {});
  assert.equal(r.code, 1, r.out);
  assert.equal((r.out.match(/download of .* failed \(attempt \d\)/g) ?? []).length, 3, 'three attempts');
  assert.match(r.out, /after 3 attempts/);
  assert.ok(!fs.existsSync(path.join(r.binDir, 'actionlint')));
});

test('--install FAIL CLOSED: an extracted binary that reports another version is refused', { skip: !BASH && 'needs bash' }, () => {
  const rel = release({ binary: fakeBinary({ version: '9.9.9' }) });
  const r = run(['--install'], { rel });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /reports version '9\.9\.9', not the pinned '1\.7\.12'/);
});

test('the pin must be an exact version and a 64-hex sha256: latest, short or upper-case values are refused before any download', { skip: !BASH && 'needs bash' }, () => {
  const rel = release();
  for (const bad of [{ ACTIONLINT_VERSION: 'latest' }, { ACTIONLINT_VERSION: '1.7' }, { ACTIONLINT_VERSION: '' }, { ACTIONLINT_SHA256: 'abc' }, { ACTIONLINT_SHA256: rel.sha.toUpperCase() }, { ACTIONLINT_SHA256: '' }]) {
    const r = run(['--install'], { rel, pin: bad });
    assert.equal(r.code, 1, `${JSON.stringify(bad)} was accepted: ${r.out}`);
    assert.match(r.out, /must be an exact x\.y\.z release|must be a 64-hex sha256/);
  }
});

test('FAIL CLOSED: running without an installed binary fails (a missing binary is never a pass)', { skip: !BASH && 'needs bash' }, () => {
  for (const args of [[], ['--self-test'], ['.github/workflows/ci.yml']]) {
    const r = run(args, {});
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /not installed at/);
  }
});

function installed() {
  const rel = release();
  const r = run(['--install'], { rel });
  assert.equal(r.code, 0, r.out);
  return { rel, binDir: r.binDir, env: { ACTIONLINT_DIR: r.binDir } };
}

test('run: passes exactly the narrow flags and the workflow files; exit code follows the findings', { skip: !BASH && 'needs bash' }, () => {
  const inst = installed();
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-tree-'));
  fs.mkdirSync(path.join(tree, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(tree, '.github', 'workflows', 'a.yml'), 'name: a\non: push\njobs: {}\n');
  fs.writeFileSync(path.join(tree, '.github', 'workflows', 'b.yaml'), 'name: b\non: push\njobs: {}\n');
  const ok = run([], { rel: inst.rel, env: inst.env, cwd: tree });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.args, /^-no-color -shellcheck= -pyflakes= \.github\/workflows\/a\.yml \.github\/workflows\/b\.yaml$/m, 'flags and both extensions');
  fs.writeFileSync(path.join(tree, '.github', 'workflows', 'a.yml'), 'name: a\non: push\njobs:\n  x:\n    steps:\n      - run: |\n          # never ${{ }} here\n          echo hi\n');
  const bad = run([], { rel: inst.rel, env: inst.env, cwd: tree });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /\.github\/workflows\/a\.yml:14:92: .*\[expression\]/);
  assert.ok(!/(?:^|\s)-ignore(?:\s|=)/.test(ok.args), 'no -ignore pattern is used: nothing that stays on is suppressed');
  assert.ok(!/-config-file/.test(ok.args), 'no config file is used');
});

test('run FAIL CLOSED: no workflow files at all fails (a check that looks at nothing must not pass)', { skip: !BASH && 'needs bash' }, () => {
  const inst = installed();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-empty-'));
  const r = run([], { rel: inst.rel, env: inst.env, cwd: empty });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no workflow files found/);
});

test('--self-test is two-armed: it passes only when the clean fixture passes AND the empty marker fails with [expression]', { skip: !BASH && 'needs bash' }, () => {
  const good = installed();
  const ok = run(['--self-test'], { rel: good.rel, env: good.env });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /self-test passed/);
  // A checker that accepts everything cannot catch the #5807 class: the self-test must FAIL.
  const lenient = release({ binary: fakeBinary({ mode: 'accept-all' }) });
  const i1 = run(['--install'], { rel: lenient });
  const r1 = run(['--self-test'], { rel: lenient, env: { ACTIONLINT_DIR: i1.binDir } });
  assert.equal(r1.code, 1, r1.out);
  assert.match(r1.out, /an empty expression marker inside a run-script comment PASSED/);
  // A checker that rejects everything rejects the clean fixture too: the self-test must FAIL.
  const strict = release({ binary: fakeBinary({ mode: 'reject-all' }) });
  const i2 = run(['--install'], { rel: strict });
  const r2 = run(['--self-test'], { rel: strict, env: { ACTIONLINT_DIR: i2.binDir } });
  assert.equal(r2.code, 1, r2.out);
  assert.match(r2.out, /the clean fixture .* was rejected/);
  // It fails the bad fixture, but not as an [expression] finding: not the class we need.
  const wrong = release({ binary: fakeBinary({ mode: 'wrong-class' }) });
  const i3 = run(['--install'], { rel: wrong });
  const r3 = run(['--self-test'], { rel: wrong, env: { ACTIONLINT_DIR: i3.binDir } });
  assert.equal(r3.code, 1, r3.out);
  assert.match(r3.out, /not with an \[expression\] finding/);
});

// ───── real-binary arms (skipped unless a real pinned binary is supplied) ─────
const REAL = process.env.ACTIONLINT_REAL_BIN;
test('REAL actionlint (set ACTIONLINT_REAL_BIN): the clean fixture passes, the empty marker in a run-script comment fails with [expression], the real tree passes', { skip: !REAL && 'ACTIONLINT_REAL_BIN not set: the authoritative real-binary check is ci.yml (run-actionlint.sh --self-test and the tree run)' }, () => {
  const flags = ['-no-color', '-shellcheck=', '-pyflakes='];
  const ver = spawnSync(REAL, ['-version'], { encoding: 'utf8' });
  assert.equal(ver.stdout.split('\n')[0].trim(), VERSION, 'the supplied binary must be the pinned version');
  assert.equal(spawnSync(REAL, [...flags, path.join(FIXTURES, 'ok.yml')], { encoding: 'utf8' }).status, 0);
  const bad = spawnSync(REAL, [...flags, path.join(FIXTURES, 'bad-empty-marker-in-run-comment.yml')], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /\[expression\]/);
  const tree = spawnSync(REAL, [...flags, ...fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`)], { encoding: 'utf8', cwd: ROOT });
  assert.equal(tree.status, 0, tree.stdout);
});

// ───── check-workflow-yaml.py: the empty-marker rule (also what the pre-push hook runs) ─────
function yamlCheck(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1003-ey-'));
  fs.mkdirSync(path.join(d, '.github', 'workflows'), { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(d, '.github', 'workflows', n), t);
  const r = spawnSync(PY, ['-I', CHECK_YAML, '--root', d], { encoding: 'utf8', cwd: d });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const wf = (runBody) => `name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n${runBody}`;

test('check-workflow-yaml.py: an empty expression marker in a run-script comment FAILS with its line; the reworded twin passes', () => {
  const bad = yamlCheck({ 'x.yml': wf('          # the input reaches the shell only through the environment, never through ${{ }} in the script\n          echo hi\n') });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /x\.yml:9:\d+: error: an empty expression marker inside a value/);
  const good = yamlCheck({ 'x.yml': wf('          # the input reaches the shell only through the environment, never through an expression in the script\n          echo hi\n') });
  assert.equal(good.code, 0, good.out);
});

test('check-workflow-yaml.py: whitespace variants fail; a real expression and a marker in a real YAML comment pass', () => {
  for (const marker of ['${{}}', '${{ }}', '${{   }}', '${{\t}}']) {
    const r = yamlCheck({ 'x.yml': wf(`          echo "${marker}"\n`) });
    assert.equal(r.code, 1, `${JSON.stringify(marker)} passed: ${r.out}`);
  }
  assert.equal(yamlCheck({ 'x.yml': wf('          echo "${{ github.actor }}"\n') }).code, 0, 'a real expression is fine');
  // A marker in a top-level YAML comment (the container.yml line-23 case) is not part of any value: GitHub ignores it, so does the check.
  const inComment = yamlCheck({ 'x.yml': `# a note that mentions \${{ }} in prose\n${wf('          echo hi\n')}` });
  assert.equal(inComment.code, 0, inComment.out);
});

test('the real tree has no empty expression marker anywhere, comments included (container.yml line 23 was reworded)', () => {
  const offenders = [];
  for (const f of fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter((n) => /\.ya?ml$/.test(n))) {
    read(`.github/workflows/${f}`).split('\n').forEach((line, i) => { if (/\$\{\{\s*\}\}/.test(line)) offenders.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(offenders, []);
});

test('the fixtures: the bad one parses as YAML yet carries the marker (the gap actionlint closes); the clean one passes the parse check', () => {
  const run1 = (f) => spawnSync(PY, ['-I', CHECK_YAML, path.join(FIXTURES, f)], { encoding: 'utf8' });
  assert.equal(run1('ok.yml').status, 0);
  const bad = run1('bad-empty-marker-in-run-comment.yml');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stdout, /YAML does not parse/, 'it is valid YAML: only the expression check refuses it');
});

// ───── ci.yml wiring ─────
const CI = read('.github/workflows/ci.yml');
const jobText = (name) => {
  const m = CI.match(new RegExp(`^  ${name}:\\n[\\s\\S]*?(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, 'm'));
  return m ? m[0] : null;
};
const stepOf = (job, nameStart) => {
  const i = job.indexOf(`- name: ${nameStart}`);
  if (i < 0) return null;
  const rest = job.slice(i + 1);
  const j = rest.search(/\n      - /);
  return job.slice(i, j < 0 ? undefined : i + 1 + j);
};

test('ci.yml: workflow-lint installs actionlint with an exact version and 64-hex sha256 (the same in all three steps), then self-tests, then lints, all after the YAML parse', () => {
  const job = jobText('workflow-lint');
  assert.ok(job);
  const iParse = job.indexOf('python -I .github/ci/check-workflow-yaml.py');
  const iInstall = job.indexOf('run-actionlint.sh --install');
  const iSelf = job.indexOf('run-actionlint.sh --self-test');
  const iRun = job.search(/run: bash \.github\/ci\/run-actionlint\.sh\n/);
  const iLint = job.indexOf('python3 .github/ci/workflow-lint.py');
  assert.ok(iParse > 0 && iParse < iInstall && iInstall < iSelf && iSelf < iRun && iRun < iLint, 'order: parse, install, self-test, run, workflow-lint');
  const pins = [...job.matchAll(/ACTIONLINT_VERSION: '([^']*)'\n\s+ACTIONLINT_SHA256: '([^']*)'/g)].map((m) => [m[1], m[2]]);
  assert.equal(pins.length, 3, 'install, self-test and run each carry the pin');
  for (const [v, s] of pins) {
    assert.match(v, /^\d+\.\d+\.\d+$/);
    assert.match(s, /^[0-9a-f]{64}$/);
    assert.deepEqual([v, s], pins[0], 'all three pins are identical');
  }
  assert.doesNotMatch(job.slice(iParse, iLint), /continue-on-error/, 'nothing between the parse and workflow-lint may swallow a failure');
  assert.doesNotMatch(job, /actionlint@latest|go install|curl [^\n]*\| *(ba)?sh/, 'no unpinned install');
});

test('ci.yml red arm: an unpinned, unverified or non-failing actionlint wiring is caught', () => {
  const violations = (job) => {
    const out = [];
    const pins = [...job.matchAll(/ACTIONLINT_VERSION: '([^']*)'\n\s+ACTIONLINT_SHA256: '([^']*)'/g)];
    if (pins.length !== 3) out.push('a step lacks the pin');
    for (const m of pins) { if (!/^\d+\.\d+\.\d+$/.test(m[1])) out.push('version not exact'); if (!/^[0-9a-f]{64}$/.test(m[2])) out.push('sha not 64-hex'); }
    if (!/run-actionlint\.sh --install/.test(job)) out.push('no install');
    if (!/run-actionlint\.sh --self-test/.test(job)) out.push('no self-test');
    if (/continue-on-error/.test(job.slice(job.indexOf('python -I .github/ci/check-workflow-yaml.py'), job.indexOf('python3 .github/ci/workflow-lint.py')))) out.push('failure swallowed');
    return out;
  };
  const real = jobText('workflow-lint');
  assert.deepEqual(violations(real), []);
  assert.ok(violations(real.replace("ACTIONLINT_VERSION: '1.7.12'", "ACTIONLINT_VERSION: 'latest'")).includes('version not exact'));
  assert.ok(violations(real.replace(/ACTIONLINT_SHA256: '[0-9a-f]{64}'/, "ACTIONLINT_SHA256: ''")).includes('sha not 64-hex'));
  assert.ok(violations(real.replace('run-actionlint.sh --self-test', 'true')).includes('no self-test'));
  assert.ok(violations(real.replace('run: bash .github/ci/run-actionlint.sh --install', 'continue-on-error: true\n        run: bash .github/ci/run-actionlint.sh --install')).includes('failure swallowed'));
});

test('the script itself: set -euo pipefail, the narrow flags are named, and no -ignore or config file is used', () => {
  const text = read('.github/ci/run-actionlint.sh');
  assert.match(text, /^set -euo pipefail$/m);
  assert.match(text, /FLAGS=\(-no-color -shellcheck= -pyflakes=\)/);
  assert.doesNotMatch(text.replace(/^#.*$/gm, ''), /-ignore|-config-file/);
});
