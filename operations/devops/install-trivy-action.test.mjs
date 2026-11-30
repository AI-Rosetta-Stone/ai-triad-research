// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/842 (after t/834): every workflow installs Trivy from the pinned tarball with a pinned sha256, via ONE composite action
// (.github/actions/install-trivy) so a bump is one edit; container.yml keeps its inline copy (deploy path) and must carry the
// same pin. aquasecurity/setup-trivy (install.sh on the github.com web route: intermittent 504, no retry) is gone everywhere.
// The action's REAL shell is run in bash with a fake tarball, so a wrong hash and a wrong version both fail it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WF_DIR = path.join(ROOT, '.github', 'workflows');
const ACTION = path.join(ROOT, '.github', 'actions', 'install-trivy', 'action.yml');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const workflows = fs.readdirSync(WF_DIR).filter((f) => f.endsWith('.yml')).sort();

/** PURE. The one-line pins of a step or action text: { version, sha } (undefined when not exactly one line each). */
export function pinsOf(text) {
  const one = (key) => { const m = [...text.matchAll(new RegExp(`^\\s+${key}:\\s*'([^']+)'\\s*$`, 'gm'))]; return m.length === 1 ? m[0][1] : undefined; };
  return { version: one('TRIVY_VERSION'), sha: one('TRIVY_SHA256') };
}

