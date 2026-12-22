'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { compare, run, runAz, metaQuery, envQuery } = require('./compare-admin-users.cjs');
const revision = 'taxonomy-editor--deploy-3e7d227-64239';
const image = 'ghcr.io/ai-rosetta-stone/taxonomy-editor@sha256:171581891dec4707fe33e4d7ee8ac836fe21f99a772780ec483e1f5a3256e2c6';
const marker = 'synthetic-private-marker';
const show = (rev, path) => execFileSync('git', ['show', `${rev}:${path}`], { encoding: 'utf8' });
const metadata = () => ({ revision, active: true, weight: 100, containers: [{ name: 'taxonomy-editor', image, command: null, args: null }] });
const entry = (value) => ({ name: 'ADMIN_USERS', value });
function fixture(entries = [entry(` Github:${marker} , old-name `)]) {
  const calls = [];
  const io = {
    verifyCheckout() { calls.push('checkout'); },
    verifyCandidate() { calls.push('candidate'); },
    az(query) { calls.push(query); return JSON.stringify(query === metaQuery ? metadata() : entries); },
    show,
  };
  return { calls, io };
}
test('compares real pinned matcher sources and outputs counts only', () => {
  const { io, calls } = fixture();
  assert.deepEqual(run(io), { entries: 2, matched: 1, lost: 0, gained: 0, bare: 1, whitespace: 2 });
  assert.deepEqual(calls, ['checkout', 'candidate', metaQuery, envQuery, metaQuery, 'candidate']);
  assert.ok(!JSON.stringify(run(io)).includes(marker));
});
test('all bare entries never match; repeated and empty segments remain well-defined', () => {
  assert.deepEqual(compare(' bare, ,bare ', show), { entries: 2, matched: 0, lost: 0, gained: 0, bare: 2, whitespace: 2 });
});
test('refuses missing, empty, multiline, duplicate and secret-reference entries', () => {
  for (const data of [[], [entry('')], [entry('a\nb')], [entry('github:1'), entry('github:2')], [{ name: 'ADMIN_USERS', secretRef: 'synthetic' }], [{ name: 'OTHER', value: 'x' }]]) {
    assert.throws(() => run(fixture(data).io), /REFUSED/);
  }
});
test('refuses changed image, revision, traffic, command, multiple containers, or malformed output', () => {
  for (const change of [
    (x) => { x.containers[0].image = 'wrong'; },
    (x) => { x.revision = 'wrong'; },
    (x) => { x.weight = 99; },
    (x) => { x.containers[0].command = ['override']; },
    (x) => { x.containers.push({}); },
  ]) {
    const { io } = fixture();
    io.az = (query) => { const m = metadata(); if (query === metaQuery) { change(m); return JSON.stringify(m); } return JSON.stringify([entry('github:1')]); };
    assert.throws(() => run(io), /REFUSED/);
  }
  const { io } = fixture();
  io.az = () => `bad-json-${marker}`;
  assert.throws(() => run(io), /REFUSED/);
});
test('refuses acquisition, candidate, checkout, import and second-read failures', () => {
  for (const field of ['az', 'verifyCandidate', 'verifyCheckout', 'show']) {
    const { io } = fixture();
    io[field] = () => { throw new Error('injected failure'); };
    assert.throws(() => run(io));
  }
  const { io } = fixture();
  let reads = 0;
  io.az = (query) => { if (query === envQuery) return JSON.stringify([entry('github:1')]); if (++reads === 2) throw new Error('changed'); return JSON.stringify(metadata()); };
  assert.throws(() => run(io));
});
test('builds a fixed PowerShell query without putting values in argv', () => {
  let args;
  runAz(envQuery, (file, argv) => { assert.equal(file, 'pwsh'); args = argv; return '[]'; });
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const script = Buffer.from(args[3], 'base64').toString('utf16le');
  assert.ok(script.includes('properties.template.containers[].env[]'));
  assert.ok(script.includes('ADMIN_USERS'));
  assert.ok(!args.join(' ').includes(marker));
  assert.throws(() => runAz('bad query', () => ''), /REFUSED/);
});
test('CLI fails with fixed diagnostic and no stdout on invalid working directory', () => {
  const result = spawnSync(process.execPath, [require.resolve('./compare-admin-users.cjs')], { cwd: require('node:os').tmpdir(), encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'REFUSED\n');
});
