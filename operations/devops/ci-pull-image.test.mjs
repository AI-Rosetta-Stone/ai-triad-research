// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2387 (t/2381 P1): ci-pull-image.mjs with an INJECTED exec, sleep and log: no docker, no network, no waiting.
// Run: node --test operations/devops/ci-pull-image.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pullImage, classifyPullError, parseArgs, main, refOf } from './ci-pull-image.mjs';

const D = 'sha256:' + 'a'.repeat(64);
const ENTRY = { id: 'buildkit', digest: D, retag: 'ci-pinned/buildkit:current', sources: [{ registry: 'mirror.gcr.io', repository: 'moby/buildkit' }, { registry: 'docker.io', repository: 'moby/buildkit' }, { registry: 'ghcr.io', repository: 'o/ci-mirror/buildkit', status: 'planned' }] };
const REF = (s) => refOf(s, D);

// A fake docker: `plan` maps a pull ref to a list of results, one per attempt (the last repeats).
function harness(plan, { tagStatus = 0 } = {}) {
  const calls = []; const sleeps = []; const out = [];
  const exec = (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args[0] === 'tag') return { status: tagStatus, stdout: '', stderr: tagStatus ? 'daemon error' : '' };
    const ref = args[args.length - 1]; const seq = plan[ref] ?? [{ status: 1, stderr: 'no plan' }];
    const n = calls.filter((c) => c === `${cmd} ${args.join(' ')}`).length - 1;
    const r = seq[Math.min(n, seq.length - 1)]; return { stdout: '', stderr: '', ...r };
  };
  return { exec, sleep: async (ms) => { sleeps.push(ms); }, log: (l) => out.push(l), calls, sleeps, out };
}
const OK = { status: 0 };
const [MIRROR, HUB] = [REF(ENTRY.sources[0]), REF(ENTRY.sources[1])];

test('the preferred source works: pulled by digest, retagged, no fallback line, the planned source is never touched', async () => {
  const h = harness({ [MIRROR]: [OK] });
  const r = await pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {} });
  assert.equal(r.fallback, false); assert.equal(r.source, 'mirror.gcr.io/moby/buildkit');
  assert.deepEqual(h.calls, [`docker pull --quiet ${MIRROR}`, `docker tag ${MIRROR} ci-pinned/buildkit:current`]);
  assert.ok(!h.out.join('\n').includes('CI-IMAGE-FALLBACK')); assert.match(h.out.join('\n'), /pulled from mirror\.gcr\.io\/moby\/buildkit \(preferred source\)/);
});

test('retries per source, with a growing wait, before the next source is tried', async () => {
  const h = harness({ [MIRROR]: [{ status: 1, stderr: 'net/http: TLS handshake timeout' }, { status: 1, stderr: 'timeout' }, OK] });
  const r = await pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {}, retries: 3, delayMs: 100 });
  assert.equal(r.fallback, false, 'the third attempt on the SAME source worked: not a fallback');
  assert.deepEqual(h.sleeps, [100, 200]); assert.equal(h.calls.filter((c) => c.startsWith('docker pull')).length, 3);
});

test('a mirror CACHE MISS is a fallback: the next source is used, and the line names the first source and the reason', async () => {
  const h = harness({ [MIRROR]: [{ status: 1, stderr: 'Error response from daemon: manifest unknown' }], [HUB]: [OK] });
  const r = await pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {}, retries: 2, delayMs: 0 });
  assert.equal(r.fallback, true); assert.equal(r.source, 'docker.io/moby/buildkit');
  const line = h.out.find((l) => l.includes('CI-IMAGE-FALLBACK'));
  assert.equal(line, `WARN: CI-IMAGE-FALLBACK buildkit preferred mirror.gcr.io/moby/buildkit failed (cache miss or not found (manifest unknown)); pulled from docker.io/moby/buildkit`);
  assert.equal(h.calls.filter((c) => c.includes(MIRROR)).length, 2, 'the mirror got its retries first');
  assert.ok(h.calls.includes(`docker tag ${HUB} ci-pinned/buildkit:current`), 'retagged from the source that worked');
});

test('under GitHub Actions the fallback is a ::warning:: annotation', async () => {
  const h = harness({ [MIRROR]: [{ status: 1, stderr: '429 Too Many Requests' }], [HUB]: [OK] });
  await pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: { GITHUB_ACTIONS: 'true' }, retries: 1, delayMs: 0 });
  assert.equal(h.out.filter((l) => l.includes('CI-IMAGE-FALLBACK')).length, 1);
  assert.match(h.out.find((l) => l.includes('CI-IMAGE-FALLBACK')), /^::warning::CI-IMAGE-FALLBACK buildkit preferred mirror\.gcr\.io\/moby\/buildkit failed \(rate limited \(429\)\); pulled from docker\.io/);
});

