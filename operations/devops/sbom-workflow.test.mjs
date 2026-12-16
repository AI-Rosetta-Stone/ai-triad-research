// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2305 + t/2304 (release AM): sbom.yml's `sbom-<digest>` release upload needs `contents: write`, and a release SBOM must name the RELEASE digest, not whatever `:latest` is.
// Shape pinned here: the top-level block is read-only; generate-sbom has NO permissions of its own; the ONLY write is `contents: write` on publish-release (a separate job that runs for schedule /
// workflow_dispatch only and holds just a download and the release step); a dispatch takes an optional `digest` input that reaches the shell ONLY through `env:`, is validated against
// ^sha256:[a-f0-9]{64}$ before use, and an empty input keeps today's :latest resolution. The resolve step's real script is run in bash against a stub docker.
// Run: node --test operations/devops/sbom-workflow.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'sbom.yml'), 'utf8').replace(/\r\n/g, '\n');
const LINES = TEXT.split('\n');

/** The direct `name: value` pairs under the `header` line found at `indent` (blank lines and comments skipped), searching from line `from`. */
function pairsUnder(header, indent, from = 0) {
  const start = LINES.findIndex((l, i) => i >= from && l === `${' '.repeat(indent)}${header}`);
  assert.ok(start >= 0, `no "${header}" at indent ${indent}`);
  const out = {};
  for (let i = start + 1; i < LINES.length; i++) {
    const l = LINES[i];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const m = new RegExp(`^${' '.repeat(indent + 2)}([a-z-]+):\\s*(\\S+)\\s*$`).exec(l);
    if (!m) break;
    out[m[1]] = m[2];
  }
  return out;
}
/** The text of one job: from `  <name>:` to the next job (or the end). */
function jobText(name) {
  const i = LINES.findIndex((l) => l === `  ${name}:`);
  assert.ok(i >= 0, `no job ${name}`);
  let j = LINES.findIndex((l, k) => k > i && /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l));
  if (j < 0) j = LINES.length;
  return LINES.slice(i, j).join('\n');
}
/** The `run: |` script of the step named `stepName`, de-indented. */
function runScript(stepName) {
  const i = LINES.findIndex((l) => l.includes(`- name: ${stepName}`));
  assert.ok(i >= 0, `no step ${stepName}`);
  const r = LINES.findIndex((l, k) => k > i && /^\s+run: \|\s*$/.test(l));
  assert.ok(r > i, 'no run block');
  const indent = /^(\s+)run:/.exec(LINES[r])[1].length + 2;
  const body = [];
  for (let k = r + 1; k < LINES.length; k++) {
    if (LINES[k].trim() && !LINES[k].startsWith(' '.repeat(indent))) break;
    body.push(LINES[k].slice(indent));
  }
  return body.join('\n');
}

test('t/2305: the top-level permissions block stays read-only (contents: read, packages: read)', () => {
  assert.deepEqual(pairsUnder('permissions:', 0), { contents: 'read', packages: 'read' });
});

test('t/2304: generate-sbom has no permissions of its own; publish-release has exactly `contents: write` and is the ONLY write', () => {
  assert.doesNotMatch(jobText('generate-sbom'), /^ {4}permissions:/m, 'generate-sbom inherits the read-only block');
  const start = LINES.findIndex((l) => l === '  publish-release:');
  assert.deepEqual(pairsUnder('permissions:', 4, start), { contents: 'write' });
  assert.equal([...TEXT.matchAll(/^ {4}permissions:/gm)].length, 1, 'exactly one job-level permissions block');
  assert.equal([...TEXT.matchAll(/:\s*write\s*$/gm)].length, 1, 'exactly one write grant in the whole file');
  assert.doesNotMatch(TEXT, /(id-token|pull-requests|actions|attestations|security-events|issues|deployments|statuses|checks|packages):\s*write/);
});

