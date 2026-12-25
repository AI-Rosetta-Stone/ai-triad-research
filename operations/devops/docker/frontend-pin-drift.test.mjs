// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3210. Run: node --test operations/devops/docker/frontend-pin-drift.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateFrontendPins, parseFrontendPin, resolveUpstreamDigest, withRetry } from './frontend-pin-drift.mjs';

const A = `sha256:${'a'.repeat(64)}`;
const B = `sha256:${'b'.repeat(64)}`;
const file = (label, digest = A) => ({ label, text: `# syntax=docker/dockerfile:1.7@${digest}\nFROM x\n` });
const res = (status, body, digest) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => digest ?? null } });

test('the pin is read from the first line only, and only when it carries a digest', () => {
  assert.deepEqual(parseFrontendPin(file('a').text), { repo: 'docker/dockerfile', tag: '1.7', digest: A });
  assert.equal(parseFrontendPin('# syntax=docker/dockerfile:1.7\nFROM x'), null);
  assert.equal(parseFrontendPin(`FROM x\n# syntax=docker/dockerfile:1.7@${A}`), null);
});

test('both real Dockerfiles have a pin this check can read', () => {
  for (const f of ['taxonomy-editor/Dockerfile', 'deploy/azure/Dockerfile.base']) {
    assert.ok(parseFrontendPin(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')), f);
  }
});

test('PASS when upstream has the pinned digest, asking once for one shared pin', async () => {
  let asked = 0;
  const v = await evaluateFrontendPins([file('one'), file('two')], async () => { asked++; return A; });
  assert.equal(v.verdict, 'PASS');
  assert.equal(asked, 1);
});

test('FAIL names the file, the pinned digest and the upstream digest', async () => {
  const v = await evaluateFrontendPins([file('one', A), file('two', B)], async () => B);
  assert.equal(v.verdict, 'FAIL');
  assert.match(v.reason, new RegExp(`pinned to ${A} in one, upstream is now ${B}`));
  assert.doesNotMatch(v.reason, /in two/);
});

test('a failed lookup, an unpinned file, an unreadable file and no files are never a pass', async () => {
  const cases = [
    [[file('one')], async () => { throw new Error('answered 429'); }],
    [[{ label: 'one', text: 'FROM x' }], async () => A],
    [[{ label: 'one', text: null, error: 'gone' }], async () => A],
    [[], async () => A],
  ];
  for (const [files, resolve] of cases) assert.equal((await evaluateFrontendPins(files, resolve)).verdict, 'GATE-UNREADABLE');
});

test('the upstream digest comes from a HEAD on Docker Hub with the token', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([url, opts]); return url.startsWith('https://auth.') ? res(200, { token: 't' }) : res(200, null, A); };
  assert.equal(await resolveUpstreamDigest('docker/dockerfile', '1.7', { fetchImpl }), A);
  assert.equal(calls[1][0], 'https://registry-1.docker.io/v2/docker/dockerfile/manifests/1.7');
  assert.equal(calls[1][1].method, 'HEAD');
  assert.equal(calls[1][1].headers.Authorization, 'Bearer t');
});

test('a bad answer from Docker Hub throws', async () => {
  const answers = [[res(503, {})], [res(200, {})], [res(200, { token: 't' }), res(404, null)], [res(200, { token: 't' }), res(200, null)]];
  for (const queue of answers) await assert.rejects(resolveUpstreamDigest('docker/dockerfile', '1.7', { fetchImpl: async () => queue.shift() }));
});

test('each retried lookup is logged, and the last failure is thrown', async () => {
  const warned = [];
  await assert.rejects(withRetry(async () => { throw new Error('down'); }, { wait: async () => {}, warn: (m) => warned.push(m) }), /down/);
  assert.equal(warned.length, 2);
});
