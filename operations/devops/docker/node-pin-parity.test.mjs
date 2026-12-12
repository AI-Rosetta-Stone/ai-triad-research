// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2122: the node image pin must be the same in taxonomy-editor/Dockerfile (builder, onnx-model, prod-deps) and deploy/azure/Dockerfile.base.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GATE, evaluateNodeParity, parseNodePins } from './node-pin-parity.mjs';

const A = `sha256:${'a'.repeat(64)}`;
const B = `sha256:${'b'.repeat(64)}`;
const node = (tag, digest, as) => `FROM node:${tag}@${digest}${as ? ` AS ${as}` : ''}`;
const EDITOR = (tag, digest) => [
  '# taxonomy-editor/Dockerfile', node(tag, digest, 'builder'), 'RUN x', node(tag, digest, 'onnx-model'), node(tag, digest, 'prod-deps'),
  'FROM ghcr.io/ai-rosetta-stone/ai-triad-base:2026-12-09@sha256:' + 'c'.repeat(64) + ' AS runtime',
].join('\n');
const BASE = (tag, digest) => ['ARG X=1', node(tag, digest), 'RUN y'].join('\n');
const run = (editor, base) => evaluateNodeParity([{ label: 'taxonomy-editor/Dockerfile', text: editor }, { label: 'deploy/azure/Dockerfile.base', text: base }]);

test('parseNodePins: every node FROM line with its stage (a final stage with no AS is named); the ai-triad-base runtime line and a non-digest node line are not node pins', () => {
  const pins = parseNodePins(`${EDITOR('26.13.1-trixie-slim', A)}\nFROM node:26-slim AS loose\n`);
  assert.deepEqual(pins.map((p) => p.stage), ['builder', 'onnx-model', 'prod-deps']);
  assert.ok(pins.every((p) => p.tag === '26.13.1-trixie-slim' && p.digest === A));
  assert.deepEqual(parseNodePins(BASE('26.13.1-trixie-slim', A)), [{ tag: '26.13.1-trixie-slim', digest: A, stage: '(final stage)' }]);
  assert.deepEqual(parseNodePins('from NODE:1@' + A + ' as X\r\n').map((p) => p.stage), ['X'], 'case-insensitive keywords, CRLF');
});

test('equal pins in both files: PASS', () => {
  const v = run(EDITOR('26.13.1-trixie-slim', A), BASE('26.13.1-trixie-slim', A));
  assert.equal(v.verdict, 'PASS');
  assert.equal(v.gate, GATE);
  assert.match(v.details[0], /4 node pins, all node:26\.13\.1-trixie-slim@sha256:aaaaaaaa/);
});

test('one-sided bump (the Dependabot pair): the base moved and the editor did not -> FAIL naming both pins and where each is', () => {
  const v = run(EDITOR('26.13.1-trixie-slim', A), BASE('26.14.0-trixie-slim', B));
  assert.equal(v.verdict, 'FAIL');
  assert.match(v.reason, /2 different tag\/digest pairs/);
  assert.match(v.reason, /node:26\.13\.1-trixie-slim@sha256:aaaaaaaa in taxonomy-editor\/Dockerfile \(builder\), taxonomy-editor\/Dockerfile \(onnx-model\), taxonomy-editor\/Dockerfile \(prod-deps\)/);
  assert.match(v.reason, /node:26\.14\.0-trixie-slim@sha256:bbbbbbbb in deploy\/azure\/Dockerfile\.base \(\(final stage\)\)/);
});

test('one stage differing inside the editor Dockerfile: FAIL naming that stage', () => {
  const editor = ['FROM node:26.13.1-trixie-slim@' + A + ' AS builder', 'FROM node:26.13.1-trixie-slim@' + A + ' AS onnx-model', 'FROM node:26.14.0-trixie-slim@' + B + ' AS prod-deps'].join('\n');
  const v = run(editor, BASE('26.13.1-trixie-slim', A));
  assert.equal(v.verdict, 'FAIL');
  assert.match(v.reason, /sha256:bbbbbbbb in taxonomy-editor\/Dockerfile \(prod-deps\)/);
  assert.ok(!/bbbbbbbb in .*builder/.test(v.reason));
});

