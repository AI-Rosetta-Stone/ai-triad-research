// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2313 (TL p/9#1971; #7541 merged with 9 dead links): ci.yml's flip taxonomy lists checks as FLIPPED = enforcing, but a job only gates a merge when ci-gate's `needs:` lists it (ci-gate's
// "Block on any failed/cancelled gated job" step reads needs.*.result and nothing else; only ci-gate is a required check). doc-accuracy's link steps were enforcing and read by nothing.
// This pin ties the two together: every check the FLIPPED list names maps to the job that carries it, and that job is in ci-gate's needs. A new FLIPPED line must be mapped here (so someone
// decides where it is read), and a KNOWN GAP must stay out of needs until it is fixed, at which point this test forces the entry to be deleted.
// Run: node --test operations/devops/ci-gate-enforcing-needs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const LINES = CI.split('\n');

/** Each FLIPPED taxonomy name -> the ci.yml JOB that carries its enforcing step(s). */
const CARRIER = {
  'quality-gates': 'fast-checks',              // t/2317: moved from advisory-checks (deliberately outside needs) into the gated fast-checks
  'doc-accuracy': 'doc-accuracy',
  'license-notices': 'test-electron',          // the staleness step runs in the taxonomy-editor leg of the test-electron matrix
  'test-electron': 'test-electron',
  'merge-queue-f4-shim-test': 'fast-checks',   // folded into fast-checks (t/704)
};
/** Names allowed to be missing from ci-gate's needs, with the ticket that closes the gap. Delete the entry when the gap is closed (the test below insists). */
const KNOWN_GAPS = {};   // t/2317 closed the last one (quality-gates)

function flippedNames() {
  const start = LINES.findIndex((l) => l.startsWith('# FLIPPED'));
  const end = LINES.findIndex((l, i) => i > start && l.startsWith('# FLIP-PENDING'));
  assert.ok(start >= 0 && end > start, 'the flip taxonomy block was not found');
  return LINES.slice(start + 1, end).map((l) => /^#   ([a-z0-9-]+)(?:\s|$)/.exec(l)?.[1]).filter(Boolean);
}
function gateNeeds() {
  const m = /^ {2}ci-gate:\n {4}name: ci-gate\n {4}needs: \[([^\]]+)\]/m.exec(CI);
  assert.ok(m, 'ci-gate needs not found');
  return m[1].split(',').map((x) => x.trim());
}
function jobText(name) {
  const s = LINES.findIndex((l) => l === `  ${name}:`);
  assert.ok(s > 0, `job ${name} not found`);
  let e = LINES.findIndex((l, i) => i > s && /^ {2}[a-z0-9_-]+:\s*$/.test(l)); if (e < 0) e = LINES.length;
  return LINES.slice(s, e).join('\n');
}

test('t/2313: the FLIPPED list is the five known items, each mapped to a carrier job (a new FLIPPED line must be mapped here)', () => {
  assert.deepEqual(flippedNames().sort(), Object.keys(CARRIER).sort());
});

test('t/2313: every FLIPPED item\'s carrier job is in ci-gate\'s needs, except the listed KNOWN GAPS', () => {
  const needs = gateNeeds();
  for (const [name, job] of Object.entries(CARRIER)) {
    if (KNOWN_GAPS[name]) continue;
    assert.ok(needs.includes(job), `${name} is listed as ENFORCING but its job "${job}" is not in ci-gate's needs, so nothing reads its result`);
  }
});

test('t/2317: the quality-gates step runs in fast-checks (read by ci-gate) as a HARD step, and no longer in advisory-checks (read by nothing)', () => {
  const fast = jobText('fast-checks');
  const i = fast.indexOf('id: quality-gates');
  assert.ok(i >= 0, 'quality-gates must be a step of fast-checks');
  const next = fast.indexOf('\n      - ', i);
  assert.doesNotMatch(fast.slice(i, next < 0 ? undefined : next), /continue-on-error/, 'a soft quality-gates step would not fail the job');
  assert.doesNotMatch(jobText('advisory-checks'), /id: quality-gates/);
  assert.ok(gateNeeds().includes('fast-checks'));
});

