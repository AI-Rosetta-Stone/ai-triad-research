// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2381 P2: tests for ci-image-config.mjs (the daemon.json merge as a PURE function), ci-image-probe.mjs, the --github-output of ci-pull-image.mjs and the wiring of
// .github/actions/ci-image-sources and ci.yml. No docker, no network.
// Run: node --test operations/devops/ci-image-sources.test.mjs

import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeDaemonJson, buildkitdToml, main as configMain, parseArgs as configArgs } from './ci-image-config.mjs';
import { probe, frontendOf, realExec, main as probeMain } from './ci-image-probe.mjs';
import { main as pullMain } from './ci-pull-image.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const MIRROR = 'https://mirror.gcr.io';

// ---- the daemon.json merge ----
test('mergeDaemonJson: no file gives a new object with the mirror, changed', () => {
  for (const none of [null, undefined, '', '  \n']) {
    const r = mergeDaemonJson(none, [MIRROR]);
    assert.deepEqual(JSON.parse(r.text), { 'registry-mirrors': [MIRROR] }); assert.equal(r.changed, true);
  }
});
test('mergeDaemonJson: existing mirrors keep their order and come first; other keys are untouched', () => {
  const before = JSON.stringify({ 'live-restore': true, 'registry-mirrors': ['https://a.example', 'https://b.example'], 'log-driver': 'json-file', nested: { x: [1, 2] } });
  const r = mergeDaemonJson(before, [MIRROR]);
  assert.deepEqual(JSON.parse(r.text), { 'live-restore': true, 'registry-mirrors': ['https://a.example', 'https://b.example', MIRROR], 'log-driver': 'json-file', nested: { x: [1, 2] } });
  assert.equal(r.changed, true);
});
test('mergeDaemonJson: a mirror already there (also with a trailing slash) is not added twice and is NOT a change', () => {
  for (const have of [MIRROR, `${MIRROR}/`]) {
    const r = mergeDaemonJson(JSON.stringify({ 'registry-mirrors': [have], 'live-restore': true }), [MIRROR]);
    assert.deepEqual(JSON.parse(r.text)['registry-mirrors'], [have]); assert.equal(r.changed, false);
  }
  assert.equal(mergeDaemonJson(JSON.stringify({ 'registry-mirrors': [] }), [MIRROR]).changed, true, 'an empty list gets the mirror');
  assert.deepEqual(JSON.parse(mergeDaemonJson('{}', [MIRROR, MIRROR]).text)['registry-mirrors'], [MIRROR], 'duplicates in the request are collapsed');
});
test('mergeDaemonJson refuses what it cannot read instead of overwriting it (actionable error)', () => {
  for (const bad of ['{ not json', '[1,2]', '"x"', 'null', JSON.stringify({ 'registry-mirrors': 'https://a.example' }), JSON.stringify({ 'registry-mirrors': [1] })]) {
    assert.throws(() => mergeDaemonJson(bad, [MIRROR]), (e) => e.actionable === true && /^Goal: Merge the registry mirror into daemon\.json\nProblem: /.test(e.message) && e.message.includes('Location: operations/devops/ci-image-config.mjs'), bad);
  }
});
test('buildkitdToml is the text the three inline copies of #7703 had', () => {
  assert.equal(buildkitdToml(['mirror.gcr.io']), '[registry."docker.io"]\n  mirrors = ["mirror.gcr.io"]\n');
});

function configHarness(daemonText) {
  const files = {}; const out = []; const errs = [];
  const readFile = (p) => { if (daemonText instanceof Error) throw daemonText; if (daemonText === null) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return daemonText; };
  const writeFile = (p, t) => { files[p] = t; };
  return { files, out, errs, run: (argv) => configMain(argv, { log: (l) => out.push(l), err: (l) => errs.push(l), readFile, writeFile }) };
}
const ARGS = ['--mirror', MIRROR, '--daemon-in', '/etc/docker/daemon.json', '--daemon-out', '/tmp/d.json', '--toml-out', '/tmp/b.toml'];

