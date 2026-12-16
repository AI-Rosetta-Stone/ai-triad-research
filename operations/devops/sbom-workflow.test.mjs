// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2305 (release AM, run 49735038705): sbom.yml's `sbom-<digest>` release upload got 403 because the whole workflow was `contents: read`. The fix is JOB-level `contents: write` on generate-sbom and nothing wider.
// These pins read the workflow text: the top-level block stays read-only; only generate-sbom has write, and only `contents`; the release step stays limited to schedule / workflow_dispatch; and
// no other permission is widened. Run: node --test operations/devops/sbom-workflow.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'sbom.yml'), 'utf8').replace(/\r\n/g, '\n');

/** The `key:` block at `indent`, as its direct `name: value` pairs (blank lines and comments skipped). */
function pairsUnder(text, header, indent) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `${' '.repeat(indent)}${header}`);
  assert.ok(start >= 0, `no "${header}" at indent ${indent}`);
  const out = {};
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const m = new RegExp(`^${' '.repeat(indent + 2)}([a-z-]+):\\s*(\\S+)\\s*$`).exec(l);
    if (!m) break;
    out[m[1]] = m[2];
  }
  return out;
}

test('t/2305: the top-level permissions block stays read-only (contents: read, packages: read)', () => {
  assert.deepEqual(pairsUnder(TEXT, 'permissions:', 0), { contents: 'read', packages: 'read' });
});

test('t/2305: generate-sbom (and only it) gets contents: write; packages stays read; no other scope is added', () => {
  const job = pairsUnder(TEXT, 'permissions:', 4);
  assert.deepEqual(job, { contents: 'write', packages: 'read' });
  assert.equal([...TEXT.matchAll(/^ {4}permissions:/gm)].length, 1, 'exactly one job-level permissions block');
  assert.equal([...TEXT.matchAll(/^ {2}[a-z][a-z0-9-]*:\s*$/gm)].filter((m) => !['permissions', 'generate-sbom'].includes(m[0].trim().slice(0, -1)) && TEXT.indexOf(m[0]) > TEXT.indexOf('jobs:')).length, 0, 'generate-sbom is the only job');
  assert.doesNotMatch(TEXT, /(id-token|pull-requests|actions|attestations|security-events|issues|deployments|statuses|checks):\s*write/);
});

test('t/2305: the release upload step is still limited to schedule and workflow_dispatch (a push run never gets to write a release)', () => {
  const i = TEXT.indexOf('- name: Upload SBOM as release asset');
  assert.ok(i > 0);
  const step = TEXT.slice(i, TEXT.indexOf('\n      - name:', i + 10));
  assert.match(step, /if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(step, /softprops\/action-gh-release@[0-9a-f]{40}/, 'the action stays pinned to a full SHA');
});