test('t/2313: a KNOWN GAP is still a gap: when its job joins needs, this entry must be deleted (a stale exception hides the next regression)', () => {
  const needs = gateNeeds();
  for (const [name, ticket] of Object.entries(KNOWN_GAPS)) {
    assert.ok(name in CARRIER, `${name} is not in CARRIER`);
    assert.ok(!needs.includes(CARRIER[name]), `${name} (${ticket}) is now read by ci-gate: delete it from KNOWN_GAPS`);
  }
});

test('t/2313: doc-accuracy is in ci-gate\'s needs and JOB_FAMILIES (no filter keys: it never path-skips), and its job has no `if:` so it also runs in the merge queue', () => {
  assert.ok(gateNeeds().includes('doc-accuracy'));
  const fam = JSON.parse(/^ {10}JOB_FAMILIES: '(.*)'$/m.exec(CI)[1]);
  assert.deepEqual(fam['doc-accuracy'], []);
  assert.doesNotMatch(jobText('doc-accuracy'), /^ {4}if:/m, 'a skipped need would count as satisfied on the merge queue');
});

test('t/2313: the doc-link steps are HARD (no continue-on-error) so the job result carries them; the claims and REPO_MAP steps stay soft', () => {
  const j = jobText('doc-accuracy');
  const step = (name) => { const i = j.indexOf(`- name: ${name}`); assert.ok(i >= 0, name); const next = j.indexOf('\n      - ', i + 5); return j.slice(i, next < 0 ? undefined : next); };
  assert.doesNotMatch(step('Doc link self-test (t/2091 regression)'), /continue-on-error/);
  assert.doesNotMatch(step('Check doc links (main-repo presence)'), /continue-on-error/);
  assert.match(step('Check doc claims'), /continue-on-error: true/);
  assert.match(step('Check REPO_MAP freshness'), /continue-on-error: true/);
});

test('t/2322: in doc-accuracy only the doc-link steps decide the result: pnpm/action-setup and setup-node (which serve the SOFT REPO_MAP check) are continue-on-error and come AFTER the hard link steps; checkout stays hard', () => {
  const j = jobText('doc-accuracy');
  const chunks = j.replace(/^ *#.*$\n?/gm, '').split(/\n(?= {6}- )/).slice(1);   // one chunk per step, comments dropped
  const idx = (re) => { const i = chunks.findIndex((c) => re.test(c)); assert.ok(i >= 0, String(re)); return i; };
  const checkout = idx(/uses: actions\/checkout@/), pnpm = idx(/uses: pnpm\/action-setup@/), node = idx(/uses: actions\/setup-node@/);
  const hard = [idx(/Doc link self-test/), idx(/Check doc links \(main-repo presence\)/)];
  for (const i of [pnpm, node]) assert.match(chunks[i], /^ {8}continue-on-error: true$/m, 'an infra step that only serves the soft REPO_MAP check must not decide the job');
  assert.doesNotMatch(chunks[checkout], /continue-on-error/, 'the hard link steps read the checkout: a failed checkout must fail the job');
  for (const h of hard) { assert.doesNotMatch(chunks[h], /continue-on-error/); assert.ok(h < pnpm && h < node, 'the hard link steps must run before the infra steps (and need neither)'); assert.doesNotMatch(chunks[h], /pnpm|node_modules/); }
});

test('t/2313: ci-gate reads results only through needs.*.result (so needs IS the gate): the Block step and no other result source', () => {
  const g = jobText('ci-gate');
  assert.match(g, /if: contains\(needs\.\*\.result, 'failure'\) \|\| contains\(needs\.\*\.result, 'cancelled'\)/);
});