test('main: a missing daemon.json is a restart (changed=true) with an INFO line either way; the toml and the merged file are written', () => {
  const h = configHarness(null);
  assert.equal(h.run(ARGS), 0);
  assert.deepEqual(h.out, [`INFO ci-image-config: daemon.json now lists ${MIRROR}: dockerd will be restarted once; buildkit config written to /tmp/b.toml`, 'changed=true']);
  assert.equal(h.files['/tmp/b.toml'], '[registry."docker.io"]\n  mirrors = ["mirror.gcr.io"]\n'); assert.deepEqual(JSON.parse(h.files['/tmp/d.json']), { 'registry-mirrors': [MIRROR] });
});
test('main: the mirror already there means NO restart, and the INFO line says so', () => {
  const h = configHarness(JSON.stringify({ 'registry-mirrors': [MIRROR] }));
  assert.equal(h.run(ARGS), 0);
  assert.deepEqual(h.out, ['INFO ci-image-config: daemon.json already lists the mirror: dockerd is NOT restarted; buildkit config written to /tmp/b.toml', 'changed=false']);
});
test('main: an unreadable or invalid daemon.json is a WARN and changed=false (the job goes on without a daemon mirror, the toml is still not needed to fail)', () => {
  const bad = configHarness('{ nope');
  assert.equal(bad.run(ARGS), 0); assert.equal(bad.files['/tmp/b.toml'], '[registry."docker.io"]\n  mirrors = ["mirror.gcr.io"]\n', 'the buildkit config is written even when daemon.json is invalid'); assert.equal(bad.files['/tmp/d.json'], undefined, 'no daemon file is written'); assert.deepEqual(bad.out, ['changed=false']); assert.match(bad.errs.join('\n'), /^WARN: ci-image-config: Goal: Merge the registry mirror into daemon\.json[\s\S]*NO daemon mirror this job$/);
  const denied = configHarness(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
  assert.equal(denied.run(ARGS), 0); assert.ok(denied.files['/tmp/b.toml'], 'the buildkit config is written even when daemon.json cannot be read'); assert.deepEqual(denied.out, ['changed=false']); assert.match(denied.errs.join('\n'), /^WARN: ci-image-config: could not read \/etc\/docker\/daemon\.json \(EACCES: permission denied\); NO daemon mirror this job$/);
});
test('configArgs: bad or missing arguments exit 2', () => {
  assert.ok(configArgs([]).bad.length); assert.ok(configArgs([...ARGS, '--nope']).bad.some((b) => b.includes('unknown argument "--nope"')));
  assert.ok(configArgs(['--mirror', 'a b', '--daemon-in', 'x', '--daemon-out', 'y', '--toml-out', 'z']).bad.some((b) => b.includes('host names only')));
  assert.equal(configHarness(null).run([]), 2);
});

// ---- the probe ----
const DATA = { images: [{ id: 'buildkit', digest: `sha256:${'a'.repeat(64)}`, sources: [{ registry: 'mirror.gcr.io', repository: 'moby/buildkit' }, { registry: 'docker.io', repository: 'moby/buildkit' }, { registry: 'ghcr.io', repository: 'o/b', status: 'planned' }] }] };
test('probe: a healthy preferred source prints one OK line; an unhealthy one prints CI-IMAGE-FALLBACK naming the image, source and reason (exact text)', () => {
  const calls = []; const out = [];
  const lines = probe({ data: DATA, exec: (c, a) => { calls.push(`${c} ${a.join(' ')}`); return { status: 0, stdout: '', stderr: '' }; }, log: (l) => out.push(l) });
  assert.deepEqual(lines, []); assert.deepEqual(out, ['ci-image-probe: every preferred source answered']);
  assert.deepEqual(calls, [`docker manifest inspect mirror.gcr.io/moby/buildkit@sha256:${'a'.repeat(64)}`]);
  const bad = []; const l2 = probe({ data: DATA, exec: () => ({ status: 1, stderr: 'manifest unknown', stdout: '' }), log: (l) => bad.push(l), annotate: true });
  assert.deepEqual(l2, ['CI-IMAGE-FALLBACK buildkit preferred mirror.gcr.io/moby/buildkit failed (cache miss or not found (manifest unknown)); the build will use the next source']);
  assert.deepEqual(bad, [`::warning::${l2[0]}`]);
  const plain = []; probe({ data: DATA, exec: () => ({ status: 1, stderr: '429 Too Many Requests', stdout: '' }), log: (l) => plain.push(l) });
  assert.match(plain[0], /^WARN: CI-IMAGE-FALLBACK buildkit preferred mirror\.gcr\.io\/moby\/buildkit failed \(rate limited \(429\)\)/);
});
test('probe: the Dockerfile frontend is probed on the mirror once per distinct tag, and its line says the tag is floating and buildkit\'s own fallback is silent', () => {
  const calls = [];
  const lines = probe({ data: { images: [] }, frontends: ['docker/dockerfile:1.7', 'docker/dockerfile:1.7'], exec: (c, a) => { calls.push(a.join(' ')); return { status: 1, stderr: 'no such host', stdout: '' }; }, log: () => {} });
  assert.deepEqual(calls, ['manifest inspect mirror.gcr.io/docker/dockerfile:1.7']);
  assert.equal(lines.length, 1); assert.match(lines[0], /^CI-IMAGE-FALLBACK dockerfile-frontend preferred mirror\.gcr\.io\/docker\/dockerfile failed \(network failure\); the build will use the next source \(this is a FLOATING tag, docker\/dockerfile:1\.7: unpinned; buildkit's own fallback is silent\)$/);
});
test('probe: an image whose every source is planned is skipped, never a failure', () => {
  const lines = probe({ data: { images: [{ id: 'x', digest: `sha256:${'b'.repeat(64)}`, sources: [{ registry: 'r.io', repository: 'a', status: 'planned' }] }] }, exec: () => { throw new Error('must not run'); }, log: () => {} });
  assert.deepEqual(lines, []);
});
test('frontendOf reads the syntax directive', () => {
  assert.equal(frontendOf('# syntax=docker/dockerfile:1.7\nFROM x'), 'docker/dockerfile:1.7'); assert.equal(frontendOf('FROM x'), null);
});
test('probe main NEVER fails a job: exit 0 for a bad argument, an unreadable data file, and a failing probe; the summary gets the lines', () => {
  const errs = []; const summary = [];
  assert.equal(probeMain(['--nope'], { err: (l) => errs.push(l), log() {} }), 0);
  assert.equal(probeMain([], { err: (l) => errs.push(l), log() {}, readFile: () => { throw new Error('ENOENT data'); } }), 0);
  assert.match(errs.join('\n'), /unknown argument "--nope"[\s\S]*could not run \(ENOENT data\)/);
  const code = probeMain(['--dockerfile', 'a/Dockerfile', '--summary', '/s.md'], { log() {}, err() {}, env: { GITHUB_ACTIONS: 'true' }, exec: () => ({ status: 1, stderr: 'timeout', stdout: '' }), readFile: (p) => (p.endsWith('Dockerfile') ? '# syntax=docker/dockerfile:1.7\n' : JSON.stringify(DATA)), append: (p, t) => summary.push([p, t]) });
  assert.equal(code, 0); assert.equal(summary.length, 1); assert.equal(summary[0][0], '/s.md'); assert.equal(summary[0][1].split('\n').filter(Boolean).length, 2); assert.ok(summary[0][1].startsWith('- CI-IMAGE-FALLBACK buildkit preferred'));
});
test('the planned-source skip line is NOT a CI-IMAGE-FALLBACK line (TL p/143#473: the daily count sees only real fallbacks)', async () => {
  const out = [];
  await pullMain(['--image', 'buildkit', '--retries', '1', '--delay-ms', '0'], { log: (l) => out.push(l), err() {}, env: {}, sleep: async () => {}, exec: () => ({ status: 0, stdout: '', stderr: '' }), readFile: () => JSON.stringify({ version: 1, images: [{ id: 'buildkit', digest: `sha256:${'c'.repeat(64)}`, retag: 'x/y:z', sources: [{ registry: 'r.io', repository: 'a/b' }, { registry: 's.io', repository: 'a/b' }, { registry: 'g.io', repository: 'a/b', status: 'planned' }] }] }) });
  assert.equal(out.filter((l) => l.includes('CI-IMAGE-FALLBACK')).length, 0);
});

// ---- ci-pull-image --github-output ----
test('ci-pull-image --github-output writes the ref that was pulled, its source and whether it was a fallback', async () => {
  const writes = [];
  const data = JSON.stringify({ version: 1, images: [{ id: 'buildkit', digest: `sha256:${'d'.repeat(64)}`, retag: 'x/y:z', sources: [{ registry: 'm.io', repository: 'a/b' }, { registry: 'h.io', repository: 'a/b' }] }] });
  const exec = (c, a) => (a[0] === 'pull' && a[2] === `m.io/a/b@sha256:${'d'.repeat(64)}` ? { status: 1, stderr: 'manifest unknown', stdout: '' } : { status: 0, stdout: '', stderr: '' });
  const code = await pullMain(['--image', 'buildkit', '--retries', '1', '--delay-ms', '0', '--github-output', '/out.txt'], { log() {}, err() {}, env: {}, sleep: async () => {}, exec, readFile: () => data, append: (p, t) => writes.push([p, t]) });
  assert.equal(code, 0); assert.deepEqual(writes, [['/out.txt', `image=h.io/a/b@sha256:${'d'.repeat(64)}\nsource=h.io/a/b\nfallback=true\n`]]);
});

// ---- the wiring in the repository ----
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
test('the composite action has the four steps, in order, no workflow expression in its description, and its outputs', () => {
  const y = read('.github/actions/ci-image-sources/action.yml');
  const desc = y.slice(y.indexOf('description:'), y.indexOf('\ninputs:'));
  assert.ok(!desc.includes('${{'), 'an expression in the description fails the action load (the install-trivy lesson)');
  const order = ['Merge the registry mirror', 'Install the merged daemon config and restart dockerd', 'Pull the buildkit image by digest', 'Probe the preferred sources'].map((n) => y.indexOf(n));
  assert.ok(order.every((i) => i > 0) && [...order].sort((a, b) => a - b).join() === order.join(), 'steps in the designed order');
  assert.ok(y.includes("if: steps.config.outputs.changed == 'true'"), 'dockerd restarts ONLY when the file changed');
  assert.ok(y.includes('INFO ci-image-sources: dockerd restarted once'), 'a restart is visible in the log');
  assert.ok(y.includes('restoring the previous daemon.json'), 'a failed restart restores the old config');
  for (const out of ['buildkitd-config', 'buildkit-image', 'fallback']) assert.ok(new RegExp(`\\n  ${out}:\\n`).test(y), `output ${out}`);
  assert.ok(!/\$\{\{\s*inputs\.[^}]*\}\}/.test(y.replace(/env:\n\s+DOCKERFILES: \$\{\{ inputs\.dockerfiles \}\}/, '')), 'inputs reach shell only through env');
  assert.match(y, /LIMIT, said once: buildkit's own mirror fallback/);
});
test('ci.yml: the two jobs that used the pre-pull loop now call the action right after checkout, and setup-buildx takes its outputs; no inline mirror config or raw buildkit pull is left in ci.yml', () => {
  const y = read('.github/workflows/ci.yml');
  assert.equal((y.match(/uses: \.\/\.github\/actions\/ci-image-sources/g) ?? []).length, 2);
  assert.equal((y.match(/driver-opts: image=\$\{\{ steps\.image_sources\.outputs\.buildkit-image \}\}/g) ?? []).length, 2);
  assert.equal((y.match(/buildkitd-config: \$\{\{ steps\.image_sources\.outputs\.buildkitd-config \}\}/g) ?? []).length, 2);
  assert.ok(!y.includes('buildkitd-config-inline'), 'the inline copies are gone from ci.yml');
  assert.ok(!/docker pull mirror\.gcr\.io\/moby\/buildkit/.test(y), 'the pre-pull loops are gone from ci.yml');
  for (const m of y.matchAll(/uses: \.\/\.github\/actions\/ci-image-sources/g)) {
    const before = y.slice(0, m.index); const co = before.lastIndexOf('- uses: actions/checkout@');
    assert.ok(co > 0 && !before.slice(co).slice(1).includes('      - name: Free disk space') && before.slice(co).split('\n- ').length <= 2, 'right after the checkout of its job');
  }
  assert.equal((y.match(/- name: Pre-pull buildkit image by digest \+ mirror config \(ci-image-sources, t\/2381 P2\)/g) ?? []).length, 2, 'the step name still matches the release classifier (^Pre-pull buildkit image)');
});
test('the action\'s first step fails the job when the config script fails (PIPESTATUS), and checks the toml exists', () => {
  const y = read('.github/actions/ci-image-sources/action.yml');
  assert.ok(y.includes('rc=${PIPESTATUS[0]}')); assert.ok(y.includes('exit "$rc"')); assert.ok(y.includes('test -s "$out/buildkitd.toml"'));
});
test('the pin test trusts only the image_sources step output, not any step', async () => {
  const { findPullSites } = await import('./ci-image-pins.mjs');
  const mk = (id) => findPullSites('.github/workflows/x.yml', `          driver-opts: image=\${{ steps.${id}.outputs.buildkit-image }}`)[0];
  assert.equal(mk('image_sources').pinned, true); assert.equal(mk('other_action').pinned, false);
});
test('the action pulls binfmt only when asked, and outputs the ref it pulled (t/3211)', () => {
  const s = read('.github/actions/ci-image-sources/action.yml').replace(/\r\n/g, '\n');
  assert.match(s, /\n  binfmt:\n(?:    .*\n)+?    default: 'false'\n/);
  assert.match(s, /id: binfmt\n      if: inputs\.binfmt == 'true'\n[\s\S]*?ci-pull-image\.mjs --image binfmt --github-output "\$GITHUB_OUTPUT"/);
  assert.match(s, /binfmt-image:\n(?:    .*\n)+?    value: \$\{\{ steps\.binfmt\.outputs\.image \}\}/);
});
test('container.yml stops before lint when the commit has no ci-image-sources, and goes on when it has (t/3211, the real step script)', () => {
  const s = read('.github/workflows/container.yml').replace(/\r\n/g, '\n');
  const at = s.indexOf('- name: Check this commit has ci-image-sources');
  assert.ok(at > 0 && at < s.indexOf('uses: hadolint/hadolint-action') && at < s.indexOf('uses: ./.github/actions/ci-image-sources'), 'the check comes before lint and any pull');
  const script = /        run: \|\n((?:          .*\n)+)/.exec(s.slice(at))[1].replace(/^          /gm, '');
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3211-'));
  try {
    const run = () => spawnSync(bash, ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, BUILT_SHA: 'abc1234' } });
    const without = run();
    assert.equal(without.status, 1, without.stderr);
    assert.match(without.stdout, /::error::Goal: .*Problem: commit abc1234 has no .*540626ef7.*Location: .*Next Steps: .*Invoke-GatedRollback\.ps1/);
    fs.mkdirSync(path.join(dir, '.github/actions/ci-image-sources'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github/actions/ci-image-sources/action.yml'), 'x');
    const withIt = run();
    assert.equal(withIt.status, 0, withIt.stderr);
    assert.equal(withIt.stdout, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config main: a bare host gets https://; each missing path argument is a usage error naming all three; a stray argument is named', () => {
  const h = configHarness(null);
  assert.equal(h.run(['--mirror', 'mirror.gcr.io', '--daemon-in', '/a', '--daemon-out', '/b', '--toml-out', '/c']), 0);
  assert.deepEqual(JSON.parse(h.files['/b']), { 'registry-mirrors': ['https://mirror.gcr.io'] });
  assert.equal(h.files['/c'], '[registry."docker.io"]\n  mirrors = ["mirror.gcr.io"]\n');
  for (const missing of ['--daemon-in', '--daemon-out', '--toml-out']) {
    const args = ['--mirror', MIRROR, '--daemon-in', '/a', '--daemon-out', '/b', '--toml-out', '/c'];
    const i = args.indexOf(missing); args.splice(i, 2);
    const e = configHarness(null); assert.equal(e.run(args), 2, missing); assert.deepEqual(e.errs, ['ci-image-config: --daemon-in, --daemon-out and --toml-out are required']);
  }
  const s = configHarness(null); assert.equal(s.run([...ARGS, '--stray']), 2); assert.deepEqual(s.errs, ['ci-image-config: unknown argument "--stray"']);
  const m = configHarness(null); assert.equal(m.run(['--daemon-in', '/a', '--daemon-out', '/b', '--toml-out', '/c']), 2); assert.deepEqual(m.errs, ['ci-image-config: --mirror <https://host> is required, host names only']);
});
test('probe main: under GitHub Actions the line is a ::warning:: annotation, elsewhere a WARN; --data picks the file; the OK line when everything answered', () => {
  const out = []; const read = []; 
  probeMain(['--data', '/d.json'], { log: (l) => out.push(l), err() {}, env: { GITHUB_ACTIONS: 'true' }, exec: () => ({ status: 1, stderr: 'timeout', stdout: '' }), readFile: (p) => { read.push(p); return JSON.stringify(DATA); } });
  assert.deepEqual(read, ['/d.json']); assert.match(out[0], /^::warning::CI-IMAGE-FALLBACK buildkit preferred mirror\.gcr\.io\/moby\/buildkit failed \(timed out\)/);
  const plain = []; probeMain([], { log: (l) => plain.push(l), err() {}, env: {}, exec: () => ({ status: 1, stderr: 'timeout', stdout: '' }), readFile: () => JSON.stringify(DATA) });
  assert.match(plain[0], /^WARN: CI-IMAGE-FALLBACK/);
  const ok = []; probeMain([], { log: (l) => ok.push(l), err() {}, env: {}, exec: () => ({ status: 0, stdout: '', stderr: '' }), readFile: () => JSON.stringify(DATA) });
  assert.deepEqual(ok, ['ci-image-probe: every preferred source answered']);
});

test('probe realExec runs a real process: exit status, stdout and stderr come back; a command that cannot start is 127 with the reason', () => {
  const ok = realExec(process.execPath, ['-e', "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"]);
  assert.deepEqual([ok.status, ok.stdout, ok.stderr], [3, 'out', 'err']);
  const none = realExec('definitely-not-a-command-t2381', []);
  assert.equal(none.status, 127); assert.match(none.stderr, /^ .*definitely-not-a-command-t2381/);
  assert.equal(realExec(process.execPath, ['-e', '0']).status, 0);
});

test('config main with the REAL file writer: files are created exclusively (a second run over the same names refuses), and the action uses a fresh mktemp directory', async () => {
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-img-cfg-'));
  try {
    const a = ['--mirror', MIRROR, '--daemon-in', path.join(dir, 'none.json'), '--daemon-out', path.join(dir, 'd.json'), '--toml-out', path.join(dir, 'b.toml')];
    assert.equal(configMain(a, { log() {}, err() {} }), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'd.json'), 'utf8')), { 'registry-mirrors': [MIRROR] });
    assert.throws(() => configMain(a, { log() {}, err() {} }), /EEXIST/, 'an existing file is never overwritten or followed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const y = read('.github/actions/ci-image-sources/action.yml');
  assert.ok(y.includes('mktemp -d "$RUNNER_TEMP/ci-image-sources.XXXXXX"') && y.includes('OUT_DIR: ${{ steps.config.outputs.dir }}'));
});

test('t/2414 (P2b): a frontend PINNED by digest is probed as name@digest on the mirror (the tag is only a label) and its line says pinned, not floating', () => {
  const D = `sha256:${'a'.repeat(64)}`;
  const calls = [];
  const lines = probe({ data: { images: [] }, frontends: [`docker/dockerfile:1.7@${D}`, `docker/dockerfile:1.7@${D}`], exec: (c, a) => { calls.push(a.join(' ')); return { status: 1, stderr: 'no such host', stdout: '' }; }, log: () => {} });
  assert.deepEqual(calls, [`manifest inspect mirror.gcr.io/docker/dockerfile@${D}`], 'the tag is dropped, one probe per distinct ref');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^CI-IMAGE-FALLBACK dockerfile-frontend preferred mirror\.gcr\.io\/docker\/dockerfile failed \(network failure\); the build will use the next source \(pinned by digest; buildkit's own fallback is silent\)$/);
  assert.doesNotMatch(lines[0], /FLOATING/);
  const ok = probe({ data: { images: [] }, frontends: [`docker/dockerfile:1.7@${D}`], exec: () => ({ status: 0, stderr: '', stdout: '' }), log: () => {} });
  assert.deepEqual(ok, []);
  assert.equal(frontendOf(`# syntax=docker/dockerfile:1.7@${D}\nFROM x`), `docker/dockerfile:1.7@${D}`, 'frontendOf keeps the whole ref');
});