/** PURE. Violations of the composite action's own shape. */
export function actionViolations(text) {
  const out = [];
  const { version, sha } = pinsOf(text);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) out.push('TRIVY_VERSION is not pinned on exactly one line');
  if (!/^[0-9a-f]{64}$/.test(sha ?? '')) out.push('TRIVY_SHA256 is not a pinned 64-hex hash on exactly one line');
  if (!/using:\s*composite/.test(text)) out.push('not a composite action');
  if (!/set -euo pipefail/.test(text)) out.push('no set -euo pipefail');
  if (/\|\|\s*true|continue-on-error/.test(text)) out.push('swallows a failure');
  const iCheck = text.indexOf('sha256sum -c'); const iTar = text.indexOf('tar -xzf');
  if (iCheck < 0 || iTar < 0 || iCheck > iTar) out.push('the hash must be checked (sha256sum -c) before tar -xzf');
  if (!/--fail\b/.test(text) || !/--retry 5/.test(text) || !/--retry-all-errors/.test(text)) out.push('curl is not --fail with --retry 5 --retry-all-errors');
  // The whole file, description included: the runner parses expressions in an action's description too, and a
  // literal empty one there fails the action's load ("An expression was expected", run 46403622673, t/842).
  if (/\$\{\{/.test(text)) out.push('has a workflow expression (anywhere in the file, description included)');
  return out;
}

test('t/842: the composite action is well-formed and carries a pinned version and hash', () => {
  assert.deepEqual(actionViolations(read(ACTION)), []);
});

test('t/842: no workflow uses aquasecurity/setup-trivy; the four formerly affected use the composite action; trivy-action keeps skip-setup-trivy', () => {
  for (const f of workflows) {
    const t = read(path.join(WF_DIR, f));
    assert.doesNotMatch(t.replace(/^\s*#.*$/gm, ''), /uses:\s*aquasecurity\/setup-trivy@/, `${f} still uses setup-trivy`);
  }
  for (const f of ['base-image.yml', 'ci.yml', 'check-base-pin-drift.yml', 'deployed-image-scan.yml']) {
    assert.match(read(path.join(WF_DIR, f)), /uses:\s*\.\/\.github\/actions\/install-trivy\s*$/m, `${f} uses the composite action`);
  }
  for (const f of workflows) {
    const t = read(path.join(WF_DIR, f));
    const blocks = t.split(/^\s*- (?=name:|uses:)/m).filter((b) => /uses:\s*aquasecurity\/trivy-action@/.test(b));
    for (const b of blocks) assert.match(b, /skip-setup-trivy:\s*true/, `${f}: a trivy-action step lacks skip-setup-trivy: true`);
  }
});

test('t/842: a workflow that uses the composite action checks the repo out first (a local action needs the tree)', () => {
  for (const f of workflows) {
    const t = read(path.join(WF_DIR, f));
    for (const m of t.matchAll(/uses:\s*\.\/\.github\/actions\/install-trivy/g)) {
      const before = t.slice(0, m.index);
      const job = before.slice(Math.max(before.lastIndexOf('\n    runs-on:'), 0));   // from the enclosing job's runs-on to the step
      assert.match(job, /uses:\s*actions\/checkout@/, `${f}: no actions/checkout before the install step in its job`);
    }
  }
});

test('t/842: container.yml\'s inline Trivy install carries the SAME pin as the composite action (drift lint)', () => {
  const a = pinsOf(read(ACTION));
  const c = pinsOf(read(path.join(WF_DIR, 'container.yml')));
  assert.ok(a.version && a.sha && c.version && c.sha, 'both pins present');
  assert.deepEqual(c, a, 'container.yml and the composite action must be bumped together');
});

test('t/842: the old shape and broken variants of the action are violations', () => {
  const good = read(ACTION);
  const variants = {
    'wrong-length hash': good.replace(/TRIVY_SHA256: '[0-9a-f]{64}'/, "TRIVY_SHA256: 'abc'"),
    'floating version': good.replace(/TRIVY_VERSION: '[^']+'/, "TRIVY_VERSION: 'latest'"),
    swallowed: good.replace('sha256sum -c -', 'sha256sum -c - || true'),
    'no pipefail': good.replace('set -euo pipefail', 'set -eu'),
    'check after extract': good.replace(/( {8}echo "\$TRIVY_SHA256[^\n]*\n)( {8}mkdir[^\n]*\n)( {8}tar[^\n]*\n)/, '$2$3$1'),
    'no retry': good.replace('--retry 5 --retry-all-errors --retry-delay 5 ', ''),
    'expression in script': good.replace('set -euo pipefail', 'set -euo pipefail\n        echo ${{ github.head_ref }}'),
    'expression in description': good.replace('Fails closed.', 'Fails closed. ${{ }}'),
  };
  for (const [label, text] of Object.entries(variants)) {
    assert.notEqual(text, good, `${label}: applied`);
    assert.ok(actionViolations(text).length > 0, `${label}: expected a violation`);
  }
});

// ── the action's real shell, in bash, with a fake tarball and curl replaced by a local copy ──

const haveBash = (() => { try { execFileSync('bash', ['-c', 'command -v sha256sum tar gzip']); return true; } catch { return false; } })();
const posix = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

function actionScript() {
  const lines = read(ACTION).split('\n');
  const i = lines.findIndex((l) => /^\s+run:\s*\|/.test(l));
  const indent = lines[i + 1].search(/\S/);
  return lines.slice(i + 1).map((l) => l.slice(indent)).join('\n');
}

function runAction({ sha, printedVersion }) {
  const pins = pinsOf(read(ACTION));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't842-'));
  try {
    const src = path.join(dir, 'src'); fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'trivy'), `#!/bin/sh\necho '${printedVersion ?? `Version: ${pins.version}`}'\n`, { mode: 0o755 });
    const tgz = path.join(dir, 'fake.tgz');
    execFileSync('tar', ['-czf', posix(tgz), '-C', posix(src), 'trivy']);
    const realSha = execFileSync('sha256sum', [posix(tgz)], { encoding: 'utf8' }).split(/\s+/)[0];
    const runnerTemp = path.join(dir, 'rt'); fs.mkdirSync(runnerTemp);
    const ghPath = path.join(dir, 'github_path'); fs.writeFileSync(ghPath, '');
    const scriptFile = path.join(dir, 'step.sh'); fs.writeFileSync(scriptFile, actionScript());
    const wrapper = 'curl() { while [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then cp "$FAKE_TGZ" "$2"; return 0; fi; shift; done; return 22; }\n. "$STEP"\n';
    const r = spawnSync('bash', ['-c', wrapper], {
      encoding: 'utf8',
      env: { ...process.env, FAKE_TGZ: posix(tgz), STEP: posix(scriptFile), RUNNER_TEMP: posix(runnerTemp), GITHUB_PATH: posix(ghPath), TRIVY_VERSION: pins.version, TRIVY_SHA256: sha === 'right' ? realSha : sha },
    });
    return { status: r.status, path: fs.readFileSync(ghPath, 'utf8'), out: r.stderr + r.stdout };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('t/842: the action\'s real shell with the RIGHT hash and version installs and adds the binary dir to GITHUB_PATH', { skip: !haveBash }, () => {
  const r = runAction({ sha: 'right' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.path, /trivy-bin/);
});

test('t/842: a WRONG hash fails the action, non-zero, nothing added to GITHUB_PATH', { skip: !haveBash }, () => {
  const r = runAction({ sha: '0'.repeat(64) });
  assert.notEqual(r.status, 0);
  assert.equal(r.path, '');
  assert.match(r.out, /FAILED|did NOT match|checksum/i);
});

test('t/842: a version mismatch fails the action, non-zero, nothing added to GITHUB_PATH', { skip: !haveBash }, () => {
  const r = runAction({ sha: 'right', printedVersion: 'Version: 0.0.1' });
  assert.notEqual(r.status, 0);
  assert.equal(r.path, '');
  assert.match(r.out, /not the pinned version/);
});