test('same digest but a different tag (or the other way round) is a different pin: FAIL', () => {
  assert.equal(run(EDITOR('26.13.1-trixie-slim', A), BASE('26.13.0-trixie-slim', A)).verdict, 'FAIL');
  assert.equal(run(EDITOR('26.13.1-trixie-slim', A), BASE('26.13.1-trixie-slim', B)).verdict, 'FAIL');
});

test('a file with no node pin is GATE-UNREADABLE (naming the file), never a pass; so is a file that could not be read', () => {
  const noPin = run(EDITOR('26.13.1-trixie-slim', A), 'FROM debian:trixie\nRUN z\n');
  assert.equal(noPin.verdict, 'GATE-UNREADABLE');
  assert.match(noPin.reason, /deploy\/azure\/Dockerfile\.base has no `FROM node:<tag>@sha256:<digest>` line/);
  const noEditorPin = run('FROM scratch\n', BASE('26.13.1-trixie-slim', A));
  assert.equal(noEditorPin.verdict, 'GATE-UNREADABLE');
  assert.match(noEditorPin.reason, /taxonomy-editor\/Dockerfile has no/);
  const unread = evaluateNodeParity([{ label: 'taxonomy-editor/Dockerfile', text: null, error: 'ENOENT' }, { label: 'deploy/azure/Dockerfile.base', text: BASE('1', A) }]);
  assert.equal(unread.verdict, 'GATE-UNREADABLE');
  assert.match(unread.reason, /could not read taxonomy-editor\/Dockerfile: ENOENT/);
});