test('a planned source is skipped with a WARN, and it is not used even when every active source failed', async () => {
  const h = harness({ [MIRROR]: [{ status: 1, stderr: 'boom1' }], [HUB]: [{ status: 1, stderr: 'boom2' }] });
  await assert.rejects(() => pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {}, retries: 1, delayMs: 0 }), (e) => e.actionable === true);
  assert.match(h.out.join('\n'), /WARN: ci-pull-image: buildkit: source ghcr\.io\/o\/ci-mirror\/buildkit is planned and not yet populated, skipped/);
  assert.deepEqual(h.calls, [`docker pull --quiet ${MIRROR}`, `docker pull --quiet ${HUB}`], 'only the two active sources were pulled, in order; the planned one never');
});

test('ALL sources failing is ONE ActionableError listing every source and its error (and a silent non-zero exit is not a pass)', async () => {
  const h = harness({ [MIRROR]: [{ status: 1, stderr: 'manifest unknown' }], [HUB]: [{ status: 1, stderr: '', stdout: '' }] });
  let err;
  try { await pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {}, retries: 2, delayMs: 0 }); } catch (e) { err = e; }
  assert.ok(err && err.actionable);
  assert.match(err.message, /^Goal: Pull buildkit \(sha256:a+\) from any source\nProblem: all 2 source\(s\) failed:/);
  assert.match(err.message, /1\. mirror\.gcr\.io\/moby\/buildkit \(2 attempt\(s\)\): manifest unknown/); assert.match(err.message, /2\. docker\.io\/moby\/buildkit \(2 attempt\(s\)\): no error text/);
  assert.match(err.message, /reopens t\/3212/); // t/3212#3: a total failure is one of the two things that reopen our own copy
  assert.match(err.message, /Location: operations\/devops\/ci-pull-image\.mjs\nNext Steps:/);
  assert.ok(!h.calls.some((c) => c.startsWith('docker tag')), 'nothing was retagged');
});

test('a docker tag failure is its own actionable error, not "try the next source"', async () => {
  const h = harness({ [MIRROR]: [OK] }, { tagStatus: 1 });
  await assert.rejects(() => pullImage(ENTRY, { exec: h.exec, sleep: h.sleep, log: h.log, env: {} }), /Retag buildkit .*docker tag .* failed \(exit 1\)/s);
  assert.equal(h.calls.filter((c) => c.startsWith('docker pull')).length, 1);
});

test('classifyPullError names the usual causes and falls back to the first error line', () => {
  assert.match(classifyPullError('toomanyrequests: You have reached your pull rate limit'), /rate limited/);
  assert.match(classifyPullError('Get "https://x": dial tcp: lookup x: no such host'), /network failure/);
  assert.match(classifyPullError('context deadline exceeded'), /timed out/);
  assert.match(classifyPullError('unauthorized: authentication required'), /refused/);
  assert.equal(classifyPullError('\n  something odd happened\nmore'), 'something odd happened'); assert.equal(classifyPullError(''), 'no error text');
});

test('parseArgs and main: bad arguments, an unreadable or invalid data file and an unknown image exit 2; a failure of every source exits 1; success 0', async () => {
  assert.deepEqual(parseArgs(['--image', 'buildkit']).bad, []);
  for (const bad of [[], ['--image', '../x'], ['--image', 'buildkit', '--retries', '0'], ['--image', 'buildkit', '--delay-ms', '-1'], ['--image', 'buildkit', '--nope']]) assert.ok(parseArgs(bad).bad.length, JSON.stringify(bad));
  const mk = (data) => ({ log() {}, err: (l) => errs.push(l), readFile: () => { if (data instanceof Error) throw data; return JSON.stringify(data); } });
  let errs = [];
  assert.equal(await main([], mk({})), 2);
  assert.equal(await main(['--image', 'buildkit'], mk(new Error('ENOENT'))), 2); assert.match(errs.join('\n'), /cannot read/);
  errs = []; assert.equal(await main(['--image', 'buildkit'], mk({ version: 1, images: [{ id: 'x' }] })), 2); assert.match(errs.join('\n'), /is not valid/);
  errs = []; assert.equal(await main(['--image', 'other'], mk({ version: 1, images: [ENTRY] })), 2); assert.match(errs.join('\n'), /no image "other".*known: buildkit/);
  const h = harness({ [MIRROR]: [OK] });
  assert.equal(await main(['--image', 'buildkit', '--delay-ms', '0'], { ...mk({ version: 1, images: [ENTRY] }), exec: h.exec, sleep: h.sleep, log: h.log, env: {} }), 0);
  errs = []; const h2 = harness({});
  assert.equal(await main(['--image', 'buildkit', '--retries', '1', '--delay-ms', '0'], { ...mk({ version: 1, images: [ENTRY] }), exec: h2.exec, sleep: h2.sleep, log: h2.log, env: {} }), 1); assert.match(errs.join('\n'), /^Goal: Pull buildkit/);
});