test('t/2304: publish-release needs generate-sbom, runs for schedule / workflow_dispatch ONLY, and holds only a download and the release step (no checkout, no run: script, actions pinned to a full SHA)', () => {
  const j = jobText('publish-release');
  assert.match(j, /needs: generate-sbom/);
  assert.match(j, /if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  const uses = [...j.matchAll(/^\s+- (?:name: .*\n\s+)?uses: (\S+)/gm)].map((m) => m[1]);
  assert.deepEqual(uses.map((u) => u.split('@')[0]), ['actions/download-artifact', 'softprops/action-gh-release']);
  for (const u of uses) assert.match(u, /@[0-9a-f]{40}$/, u);
  assert.doesNotMatch(j, /^\s+run:/m, 'no shell in the job that can write');
  assert.doesNotMatch(j, /actions\/checkout/);
  assert.doesNotMatch(jobText('generate-sbom'), /softprops\/action-gh-release/, 'the release step is not in the read-only job');
});

test('t/2304: a dispatch takes an optional string `digest` input; the script gets it ONLY through env INPUT_DIGEST, never `${{ inputs.digest }}` inside run:', () => {
  // Line-based, not one big regex (a nested-quantifier pattern here was flagged by CodeQL as exponential backtracking).
  const d = LINES.findIndex((l) => l === '      digest:');
  assert.ok(d > 0 && LINES[d - 1] === '    inputs:' && LINES[d - 2] === '  workflow_dispatch:', 'the digest input sits under workflow_dispatch.inputs');
  const decl = {};
  for (let k = d + 1; k < LINES.length && LINES[k].startsWith('        '); k++) {
    const m = /^ {8}([a-z]+): (.*)$/.exec(LINES[k]);
    if (m) decl[m[1]] = m[2];
  }
  assert.equal(decl.required, 'false');
  assert.equal(decl.type, 'string');
  assert.equal(decl.default, "''");
  assert.match(TEXT, /env:\n\s+#[^\n]*\n\s+INPUT_DIGEST: \$\{\{ inputs\.digest \}\}/, 'the input reaches the step through env:');
  // no ${{ ... }} expression anywhere inside any run: block
  for (const [i, l] of LINES.entries()) {
    if (!/^\s+run: \|\s*$/.test(l)) continue;
    const indent = /^(\s+)/.exec(l)[1].length + 2;
    for (let k = i + 1; k < LINES.length && (!LINES[k].trim() || LINES[k].startsWith(' '.repeat(indent))); k++) assert.doesNotMatch(LINES[k], /\$\{\{/, `line ${k + 1}: an expression inside run:`);
  }
});

// ---- the resolve step's REAL script, run in bash against a stub docker ----
const SCRIPT = runScript('Resolve the image digest (the dispatch input, else :latest)');
const BASH = ['bash', 'C:\\Program Files\\Git\\bin\\bash.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
const GOOD = `sha256:${'ab12'.repeat(16)}`;
const LATEST = `sha256:${'cd34'.repeat(16)}`;

function resolve(inputDigest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbom-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'docker.log');
  // docker stub: logs its arguments; `inspect` prints a RepoDigests line naming LATEST.
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\necho "$*" >> "${log.replace(/\\/g, '/')}"\nif [ "$1" = inspect ]; then echo "[ghcr.io/x@${LATEST}]"; fi\nexit 0\n`, { mode: 0o755 });
  const out = path.join(dir, 'out.txt');
  fs.writeFileSync(out, '');
  const script = path.join(dir, 'step.sh');
  fs.writeFileSync(script, SCRIPT);
  const res = spawnSync(BASH, [script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, REGISTRY: 'ghcr.io', IMAGE_NAME: 'ai-rosetta-stone/taxonomy-editor', INPUT_DIGEST: inputDigest, GITHUB_OUTPUT: out },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  const outputs = fs.readFileSync(out, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: res.status, calls, outputs, stderr: `${res.stdout}${res.stderr}` };
}
const skip = !BASH && 'needs bash';

test('t/2304: a valid digest input is pulled BY DIGEST and becomes the output; :latest is not consulted', { skip }, () => {
  const r = resolve(GOOD);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, [`pull ghcr.io/ai-rosetta-stone/taxonomy-editor@${GOOD}`]);
  assert.match(r.outputs, new RegExp(`digest=${GOOD}\\n`));
  assert.match(r.outputs, /digest_short=ab12ab12ab12\n/);
});

test('t/2304: an EMPTY input keeps today\'s behaviour: pull :latest, inspect it, output its digest', { skip }, () => {
  const r = resolve('');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[0], 'pull ghcr.io/ai-rosetta-stone/taxonomy-editor:latest');
  assert.match(r.calls[1], /^inspect /);
  assert.match(r.outputs, new RegExp(`digest=${LATEST}\\n`));
});

test('t/2304: every malformed input fails BEFORE docker or any output (case, length, prefix, junk, a second line, an injection attempt)', { skip }, () => {
  const bad = [
    GOOD.toUpperCase(), `sha256:${'AB12'.repeat(16)}`, `sha256:${'ab12'.repeat(15)}`, `sha256:${'ab12'.repeat(17)}`, `sha256:${'g'.repeat(64)}`,
    `sha512:${'ab12'.repeat(16)}`, `xsha256:${'ab12'.repeat(16)}`, ` ${GOOD}`, `${GOOD} `, `${GOOD}\n`, `${GOOD}\nsha256:${'ef56'.repeat(16)}`, `junk\n${GOOD}`, `${GOOD}; touch pwned`,
    '$(touch pwned)', '`touch pwned`', 'latest', 'ghcr.io/x@' + GOOD,
  ];
  for (const b of bad) {
    const r = resolve(b);
    assert.notEqual(r.status, 0, `accepted: ${JSON.stringify(b)}`);
    assert.deepEqual(r.calls, [], `docker ran for ${JSON.stringify(b)}`);
    assert.equal(r.outputs, '', `an output was written for ${JSON.stringify(b)}`);
    assert.match(r.stderr, /sha256: followed by 64 lowercase hex/);
  }
});