test('CLI: PASS exits 0 and writes verdict= to $GITHUB_OUTPUT; a one-sided bump exits 1 with an ::error:: line, verdict=FAIL and a one-line reason; a missing file exits 1 as GATE-UNREADABLE; bad usage exits 2', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'node-pin-parity-'));
  try {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node-pin-parity.mjs');
    const editor = path.join(dir, 'Dockerfile'); const base = path.join(dir, 'Dockerfile.base');
    const go = (...args) => {
      const out = path.join(dir, 'out.txt'); writeFileSync(out, ''); const sum = path.join(dir, 'sum.md'); writeFileSync(sum, '');
      const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum } });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: readFileSync(out, 'utf8'), sum: readFileSync(sum, 'utf8') };
    };
    writeFileSync(editor, EDITOR('26.13.1-trixie-slim', A)); writeFileSync(base, BASE('26.13.1-trixie-slim', A));
    const ok = go('check', editor, base);
    assert.equal(ok.code, 0); assert.match(ok.out, /^verdict=PASS$/m); assert.ok(!ok.stdout.includes('::error::'));
    writeFileSync(base, BASE('26.14.0-trixie-slim', B));
    const bad = go('check', editor, base);
    assert.equal(bad.code, 1);
    assert.match(bad.out, /^verdict=FAIL$/m);
    assert.match(bad.out, /^reason=the node image is pinned to 2 different/m);
    assert.equal(bad.out.split('\n').filter((l) => l.startsWith('reason=')).length, 1, 'one reason line');
    assert.match(bad.stdout, /::error::node-pin-parity FAIL: the node image is pinned to 2 different/);
    assert.match(bad.sum, /Gate verdict: node-pin-parity/);
    const missing = go('check', editor, path.join(dir, 'nope'));
    assert.equal(missing.code, 1); assert.match(missing.out, /^verdict=GATE-UNREADABLE$/m);
    assert.equal(go('check', editor).code, 2);
    assert.equal(go('nope').code, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// TL p/233#1300 (gate-signal-integrity rule 1): the pin is the FULL digest. Two different digests that share their first 8 hex digits are two pins, never one.
test('two different digests that share the first 8 hex digits FAIL (not a false pass), and the reason prints them in full so it still tells them apart', () => {
  const D1 = `sha256:${'abcd1234'}${'0'.repeat(56)}`;
  const D2 = `sha256:${'abcd1234'}${'f'.repeat(56)}`;
  const v = run(EDITOR('26.13.1-trixie-slim', D1), BASE('26.13.1-trixie-slim', D2));
  assert.equal(v.verdict, 'FAIL');
  assert.match(v.reason, /2 different tag\/digest pairs/);
  assert.ok(v.reason.includes(D1) && v.reason.includes(D2), v.reason);
  // inside one file, too
  const editor = [node('26.13.1-trixie-slim', D1, 'builder'), node('26.13.1-trixie-slim', D2, 'prod-deps')].join('\n');
  assert.equal(run(editor, BASE('26.13.1-trixie-slim', D1)).verdict, 'FAIL');
});

test('the same digest in upper and lower case hex is the same pin (PASS); distinct pins with distinct prefixes still print the short form', () => {
  const lower = `sha256:${'ab'.repeat(32)}`;
  const upper = `sha256:${'AB'.repeat(32)}`;
  assert.equal(run(EDITOR('26.13.1-trixie-slim', lower), BASE('26.13.1-trixie-slim', upper)).verdict, 'PASS');
  const v = run(EDITOR('26.13.1-trixie-slim', A), BASE('26.13.1-trixie-slim', B));
  assert.match(v.reason, /sha256:aaaaaaaa in /);
  assert.ok(!v.reason.includes(A), 'the full digest is not printed when the short form is enough');
});

// Quality p/119#363 (4)(5): only a real FROM instruction is a pin.
test('a commented line or a non-FROM line that holds a pin text is NOT a pin; an indented FROM still is', () => {
  const sha = 'sha256:' + 'd'.repeat(64);
  const text = ['# FROM node:22@' + sha + ' AS old', 'RUN echo FROM node:22@' + sha, 'ARG X="FROM node:22@' + sha + '"', '  FROM node:26.13.1-trixie-slim@' + A + ' AS builder', '\tFROM node:26.13.1-trixie-slim@' + A].join('\n');
  const pins = parseNodePins(text);
  assert.deepEqual(pins.map((p) => [p.tag, p.digest, p.stage]), [['26.13.1-trixie-slim', A, 'builder'], ['26.13.1-trixie-slim', A, '(final stage)']]);
  // a commented-out OLD pin next to the real one must not turn a PASS into a FAIL
  assert.equal(run('# FROM node:22@' + sha + '\n' + EDITOR('26.13.1-trixie-slim', A), BASE('26.13.1-trixie-slim', A)).verdict, 'PASS');
});

// Quality p/119#363 (6): GATE-UNREADABLE prints the ::error:: line too, and the two path arguments are taken in order (editor first).
test('CLI: an unreadable file prints the ::error:: line, and the reason names the editor Dockerfile first (arguments in order)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'node-pin-parity-'));
  try {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node-pin-parity.mjs');
    const real = path.join(dir, 'Dockerfile'); writeFileSync(real, EDITOR('26.13.1-trixie-slim', A));
    const gone = path.join(dir, 'missing-file');
    const go = (a, b) => spawnSync(process.execPath, [script, 'check', a, b], { encoding: 'utf8' });
    const first = go(gone, real);
    assert.equal(first.status, 1);
    assert.match(first.stdout, /::error::node-pin-parity GATE-UNREADABLE: could not read .*missing-file/);
    const both = go(path.join(dir, 'editor-missing'), path.join(dir, 'base-missing'));
    assert.match(both.stdout, /could not read .*editor-missing/, 'the first argument is the editor Dockerfile and is read first');
    assert.ok(!/could not read .*base-missing/.test(both.stdout), 'the first unreadable file is the one named');
    const second = go(real, gone);
    assert.match(second.stdout, /::error::node-pin-parity GATE-UNREADABLE: could not read .*missing-file/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
